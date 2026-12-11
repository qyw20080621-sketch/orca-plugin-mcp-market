// `orca plugin check .` 的渲染场景：每个场景一份真实感 mock 数据，覆盖三个分区与空状态。
import { defineCheck } from 'orca/testing'
import {
  backupsFixture,
  detailsFixture,
  emptyInstalledFixture,
  planFixture,
  searchFixture,
  settingsFixture,
  statefulInstalledMock,
  updatesFixture
} from './fixtures.ts'

/** 每个场景都用独立的已安装状态副本，避免场景之间互相污染。 */
function mockRequests() {
  return {
    // 有状态：mcp.sync / mcp.exportGlobalJson 读取并改动这份列表
    ...statefulInstalledMock(),
    'mcp.getSettings': settingsFixture,
    'mcp.listBackups': { backups: backupsFixture() },
    'mcp.search': searchFixture(),
    'mcp.serverDetails': detailsFixture(),
    'mcp.checkUpdates': updatesFixture(),
    'mcp.planInstall': planFixture
  }
}

/** 停留在某个分区：通过持久化的 tab atom 让 check 直接渲染目标页。 */
function onTab(tab: 'installed' | 'discover' | 'sources') {
  return { plugin: { 'mcp-market:tab': tab } }
}

export default defineCheck({
  installed: {
    requests: mockRequests()
  },
  // v0.2.0：全局 mcpServers JSON 生成器展开 + 预勾选（持久化 atom 驱动）
  'global-json': {
    requests: mockRequests(),
    persisted: {
      plugin: {
        'mcp-market:tab': 'installed',
        'mcp-market:export-panel-open': true,
        'mcp-market:export-selection': ['codex::github', 'cursor::handwritten-sse', 'copilot::exa']
      }
    }
  },
  discover: {
    requests: mockRequests(),
    persisted: onTab('discover')
  },
  sources: {
    requests: mockRequests(),
    persisted: onTab('sources')
  },
  empty: {
    requests: { ...mockRequests(), 'mcp.listInstalled': emptyInstalledFixture() }
  }
})
