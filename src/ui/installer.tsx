// 安装抽屉：目录安装与手动导入共用同一份草稿（预检查 → 冲突策略 → 安装结果）。
import {
  Badge,
  Box,
  Button,
  Callout,
  Field,
  IconButton,
  Input,
  read,
  RadioGroup,
  Row,
  Select,
  Spinner,
  Stack,
  Text,
  Textarea
} from 'orca'
import type { OrcaNode } from 'orca'
import {
  type AgentId,
  type ConflictPolicy,
  type InstallResultItem,
  type TransportKind
} from '../protocol.ts'
import { agentName, conflictLabel, conflictTone, actionLabel, translator, type Translate } from './i18n.ts'
import { issueText, renderAgentTargets, renderPairEditor, renderSecretFields } from './forms.tsx'
import {
  closeInstaller,
  defaultSecretDrafts,
  installedAtom,
  installerAtom,
  reloadDetails,
  replanNow,
  selectedTransport,
  submitInstall,
  updateDraft,
  type InstallerDraft
} from './state.ts'

function statusLabel(t: Translate, status: InstallResultItem['status']): string {
  switch (status) {
    case 'installed':
      return t('已写入', 'Installed')
    case 'skipped':
      return t('已跳过', 'Skipped')
    case 'blocked':
      return t('已阻止', 'Blocked')
    case 'failed':
      return t('失败', 'Failed')
  }
}

/** 抽屉头部：类型标题 + 来源/名称 + 关闭按钮。 */
function drawerHeader(t: Translate, draft: InstallerDraft): OrcaNode {
  return (
    <Row justify="between" align="center" gap="sm">
      <Stack gap="none">
        <Text weight="semibold">
          {draft.mode === 'catalog'
            ? t('配置安装', 'Configure install')
            : t('手动添加 MCP 服务器', 'Add MCP server manually')}
        </Text>
        <Text size="xs" muted truncate>
          {draft.title || draft.sourceId || t('自定义 stdio / http / sse 服务器', 'Custom stdio / http / sse server')}
        </Text>
      </Stack>
      <IconButton icon="close" label={t('关闭安装面板', 'Close installer')} onPress={closeInstaller} />
    </Row>
  )
}

/** 目录服务器的传输选择（保持与详情页 transports 一一对应）。 */
function transportSection(t: Translate, draft: InstallerDraft): OrcaNode {
  const details = draft.details
  if (draft.mode !== 'catalog' || !details) return null
  const option = selectedTransport(draft)
  return (
    <Field label={t('传输选项', 'Transport option')} description={t('决定写入目标配置文件的运行方式', 'Determines how the server runs in the target config')}>
      <Stack gap="xs">
        <Select
          label={t('传输选项', 'Transport option')}
          labelHidden
          value={draft.transportId}
          options={details.transports.map((transport) => ({
            value: transport.id,
            label: `${transport.label} · ${transport.transport}`
          }))}
          disabled={draft.installing}
          onChange={(id) => {
            const next = details.transports.find((transport) => transport.id === id) ?? null
            updateDraft(
              draft,
              {
                transportId: id,
                ...(next ? { secrets: defaultSecretDrafts(next.fields) } : {})
              },
              { replan: true }
            )
          }}
        />
        {option?.packageIdentifier ? (
          <Text size="xs" muted truncate>{`${option.packageType ?? 'package'}: ${option.packageIdentifier}`}</Text>
        ) : null}
      </Stack>
    </Field>
  )
}

/** 手动导入：命令/URL + env/header 键值对。 */
function manualSection(t: Translate, draft: InstallerDraft): OrcaNode {
  const manual = draft.manual
  const patchManual = (patch: Partial<typeof manual>, replan = false): void => {
    updateDraft(draft, { manual: { ...manual, ...patch } }, { replan })
  }
  return (
    <Stack gap="sm">
      <Select
        label={t('传输类型', 'Transport')}
        value={manual.transport}
        options={[
          { value: 'stdio', label: 'stdio' },
          { value: 'http', label: 'http' },
          { value: 'sse', label: 'sse' }
        ]}
        disabled={draft.installing}
        onChange={(value) => {
          patchManual({ transport: value as TransportKind }, true)
        }}
      />
      {manual.transport === 'stdio' ? (
        <Stack gap="sm">
          <Input
            label={t('启动命令', 'Command')}
            placeholder="npx"
            value={manual.command}
            disabled={draft.installing}
            onChange={(value) => {
              patchManual({ command: value }, true)
            }}
            onSubmit={(value) => {
              patchManual({ command: value }, true)
            }}
          />
          <Textarea
            label={t('参数（每行一个）', 'Arguments (one per line)')}
            rows={3}
            placeholder={'-y\n@modelcontextprotocol/server-everything'}
            value={manual.args}
            disabled={draft.installing}
            onChange={(value) => {
              patchManual({ args: value }, true)
            }}
          />
        </Stack>
      ) : (
        <Input
          label="URL"
          placeholder="https://example.com/mcp"
          value={manual.url}
          disabled={draft.installing}
          onChange={(value) => {
            patchManual({ url: value }, true)
          }}
          onSubmit={(value) => {
            patchManual({ url: value }, true)
          }}
        />
      )}
      {manual.transport === 'stdio'
        ? renderPairEditor({
            label: t('环境变量', 'Environment variables'),
            description: t(
              '${VAR} 模式只写入引用；明文模式写入目标配置，账本不存明文',
              '${VAR} mode writes a reference; literal mode writes the value to the config only'
            ),
            target: 'env',
            pairs: manual.env,
            disabled: draft.installing,
            onChange: (next) => {
              patchManual({ env: next }, true)
            }
          })
        : renderPairEditor({
            label: 'HTTP Headers',
            description: t(
              '常见如 Authorization: Bearer {token}',
              'For example Authorization: Bearer {token}'
            ),
            target: 'header',
            pairs: manual.headers,
            disabled: draft.installing,
            onChange: (next) => {
              patchManual({ headers: next }, true)
            }
          })}
    </Stack>
  )
}

/** 冲突策略选择：skip（默认）/ rename / overwrite，Orca 托管块不可覆盖。 */
function policySection(t: Translate, draft: InstallerDraft): OrcaNode {
  if (!draft.plan || !draft.plan.hasConflicts) return null
  return (
    <Stack gap="xs">
      <RadioGroup
        label={t('冲突处理策略', 'Conflict policy')}
        value={draft.conflictPolicy}
        options={[
          {
            value: 'skip',
            label: t('跳过（默认）', 'Skip (default)'),
            description: t('保留已有条目，不写入该 Agent', 'Keep the existing entry and skip this agent')
          },
          {
            value: 'rename',
            label: t('另起名', 'Rename'),
            description: t('以新名称并存安装，互不影响', 'Install alongside under a new name')
          },
          {
            value: 'overwrite',
            label: t('备份后覆盖', 'Overwrite after backup'),
            description: t('先备份原配置文件再覆盖', 'Back up the config file first, then overwrite')
          }
        ]}
        disabled={draft.installing}
        onChange={(value) => {
          updateDraft(draft, { conflictPolicy: value as ConflictPolicy }, { replan: true })
        }}
      />
      {draft.conflictPolicy === 'rename' ? (
        <Input
          label={t('新名称（可选）', 'New name (optional)')}
          placeholder={`${draft.serverName || 'server'}-2`}
          value={draft.renameTo}
          disabled={draft.installing}
          onChange={(value) => {
            updateDraft(draft, { renameTo: value }, { replan: true })
          }}
          onSubmit={(value) => {
            updateDraft(draft, { renameTo: value }, { replan: true })
          }}
        />
      ) : null}
      <Text size="xs" muted>
        {t(
          'Orca 托管的 MCP 块始终受保护，不会被覆盖。',
          'Orca-managed MCP blocks stay protected and are never overwritten.'
        )}
      </Text>
    </Stack>
  )
}

/** 预检查结果：逐 Agent 的冲突/动作与落库后名称。 */
function planPreview(t: Translate, draft: InstallerDraft): OrcaNode {
  if (draft.planning) {
    return (
      <Row gap="sm" align="center">
        <Spinner label={t('预检查中', 'Pre-checking')} />
        <Text size="xs" muted>{t('正在检查目标配置…', 'Checking target configs…')}</Text>
      </Row>
    )
  }
  if (draft.planError) {
    return (
      <Callout tone="warning" title={t('需要补充信息', 'More information needed')}>
        <Text size="xs">{issueText(t, draft.planError)}</Text>
      </Callout>
    )
  }
  const plan = draft.plan
  if (!plan) {
    return (
      <Text size="xs" muted>
        {t('填写完成后会自动做一次冲突预检查。', 'A conflict pre-check runs once the form is complete.')}
      </Text>
    )
  }
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center" wrap>
        <Text size="sm" weight="medium">{t('预检查结果', 'Pre-check result')}</Text>
        <Badge tone={plan.hasBlocked ? 'danger' : plan.hasConflicts ? 'warning' : 'success'}>
          {plan.hasBlocked
            ? t('存在阻止项', 'Blocked')
            : plan.hasConflicts
              ? t('存在冲突', 'Conflicts')
              : t('可安全写入', 'Ready')}
        </Badge>
        <Button size="xs" variant="ghost" icon="refresh" disabled={draft.planning} onPress={() => replanNow(draft)}>
          {t('重新检查', 'Re-check')}
        </Button>
      </Row>
      {plan.items.map((item) => (
        <Box key={item.agentId} border padding="sm" radius="sm">
          <Stack gap="none">
            <Row gap="xs" align="center" wrap>
              <Text size="sm" weight="medium">{agentName(item.agentId)}</Text>
              <Badge tone={conflictTone(item.conflict)}>{conflictLabel(t, item.conflict)}</Badge>
              <Badge tone={item.action === 'blocked' ? 'danger' : 'neutral'}>{actionLabel(t, item.action)}</Badge>
            </Row>
            <Text size="xs" muted truncate>{item.reason ?? item.configPath}</Text>
            {item.resolvedName !== item.requestedName ? (
              <Text size="xs">{t(`将写入为 ${item.resolvedName}`, `Will be written as ${item.resolvedName}`)}</Text>
            ) : null}
          </Stack>
        </Box>
      ))}
    </Stack>
  )
}

/** 安装执行结果 + 需要重启会话的 Agent 提示。 */
function resultSection(t: Translate, draft: InstallerDraft): OrcaNode {
  const result = draft.result
  if (!result) return null
  return (
    <Stack gap="xs">
      <Text size="sm" weight="medium">{t('安装结果', 'Install results')}</Text>
      {result.results.map((item) => (
        <Row key={item.agentId} gap="xs" align="center" wrap>
          <Text size="sm">{agentName(item.agentId)}</Text>
          <Badge tone={item.status === 'installed' ? 'success' : item.status === 'failed' ? 'danger' : 'neutral'}>
            {statusLabel(t, item.status)}
          </Badge>
          <Text size="xs" muted truncate>{item.serverName}</Text>
          {item.error ? <Text size="xs" tone="danger" truncate>{item.error}</Text> : null}
        </Row>
      ))}
      {result.requiresRestartAgents.length > 0 ? (
        <Callout tone="warning" title={t('需要重启会话', 'Restart sessions required')}>
          <Text size="xs">
            {t(
              `${result.requiresRestartAgents.map(agentName).join('、')} 需要新开会话才能读取新的 MCP 配置。`,
              `Start a new session for ${result.requiresRestartAgents.map(agentName).join(', ')} to pick up the new MCP config.`
            )}
          </Text>
        </Callout>
      ) : null}
      <Row gap="sm">
        <Button size="sm" icon="check" onPress={closeInstaller}>
          {t('完成', 'Done')}
        </Button>
      </Row>
    </Stack>
  )
}

export function InstallerDrawer(): OrcaNode {
  const draft = read(installerAtom)
  if (!draft) {
    // 关闭态：入口由 Discover 页的“手动添加”按钮负责
    return null
  }
  const t = translator()
  const installed = read(installedAtom)
  const option = selectedTransport(draft)
  const activeAgentId =
    installed?.activeHint?.runningAgents
      .map((agent) => agent.mappedAgentId)
      .find((id): id is AgentId => id !== null && id !== undefined) ?? null

  return (
    <Box border background="muted" padding="md" radius="md">
      <Stack gap="md">
        {drawerHeader(t, draft)}

        {draft.loadingDetails ? (
          <Row gap="sm" align="center">
            <Spinner label={t('加载服务器详情', 'Loading server details')} />
            <Text size="xs" muted>{t('正在读取传输选项…', 'Reading transports…')}</Text>
          </Row>
        ) : null}
        {draft.detailsError ? (
          <Callout tone="danger" title={t('无法获取服务器详情', 'Could not load server details')}>
            <Stack gap="sm">
              <Text size="xs">{draft.detailsError}</Text>
              <Row>
                <Button size="xs" icon="refresh" onPress={() => void reloadDetails(draft)}>
                  {t('重试', 'Retry')}
                </Button>
              </Row>
            </Stack>
          </Callout>
        ) : null}

        <Input
          label={t('服务器名称', 'Server name')}
          value={draft.serverName}
          disabled={draft.installing}
          invalid={draft.planError?.code === 'name-required'}
          onChange={(value) => {
            updateDraft(draft, { serverName: value }, { replan: true })
          }}
          onSubmit={(value) => {
            updateDraft(draft, { serverName: value }, { replan: true })
          }}
        />

        {transportSection(t, draft)}
        {draft.mode === 'manual' ? manualSection(t, draft) : null}
        {draft.mode === 'catalog' && option
          ? renderSecretFields({
              fields: option.fields,
              drafts: draft.secrets,
              disabled: draft.installing,
              onChange: (next) => {
                updateDraft(draft, { secrets: next })
              }
            })
          : null}

        <Field
          label={t('目标 Agent', 'Target agents')}
          description={t(
            '安装直接写入所选 Agent 各自的配置文件，默认只勾选一个。',
            'Installs write into each selected agent’s own config file; one agent is preselected.'
          )}
        >
          {renderAgentTargets({
            selected: draft.targetAgents,
            activeAgentId,
            disabled: draft.installing,
            onChange: (next) => {
              updateDraft(draft, { targetAgents: next }, { replan: true })
            }
          })}
        </Field>

        {policySection(t, draft)}
        {planPreview(t, draft)}

        {draft.installError ? (
          <Callout tone="danger" title={t('安装失败', 'Install failed')}>
            <Text size="xs">{issueText(t, draft.installError)}</Text>
          </Callout>
        ) : null}

        {draft.result ? (
          resultSection(t, draft)
        ) : (
          <Row gap="sm" align="center" wrap>
            <Button
              tone="accent"
              icon="download"
              disabled={draft.installing || draft.planning || draft.loadingDetails || Boolean(draft.plan?.hasBlocked)}
              onPress={() => void submitInstall(draft)}
            >
              {draft.installing ? t('安装中…', 'Installing…') : t('确认安装', 'Install')}
            </Button>
            <Button variant="ghost" onPress={closeInstaller}>
              {t('取消', 'Cancel')}
            </Button>
            {draft.plan?.hasBlocked ? (
              <Text size="xs" tone="danger">
                {t('存在被阻止的目标，已禁用安装。', 'A blocked target exists; install is disabled.')}
              </Text>
            ) : null}
          </Row>
        )}

      </Stack>
    </Box>
  )
}
