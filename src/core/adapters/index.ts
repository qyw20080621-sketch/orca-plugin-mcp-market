import { AGENT_IDS, type AgentId } from '../../protocol.ts'
import type { AgentAdapter } from '../types.ts'
import { AGENT_DESCRIPTORS } from './base.ts'
import { DshMcpAdapter } from './dsh-adapter.ts'
import { JsonMcpAdapter } from './json-adapter.ts'
import { TomlMcpAdapter } from './toml-adapter.ts'

export { AGENT_DESCRIPTORS, resolveAgentConfigPath } from './base.ts'

const ADAPTERS: Record<AgentId, AgentAdapter> = {
  codex: new TomlMcpAdapter('codex'),
  grok: new TomlMcpAdapter('grok'),
  cursor: new JsonMcpAdapter('cursor'),
  opencode: new JsonMcpAdapter('opencode'),
  codebuddy: new JsonMcpAdapter('codebuddy'),
  copilot: new JsonMcpAdapter('copilot'),
  antigravity: new JsonMcpAdapter('antigravity'),
  dsh: new DshMcpAdapter()
}

export function getAgentAdapter(agentId: AgentId): AgentAdapter {
  return ADAPTERS[agentId]
}

export function getAllAgentAdapters(): AgentAdapter[] {
  return AGENT_IDS.map((id) => ADAPTERS[id])
}
