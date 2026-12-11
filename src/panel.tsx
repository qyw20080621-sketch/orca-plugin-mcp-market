// 面板入口：头部统计 + 重启提示横幅 + 三个分区（已安装 / 发现 / 数据源与备份）+ P2 全局说明。
// 所有渲染组件都来自 'orca'（"ui": "components" 不提供任何原生 DOM 标签）。
import {
  Badge,
  Button,
  Callout,
  Code,
  Collapsible,
  Heading,
  IconButton,
  Row,
  Separator,
  Stack,
  Tab,
  Tabs,
  Text,
  plugin,
  read,
  set
} from 'orca'
import type { OrcaNode, PanelContext } from 'orca'
import { agentName, translator } from './ui/i18n.ts'
import {
  announceRestart,
  attachPanelSignal,
  browseCatalog,
  buildGlobalSnippet,
  closeInstaller,
  dismissRestart,
  exportGlobalSnippet,
  exportNoticeAtom,
  installedAtom,
  installerAtom,
  invalidateExportOutput,
  loadBackups,
  loadInstalled,
  loadSettings,
  restartAtom,
  runCheckUpdates,
  runSearch,
  searchAtom,
  searchQueryAtom,
  searchSortAtom,
  searchSourceAtom,
  tabAtom,
  uninstallConfirmAtom,
  uninstallDriftAtom,
  uninstallResultAtom,
  updatesAtom,
  updatesLoadingAtom,
  type PanelTab
} from './ui/state.ts'
import { InstalledTab } from './ui/installed.tsx'
import { DiscoverTab } from './ui/discover.tsx'
import { SourcesTab } from './ui/sources.tsx'

/** 头部：标题、统计徽章、刷新与检查更新。 */
function PanelHeader(): OrcaNode {
  const t = translator()
  const data = read(installedAtom)
  const updates = read(updatesAtom)
  const busy = read(updatesLoadingAtom)
  const pending = updates?.candidates.filter((candidate) => candidate.hasChanges).length ?? 0

  return (
    <Stack gap="xs">
      <Row justify="between" align="center" wrap gap="sm">
        <Row gap="sm" align="center" wrap>
          <Heading level={2}>MCP Market</Heading>
          <Badge tone="accent">
            {data
              ? t(
                  `${data.totalInstalled} 已安装 · ${data.managedCount} 托管`,
                  `${data.totalInstalled} installed · ${data.managedCount} managed`
                )
              : '—'}
          </Badge>
          {pending > 0 ? (
            <Badge tone="warning">
              {t(`${pending} 项更新`, `${pending} ${pending === 1 ? 'update' : 'updates'}`)}
            </Badge>
          ) : null}
        </Row>
        <Row gap="xs" align="center" wrap>
          <Button
            size="sm"
            variant="outline"
            icon="refresh"
            disabled={busy}
            onPress={() => {
              set(uninstallConfirmAtom, null)
              set(uninstallDriftAtom, null)
              set(uninstallResultAtom, null)
              void loadInstalled()
              void loadBackups()
            }}
          >
            {t('刷新', 'Refresh')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            icon="download"
            disabled={busy}
            onPress={() => void runCheckUpdates()}
          >
            {busy ? t('检查中…', 'Checking…') : t('检查更新', 'Check updates')}
          </Button>
        </Row>
      </Row>
      <Text size="xs" muted>
        {t(
          '统一管理 8 个本地编码 Agent 的 MCP 服务器：发现、安装、更新、卸载与备份恢复。',
          'Discover, install, update and remove MCP servers across 8 local coding agents.'
        )}
      </Text>
    </Stack>
  )
}

/** 持久会话重启提示：任何变更返回非空 requiresRestartAgents 时显示，可手动关闭。 */
function RestartBanner(): OrcaNode {
  const t = translator()
  const notice = read(restartAtom)
  if (!notice) return null

  return (
    <Callout tone="warning" title={t('需要重启会话才能生效', 'New sessions required')}>
      <Stack gap="sm">
        <Text size="xs">
          {t(
            `${notice.agents.map(agentName).join('、')} 需要新开会话（重启 Agent）才能读取新的 MCP 配置；已打开的会话不会自动加载。`,
            `Start a new session (restart the agent) for ${notice.agents.map(agentName).join(', ')} to pick up the updated MCP config; running sessions will not reload it.`
          )}
        </Text>
        <Row justify="between" align="center" wrap gap="sm">
          <Row gap="xs" align="center" wrap>
            {notice.agents.map((agentId) => (
              <Badge key={agentId} tone="warning">
                {agentName(agentId)}
              </Badge>
            ))}
          </Row>
          <IconButton
            icon="close"
            label={t('关闭重启提示', 'Dismiss restart notice')}
            onPress={dismissRestart}
          />
        </Row>
      </Stack>
    </Callout>
  )
}

/** 页脚：按 Agent 隔离写入的范围说明 + 显式的全局（P2）桥接出口。 */
function ScopeFooter(): OrcaNode {
  const t = translator()
  const data = read(installedAtom)
  const notice = read(exportNoticeAtom)
  const snippet = buildGlobalSnippet(data)

  return (
    <Stack gap="xs">
      <Separator />
      <Text size="xs" muted>
        {t(
          '每个 Agent 的安装直接写入各自的配置文件（token 开销按需隔离），不会进入 Orca 全局 MCP 列表，也不会把工具 schema 注入其它会话。',
          'Per-agent installs write straight into each agent’s own config file, keeping tool schemas out of other agents and outside Orca’s global MCP list.'
        )}
      </Text>
      <Collapsible
        title={t('全局 / Orca 设置（P2 桥接）', 'Global / Orca Settings (P2 bridge)')}
        description={t(
          '仅当你希望该 MCP 对所有 Agent 全局可用时才需要',
          'Only if you want this MCP available globally to every agent'
        )}
      >
        <Stack gap="sm">
          <Text size="xs" muted>
            {t(
              '把下面的片段添加到 Orca 设置 → MCP 中（或导出后手动合并）。',
              'Add the snippet below in Orca Settings → MCP, or export it and merge manually.'
            )}
          </Text>
          <Code block>{snippet}</Code>
          <Row gap="sm" align="center" wrap>
            <Button
              size="xs"
              variant="outline"
              icon="download"
              onPress={() => void exportGlobalSnippet(snippet)}
            >
              {t('导出 JSON 片段', 'Export JSON snippet')}
            </Button>
            {notice ? (
              <Text size="xs" muted>
                {notice === 'saved'
                  ? t('已导出', 'Exported')
                  : notice === 'cancelled'
                    ? t('已取消', 'Cancelled')
                    : t('导出失败', 'Export failed')}
              </Text>
            ) : null}
          </Row>
        </Stack>
      </Collapsible>
    </Stack>
  )
}

export function setup(ctx: PanelContext): void {
  attachPanelSignal(ctx.signal)
  // Worker 广播的状态变更：刷新列表并把“需要重启”的提示持续显示在面板顶部
  ctx.subscriptions.push(
    plugin.on('mcp.changed', (event) => {
      if (event.requiresRestartAgents.length > 0) {
        announceRestart(event.requiresRestartAgents, event.kind)
      }
      if (event.kind !== 'settings') {
        invalidateExportOutput()
      }
      void loadInstalled()
      void loadBackups()
      if (event.kind === 'settings') void loadSettings()
    })
  )
  void loadInstalled()
  void loadSettings()
  void loadBackups()
  // 上次停留在“发现”页：先给一份浏览结果，避免空白页
  if (read(tabAtom) === 'discover') void browseCatalog()
}

export default function Panel(): OrcaNode {
  const t = translator()
  const tab = read(tabAtom)
  const draft = read(installerAtom)
  const searched = read(searchAtom) !== null
  const query = read(searchQueryAtom)
  const source = read(searchSourceAtom)
  const sort = read(searchSortAtom)
  const updates = read(updatesAtom)
  const pending = updates?.candidates.filter((candidate) => candidate.hasChanges).length ?? 0

  return (
    <Stack gap="md">
      <PanelHeader />
      <RestartBanner />
      {tab !== 'discover' && draft ? (
        <Callout
          tone="accent"
          title={t(
            `有一个未完成的安装配置：${draft.serverName || draft.title || t('手动添加', 'Manual add')}`,
            `Install draft open: ${draft.serverName || draft.title || 'Manual add'}`
          )}
        >
          <Row gap="sm" align="center" wrap>
            <Button size="xs" tone="accent" onPress={() => set(tabAtom, 'discover')}>
              {t('回到配置面板', 'Return to installer')}
            </Button>
            <Button size="xs" variant="ghost" onPress={closeInstaller}>
              {t('关闭草稿', 'Dismiss draft')}
            </Button>
          </Row>
        </Callout>
      ) : null}
      {tab !== 'installed' && pending > 0 ? (
        <Callout
          tone="warning"
          title={t(
            `${pending} 项更新可用`,
            `${pending} ${pending === 1 ? 'update' : 'updates'} available`
          )}
        >
          <Row gap="sm" align="center" wrap>
            <Text size="xs">
              {t(
                '到“已安装”查看差异并确认更新。',
                'Open Installed to review the diff and apply the updates.'
              )}
            </Text>
            <Button size="xs" onPress={() => set(tabAtom, 'installed')}>
              {t('查看', 'Review')}
            </Button>
          </Row>
        </Callout>
      ) : null}
      <Tabs
        label={t('MCP Market 分区', 'MCP Market sections')}
        value={tab}
        onChange={(value) => {
          const next = value as PanelTab
          set(tabAtom, next)
          // 首次进入“发现”页时自动浏览一次，之后交给搜索与筛选
          if (next === 'discover' && !searched) void runSearch(query, source, sort)
        }}
      >
        <Tab value="installed" label={t('已安装', 'Installed')} icon="package">
          <InstalledTab />
        </Tab>
        <Tab value="discover" label={t('发现', 'Discover')} icon="search">
          <DiscoverTab />
        </Tab>
        <Tab value="sources" label={t('数据源', 'Sources')} icon="database">
          <SourcesTab />
        </Tab>
      </Tabs>
      <ScopeFooter />
    </Stack>
  )
}
