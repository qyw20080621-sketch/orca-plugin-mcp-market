// 双语文案：渲染期读取 `env.locale`（zh* → 中文，其余 → 英文）。
// 每个组件/渲染函数都调用 `translator()` 取一个 `t(zh, en)`，
// 从而不依赖 props（Orca 组件目录的 JSX 元素类型不接受自定义 props）。
import { env } from 'orca'
import type { Tone } from 'orca'
import type {
  AgentId,
  BackupRecord,
  ConfigFormat,
  ConflictKind,
  InstallResultItem,
  InstallPlanItem,
  McpServerConfigSpec,
  OwnershipKind,
  RegistrySource
} from '../protocol.ts'

export type Translate = (zh: string, en: string) => string

export function translator(): Translate {
  const locale = (env.locale ?? '').toLowerCase()
  const zh = locale === '' || locale.startsWith('zh')
  return (textZh, textEn) => (zh ? textZh : textEn)
}

/** 8 个 Agent 的展示名（均为品牌专有名词，不翻译）。 */
export const AGENT_NAMES: Record<AgentId, string> = {
  codex: 'Codex',
  grok: 'Grok',
  cursor: 'Cursor',
  opencode: 'OpenCode',
  codebuddy: 'CodeBuddy',
  copilot: 'GitHub Copilot',
  antigravity: 'Antigravity',
  dsh: 'DSH'
}

export function agentName(agentId: AgentId): string {
  return AGENT_NAMES[agentId] ?? agentId
}

/** 与 worker 侧敏感键名启发式保持一致（UI 仅用于提示与 manual 导入分流）。 */
const SENSITIVE_KEY_RE =
  /(?:api[_-]?key|token|secret|password|passphrase|authorization|bearer|credential|private[_-]?key|access[_-]?key|cookie|x-api-key)/i

export function looksSecretKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key)
}

/** 把键名规范化为合法环境变量名（与 worker 的 sanitizeEnvVarName 行为对齐）。 */
export function envVarName(key: string): string {
  const cleaned = key
    .trim()
    .replace(/^\$\{/, '')
    .replace(/\}$/, '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .toUpperCase()
  if (!cleaned || /^[0-9]/.test(cleaned)) return `MCP_${cleaned || 'SECRET'}`
  return cleaned
}

export function splitArgs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export function toggleInList<T>(list: readonly T[], value: T, on: boolean): T[] {
  if (on) return list.includes(value) ? [...list] : [...list, value]
  return list.filter((item) => item !== value)
}

/** 归属标签与配色：托管=成功、漂移=警告、Orca 全局/手动=中性。 */
export function ownershipLabel(t: Translate, kind: OwnershipKind): string {
  switch (kind) {
    case 'mcp-market':
      return t('托管', 'Managed')
    case 'mcp-market-modified':
      return t('已被本地修改', 'Locally modified')
    case 'orca':
      return t('Orca 全局', 'Orca global')
    case 'manual':
      return t('手动 / 外部', 'Manual / external')
  }
}

export function ownershipTone(kind: OwnershipKind): Tone {
  switch (kind) {
    case 'mcp-market':
      return 'success'
    case 'mcp-market-modified':
      return 'warning'
    case 'orca':
      return 'neutral'
    case 'manual':
      return 'neutral'
  }
}

export function conflictLabel(t: Translate, conflict: ConflictKind): string {
  switch (conflict) {
    case 'none':
      return t('无冲突', 'No conflict')
    case 'orca-managed':
      return t('Orca 托管块', 'Orca-managed block')
    case 'exists-managed':
      return t('已由本插件安装', 'Already managed')
    case 'exists-manual':
      return t('存在手动条目', 'Manual entry exists')
  }
}

export function conflictTone(conflict: ConflictKind): Tone {
  switch (conflict) {
    case 'none':
      return 'success'
    case 'orca-managed':
      return 'danger'
    case 'exists-managed':
      return 'warning'
    case 'exists-manual':
      return 'warning'
  }
}

export function actionLabel(t: Translate, action: InstallPlanItem['action']): string {
  switch (action) {
    case 'create':
      return t('新建', 'Create')
    case 'overwrite':
      return t('备份后覆盖', 'Back up + overwrite')
    case 'rename':
      return t('重命名写入', 'Write as new name')
    case 'skip':
      return t('跳过', 'Skip')
    case 'blocked':
      return t('已阻止', 'Blocked')
  }
}

export function backupReasonLabel(t: Translate, reason: BackupRecord['reason']): string {
  switch (reason) {
    case 'install':
      return t('安装前快照', 'Before install')
    case 'overwrite':
      return t('覆盖前快照', 'Before overwrite')
    case 'uninstall':
      return t('卸载前快照', 'Before uninstall')
    case 'update':
      return t('更新前快照', 'Before update')
    case 'restore':
      return t('恢复前快照', 'Before restore')
    case 'sync':
      return t('同步前快照', 'Before sync')
    case 'move':
      return t('迁移前快照', 'Before move')
  }
}

export function backupReasonTone(reason: BackupRecord['reason']): Tone {
  switch (reason) {
    case 'install':
    case 'overwrite':
      return 'accent'
    case 'update':
      return 'warning'
    case 'uninstall':
      return 'danger'
    case 'restore':
      return 'success'
    case 'sync':
      return 'accent'
    case 'move':
      return 'warning'
  }
}

export function sourceLabel(t: Translate, source: RegistrySource): string {
  switch (source) {
    case 'official-registry':
      return t('Official Registry', 'Official Registry')
    case 'smithery':
      return 'Smithery'
    case 'manual':
      return t('手动添加', 'Manually added')
  }
}

/** 同名条目跨 Agent 的分布摘要（>= 2 个 Agent 时才显示）。 */
export function deploymentSummaryText(
  t: Translate,
  agents: readonly AgentId[],
  differs: boolean
): string {
  const names = agents.map(agentName)
  const suffixZh = differs ? '（有差异）' : '（一致）'
  const suffixEn = differs ? ' (differs)' : ' (identical)'
  return t(
    `分布：${names.join('、')}${suffixZh}`,
    `Deployed: ${names.join(', ')}${suffixEn}`
  )
}

/** 同步抽屉里目标 Agent 的跨 Agent 状态后缀。 */
export function syncTargetStatusSuffix(
  t: Translate,
  status: 'source' | 'identical' | 'differs' | 'missing'
): string {
  switch (status) {
    case 'source':
      return t('（当前来源）', ' (Source)')
    case 'identical':
      return t('（已存在·一致）', ' (Installed · identical)')
    case 'differs':
      return t('（已存在·有差异）', ' (Installed · differs)')
    case 'missing':
      return t('（未安装）', ' (Not installed)')
  }
}

/** `mcp.sync` 逐目标结果状态。 */
export function syncStatusLabel(t: Translate, status: InstallResultItem['status']): string {
  switch (status) {
    case 'installed':
      return t('已安装', 'Installed')
    case 'skipped':
      return t('已跳过', 'Skipped')
    case 'blocked':
      return t('已阻止', 'Blocked')
    case 'failed':
      return t('失败', 'Failed')
  }
}

export function formatLabel(format: ConfigFormat): string {
  return format.toUpperCase()
}

/** 已安装条目的运行摘要：stdio 展示命令行，远程传输展示 URL。 */
export function configText(config: McpServerConfigSpec): string {
  if (config.transport === 'stdio') {
    const parts = [config.command ?? '', ...(config.args ?? [])].filter(
      (part) => part.length > 0
    )
    return parts.join(' ')
  }
  return config.url ?? ''
}
