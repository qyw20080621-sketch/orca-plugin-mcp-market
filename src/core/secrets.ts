import { createHash, randomBytes } from 'node:crypto'
import type { McpSecretFieldMode, McpSecretInput, McpServerConfigSpec } from '../protocol.ts'

export const REDACTED_MARKER = '***REDACTED***'

const ENV_REF_ONLY_RE = /^\s*(?:Bearer\s+)?\$\{[A-Za-z_][A-Za-z0-9_]*\}\s*$/i
const SENSITIVE_KEY_RE =
  /(?:api[_-]?key|token|secret|password|passphrase|authorization|bearer|credential|private[_-]?key|access[_-]?key|cookie|x-api-key)/i
const SENSITIVE_QUERY_PARAM_RE = /(api[_-]?key|token|secret|key|auth|password)/i

export interface SecretFieldMeta {
  target: 'env' | 'header'
  key: string
  mode: McpSecretFieldMode
}

export function isEnvRefExpression(value: string): boolean {
  return ENV_REF_ONLY_RE.test(value)
}

export function isLikelySecretKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key)
}

export function sanitizeEnvVarName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^\$\{/, '')
    .replace(/\}$/, '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .toUpperCase()
  if (!cleaned || /^[0-9]/.test(cleaned)) {
    return `MCP_${cleaned || 'SECRET'}`
  }
  return cleaned
}

function formatWithTemplate(rawValue: string, template?: string): string {
  if (!template) return rawValue
  if (template.includes('{value}')) {
    const prefix = template.split('{value}')[0]
    if (prefix && rawValue.toLowerCase().startsWith(prefix.toLowerCase())) {
      return rawValue
    }
    return template.replace('{value}', rawValue)
  }
  // 兼容 "{smithery_api_key}" 等占位符写法
  const placeholderMatch = /\{[^}]+\}/.exec(template)
  if (placeholderMatch) {
    const prefix = template.slice(0, placeholderMatch.index)
    if (prefix && rawValue.toLowerCase().startsWith(prefix.toLowerCase())) {
      return rawValue
    }
    return template.replace(placeholderMatch[0], rawValue)
  }
  return rawValue
}

/**
 * 将用户在安装表单中填写的 envRef / literal 敏感字段解析为最终写入目标配置文件的运行规格。
 * 返回值中 secretFields 仅保留键名与模式，绝对不留存明文值。
 */
export function resolveInstallSecrets(
  baseSpec: McpServerConfigSpec,
  secrets?: McpSecretInput[]
): { resolvedSpec: McpServerConfigSpec; secretFields: SecretFieldMeta[] } {
  const spec: McpServerConfigSpec = {
    transport: baseSpec.transport,
    ...(baseSpec.command !== undefined ? { command: baseSpec.command } : {}),
    ...(baseSpec.args && baseSpec.args.length > 0 ? { args: [...baseSpec.args] } : {}),
    ...(baseSpec.env && Object.keys(baseSpec.env).length > 0 ? { env: { ...baseSpec.env } } : {}),
    ...(baseSpec.url !== undefined ? { url: baseSpec.url } : {}),
    ...(baseSpec.headers && Object.keys(baseSpec.headers).length > 0
      ? { headers: { ...baseSpec.headers } }
      : {})
  }

  const secretFields: SecretFieldMeta[] = []
  if (!secrets || secrets.length === 0) {
    return { resolvedSpec: spec, secretFields }
  }

  for (const item of secrets) {
    let writtenValue: string
    if (item.mode === 'envRef') {
      const stripped = item.value.trim().replace(/^\$\{/, '').replace(/\}$/, '')
      const varName = stripped || sanitizeEnvVarName(item.key)
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(varName)) {
        throw new Error(`环境变量名不合法: "${item.value}"`)
      }
      writtenValue = formatWithTemplate(`\${${varName}}`, item.valueTemplate)
    } else {
      if (!item.value) {
        throw new Error(`字段 "${item.key}" 选择了 literal 模式但未提供值`)
      }
      writtenValue = formatWithTemplate(item.value, item.valueTemplate)
    }

    if (item.target === 'env') {
      spec.env = { ...(spec.env ?? {}), [item.key]: writtenValue }
    } else {
      spec.headers = { ...(spec.headers ?? {}), [item.key]: writtenValue }
    }
    secretFields.push({ target: item.target, key: item.key, mode: item.mode })
  }

  return { resolvedSpec: spec, secretFields }
}

function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    let changed = false
    for (const [k, v] of parsed.searchParams.entries()) {
      if (SENSITIVE_QUERY_PARAM_RE.test(k) && v && !isEnvRefExpression(v)) {
        parsed.searchParams.set(k, REDACTED_MARKER)
        changed = true
      }
    }
    return changed ? parsed.toString() : rawUrl
  } catch {
    return rawUrl
  }
}

/**
 * 生成脱敏后的配置副本：明文敏感值替换为 ***REDACTED***，${VAR} 引用保持原样。
 */
export function redactConfigSpec(
  spec: McpServerConfigSpec,
  declaredSecrets?: readonly { target: 'env' | 'header'; key: string }[]
): { redacted: McpServerConfigSpec; hasSecrets: boolean } {
  let hasSecrets = false
  const declaredEnv = new Set(
    (declaredSecrets ?? []).filter((s) => s.target === 'env').map((s) => s.key)
  )
  const declaredHeader = new Set(
    (declaredSecrets ?? []).filter((s) => s.target === 'header').map((s) => s.key.toLowerCase())
  )

  const out: McpServerConfigSpec = {
    transport: spec.transport
  }

  if (spec.command !== undefined) out.command = spec.command
  if (spec.args && spec.args.length > 0) out.args = [...spec.args]

  if (spec.env && Object.keys(spec.env).length > 0) {
    const nextEnv: Record<string, string> = {}
    for (const [k, v] of Object.entries(spec.env)) {
      if ((declaredEnv.has(k) || isLikelySecretKey(k)) && v && !isEnvRefExpression(v)) {
        nextEnv[k] = REDACTED_MARKER
        hasSecrets = true
      } else {
        if (isEnvRefExpression(v) && (declaredEnv.has(k) || isLikelySecretKey(k))) {
          hasSecrets = true
        }
        nextEnv[k] = v
      }
    }
    out.env = nextEnv
  }

  if (spec.url !== undefined) {
    const safeUrl = redactUrl(spec.url)
    if (safeUrl !== spec.url) hasSecrets = true
    out.url = safeUrl
  }

  if (spec.headers && Object.keys(spec.headers).length > 0) {
    const nextHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(spec.headers)) {
      if (
        (declaredHeader.has(k.toLowerCase()) || isLikelySecretKey(k)) &&
        v &&
        !isEnvRefExpression(v)
      ) {
        nextHeaders[k] = REDACTED_MARKER
        hasSecrets = true
      } else {
        if (
          isEnvRefExpression(v) &&
          (declaredHeader.has(k.toLowerCase()) || isLikelySecretKey(k))
        ) {
          hasSecrets = true
        }
        nextHeaders[k] = v
      }
    }
    out.headers = nextHeaders
  }

  return { redacted: out, hasSecrets }
}

function sortRecord(rec?: Record<string, string>): Record<string, string> | undefined {
  if (!rec) return undefined
  const entries = Object.entries(rec).sort(([a], [b]) => a.localeCompare(b))
  if (entries.length === 0) return undefined
  return Object.fromEntries(entries)
}

/**
 * 生成确定性规范序列化文本，保证跨 TOML/JSON/YAML 读写回环哈希一致。
 */
export function canonicalizeConfig(spec: McpServerConfigSpec): string {
  const normalized: Record<string, unknown> = {
    transport: spec.transport
  }
  if (spec.transport === 'stdio') {
    normalized.command = spec.command ?? ''
    if (spec.args && spec.args.length > 0) normalized.args = spec.args
    const env = sortRecord(spec.env)
    if (env) normalized.env = env
  } else {
    normalized.url = spec.url ?? ''
    const headers = sortRecord(spec.headers)
    if (headers) normalized.headers = headers
  }
  return JSON.stringify(normalized)
}

export function generateHashSalt(): string {
  return randomBytes(16).toString('hex')
}

export function computeSaltedConfigHash(spec: McpServerConfigSpec, salt: string): string {
  return createHash('sha256').update(`${salt}:${canonicalizeConfig(spec)}`).digest('hex')
}

export function computeRedactedHash(
  spec: McpServerConfigSpec,
  declaredSecrets?: readonly { target: 'env' | 'header'; key: string }[]
): string {
  const { redacted } = redactConfigSpec(spec, declaredSecrets)
  return createHash('sha256').update(canonicalizeConfig(redacted)).digest('hex')
}
