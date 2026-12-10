// 已安装页：8 个 Agent 分组、归属徽章、卸载（含漂移强制）与更新差异确认。
import {
  Badge,
  Box,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  Row,
  Separator,
  Spinner,
  Stack,
  Switch,
  Table,
  Text,
  read,
  set
} from 'orca'
import type { OrcaNode } from 'orca'
import type {
  AgentId,
  AgentInstallScanResult,
  InstalledMcpEntry,
  UpdateCandidate
} from '../protocol.ts'
import {
  agentName,
  configText,
  formatLabel,
  ownershipLabel,
  ownershipTone,
  sourceLabel,
  translator,
  type Translate
} from './i18n.ts'
import { issueText, renderSecretFields } from './forms.tsx'
import {
  applyUpdate,
  closeUpdateDiff,
  entryKey,
  installedAtom,
  installedErrorAtom,
  installedLoadingAtom,
  loadInstalled,
  openUpdateDiff,
  patchUpdateSecrets,
  runCheckUpdates,
  showEmptyAtom,
  uninstallBusyAtom,
  uninstallConfirmAtom,
  uninstallDriftAtom,
  uninstallEntry,
  uninstallResultAtom,
  updateBusyAtom,
  updateDraftAtom,
  updateResultAtom,
  updatesAtom,
  updatesErrorAtom,
  updatesLoadingAtom,
  type UninstallResult,
  type UpdateDraft,
  type UpdateResult
} from './state.ts'

function clip(text: string, max = 64): string {
  const single = text.replace(/\s+/g, ' ').trim()
  return single.length > max ? `${single.slice(0, max)}…` : single
}

function updateResultText(t: Translate, result: UpdateResult): string {
  if (result.status === 'issue' && result.issue) return issueText(t, result.issue)
  if (result.status === 'updated') {
    return t(
      `已更新到 ${result.toVersion ?? '最新版本'}`,
      `Updated to ${result.toVersion ?? 'latest'}`
    )
  }
  return result.message ?? t('更新失败', 'Update failed')
}

function uninstallResultText(t: Translate, result: UninstallResult): string {
  if (result.status === 'removed') return t('已卸载（已生成备份）', 'Uninstalled (backup created)')
  if (result.status === 'skipped') {
    return result.reason ?? t('未做变更', 'No change was made')
  }
  return result.message ?? t('卸载失败', 'Uninstall failed')
}

/** 更新差异视图：版本对比 + 每个 UpdateDiffField + 可能的敏感字段 + 确认按钮。 */
function updateDiffView(
  t: Translate,
  draft: UpdateDraft,
  result: UpdateResult | null,
  busy: boolean
): OrcaNode {
  const candidate = draft.candidate
  const latest = candidate.latestOption
  return (
    <Box border background="muted" padding="sm" radius="sm">
      <Stack gap="xs">
        <Text size="xs" muted>
          {t(
            `当前版本 ${candidate.currentVersion ?? '-'} → 最新版本 ${candidate.latestVersion ?? '-'}`,
            `Current ${candidate.currentVersion ?? '-'} → latest ${candidate.latestVersion ?? '-'}`
          )}
        </Text>
        <Table
          label={t('更新差异', 'Update diff')}
          columns={[
            { key: 'field', label: t('字段', 'Field'), width: 'sm' },
            { key: 'before', label: t('变更前', 'Before') },
            { key: 'after', label: t('变更后', 'After') }
          ]}
          rows={candidate.diff.map((field, index) => ({
            key: `${field.field}-${index}`,
            cells: {
              field: field.field,
              before: clip(field.before),
              after: clip(field.after)
            }
          }))}
          maxHeight="md"
        />
        {candidate.warnings?.map((warning) => (
          <Text key={warning} size="xs" tone="warning">
            {warning}
          </Text>
        ))}
        {latest && latest.fields.length > 0
          ? renderSecretFields({
              fields: latest.fields,
              drafts: draft.secrets,
              disabled: busy,
              onChange: (next) => {
                patchUpdateSecrets(draft, next)
              }
            })
          : null}
        {result && result.key === draft.key ? (
          <Text size="xs" tone={result.status === 'updated' ? 'success' : 'danger'}>
            {updateResultText(t, result)}
          </Text>
        ) : null}
        <Row gap="sm" align="center" wrap>
          <Button
            size="sm"
            tone="accent"
            icon="check"
            disabled={busy}
            onPress={() => void applyUpdate(draft)}
          >
            {busy ? t('更新中…', 'Updating…') : t('确认更新', 'Apply update')}
          </Button>
          <Button size="sm" variant="ghost" onPress={closeUpdateDiff}>
            {t('取消', 'Cancel')}
          </Button>
        </Row>
      </Stack>
    </Box>
  )
}

/** 单个已安装条目：归属、运行摘要、卸载与更新入口。 */
function installedEntry(params: {
  t: Translate
  entry: InstalledMcpEntry
  updateCandidate: UpdateCandidate | null
  confirmOpen: boolean
  driftOpen: boolean
  busy: boolean
  uninstallResult: UninstallResult | null
  updateDraft: UpdateDraft | null
  updateResult: UpdateResult | null
  updateBusy: boolean
}): OrcaNode {
  const { t, entry, updateCandidate } = params
  const key = entryKey(entry.agentId, entry.name)
  const managed = entry.ownership === 'mcp-market'
  const modified = entry.ownership === 'mcp-market-modified'
  const uninstallable = managed || modified
  const result = params.uninstallResult?.key === key ? params.uninstallResult : null
  const diffOpen = params.updateDraft?.key === key

  return (
    <Box key={key} border background="card" padding="sm" radius="sm">
      <Stack gap="xs">
        <Row gap="xs" align="center" wrap>
          <Text weight="semibold" size="sm">
            {entry.name}
          </Text>
          <Badge tone={ownershipTone(entry.ownership)}>{ownershipLabel(t, entry.ownership)}</Badge>
          <Badge tone="neutral">{entry.config.transport}</Badge>
          {entry.disabled ? <Badge tone="neutral">{t('已禁用', 'Disabled')}</Badge> : null}
          {entry.hasSecrets ? <Badge tone="warning">{t('含密钥', 'Secrets')}</Badge> : null}
          {updateCandidate?.hasChanges ? (
            <Badge tone="accent">{t('有可用更新', 'Update available')}</Badge>
          ) : null}
        </Row>
        <Text size="xs" muted truncate>
          {configText(entry.config)}
        </Text>
        <Row gap="xs" align="center" wrap>
          {entry.version ? <Text size="xs" muted>{`v${entry.version}`}</Text> : null}
          {entry.source ? <Badge tone="neutral">{sourceLabel(t, entry.source)}</Badge> : null}
          {entry.hasSecrets ? (
            <Text size="xs" muted>{t('敏感值已脱敏', 'Secret values redacted')}</Text>
          ) : null}
        </Row>
        <Row gap="xs" align="center" wrap>
          <Button
            size="xs"
            variant="outline"
            icon="delete"
            disabled={!uninstallable || params.busy}
            tooltip={
              uninstallable
                ? undefined
                : t('仅可卸载由 MCP Market 管理的条目', 'Only MCP Market-managed entries can be uninstalled')
            }
            onPress={() => {
              if (managed) {
                set(uninstallDriftAtom, null)
                set(uninstallConfirmAtom, params.confirmOpen ? null : key)
              } else if (modified) {
                set(uninstallConfirmAtom, null)
                set(uninstallDriftAtom, params.driftOpen ? null : key)
              }
            }}
          >
            {t('卸载', 'Uninstall')}
          </Button>
          {updateCandidate?.hasChanges ? (
            <Button
              size="xs"
              variant="outline"
              icon="upload"
              onPress={() => {
                openUpdateDiff(updateCandidate)
              }}
            >
              {t('查看更新', 'Review update')}
            </Button>
          ) : null}
        </Row>

        {!uninstallable ? (
          <Text size="xs" muted>
            {entry.ownership === 'orca'
              ? t(
                  'Orca 全局托管的条目由 Orca 自己的 MCP 列表维护，此处只读。',
                  'Orca-managed entries are owned by Orca’s own MCP list and stay read-only here.'
                )
              : t(
                  '手动写入的条目不会被本插件删除。',
                  'Manually written entries are never removed by this plugin.'
                )}
          </Text>
        ) : null}

        {params.confirmOpen ? (
          <Box border padding="sm" radius="sm">
            <Stack gap="xs">
              <Text size="xs">
                {t('确认卸载？会先备份该 Agent 的配置文件。', 'Uninstall? The agent config file is backed up first.')}
              </Text>
              <Row gap="sm" align="center" wrap>
                <Button
                  size="xs"
                  tone="danger"
                  icon="delete"
                  disabled={params.busy}
                  onPress={() => void uninstallEntry(entry.agentId, entry.name)}
                >
                  {t('确认卸载', 'Confirm uninstall')}
                </Button>
                <Button size="xs" variant="ghost" onPress={() => set(uninstallConfirmAtom, null)}>
                  {t('取消', 'Cancel')}
                </Button>
              </Row>
            </Stack>
          </Box>
        ) : null}

        {params.driftOpen ? (
          <Callout tone="warning" title={t('该条目已被本地手动修改', 'This entry changed locally')}>
            <Stack gap="xs">
              <Text size="xs">
                {t(
                  '该条目已被本地手动修改，默认跳过卸载。确认要强制卸载吗？',
                  'This entry drifted from the managed config, so uninstall is skipped by default. Force it?'
                )}
              </Text>
              <Row gap="sm" align="center" wrap>
                <Button
                  size="xs"
                  tone="danger"
                  icon="delete"
                  disabled={params.busy}
                  onPress={() => void uninstallEntry(entry.agentId, entry.name, true)}
                >
                  {t('强制卸载', 'Force uninstall')}
                </Button>
                <Button size="xs" variant="ghost" onPress={() => set(uninstallDriftAtom, null)}>
                  {t('取消', 'Cancel')}
                </Button>
              </Row>
            </Stack>
          </Callout>
        ) : null}

        {result ? (
          <Text size="xs" tone={result.status === 'failed' ? 'danger' : 'success'}>
            {uninstallResultText(t, result)}
          </Text>
        ) : null}

        {diffOpen && params.updateDraft
          ? updateDiffView(t, params.updateDraft, params.updateResult, params.updateBusy)
          : null}
      </Stack>
    </Box>
  )
}

/** 更新检查摘要（详情差异在对应条目内展开，避免同一份 diff 重复渲染）。 */
function updateSummary(
  t: Translate,
  changedCount: number,
  warnings: readonly string[],
  loading: boolean,
  result: UpdateResult | null,
  openDraftKey: string | null
): OrcaNode {
  return (
    <Box border background="card" padding="sm" radius="md">
      <Stack gap="xs">
        <Row gap="xs" align="center" wrap justify="between">
          <Row gap="xs" align="center" wrap>
            <Text weight="semibold">{t('更新检查', 'Update check')}</Text>
            <Badge tone={changedCount > 0 ? 'warning' : 'success'}>
              {changedCount > 0
                ? t(`${changedCount} 项可用`, `${changedCount} available`)
                : t('全部最新', 'Up to date')}
            </Badge>
          </Row>
          <Button
            size="xs"
            variant="ghost"
            icon="refresh"
            disabled={loading}
            onPress={() => void runCheckUpdates()}
          >
            {t('重新检查', 'Re-check')}
          </Button>
        </Row>
        {warnings.map((warning) => (
          <Text key={warning} size="xs" tone="warning">
            {warning}
          </Text>
        ))}
        {result && result.status !== 'issue' && result.key !== openDraftKey ? (
          <Text size="xs" tone={result.status === 'updated' ? 'success' : 'danger'}>
            {updateResultText(t, result)}
          </Text>
        ) : null}
        {changedCount === 0 ? (
          <Text size="xs" muted>
            {t('所有托管条目均为最新版本。', 'All managed entries are up to date.')}
          </Text>
        ) : (
          <Text size="xs" muted>
            {t(
              '在下方对应 Agent 分组中查看差异并确认更新。',
              'Review the diff inside the matching agent group below.'
            )}
          </Text>
        )}
      </Stack>
    </Box>
  )
}

/** 一个 Agent 分组：格式徽章、活跃提示、配置路径、解析错误隔离。 */
function agentGroup(params: {
  t: Translate
  agent: AgentInstallScanResult
  active: boolean
  candidates: readonly UpdateCandidate[]
  confirmKey: string | null
  driftKey: string | null
  busyKey: string | null
  uninstallResult: UninstallResult | null
  updateDraft: UpdateDraft | null
  updateResult: UpdateResult | null
  updateBusy: boolean
}): OrcaNode {
  const { t, agent } = params
  return (
    <Collapsible
      key={agent.agentId}
      title={agentName(agent.agentId)}
      description={`${formatLabel(agent.format)} · ${agent.entries.length} ${t('个服务器', 'servers')}`}
      defaultOpen={agent.entries.length > 0}
    >
      <Stack gap="sm">
        <Text size="xs" muted truncate>
          {agent.configPath}
        </Text>
        <Row gap="xs" align="center" wrap>
          <Badge tone="neutral">{formatLabel(agent.format)}</Badge>
          {params.active ? <Badge tone="success">{t('当前活跃', 'Active')}</Badge> : null}
          {agent.exists ? null : <Badge tone="neutral">{t('无配置文件', 'No config file')}</Badge>}
          {agent.parseError ? <Badge tone="danger">{t('解析失败', 'Parse error')}</Badge> : null}
        </Row>
        {agent.parseError ? (
          <Callout tone="warning" title={t('配置文件解析失败', 'Config parse failed')}>
            <Text size="xs">
              {t(
                `仅跳过该 Agent，其它 Agent 不受影响：${agent.parseError}`,
                `Skipping only this agent; the others are unaffected: ${agent.parseError}`
              )}
            </Text>
          </Callout>
        ) : null}
        {agent.entries.length === 0 ? (
          <Text size="xs" muted>
            {t('该 Agent 尚未配置任何 MCP 服务器。', 'No MCP servers configured for this agent yet.')}
          </Text>
        ) : null}
        {agent.entries.map((entry) => {
          const key = entryKey(entry.agentId, entry.name)
          return installedEntry({
            t,
            entry,
            updateCandidate:
              params.candidates.find(
                (candidate) =>
                  candidate.agentId === entry.agentId && candidate.serverName === entry.name
              ) ?? null,
            confirmOpen: params.confirmKey === key,
            driftOpen: params.driftKey === key,
            busy: params.busyKey === key,
            uninstallResult: params.uninstallResult,
            updateDraft: params.updateDraft,
            updateResult: params.updateResult,
            updateBusy: params.updateBusy
          })
        })}
      </Stack>
    </Collapsible>
  )
}

export function InstalledTab(): OrcaNode {
  const t = translator()
  const data = read(installedAtom)
  const loading = read(installedLoadingAtom)
  const error = read(installedErrorAtom)
  const showEmpty = read(showEmptyAtom)
  const updates = read(updatesAtom)
  const updatesError = read(updatesErrorAtom)
  const updatesLoading = read(updatesLoadingAtom)
  const updateDraft = read(updateDraftAtom)
  const updateResult = read(updateResultAtom)
  const updateBusy = read(updateBusyAtom)
  const confirmKey = read(uninstallConfirmAtom)
  const driftKey = read(uninstallDriftAtom)
  const busyKey = read(uninstallBusyAtom)
  const uninstallResult = read(uninstallResultAtom)

  if (!data && loading) {
    return (
      <Row gap="sm" align="center">
        <Spinner label={t('正在扫描本地配置', 'Scanning local configs')} />
        <Text size="xs" muted>
          {t('正在读取 8 个 Agent 的 MCP 配置…', 'Reading MCP configs for all 8 agents…')}
        </Text>
      </Row>
    )
  }
  if (!data) {
    return (
      <Callout tone="danger" title={t('无法读取本地 MCP 配置', 'Could not read local MCP configs')}>
        <Stack gap="sm">
          <Text size="xs">{error ?? t('未知错误', 'Unknown error')}</Text>
          <Row>
            <Button size="xs" icon="refresh" onPress={() => void loadInstalled()}>
              {t('重试', 'Retry')}
            </Button>
          </Row>
        </Stack>
      </Callout>
    )
  }

  const activeAgents = new Set<AgentId>(
    (data.activeHint?.runningAgents ?? [])
      .map((agent) => agent.mappedAgentId)
      .filter((id): id is AgentId => id !== null && id !== undefined)
  )
  const visible = data.agents.filter((agent) => showEmpty || agent.entries.length > 0)
  const hiddenCount = data.agents.length - visible.length
  const candidates = updates?.candidates ?? []
  const changed = candidates.filter((candidate) => candidate.hasChanges)

  return (
    <Stack gap="md">
      {error ? (
        <Callout tone="warning" title={t('刷新失败', 'Refresh failed')}>
          <Row gap="sm" align="center" wrap>
            <Text size="xs">{error}</Text>
            <Button size="xs" icon="refresh" onPress={() => void loadInstalled()}>
              {t('重试', 'Retry')}
            </Button>
          </Row>
        </Callout>
      ) : null}

      {updatesLoading && !updates ? (
        <Row gap="sm" align="center">
          <Spinner label={t('检查更新中', 'Checking updates')} />
          <Text size="xs" muted>{t('正在比对注册表版本…', 'Comparing registry versions…')}</Text>
        </Row>
      ) : null}
      {updatesError ? (
        <Callout tone="danger" title={t('更新检查失败', 'Update check failed')}>
          <Text size="xs">{updatesError}</Text>
        </Callout>
      ) : null}
      {updates
        ? updateSummary(
            t,
            changed.length,
            updates.warnings,
            updatesLoading,
            updateResult,
            updateDraft?.key ?? null
          )
        : null}

      <Row gap="sm" align="center" wrap justify="between">
        <Text size="xs" muted>
          {t(
            `显示 ${visible.length} / ${data.agents.length} 个 Agent，共 ${data.totalInstalled} 个服务器（托管 ${data.managedCount}）`,
            `Showing ${visible.length} / ${data.agents.length} agents · ${data.totalInstalled} servers (${data.managedCount} managed)`
          )}
        </Text>
        <Switch
          label={t('显示无服务器的 Agent', 'Show empty agents')}
          checked={showEmpty}
          onChange={(checked) => {
            set(showEmptyAtom, checked)
          }}
        />
      </Row>
      {hiddenCount > 0 ? (
        <Text size="xs" muted>
          {t(`已隐藏 ${hiddenCount} 个未配置服务器的 Agent`, `${hiddenCount} agents without servers are hidden`)}
        </Text>
      ) : null}

      {data.totalInstalled === 0 ? (
        <EmptyState
          title={t('尚未安装任何 MCP 服务器', 'No MCP servers installed yet')}
          description={t(
            '到“发现”页检索并安装，或手动导入一个自定义服务器。',
            'Search in Discover, or import a custom server manually.'
          )}
          icon="package"
        />
      ) : null}

      <Stack gap="sm">
        {visible.map((agent) => (
          <Box key={`group-${agent.agentId}`} border padding="xs" radius="md">
            {agentGroup({
              t,
              agent,
              active: activeAgents.has(agent.agentId),
              candidates,
              confirmKey,
              driftKey,
              busyKey,
              uninstallResult,
              updateDraft,
              updateResult,
              updateBusy
            })}
          </Box>
        ))}
      </Stack>

      <Separator />
      <Text size="xs" muted>
        {data.activeHint?.workspaceName
          ? t(
              `当前工作区：${data.activeHint.workspaceName}${activeAgents.size > 0 ? ` · 活跃 Agent：${[...activeAgents].map(agentName).join('、')}` : ''}`,
              `Current workspace: ${data.activeHint.workspaceName}${activeAgents.size > 0 ? ` · Active agents: ${[...activeAgents].map(agentName).join(', ')}` : ''}`
            )
          : t(
              '未检测到活跃工作区，安装时请显式选择目标 Agent。',
              'No active workspace detected; choose target agents explicitly when installing.'
            )}
      </Text>
    </Stack>
  )
}
