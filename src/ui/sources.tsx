// 数据源与备份页：设置（检索来源/默认排序/默认冲突策略/默认目标 Agent）与备份恢复。
import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Grid,
  RelativeTime,
  Row,
  Select,
  Skeleton,
  Spinner,
  Stack,
  Switch,
  Text,
  read,
  set
} from 'orca'
import type { OrcaNode } from 'orca'
import { AGENT_IDS, type AgentId, type BackupRecord, type ConflictPolicy, type SortMode } from '../protocol.ts'
import {
  agentName,
  backupReasonLabel,
  backupReasonTone,
  toggleInList,
  translator,
  type Translate
} from './i18n.ts'
import {
  backupsAtom,
  backupsErrorAtom,
  backupsLoadingAtom,
  loadBackups,
  patchSettings,
  restoreBusyAtom,
  restoreConfirmAtom,
  restoreResultAtom,
  restoreBackup,
  settingsAtom,
  settingsBusyAtom,
  settingsErrorAtom,
  type RestoreResult
} from './state.ts'

function settingsForm(t: Translate): OrcaNode {
  const settings = read(settingsAtom)
  const busy = read(settingsBusyAtom)
  const error = read(settingsErrorAtom)

  if (!settings) {
    return <Skeleton shape="block" label={t('加载设置', 'Loading settings')} />
  }

  return (
    <Stack gap="sm">
      <Switch
        label={t('启用 Official MCP Registry', 'Enable the Official MCP Registry')}
        checked={settings.enableOfficialRegistry}
        disabled={busy}
        onChange={(checked) => void patchSettings({ enableOfficialRegistry: checked })}
      />
      <Switch
        label={t('启用 Smithery', 'Enable Smithery')}
        checked={settings.enableSmithery}
        disabled={busy}
        onChange={(checked) => void patchSettings({ enableSmithery: checked })}
      />
      <Select
        label={t('默认排序', 'Default sort')}
        value={settings.defaultSort}
        options={[
          { value: 'relevance', label: t('相关度', 'Relevance') },
          { value: 'popular', label: t('热度', 'Popular') },
          { value: 'updated', label: t('最近更新', 'Recently updated') },
          { value: 'name', label: t('名称', 'Name') }
        ]}
        disabled={busy}
        onChange={(value) => void patchSettings({ defaultSort: value as SortMode })}
      />
      <Select
        label={t('默认冲突策略', 'Default conflict policy')}
        value={settings.defaultConflictPolicy}
        options={[
          { value: 'skip', label: t('跳过（推荐）', 'Skip (recommended)') },
          { value: 'rename', label: t('另起名', 'Rename') },
          { value: 'overwrite', label: t('备份后覆盖', 'Overwrite after backup') }
        ]}
        disabled={busy}
        onChange={(value) => void patchSettings({ defaultConflictPolicy: value as ConflictPolicy })}
      />
      <Field
        label={t('默认目标 Agent', 'Default target agents')}
        description={t(
          '安装抽屉会预选这些 Agent；若检测到活跃 Agent 则优先使用活跃 Agent。',
          'The install drawer preselects these agents, or the active agent when one is detected.'
        )}
      >
        <Grid columns={2} gap="xs">
          {AGENT_IDS.map((agentId) => (
            <Checkbox
              key={agentId}
              label={agentName(agentId)}
              checked={settings.defaultTargetAgents.includes(agentId)}
              disabled={busy}
              onChange={(checked) =>
                void patchSettings({
                  defaultTargetAgents: toggleInList(
                    settings.defaultTargetAgents,
                    agentId as AgentId,
                    checked
                  )
                })
              }
            />
          ))}
        </Grid>
      </Field>
      {error ? (
        <Text size="xs" tone="danger">
          {error}
        </Text>
      ) : null}
    </Stack>
  )
}

function backupRow(
  t: Translate,
  record: BackupRecord,
  confirmOpen: boolean,
  busy: boolean,
  result: RestoreResult | null
): OrcaNode {
  return (
    <Box key={record.id} border padding="sm" radius="sm">
      <Stack gap="xs">
        <Row gap="xs" align="center" wrap>
          <Text size="sm" weight="medium">
            {record.serverName}
          </Text>
          <Badge tone="neutral">{agentName(record.agentId)}</Badge>
          <Badge tone={backupReasonTone(record.reason)}>
            {backupReasonLabel(t, record.reason)}
          </Badge>
          <Text size="xs" muted>
            <RelativeTime at={record.createdAt} format="short" />
          </Text>
        </Row>
        <Text size="xs" muted truncate>
          {record.targetPath}
        </Text>
        {confirmOpen ? (
          <Stack gap="xs">
            <Text size="xs">
              {t(
                '恢复会用该备份覆盖当前配置（先自动生成一次安全备份），确定继续？',
                'Restoring overwrites the current config (a safety backup is taken first). Continue?'
              )}
            </Text>
            <Row gap="sm" align="center" wrap>
              <Button
                size="xs"
                tone="danger"
                icon="refresh"
                disabled={busy}
                onPress={() => void restoreBackup(record.id)}
              >
                {t('确认恢复', 'Confirm restore')}
              </Button>
              <Button size="xs" variant="ghost" onPress={() => set(restoreConfirmAtom, null)}>
                {t('取消', 'Cancel')}
              </Button>
            </Row>
          </Stack>
        ) : (
          <Row gap="sm">
            <Button
              size="xs"
              variant="outline"
              icon="refresh"
              disabled={busy}
              onPress={() => set(restoreConfirmAtom, record.id)}
            >
              {t('恢复', 'Restore')}
            </Button>
          </Row>
        )}
        {result && result.backupId === record.id ? (
          <Text size="xs" tone={result.status === 'restored' ? 'success' : 'danger'}>
            {result.status === 'restored'
              ? t('已恢复（已生成安全备份）', 'Restored (safety backup created)')
              : (result.message ?? t('恢复失败', 'Restore failed'))}
          </Text>
        ) : null}
      </Stack>
    </Box>
  )
}

export function SourcesTab(): OrcaNode {
  const t = translator()
  const backups = read(backupsAtom)
  const loading = read(backupsLoadingAtom)
  const error = read(backupsErrorAtom)
  const confirmId = read(restoreConfirmAtom)
  const busyId = read(restoreBusyAtom)
  const result = read(restoreResultAtom)

  return (
    <Stack gap="md">
      <Card
        title={t('数据源设置', 'Data sources')}
        description={t(
          '仅影响“发现”页的检索来源与默认安装行为',
          'Only affects Discover search sources and default install behaviour'
        )}
      >
        {settingsForm(t)}
      </Card>

      <Card
        title={t('备份与恢复', 'Backups')}
        description={t(
          '每次安装 / 覆盖 / 更新 / 卸载 / 同步 / 迁移前都会自动生成配置文件快照',
          'A config snapshot is taken before every install, overwrite, update, uninstall, sync and move'
        )}
      >
        <Stack gap="sm">
          <Row justify="between" align="center" wrap>
            <Text size="xs" muted>
              {backups ? t(`${backups.length} 条备份记录`, `${backups.length} backup records`) : ''}
            </Text>
            <Button
              size="xs"
              variant="ghost"
              icon="refresh"
              disabled={loading}
              onPress={() => void loadBackups()}
            >
              {t('刷新备份', 'Refresh backups')}
            </Button>
          </Row>

          {loading && !backups ? (
            <Row gap="sm" align="center">
              <Spinner label={t('加载备份', 'Loading backups')} />
              <Text size="xs" muted>{t('正在读取备份记录…', 'Reading backup records…')}</Text>
            </Row>
          ) : null}

          {error ? (
            <Callout tone="danger" title={t('无法读取备份', 'Could not read backups')}>
              <Text size="xs">{error}</Text>
            </Callout>
          ) : null}

          {backups && backups.length === 0 ? (
            <EmptyState
              title={t('暂无备份记录', 'No backups yet')}
              description={t(
                '安装或更新一次 MCP 服务器后，这里会显示可恢复的快照。',
                'Install or update an MCP server to collect restorable snapshots here.'
              )}
              icon="database"
            />
          ) : null}

          {(backups ?? []).map((record) =>
            backupRow(
              t,
              record,
              confirmId === record.id,
              busyId === record.id,
              result
            )
          )}
        </Stack>
      </Card>
    </Stack>
  )
}
