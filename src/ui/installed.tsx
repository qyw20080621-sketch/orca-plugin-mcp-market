// 已安装页：8 个 Agent 分组、归属徽章、卸载（含手动快照确认 / 漂移强制）、
// 就地「转换 / 同步」抽屉、多选全局 mcpServers JSON 生成与更新差异确认。
import {
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  CodeView,
  Collapsible,
  EmptyState,
  IconButton,
  Input,
  Row,
  Select,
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
  ListInstalledOutput,
  UpdateCandidate
} from '../protocol.ts'
import {
  agentName,
  configText,
  deploymentSummaryText,
  formatLabel,
  ownershipLabel,
  ownershipTone,
  sourceLabel,
  syncStatusLabel,
  translator,
  type Translate
} from './i18n.ts'
import { issueText, renderSecretFields, renderSyncTargets } from './forms.tsx'
import {
  applyUpdate,
  applySyncPreset,
  clearExportSelection,
  closeUpdateDiff,
  closeSyncDrawer,
  deploymentOf,
  differingAgentsOf,
  dismissSyncNotice,
  entryKey,
  exportBusyAtom,
  exportErrorAtom,
  exportIncludeSecretsAtom,
  exportPanelOpenAtom,
  exportResultAtom,
  exportSaveNoticeAtom,
  exportSelectionAtom,
  exportSingleEntry,
  generateGlobalJson,
  installedEntryKeys,
  installedAtom,
  installedErrorAtom,
  installedLoadingAtom,
  loadInstalled,
  openUpdateDiff,
  openSyncDrawer,
  patchUpdateSecrets,
  runCheckUpdates,
  runSync,
  saveGlobalJson,
  selectAllForExport,
  setExportIncludeSecrets,
  setSyncForceRemoveSource,
  setSyncPolicy,
  setSyncRemoveSource,
  setSyncRenameTo,
  showEmptyAtom,
  syncDraftAtom,
  syncMoveBlocked,
  syncNoticeAtom,
  toggleExportSelection,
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
  type DeploymentInfo,
  type SyncDraft,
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

/** 同名条目跨 Agent 的紧凑分布摘要（>= 2 个 Agent 时显示）。 */
function deploymentLine(t: Translate, deployment: DeploymentInfo): OrcaNode {
  if (deployment.agents.length < 2) return null
  return (
    <Text size="xs" muted>
      {deploymentSummaryText(t, deployment.agents, deployment.differs)}
    </Text>
  )
}

/** 就地「转换 / 同步」抽屉：预置、跨 Agent 状态、冲突策略、可选迁移与逐目标结果。 */
function syncDrawer(params: {
  t: Translate
  entry: InstalledMcpEntry
  data: ListInstalledOutput | null
  draft: SyncDraft
}): OrcaNode {
  const { t, entry, data, draft } = params
  const differing = differingAgentsOf(data, entry)
  const orcaManaged = entry.ownership === 'orca'
  const driftGate = draft.removeSource && entry.ownership === 'mcp-market-modified'
  const blocked = syncMoveBlocked(draft)
  const canSubmit = !draft.busy && draft.targetAgents.length > 0 && !blocked
  const result = draft.result

  return (
    <Box border background="muted" padding="sm" radius="sm">
      <Stack gap="xs">
        <Row gap="xs" align="center" justify="between" wrap>
          <Text weight="semibold" size="sm">
            {t('转换 / 同步', 'Convert / Sync')}
          </Text>
          <IconButton
            icon="close"
            label={t('关闭同步面板', 'Close sync drawer')}
            onPress={closeSyncDrawer}
          />
        </Row>
        <Text size="xs" muted>
          {t(
            `来源：${agentName(entry.agentId)} · ${entry.name}。选择要写入的 Agent；已存在的同名条目按冲突策略处理。`,
            `Source: ${agentName(entry.agentId)} · ${entry.name}. Choose the agents to write into; existing copies follow the conflict policy.`
          )}
        </Text>

        <Row gap="xs" align="center" wrap>
          <Button
            size="xs"
            variant="outline"
            icon="layers"
            disabled={draft.busy}
            onPress={() => {
              applySyncPreset(draft, 'all', differing)
            }}
          >
            {t('分发到全部 8 个 Agent', 'All 8 Agents')}
          </Button>
          {differing.length > 0 ? (
            <Button
              size="xs"
              variant="outline"
              icon="refresh"
              disabled={draft.busy}
              onPress={() => {
                applySyncPreset(draft, 'align', differing)
              }}
            >
              {t('对齐差异副本', 'Align differing copies')}
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost"
            disabled={draft.busy}
            onPress={() => {
              applySyncPreset(draft, 'clear', differing)
            }}
          >
            {t('清空选择', 'Clear')}
          </Button>
        </Row>

        {renderSyncTargets({ entry, data, draft, disabled: draft.busy })}

        <Select
          label={t('同步冲突策略', 'Sync conflict policy')}
          value={draft.conflictPolicy}
          options={[
            { value: 'skip', label: t('跳过已存在的条目', 'Skip existing copies') },
            { value: 'rename', label: t('另起名写入', 'Write under a new name') },
            { value: 'overwrite', label: t('备份后覆盖', 'Overwrite after backup') }
          ]}
          disabled={draft.busy}
          onChange={(value) => {
            setSyncPolicy(draft, value as SyncDraft['conflictPolicy'])
          }}
        />
        {draft.conflictPolicy === 'rename' ? (
          <Input
            label={t('新名称（可选）', 'New name (optional)')}
            placeholder={`${entry.name}-2`}
            value={draft.renameTo}
            disabled={draft.busy}
            onChange={(value) => {
              setSyncRenameTo(draft, value)
            }}
          />
        ) : null}

        <Checkbox
          label={t(
            '转换后移除原条目（迁移，自动备份原配置文件）',
            'Remove original after transfer (Move, auto-backed up)'
          )}
          checked={draft.removeSource}
          disabled={orcaManaged || draft.busy}
          onChange={(checked) => {
            setSyncRemoveSource(draft, checked)
          }}
        />
        {orcaManaged ? (
          <Text size="xs" muted>
            {t(
              'Orca 全局托管的条目只能复制到其它 Agent，不能迁移移除。',
              'Orca-managed entries can only be copied to another agent, never moved.'
            )}
          </Text>
        ) : null}

        {driftGate ? (
          <Callout
            tone="warning"
            title={t('来源条目已被本地修改', 'The source entry changed locally')}
          >
            <Stack gap="xs">
              <Text size="xs">
                {t(
                  '迁移会移除来源条目，但该条目已偏离托管配置（哈希漂移）。请先显式确认强制迁移。',
                  'A move removes the source entry, but it drifted from the managed config. Confirm the forced move first.'
                )}
              </Text>
              <Checkbox
                label={t(
                  '强制迁移已修改的原条目',
                  'Force move modified original'
                )}
                checked={draft.forceRemoveSource}
                disabled={draft.busy}
                onChange={(checked) => {
                  setSyncForceRemoveSource(draft, checked)
                }}
              />
            </Stack>
          </Callout>
        ) : null}

        <Row gap="xs" align="center" wrap justify="between">
          <Row gap="xs" align="center" wrap>
            <Button
              size="xs"
              tone="accent"
              icon="check"
              disabled={!canSubmit}
              onPress={() => void runSync(draft)}
            >
              {draft.busy ? t('同步中…', 'Syncing…') : t('执行转换', 'Run sync')}
            </Button>
            <Text size="xs" muted>
              {t(`已选 ${draft.targetAgents.length} 个目标`, `${draft.targetAgents.length} targets selected`)}
            </Text>
          </Row>
        </Row>

        {draft.error ? (
          <Text size="xs" tone="danger">
            {draft.error}
          </Text>
        ) : null}

        {result ? (
          <Stack gap="xs">
            <Table
              label={t('同步结果', 'Sync results')}
              columns={[
                { key: 'agent', label: t('目标 Agent', 'Target agent'), width: 'sm' },
                { key: 'status', label: t('结果', 'Result') },
                { key: 'backup', label: t('备份', 'Backup'), width: 'sm' }
              ]}
              rows={result.results.map((item, index) => ({
                key: `${item.agentId}-${index}`,
                cells: {
                  agent: agentName(item.agentId),
                  status: `${syncStatusLabel(t, item.status)}${item.error ? ` · ${clip(item.error, 48)}` : ''}`,
                  backup: item.backupId ?? '-'
                }
              }))}
              maxHeight="md"
            />
            {result.sourceRemoved ? (
              <Text size="xs" tone="success">
                {t(
                  `已移除来源条目${result.sourceBackupId ? `（备份 ${result.sourceBackupId}）` : ''}`,
                  `Source entry removed${result.sourceBackupId ? ` (backup ${result.sourceBackupId})` : ''}`
                )}
              </Text>
            ) : null}
            {result.sourceRemovalMessage ? (
              <Text size="xs" tone="warning">
                {result.sourceRemovalMessage}
              </Text>
            ) : null}
          </Stack>
        ) : null}
      </Stack>
    </Box>
  )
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

/** 单个已安装条目：归属、跨 Agent 分布、卸载（含手动快照确认）、转换 / 同步与更新入口。 */
function installedEntry(params: {
  t: Translate
  entry: InstalledMcpEntry
  data: ListInstalledOutput | null
  updateCandidate: UpdateCandidate | null
  confirmOpen: boolean
  driftOpen: boolean
  busy: boolean
  uninstallResult: UninstallResult | null
  updateDraft: UpdateDraft | null
  updateResult: UpdateResult | null
  updateBusy: boolean
  sync: SyncDraft | null
  exportSelected: boolean
}): OrcaNode {
  const { t, entry, updateCandidate } = params
  const key = entryKey(entry.agentId, entry.name)
  const managed = entry.ownership === 'mcp-market'
  const modified = entry.ownership === 'mcp-market-modified'
  const manual = entry.ownership === 'manual'
  // manual 条目现在允许卸载，但必须先在抽屉内确认（会生成完整快照备份）；orca 始终只读
  const uninstallable = managed || modified || manual
  const result = params.uninstallResult?.key === key ? params.uninstallResult : null
  const diffOpen = params.updateDraft?.key === key
  const syncOpen = params.sync?.key === key
  const deployment = deploymentOf(params.data, entry)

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
        {deploymentLine(t, deployment)}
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
          <Checkbox
            key={key}
            label={t(`选择 ${entry.name}`, `Select ${entry.name}`)}
            checked={params.exportSelected}
            onChange={(checked) => {
              toggleExportSelection(key, checked)
            }}
          />
          <Button
            size="xs"
            variant="outline"
            icon="delete"
            disabled={!uninstallable || params.busy}
            tooltip={
              uninstallable
                ? undefined
                : t(
                    'Orca 全局托管的条目由 Orca 维护，此处只读',
                    'Orca-managed entries are owned by Orca and stay read-only here'
                  )
            }
            onPress={() => {
              set(syncDraftAtom, null)
              set(uninstallResultAtom, null)
              if (uninstallable && !modified) {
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
          <Button
            size="xs"
            variant="outline"
            icon="refresh"
            onPress={() => {
              openSyncDrawer(entry)
            }}
          >
            {t('转换 / 同步', 'Convert / Sync')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            icon="code"
            onPress={() => {
              exportSingleEntry(entry)
            }}
          >
            {t('导出 JSON', 'Export JSON')}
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

        {entry.ownership === 'orca' ? (
          <Text size="xs" muted>
            {t(
              'Orca 全局托管的条目由 Orca 自己的 MCP 列表维护，此处只读；仍可复制到其它 Agent。',
              'Orca-managed entries are owned by Orca’s own MCP list and stay read-only here; you can still copy one to another agent.'
            )}
          </Text>
        ) : null}

        {params.confirmOpen ? (
          manual ? (
            <Callout
              tone="warning"
              title={t(
                '该条目是手动 / 外部安装的',
                'This entry was installed manually or externally'
              )}
            >
              <Stack gap="xs">
                <Text size="xs">
                  {t(
                    `该条目并非由 MCP Market 安装。确认卸载会先为 ${agentName(entry.agentId)} 的整个配置文件生成快照备份，然后仅删除该条目。`,
                    `This entry was not installed by MCP Market. Confirming first takes a full snapshot backup of ${agentName(entry.agentId)}’s config file, then removes only this entry.`
                  )}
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
            </Callout>
          ) : (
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
          )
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

        {syncOpen && params.sync
          ? syncDrawer({ t, entry, data: params.data, draft: params.sync })
          : null}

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
  data: ListInstalledOutput
  active: boolean
  candidates: readonly UpdateCandidate[]
  confirmKey: string | null
  driftKey: string | null
  busyKey: string | null
  uninstallResult: UninstallResult | null
  updateDraft: UpdateDraft | null
  updateResult: UpdateResult | null
  updateBusy: boolean
  sync: SyncDraft | null
  exportSelection: readonly string[]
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
            data: params.data,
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
            updateBusy: params.updateBusy,
            sync: params.sync,
            exportSelected: params.exportSelection.includes(key)
          })
        })}
      </Stack>
    </Collapsible>
  )
}

/** 顶部紧凑区：多选已安装条目，生成可直接粘贴到 Orca 全局 MCP 的 mcpServers JSON。 */
function GlobalJsonPanel(): OrcaNode {
  const t = translator()
  const data = read(installedAtom)
  const selection = read(exportSelectionAtom)
  const includeSecrets = read(exportIncludeSecretsAtom)
  const result = read(exportResultAtom)
  const loading = read(exportBusyAtom)
  const error = read(exportErrorAtom)
  const saveNotice = read(exportSaveNoticeAtom)
  const open = read(exportPanelOpenAtom)
  const validKeys = new Set(installedEntryKeys(data))
  const selected = selection.filter((key) => validKeys.has(key))

  return (
    <Collapsible
      title={t('生成全局 mcpServers JSON', 'Export Global JSON')}
      description={t(
        `已勾选 ${selected.length} / ${validKeys.size} 个条目`,
        `${selected.length} of ${validKeys.size} entries selected`
      )}
      open={open}
      onChange={(next) => {
        set(exportPanelOpenAtom, next)
      }}
    >
      <Stack gap="sm">
        <Row gap="xs" align="center" wrap justify="between">
          <Row gap="xs" align="center" wrap>
            <Badge tone={selected.length > 0 ? 'accent' : 'neutral'}>
              {t(`${selected.length} 个已选`, `${selected.length} selected`)}
            </Badge>
            <Button
              size="xs"
              variant="outline"
              icon="check"
              onPress={() => {
                selectAllForExport(data)
              }}
            >
              {t('全选当前列表', 'Select all')}
            </Button>
            <Button size="xs" variant="ghost" onPress={clearExportSelection}>
              {t('清空勾选', 'Clear')}
            </Button>
          </Row>
          <Button
            size="xs"
            tone="accent"
            icon="code"
            disabled={loading || selected.length === 0}
            onPress={() => void generateGlobalJson(data)}
          >
            {loading ? t('生成中…', 'Generating…') : t('生成全局 JSON', 'Generate Global JSON')}
          </Button>
        </Row>
        <Switch
          label={t(
            '包含原始字面密钥（默认转为 ${VAR} 占位符）',
            'Include literal secrets (default replaces with ${VAR})'
          )}
          checked={includeSecrets}
          onChange={(checked) => {
            setExportIncludeSecrets(checked)
          }}
        />
        <Text size="xs" muted>
          {t(
            '在下方条目卡片上勾选，再生成；默认把字面密钥替换为 ${VAR} 占位符。',
            'Tick the checkboxes on the entry cards below, then generate; literal secrets become ${VAR} placeholders by default.'
          )}
        </Text>
        {error ? (
          <Text size="xs" tone="danger">
            {error}
          </Text>
        ) : null}
        {result ? (
          <Stack gap="xs">
            <Text size="xs" muted>
              {t(
                `已生成 ${result.serverCount} 个服务器条目`,
                `Generated ${result.serverCount} server entries`
              )}
            </Text>
            <CodeView language="json" code={result.jsonText} maxHeight="md" />
            {result.redactedEnvVars.length > 0 ? (
              <Text size="xs" tone="warning">
                {t(
                  `已自动转为 \${VAR} 占位符: ${result.redactedEnvVars.join(', ')}`,
                  `Automatically converted to \${VAR} placeholders: ${result.redactedEnvVars.join(', ')}`
                )}
              </Text>
            ) : null}
            {result.conflicts.length > 0 ? (
              <Callout tone="warning" title={t('同名冲突已重命名', 'Name conflicts renamed')}>
                <Stack gap="xs">
                  {result.conflicts.map((conflict) => (
                    <Text key={conflict} size="xs">
                      {conflict}
                    </Text>
                  ))}
                </Stack>
              </Callout>
            ) : null}
            {result.warnings.length > 0 ? (
              <Callout tone="warning" title={t('导出警告', 'Export warnings')}>
                <Stack gap="xs">
                  {result.warnings.map((warning) => (
                    <Text key={warning} size="xs">
                      {warning}
                    </Text>
                  ))}
                </Stack>
              </Callout>
            ) : null}
            <Row gap="xs" align="center" wrap>
              <Button
                size="xs"
                variant="outline"
                icon="download"
                onPress={() => void saveGlobalJson(result.jsonText)}
              >
                {t('保存为 .json 文件', 'Save .json file')}
              </Button>
              <Text size="xs" muted>
                {t(
                  '粘贴到 Orca 设置 → 全局 MCP 即可导入。',
                  'Paste it into Orca Settings → Global MCP to import.'
                )}
              </Text>
              {saveNotice ? (
                <Text size="xs" muted>
                  {saveNotice === 'saved'
                    ? t('已保存', 'Saved')
                    : saveNotice === 'cancelled'
                      ? t('已取消', 'Cancelled')
                      : t('保存失败', 'Save failed')}
                </Text>
              ) : null}
            </Row>
          </Stack>
        ) : null}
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
  const sync = read(syncDraftAtom)
  const syncNotice = read(syncNoticeAtom)
  const exportSelection = read(exportSelectionAtom)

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

      <GlobalJsonPanel />

      {syncNotice ? (
        <Callout
          tone={syncNotice.removed ? 'success' : 'warning'}
          title={
            syncNotice.removed
              ? t('来源条目已迁移移除', 'Source entry moved')
              : t('来源条目未移除', 'Source entry kept')
          }
        >
          <Stack gap="xs">
            <Text size="xs">
              {syncNotice.removed
                ? t(
                    `已将 ${syncNotice.serverName} 从 ${agentName(syncNotice.fromAgentId)} 移除${syncNotice.backupId ? `（备份 ${syncNotice.backupId}）` : ''}。`,
                    `Removed ${syncNotice.serverName} from ${agentName(syncNotice.fromAgentId)}${syncNotice.backupId ? ` (backup ${syncNotice.backupId})` : ''}.`
                  )
                : (syncNotice.message ?? t('来源条目已保留', 'The source entry was kept'))}
            </Text>
            <Row>
              <Button size="xs" variant="ghost" onPress={dismissSyncNotice}>
                {t('关闭提示', 'Dismiss')}
              </Button>
            </Row>
          </Stack>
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
              data,
              active: activeAgents.has(agent.agentId),
              candidates,
              confirmKey,
              driftKey,
              busyKey,
              uninstallResult,
              updateDraft,
              updateResult,
              updateBusy,
              sync,
              exportSelection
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
