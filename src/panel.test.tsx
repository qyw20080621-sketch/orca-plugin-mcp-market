import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { ListInstalledOutput } from './protocol.ts'

function sampleList(totalInstalled: number): ListInstalledOutput {
  return {
    agents: [
      {
        agentId: 'codex',
        displayName: 'Codex',
        format: 'toml',
        configPath: '/tmp/.codex/config.toml',
        exists: true,
        entries: []
      }
    ],
    activeHint: null,
    totalInstalled,
    managedCount: 0
  }
}

test('renders installed count from worker and refreshes on mcp.changed', async () => {
  let count = 2
  const host = mockHost({
    requests: {
      'mcp.listInstalled': () => sampleList(count)
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ role: 'status' })?.text, '2')

  count = 5
  await view.post('mcp.changed', {
    kind: 'install',
    agents: ['codex'],
    requiresRestartAgents: ['codex'],
    timestamp: Date.now()
  })
  assert.equal(view.find({ role: 'status' })?.text, '5')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
