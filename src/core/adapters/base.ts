import * as path from 'node:path'
import type { AgentDescriptor, AgentId } from '../../protocol.ts'
import { isReservedObjectKey } from '../secrets.ts'

export const AGENT_DESCRIPTORS: Record<AgentId, AgentDescriptor> = {
  codex: {
    id: 'codex',
    displayName: 'Codex',
    format: 'toml',
    relativeConfigPath: '.codex/config.toml'
  },
  grok: {
    id: 'grok',
    displayName: 'Grok',
    format: 'toml',
    relativeConfigPath: '.grok/config.toml'
  },
  cursor: {
    id: 'cursor',
    displayName: 'Cursor',
    format: 'json',
    relativeConfigPath: '.cursor/mcp.json'
  },
  opencode: {
    id: 'opencode',
    displayName: 'OpenCode',
    format: 'json',
    relativeConfigPath: '.config/opencode/opencode.json'
  },
  codebuddy: {
    id: 'codebuddy',
    displayName: 'CodeBuddy',
    format: 'json',
    relativeConfigPath: '.codebuddy/.mcp.json'
  },
  copilot: {
    id: 'copilot',
    displayName: 'GitHub Copilot',
    format: 'json',
    relativeConfigPath: '.copilot/mcp-config.json'
  },
  antigravity: {
    id: 'antigravity',
    displayName: 'Antigravity',
    format: 'json',
    relativeConfigPath: '.gemini/config/mcp_config.json'
  },
  dsh: {
    id: 'dsh',
    displayName: 'DSH',
    format: 'yaml',
    relativeConfigPath: '.dsh/profiles/acp/cordis.patch.yml'
  }
}

export function resolveAgentConfigPath(
  agentId: AgentId,
  homeDir: string,
  pathOverrides?: Partial<Record<AgentId, string>>
): string {
  const override = pathOverrides?.[agentId]
  if (override) return override
  const rel = AGENT_DESCRIPTORS[agentId].relativeConfigPath
  return path.join(homeDir, ...rel.split('/'))
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function toStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isPlainObject(value)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || v === null || isReservedObjectKey(k)) continue
    out[k] = typeof v === 'string' ? v : String(v)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value.map((item) => (typeof item === 'string' ? item : String(item)))
  return out.length > 0 ? out : undefined
}
