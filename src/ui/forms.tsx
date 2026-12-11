// 可复用的表单渲染片段（普通函数，渲染期直接调用；因此可以安全接收 props）。
import {
  Box,
  Button,
  Checkbox,
  Field,
  Grid,
  IconButton,
  Input,
  Row,
  Select,
  Stack,
  Text
} from 'orca'
import type { OrcaNode } from 'orca'
import {
  AGENT_IDS,
  type AgentId,
  type InstalledMcpEntry,
  type ListInstalledOutput,
  type McpFieldDescriptor,
  type McpSecretFieldMode
} from '../protocol.ts'
import {
  agentName,
  envVarName,
  looksSecretKey,
  syncTargetStatusSuffix,
  toggleInList,
  translator
} from './i18n.ts'
import {
  crossAgentStatusOf,
  secretKeyOf,
  toggleSyncTarget,
  type DraftIssue,
  type PairDraft,
  type SecretDraft,
  type SyncDraft
} from './state.ts'

/** 本地校验问题 → 双语提示。 */
export function issueText(t: (zh: string, en: string) => string, issue: DraftIssue): string {
  switch (issue.code) {
    case 'name-required':
      return t('请填写服务器名称', 'Enter a server name')
    case 'targets-required':
      return t('至少选择一个目标 Agent', 'Select at least one target agent')
    case 'command-required':
      return t('stdio 模式需要填写启动命令', 'A stdio server needs a command')
    case 'url-required':
      return t('http / sse 模式需要填写 URL', 'An http or sse server needs a URL')
    case 'secret-required':
      return t(
        `请填写必填字段：${issue.detail ?? ''}`,
        `Fill the required fields: ${issue.detail ?? ''}`
      )
    case 'request':
      if (issue.detail === 'pair-key') return t('请填写键名', 'Enter a key name')
      if (issue.detail === 'transport') {
        return t('该服务器没有可用的传输选项', 'This server has no usable transport')
      }
      return issue.detail ?? t('请求失败', 'Request failed')
  }
}

function envRefHint(varName: string): string {
  return `$\{${varName}}`
}

/** 目录安装的敏感字段编辑：每个字段可选 `${VAR}` 引用或显式明文写入。 */
export function renderSecretFields(params: {
  fields: readonly McpFieldDescriptor[]
  drafts: Record<string, SecretDraft>
  onChange: (next: Record<string, SecretDraft>) => void
  disabled?: boolean
}): OrcaNode {
  const t = translator()
  if (params.fields.length === 0) {
    return (
      <Text size="xs" muted>
        {t('该传输选项不需要额外环境变量或 Header', 'This transport needs no extra env or headers')}
      </Text>
    )
  }

  return (
    <Stack gap="sm">
      {params.fields.map((field) => {
        const key = secretKeyOf(field)
        const draft: SecretDraft = params.drafts[key] ?? { mode: 'literal', value: '' }
        const change = (patch: Partial<SecretDraft>): void => {
          params.onChange({ ...params.drafts, [key]: { ...draft, ...patch } })
        }
        const varName =
          draft.value.trim().replace(/^\$\{/, '').replace(/\}$/, '') || envVarName(field.key)
        const missing = field.required && draft.mode === 'literal' && draft.value.trim() === ''

        return (
          <Field
            key={key}
            label={`${field.key}${field.required ? ' *' : ''}`}
            description={field.description}
            required={field.required}
            error={missing ? t('必填', 'Required') : undefined}
          >
            <Stack gap="xs">
              <Select
                label={t('写入方式', 'Write mode')}
                labelHidden
                value={draft.mode}
                options={[
                  { value: 'envRef', label: t('引用 ${VAR}（推荐）', 'Reference ${VAR} (recommended)') },
                  { value: 'literal', label: t('明文写入配置', 'Literal value in config') }
                ]}
                disabled={params.disabled}
                onChange={(value) => {
                  const nextMode = value as McpSecretFieldMode
                  const suggested = field.suggestedEnvVar ?? envVarName(field.key)
                  if (nextMode === 'envRef') {
                    // 切回 envRef 时绝不把之前输入的明文密钥留在明文输入框里
                    change({ mode: nextMode, value: suggested })
                  } else {
                    // 切到 literal 时清空自动填入的环境变量名，防止误将变量名当作密钥写入
                    const trimmed = draft.value.trim().replace(/^\$\{/, '').replace(/\}$/, '')
                    const nextVal =
                      trimmed === suggested || trimmed === envVarName(field.key)
                        ? (field.isSecret ? '' : (field.defaultValue ?? ''))
                        : draft.value
                    change({ mode: nextMode, value: nextVal })
                  }
                }}
              />
              <Input
                label={draft.mode === 'envRef' ? t('环境变量名', 'Env var name') : t('字段值', 'Value')}
                labelHidden
                placeholder={
                  draft.mode === 'envRef'
                    ? (field.suggestedEnvVar ?? envVarName(field.key))
                    : t('输入字段值', 'Enter value')
                }
                type={draft.mode === 'literal' && field.isSecret ? 'password' : 'text'}
                value={draft.value}
                disabled={params.disabled}
                onChange={(value) => {
                  change({ value })
                }}
              />
              <Text size="xs" muted>
                {draft.mode === 'envRef'
                  ? t(
                      `写入 ${envRefHint(varName)}，实际密钥不落盘`,
                      `Writes ${envRefHint(varName)}; the secret itself is never stored`
                    )
                  : t(
                      '明文写入目标配置文件，账本仅保存脱敏哈希',
                      'Written into the target config file; the ledger keeps only a redacted hash'
                    )}
              </Text>
            </Stack>
          </Field>
        )
      })}
    </Stack>
  )
}

/** 8 个 Agent 的多选（安装目标 / 默认目标共用）。 */
export function renderAgentTargets(params: {
  selected: readonly AgentId[]
  activeAgentId: AgentId | null
  onChange: (next: AgentId[]) => void
  disabled?: boolean
}): OrcaNode {
  const t = translator()
  return (
    <Grid columns={2} gap="xs">
      {AGENT_IDS.map((agentId) => (
        <Checkbox
          key={agentId}
          label={`${agentName(agentId)}${agentId === params.activeAgentId ? t('（当前）', ' (active)') : ''}`}
          checked={params.selected.includes(agentId)}
          disabled={params.disabled}
          onChange={(checked) => {
            params.onChange(toggleInList(params.selected, agentId, checked))
          }}
        />
      ))}
    </Grid>
  )
}

/**
 * 转换 / 同步的目标 Agent 多选：每个 Agent 附带跨 Agent 状态
 * （当前来源 / 已存在·一致 / 已存在·有差异 / 未安装）。
 */
export function renderSyncTargets(params: {
  entry: InstalledMcpEntry
  data: ListInstalledOutput | null
  draft: SyncDraft
  disabled?: boolean
}): OrcaNode {
  const t = translator()
  return (
    <Grid columns={2} gap="xs">
      {AGENT_IDS.map((agentId) => {
        const status = crossAgentStatusOf(params.data, params.entry, agentId)
        const isSource = status === 'source'
        return (
          <Checkbox
            key={agentId}
            label={`${agentName(agentId)}${syncTargetStatusSuffix(t, status)}`}
            checked={isSource || params.draft.targetAgents.includes(agentId)}
            disabled={isSource || params.disabled}
            onChange={(checked) => {
              toggleSyncTarget(params.draft, agentId, checked)
            }}
          />
        )
      })}
    </Grid>
  )
}

/** 手动导入的 env / header 键值对编辑（含 ${VAR} 引用模式与删除/新增）。 */
export function renderPairEditor(params: {
  label: string
  description?: string
  target: 'env' | 'header'
  pairs: readonly PairDraft[]
  onChange: (next: PairDraft[]) => void
  disabled?: boolean
}): OrcaNode {
  const t = translator()

  const replace = (index: number, patch: Partial<PairDraft>): void => {
    params.onChange(params.pairs.map((pair, i) => (i === index ? { ...pair, ...patch } : pair)))
  }
  const remove = (index: number): void => {
    params.onChange(params.pairs.filter((_, i) => i !== index))
  }
  const add = (): void => {
    params.onChange([...params.pairs, { key: '', value: '', mode: 'literal' }])
  }

  return (
    <Field label={params.label} description={params.description}>
      <Stack gap="xs">
        {params.pairs.length === 0 ? (
          <Text size="xs" muted>
            {t('暂无字段', 'No fields yet')}
          </Text>
        ) : null}
        {params.pairs.map((pair, index) => (
          <Box key={`${params.target}-${index}`} border padding="sm" radius="sm">
            <Stack gap="xs">
              <Input
                label={t('键名', 'Key')}
                placeholder={params.target === 'env' ? 'API_KEY' : 'Authorization'}
                value={pair.key}
                disabled={params.disabled}
                onChange={(value) => {
                  replace(index, { key: value })
                }}
              />
              <Input
                label={t('值', 'Value')}
                placeholder={pair.mode === 'envRef' ? '${VAR_NAME}' : t('输入值', 'Enter value')}
                type={pair.mode === 'literal' && looksSecretKey(pair.key) ? 'password' : 'text'}
                value={pair.value}
                disabled={params.disabled}
                onChange={(value) => {
                  replace(index, { value })
                }}
              />
              <Row gap="xs" align="center" justify="between">
                <Select
                  label={t('写入方式', 'Write mode')}
                  labelHidden
                  value={pair.mode}
                  options={[
                    { value: 'literal', label: t('明文写入', 'Literal value') },
                    { value: 'envRef', label: t('引用 ${VAR}', 'Reference ${VAR}') }
                  ]}
                  disabled={params.disabled}
                  onChange={(value) => {
                    const nextMode = value as McpSecretFieldMode
                    const suggested = pair.key.trim() ? envVarName(pair.key) : ''
                    if (nextMode === 'envRef') {
                      replace(index, { mode: nextMode, value: suggested })
                    } else {
                      const trimmed = pair.value.trim().replace(/^\$\{/, '').replace(/\}$/, '')
                      const nextVal = trimmed && trimmed === suggested ? '' : pair.value
                      replace(index, { mode: nextMode, value: nextVal })
                    }
                  }}
                />
                <IconButton
                  icon="delete"
                  label={t('删除该字段', 'Remove field')}
                  disabled={params.disabled}
                  onPress={() => {
                    remove(index)
                  }}
                />
              </Row>
            </Stack>
          </Box>
        ))}
        <Button
          size="xs"
          variant="outline"
          icon="add"
          disabled={params.disabled}
          onPress={add}
        >
          {t('添加字段', 'Add field')}
        </Button>
      </Stack>
    </Field>
  )
}
