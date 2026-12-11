// 发现页：检索（来源/排序过滤）、透明可信度信号、安装入口与手动导入兜底。
import {
  Badge,
  Box,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  Input,
  Row,
  Select,
  Separator,
  Spinner,
  Stack,
  Text,
  read,
  set,
  shell
} from 'orca'
import type { OrcaNode } from 'orca'
import type {
  AgentId,
  CatalogServerSummary,
  PluginSettings,
  SearchSourceFilter,
  SortMode
} from '../protocol.ts'
import { agentName, sourceLabel, translator, type Translate } from './i18n.ts'
import {
  closeInstaller,
  installedAtom,
  installerAtom,
  openCatalogInstaller,
  openManualInstaller,
  resolveDefaultTargets,
  runSearch,
  searchAtom,
  searchErrorAtom,
  searchLoadingAtom,
  searchQueryAtom,
  searchSortAtom,
  searchSourceAtom,
  settingsAtom
} from './state.ts'
import { InstallerDrawer } from './installer.tsx'

/** 排序/来源选项（双语标签在渲染期组装）。 */
function sourceOptions(t: Translate): { value: string; label: string }[] {
  return [
    { value: 'all', label: t('全部来源', 'All sources') },
    { value: 'official-registry', label: 'Official Registry' },
    { value: 'smithery', label: 'Smithery' }
  ]
}

function sortOptions(t: Translate): { value: string; label: string }[] {
  return [
    { value: 'relevance', label: t('相关度', 'Relevance') },
    { value: 'popular', label: t('热度', 'Popular') },
    { value: 'updated', label: t('最近更新', 'Updated') },
    { value: 'name', label: t('名称', 'Name') }
  ]
}

/** 单个检索结果卡片：来源、反向域名命名空间、验证/热度、注册表状态与传输类型。 */
function resultCard(
  t: Translate,
  item: CatalogServerSummary,
  isOpenHere: boolean,
  onInstall: () => void
): OrcaNode {
  const trust = item.trust
  const repositoryUrl = trust.repositoryUrl
  const websiteUrl = trust.websiteUrl
  return (
    <Box key={`${item.source}-${item.sourceId}`} border background="card" padding="sm" radius="md">
      <Stack gap="xs">
        <Row gap="xs" align="center" wrap>
          <Text weight="semibold" size="sm">
            {item.title || item.suggestedName}
          </Text>
          <Badge tone={item.source === 'smithery' ? 'accent' : 'neutral'}>
            {sourceLabel(t, item.source)}
          </Badge>
          {item.version ? <Badge tone="neutral">{item.version}</Badge> : null}
          {trust.verifiedOnSmithery ? (
            <Badge tone="success">{t('Smithery 已验证', 'Verified on Smithery')}</Badge>
          ) : null}
          {item.hasRequiredSecrets ? (
            <Badge tone="warning">{t('需要密钥', 'Needs a secret')}</Badge>
          ) : null}
        </Row>
        <Text size="xs" muted truncate>
          {item.description || t('无描述', 'No description')}
        </Text>
        <Row gap="xs" align="center" wrap>
          <Badge tone="neutral">{trust.namespace}</Badge>
          {trust.isReverseDnsNamespace ? (
            <Badge tone="neutral">{t('反向域名命名空间', 'Reverse-DNS namespace')}</Badge>
          ) : null}
          {trust.registryStatus ? (
            <Text size="xs" muted>
              {t(`注册表状态：${trust.registryStatus}`, `Registry status: ${trust.registryStatus}`)}
            </Text>
          ) : null}
          {typeof trust.useCount === 'number' ? (
            <Text size="xs" muted>
              {t(`使用量 ${trust.useCount}`, `Used ${trust.useCount} times`)}
            </Text>
          ) : null}
        </Row>
        <Row gap="xs" align="center" wrap>
          {item.transportTypes.map((transport) => (
            <Badge key={transport} tone="neutral">
              {transport}
            </Badge>
          ))}
          <Text size="xs" muted>{item.suggestedName}</Text>
        </Row>
        <Row gap="sm" align="center" wrap>
          <Button
            size="xs"
            tone={isOpenHere ? 'neutral' : 'accent'}
            variant={isOpenHere ? 'outline' : 'solid'}
            icon={isOpenHere ? 'close' : 'download'}
            onPress={isOpenHere ? closeInstaller : onInstall}
          >
            {isOpenHere
              ? t('收起安装面板', 'Close installer')
              : t('配置安装', 'Install / configure')}
          </Button>
          {repositoryUrl ? (
            <Button
              size="xs"
              variant="ghost"
              icon="open-external"
              onPress={() => void shell.openExternal(repositoryUrl).catch(() => {})}
            >
              {t('仓库', 'Repository')}
            </Button>
          ) : null}
          {websiteUrl ? (
            <Button
              size="xs"
              variant="ghost"
              icon="link"
              onPress={() => void shell.openExternal(websiteUrl).catch(() => {})}
            >
              {t('主页', 'Website')}
            </Button>
          ) : null}
        </Row>
        {/* 直接在被点击卡片内部就地展开安装抽屉，避免滚到底部点击后抽屉开在视口上方 */}
        {isOpenHere ? <InstallerDrawer /> : null}
      </Stack>
    </Box>
  )
}

/** 手动导入入口：复用与目录安装完全一致的预检查/冲突/安装管线。 */
function manualAddSection(
  t: Translate,
  targets: readonly AgentId[],
  isManualOpen: boolean,
  onOpen: () => void
): OrcaNode {
  return (
    <Collapsible
      title={t('手动添加服务器', 'Manual add')}
      description={t(
        '导入自定义 stdio / http / sse 服务器，走同样的预检查与备份流程',
        'Import a custom stdio / http / sse server through the same safety pipeline'
      )}
    >
      <Stack gap="sm">
        <Text size="xs" muted>
          {t(
            '适用于注册表里没有的内部服务：填写命令或 URL、环境变量/Header，然后选择目标 Agent 并确认冲突策略。',
            'For internal servers missing from the registries: provide a command or URL, env/header fields, then pick target agents and a conflict policy.'
          )}
        </Text>
        <Text size="xs" muted>
          {t(
            `预设目标：${targets.map((id) => agentName(id)).join('、')}`,
            `Preset targets: ${targets.map((id) => agentName(id)).join(', ')}`
          )}
        </Text>
        <Row>
          <Button
            size="xs"
            variant="outline"
            icon={isManualOpen ? 'close' : 'add'}
            onPress={isManualOpen ? closeInstaller : onOpen}
          >
            {isManualOpen ? t('收起手动添加', 'Close manual add') : t('打开手动添加', 'Open manual add')}
          </Button>
        </Row>
        {/* 手动安装抽屉直接就地展开在按钮下方，保持当前视口可见 */}
        {isManualOpen ? <InstallerDrawer /> : null}
      </Stack>
    </Collapsible>
  )
}

export function DiscoverTab(): OrcaNode {
  const t = translator()
  const query = read(searchQueryAtom)
  const source = read(searchSourceAtom)
  const sort = read(searchSortAtom)
  const result = read(searchAtom)
  const loading = read(searchLoadingAtom)
  const error = read(searchErrorAtom)
  const installed = read(installedAtom)
  const settings: PluginSettings | null = read(settingsAtom)
  const draft = read(installerAtom)

  const targets = resolveDefaultTargets(installed, settings)
  const policy = settings?.defaultConflictPolicy ?? 'skip'
  const run = (nextQuery: string, nextSource: SearchSourceFilter, nextSort: SortMode): void => {
    void runSearch(nextQuery, nextSource, nextSort)
  }
  const items = result?.items ?? []
  const draftMatchedInList =
    draft?.mode === 'catalog' &&
    items.some((item) => item.source === draft.source && item.sourceId === draft.sourceId)

  return (
    <Stack gap="md">
      <Input
        label={t('搜索 MCP 服务器', 'Search MCP servers')}
        labelHidden
        type="search"
        placeholder={t('搜索名称、描述或命名空间…', 'Search names, descriptions or namespaces…')}
        value={query}
        disabled={loading}
        onChange={(value) => {
          set(searchQueryAtom, value)
        }}
        onSubmit={(value) => {
          run(value, source, sort)
        }}
      />
      <Row gap="sm" align="center" wrap>
        <Box grow>
          <Select
            label={t('来源', 'Source')}
            labelHidden
            value={source}
            options={sourceOptions(t)}
            disabled={loading}
            onChange={(value) => {
              const next = value as SearchSourceFilter
              set(searchSourceAtom, next)
              run(query, next, sort)
            }}
          />
        </Box>
        <Box grow>
          <Select
            label={t('排序', 'Sort')}
            labelHidden
            value={sort}
            options={sortOptions(t)}
            disabled={loading}
            onChange={(value) => {
              const next = value as SortMode
              set(searchSortAtom, next)
              run(query, source, next)
            }}
          />
        </Box>
        <Button tone="accent" icon="search" disabled={loading} onPress={() => run(query, source, sort)}>
          {t('搜索', 'Search')}
        </Button>
      </Row>

      <Text size="xs" muted>
        {t(
          '信任信号直接来自注册表元数据（命名空间、验证、热度），不代表 Orca 的“官方认证”。',
          'Trust signals come straight from registry metadata (namespace, verification, popularity); they are not an Orca certification.'
        )}
      </Text>

      {loading ? (
        <Row gap="sm" align="center">
          <Spinner label={t('检索中', 'Searching')} />
          <Text size="xs" muted>{t('正在查询注册表…', 'Querying registries…')}</Text>
        </Row>
      ) : null}

      {error ? (
        <Callout tone="danger" title={t('检索失败', 'Search failed')}>
          <Stack gap="sm">
            <Text size="xs">{error}</Text>
            <Row>
              <Button size="xs" icon="refresh" onPress={() => run(query, source, sort)}>
                {t('重试', 'Retry')}
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}

      {result && result.warnings.length > 0 ? (
        <Callout tone="warning" title={t('部分来源不可用', 'Some sources are degraded')}>
          <Stack gap="xs">
            {result.warnings.map((warning) => (
              <Text key={warning} size="xs">
                {warning}
              </Text>
            ))}
          </Stack>
        </Callout>
      ) : null}

      {!result && !loading && !error ? (
        <EmptyState
          title={t('搜索 MCP 服务器', 'Search MCP servers')}
          description={t(
            '输入关键词，或直接浏览各注册表的推荐条目。',
            'Type a keyword, or browse the recommended entries from each registry.'
          )}
          icon="search"
        />
      ) : null}

      {result && result.items.length === 0 && !loading ? (
        <EmptyState
          title={t('没有匹配的服务器', 'No matching servers')}
          description={t('换个关键词，或把来源筛选改为“全部来源”。', 'Try another keyword, or set the source filter to all sources.')}
          icon="search"
        />
      ) : null}

      {result && result.items.length > 0 ? (
        <Text size="xs" muted>
          {t(`${result.items.length} 个结果`, `${result.items.length} results`)}
        </Text>
      ) : null}

      {draft?.mode === 'catalog' && !draftMatchedInList ? <InstallerDrawer /> : null}

      <Stack gap="sm">
        {items.map((item) => {
          const isOpenHere =
            draft?.mode === 'catalog' &&
            draft.source === item.source &&
            draft.sourceId === item.sourceId
          return resultCard(t, item, isOpenHere, () => {
            void openCatalogInstaller(item, targets, policy)
          })
        })}
      </Stack>

      {result?.nextCursor ? (
        <Text size="xs" muted>
          {t('还有更多结果，可细化关键词再检索。', 'More results exist; refine the keyword to narrow down.')}
        </Text>
      ) : null}

      <Separator />
      {manualAddSection(
        t,
        targets,
        draft?.mode === 'manual',
        () => {
          openManualInstaller(targets, policy)
        }
      )}
    </Stack>
  )
}
