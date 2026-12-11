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

/**
 * Orca Worker IPC 要求返回值严格符合 JsonValue（对象不能包含值为 undefined 的属性）。
 * 在所有 handler 出口统一递归剥离 undefined 属性，确保实机桥接永不报 non-JSON value。
 */
function toStrictJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function createActivate(overrides: Partial<EngineOptions> = {}): (orca: OrcaWorkerApi) => void {
  return function activate(orca: OrcaWorkerApi): void {
    const engine = new McpMarketEngine({
      storage: orca.storage,
      getActiveAgentHint: () => readActiveAgentHint(orca),
      ...overrides
    })

    orca.panels.handle('mcp.listInstalled', async () => toStrictJson(await engine.listInstalled()))

    orca.panels.handle('mcp.search', async (input) => toStrictJson(await engine.search(input ?? {})))

    orca.panels.handle('mcp.serverDetails', async (input) => {
      if (!input || !input.source || !input.sourceId) {
        throw new EngineError('invalid_params', '需要提供 source 与 sourceId')
      }
      return toStrictJson(await engine.getServerDetails(input.source, input.sourceId))
    })

    orca.panels.handle('mcp.planInstall', async (input) => toStrictJson(await engine.planInstall(input)))

    orca.panels.handle('mcp.install', async (input) => {
      const result = toStrictJson(await engine.install(input))
      if (result.requiresRestartAgents.length > 0) {
        postChanged(orca, 'install', result.requiresRestartAgents, result.requiresRestartAgents)
      }
      return result
    })

    orca.panels.handle('mcp.uninstall', async (input) => {
      const result = toStrictJson(await engine.uninstall(input))
      if (result.removed) {
        postChanged(orca, 'uninstall', [result.agentId], result.requiresRestartAgents)
      }
      return result
    })

    orca.panels.handle('mcp.sync', async (input) => {
      const result = toStrictJson(await engine.sync(input))
      const affectedAgents = Array.from(
        new Set<AgentId>([
          ...result.results.filter((r) => r.status === 'installed').map((r) => r.agentId),
          ...(result.sourceRemoved ? [input.fromAgentId] : [])
        ])
      )
      if (affectedAgents.length > 0 || result.requiresRestartAgents.length > 0) {
        postChanged(orca, 'sync', affectedAgents, result.requiresRestartAgents)
      }
      return result
    })

    orca.panels.handle('mcp.exportGlobalJson', async (input) =>
      toStrictJson(await engine.exportGlobalJson(input))
    )

    orca.panels.handle('mcp.checkUpdates', async (input) =>
      toStrictJson(await engine.checkUpdates(input ?? {}))
    )

    orca.panels.handle('mcp.applyUpdate', async (input) => {
      const result = toStrictJson(await engine.applyUpdate(input))
      if (result.updated) {
        postChanged(orca, 'update', [result.agentId], result.requiresRestartAgents)
      }
      return result
    })

    orca.panels.handle('mcp.listBackups', async () => toStrictJson(await engine.listBackups()))

    orca.panels.handle('mcp.restoreBackup', async (input) => {
      const result = toStrictJson(await engine.restoreBackup(input?.backupId ?? ''))
      if (result.restored) {
        postChanged(orca, 'restore', [result.agentId], result.requiresRestartAgents)
      }
      return result
    })

    orca.panels.handle('mcp.getSettings', async () => toStrictJson(await engine.getSettings()))

    orca.panels.handle('mcp.updateSettings', async (input) => {
      const next = toStrictJson(await engine.updateSettings(input ?? {}))
      postChanged(orca, 'settings', [], [])
      return next
    })
  }
}

const activate = createActivate()
export default activate
