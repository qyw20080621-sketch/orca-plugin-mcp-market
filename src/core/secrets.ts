import { createHash, randomBytes } from 'node:crypto'
import type { McpSecretFieldMode, McpSecretInput, McpServerConfigSpec } from '../protocol.ts'

export const REDACTED_MARKER = '***REDACTED***'

const ENV_REF_ONLY_RE =
  /^\s*(?:(?:Bearer|Token|Basic|ApiKey|Api-Key)\s+)?\$\{[A-Za-z_][A-Za-z0-9_]*\}\s*$/i
const SENSITIVE_KEY_RE =
  /(?:api[_-]?key|token|secret|password|passphrase|authorization|bearer|credential|private[_-]?key|access[_-]?key|cookie|x-api-key)/i
const SENSITIVE_QUERY_PARAM_RE = /(api[_-]?key|token|secret|key|auth|password|passphrase|credential)/i
const AUTH_SCHEME_RE = /^\s*(Bearer|Token|Basic|ApiKey|Api-Key)\s+/i
const BEARER_LITERAL_RE = /^\s*Bearer\s+\S+/i
const ENV_REF_TOKEN_RE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/g
const SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export function isReservedObjectKey(key: string): boolean {
  return RESERVED_OBJECT_KEYS.has(key)
}

/**
 * 严格校验 MCP Server 名称：仅允许字母/数字开头，后接字母/数字/点/下划线/连字符，
 * 禁止 `..`、路径分隔符、引号、方括号、换行、空白、YAML/TOML 元字符与原型污染键。
 */
export function isValidServerName(raw: string): boolean {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || trimmed !== raw.trim()) return false
  if (!SERVER_NAME_RE.test(trimmed)) return false
  if (trimmed.includes('..') || trimmed.endsWith('.')) return false
  if (isReservedObjectKey(trimmed)) return false
  return true
}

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

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function parseUrlWithEnvRefSentinels(rawUrl: string): {
  parsed: URL
  envRefSentinels: { sentinel: string; original: string }[]
  restore: (text: string) => string
} | null {
  const envRefSentinels: { sentinel: string; original: string }[] = []
  let idx = 0
  const masked = rawUrl.replace(ENV_REF_TOKEN_RE, (match) => {
    const sentinel = `mcpref${idx++}x`
    envRefSentinels.push({ sentinel, original: match })
    return sentinel
  })
  const restore = (text: string): string => {
    let out = text
    for (const item of envRefSentinels) {
      out = out.replace(item.sentinel, () => item.original)
    }
    return out
  }
  try {
    return { parsed: new URL(masked), envRefSentinels, restore }
  } catch {
    return null
  }
}

function redactUrl(rawUrl: string): string {
  const prep = parseUrlWithEnvRefSentinels(rawUrl)
  if (!prep) return rawUrl
  const { parsed, restore } = prep
  let changed = false
  if (parsed.password) {
    const decodedPass = restore(safeDecodeURIComponent(parsed.password))
    if (!isEnvRefExpression(decodedPass)) {
      parsed.password = 'REDACTED'
      changed = true
    }
  }
  for (const [k, v] of Array.from(parsed.searchParams.entries())) {
    const restoredVal = restore(v)
    if (SENSITIVE_QUERY_PARAM_RE.test(k) && restoredVal && !isEnvRefExpression(restoredVal)) {
      parsed.searchParams.set(k, REDACTED_MARKER)
      changed = true
    }
  }
  return changed ? restore(parsed.toString()) : rawUrl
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
      if (isReservedObjectKey(k)) continue
      const isSecretField = declaredEnv.has(k) || isLikelySecretKey(k) || BEARER_LITERAL_RE.test(v)
      if (isSecretField && v && !isEnvRefExpression(v)) {
        nextEnv[k] = REDACTED_MARKER
        hasSecrets = true
      } else {
        if (isEnvRefExpression(v) && (declaredEnv.has(k) || isLikelySecretKey(k))) {
          hasSecrets = true
        }
        nextEnv[k] = v
      }
    }
    if (Object.keys(nextEnv).length > 0) out.env = nextEnv
  }

  if (spec.url !== undefined) {
    const safeUrl = redactUrl(spec.url)
    if (safeUrl !== spec.url) hasSecrets = true
    out.url = safeUrl
  }

  if (spec.headers && Object.keys(spec.headers).length > 0) {
    const nextHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(spec.headers)) {
      if (isReservedObjectKey(k)) continue
      const isSecretField =
        declaredHeader.has(k.toLowerCase()) || isLikelySecretKey(k) || BEARER_LITERAL_RE.test(v)
      if (isSecretField && v && !isEnvRefExpression(v)) {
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
    if (Object.keys(nextHeaders).length > 0) out.headers = nextHeaders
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

export function computeConfigFingerprint(spec: McpServerConfigSpec): string {
  return createHash('sha256').update(canonicalizeConfig(spec)).digest('hex')
}

export function inferSecretFields(spec: McpServerConfigSpec): SecretFieldMeta[] {
  const fields: SecretFieldMeta[] = []
  if (spec.env) {
    for (const [key, value] of Object.entries(spec.env)) {
      if (isLikelySecretKey(key) || BEARER_LITERAL_RE.test(value)) {
        fields.push({
          target: 'env',
          key,
          mode: isEnvRefExpression(value) ? 'envRef' : 'literal'
        })
      }
    }
  }
  if (spec.headers) {
    for (const [key, value] of Object.entries(spec.headers)) {
      if (isLikelySecretKey(key) || BEARER_LITERAL_RE.test(value)) {
        fields.push({
          target: 'header',
          key,
          mode: isEnvRefExpression(value) ? 'envRef' : 'literal'
        })
      }
    }
  }
  return fields
}

function redactUrlToEnvRefs(rawUrl: string): { url: string; redactedVars: string[] } {
  const prep = parseUrlWithEnvRefSentinels(rawUrl)
  if (!prep) return { url: rawUrl, redactedVars: [] }

  const { parsed, restore } = prep
  const replacements: { sentinel: string; placeholder: string }[] = []
  const redactedVars: string[] = []
  let hasLiteralRedaction = false
  let seq = 0

  if (parsed.password) {
    const decodedPass = restore(safeDecodeURIComponent(parsed.password))
    if (!isEnvRefExpression(decodedPass)) {
      const varName = 'MCP_URL_PASSWORD'
      const sentinel = `mcpexportref${seq++}x`
      parsed.password = sentinel
      replacements.push({ sentinel, placeholder: `\${${varName}}` })
      redactedVars.push(varName)
      hasLiteralRedaction = true
    } else {
      const sentinel = `mcpexportref${seq++}x`
      parsed.password = sentinel
      replacements.push({ sentinel, placeholder: decodedPass })
    }
  }

  for (const [k, v] of Array.from(parsed.searchParams.entries())) {
    const restoredVal = restore(v)
    if (!restoredVal) continue
    if (SENSITIVE_QUERY_PARAM_RE.test(k) && !isEnvRefExpression(restoredVal)) {
      const varName = sanitizeEnvVarName(k)
      const sentinel = `mcpexportref${seq++}x`
      parsed.searchParams.set(k, sentinel)
      replacements.push({ sentinel, placeholder: `\${${varName}}` })
      redactedVars.push(varName)
      hasLiteralRedaction = true
    } else if (isEnvRefExpression(restoredVal)) {
      const sentinel = `mcpexportref${seq++}x`
      parsed.searchParams.set(k, sentinel)
      replacements.push({ sentinel, placeholder: restoredVal })
    }
  }

  if (!hasLiteralRedaction) {
    return { url: rawUrl, redactedVars: [] }
  }

  let serialized = parsed.toString()
  for (const r of replacements) {
    serialized = serialized.replace(r.sentinel, () => r.placeholder)
  }
  serialized = restore(serialized)
  return { url: serialized, redactedVars }
}

function formatSecretPlaceholder(key: string, value: string): { formatted: string; varName: string } {
  const varName = sanitizeEnvVarName(key)
  const schemeMatch = AUTH_SCHEME_RE.exec(value)
  if (schemeMatch) {
    return { formatted: `${schemeMatch[1]} \${${varName}}`, varName }
  }
  return { formatted: `\${${varName}}`, varName }
}

/**
 * 将运行配置中的明文敏感值替换为 ${ENV_VAR} 占位符，供跨 Agent / 全局 JSON 导出使用。
 * 已是 ${VAR} 形式的引用保持原样，不计入本次脱敏列表。
 */
export function redactSpecForGlobalExport(
  spec: McpServerConfigSpec,
  declaredSecrets?: readonly { target: 'env' | 'header'; key: string }[]
): { spec: McpServerConfigSpec; redactedEnvVars: string[]; hasRedactedSecrets: boolean } {
  const declaredEnv = new Set(
    (declaredSecrets ?? []).filter((s) => s.target === 'env').map((s) => s.key)
  )
  const declaredHeader = new Set(
    (declaredSecrets ?? []).filter((s) => s.target === 'header').map((s) => s.key.toLowerCase())
  )
  const redactedVars = new Set<string>()
  let hasRedactedSecrets = false

  const out: McpServerConfigSpec = {
    transport: spec.transport
  }

  if (spec.command !== undefined) out.command = spec.command
  if (spec.args && spec.args.length > 0) out.args = [...spec.args]

  if (spec.env && Object.keys(spec.env).length > 0) {
    const nextEnv: Record<string, string> = {}
    for (const [k, v] of Object.entries(spec.env)) {
      if (isReservedObjectKey(k)) continue
      const isSecretField = declaredEnv.has(k) || isLikelySecretKey(k) || BEARER_LITERAL_RE.test(v)
      if (isSecretField && v && !isEnvRefExpression(v)) {
        const { formatted, varName } = formatSecretPlaceholder(k, v)
        nextEnv[k] = formatted
        redactedVars.add(varName)
        hasRedactedSecrets = true
      } else {
        nextEnv[k] = v
      }
    }
    if (Object.keys(nextEnv).length > 0) out.env = nextEnv
  }

  if (spec.url !== undefined) {
    const urlRes = redactUrlToEnvRefs(spec.url)
    out.url = urlRes.url
    if (urlRes.redactedVars.length > 0) {
      hasRedactedSecrets = true
      for (const v of urlRes.redactedVars) redactedVars.add(v)
    }
  }

  if (spec.headers && Object.keys(spec.headers).length > 0) {
    const nextHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(spec.headers)) {
      if (isReservedObjectKey(k)) continue
      const isSecretField =
        declaredHeader.has(k.toLowerCase()) || isLikelySecretKey(k) || BEARER_LITERAL_RE.test(v)
      if (isSecretField && v && !isEnvRefExpression(v)) {
        const { formatted, varName } = formatSecretPlaceholder(k, v)
        nextHeaders[k] = formatted
        redactedVars.add(varName)
        hasRedactedSecrets = true
      } else {
        nextHeaders[k] = v
      }
    }
    if (Object.keys(nextHeaders).length > 0) out.headers = nextHeaders
  }

  return {
    spec: out,
    redactedEnvVars: Array.from(redactedVars),
    hasRedactedSecrets
  }
}
