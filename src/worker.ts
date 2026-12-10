import type { OrcaWorkerApi } from 'orca/worker'
import { AGENT_IDS, type ActiveAgentHint, type AgentId, type McpMutationKind } from './protocol.ts'
import { EngineError, McpMarketEngine, type EngineOptions } from './core/engine.ts'

function mapOrcaAgentName(name: string | null): AgentId | null {
  if (!name) return null
  const normalized = name.trim().toLowerCase()
  if ((AGENT_IDS as readonly string[]).includes(normalized)) {
    return normalized as AgentId
  }
  if (normalized === 'opencode2') return 'opencode'
  if (normalized === 'github-copilot') return 'copilot'
  return null
}

async function readActiveAgentHint(orca: OrcaWorkerApi): Promise<ActiveAgentHint | null> {
  let workspaceId: string | undefined
  let workspaceName: string | undefined

  if (orca.host.has('workspace.readContext')) {
    try {
      const ctx = await orca.host.call('workspace.readContext')
      if (ctx) {
        workspaceId = ctx.workspaceId
        workspaceName = ctx.displayName
      }
    } catch {
      // 无聚焦工作区或未授权时静默降级
    }
  }

  let runningAgents: ActiveAgentHint['runningAgents'] = []
  if (orca.host.has('agents.list')) {
    try {
      const res = await orca.host.call('agents.list')
      runningAgents = res.agents.map((a) => ({
        agent: a.agent,
        mappedAgentId: mapOrcaAgentName(a.agent),
        state: a.state,
        title: a.title
      }))
    } catch {
      // 测试宿主或未授予 agent:read 权限时降级为空
    }
  }

  if (!workspaceId && !workspaceName && runningAgents.length === 0) {
    return null
  }

  return {
    ...(workspaceId ? { workspaceId } : {}),
    ...(workspaceName ? { workspaceName } : {}),
    runningAgents
  }
}

function postChanged(
  orca: OrcaWorkerApi,
  kind: McpMutationKind,
  agents: AgentId[],
  requiresRestartAgents: AgentId[]
): void {
  orca.panels.post('mcp.changed', {
    kind,
    agents,
    requiresRestartAgents,
    timestamp: Date.now()
  })
}

export function createActivate(overrides: Partial<EngineOptions> = {}): (orca: OrcaWorkerApi) => void {
  return function activate(orca: OrcaWorkerApi): void {
    const engine = new McpMarketEngine({
      storage: orca.storage,
      getActiveAgentHint: () => readActiveAgentHint(orca),
      ...overrides
    })

    orca.panels.handle('mcp.listInstalled', async () => engine.listInstalled())

    orca.panels.handle('mcp.search', async (input) => engine.search(input ?? {}))

    orca.panels.handle('mcp.serverDetails', async (input) => {
      if (!input || !input.source || !input.sourceId) {
        throw new EngineError('invalid_params', '需要提供 source 与 sourceId')
      }
      return engine.getServerDetails(input.source, input.sourceId)
    })

    orca.panels.handle('mcp.planInstall', async (input) => engine.planInstall(input))

    orca.panels.handle('mcp.install', async (input) => {
      const result = await engine.install(input)
      if (result.requiresRestartAgents.length > 0) {
        postChanged(orca, 'install', result.requiresRestartAgents, result.requiresRestartAgents)
      }
      return result
    })

    orca.panels.handle('mcp.uninstall', async (input) => {
      const result = await engine.uninstall(input)
      if (result.removed) {
        postChanged(orca, 'uninstall', [result.agentId], result.requiresRestartAgents)
      }
      return result
    })

    orca.panels.handle('mcp.checkUpdates', async (input) => engine.checkUpdates(input ?? {}))

    orca.panels.handle('mcp.applyUpdate', async (input) => {
      const result = await engine.applyUpdate(input)
      if (result.updated) {
        postChanged(orca, 'update', [result.agentId], result.requiresRestartAgents)
      }
      return result
    })

    orca.panels.handle('mcp.listBackups', async () => engine.listBackups())

    orca.panels.handle('mcp.restoreBackup', async (input) => {
      const result = await engine.restoreBackup(input.backupId)
      if (result.restored) {
        postChanged(orca, 'restore', [result.agentId], result.requiresRestartAgents)
      }
      return result
    })

    orca.panels.handle('mcp.getSettings', async () => engine.getSettings())

    orca.panels.handle('mcp.updateSettings', async (input) => {
      const next = await engine.updateSettings(input ?? {})
      postChanged(orca, 'settings', [], [])
      return next
    })
  }
}

const activate = createActivate()
export default activate
