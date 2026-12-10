// `orca plugin check .` 的渲染场景：每个场景一份真实感 mock 数据，覆盖三个分区与空状态。
import { defineCheck } from 'orca/testing'
import {
  backupsFixture,
  detailsFixture,
  emptyInstalledFixture,
  installedFixture,
  planFixture,
  searchFixture,
  settingsFixture,
  updatesFixture
} from './fixtures.ts'

/** 每个场景都用独立副本，避免场景之间互相污染。 */
function mockRequests() {
  return {
    'mcp.listInstalled': installedFixture(),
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
