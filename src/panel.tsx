// Stage 1 最小占位面板（完整 UI 将在 Stage 2 构建），仅用于验证前后端契约与类型检查。
import { atom, Badge, Heading, List, ListItem, plugin, read, Row, set, Stack, Text, type PanelContext } from 'orca'
import type { ListInstalledOutput } from './protocol.ts'

const installedState = atom<ListInstalledOutput | null>(null)
const loadError = atom<string | null>(null)

async function refresh(): Promise<void> {
  try {
    const res = await plugin.request('mcp.listInstalled')
    set(installedState, res)
    set(loadError, null)
  } catch (err) {
    set(loadError, (err as Error).message)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('mcp.changed', () => {
      void refresh()
    })
  )
  void refresh()
}

export default function Panel() {
  const data = read(installedState)
  const err = read(loadError)

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading>MCP Market</Heading>
        <Badge tone="accent">{data ? data.totalInstalled : '-'}</Badge>
      </Row>
      {err ? (
        <Text tone="danger" size="xs">
          {err}
        </Text>
      ) : null}
      {data ? (
        <List label="Local Agents">
          {data.agents.map((agent) => (
            <ListItem
              key={agent.agentId}
              title={agent.displayName}
              description={`${agent.entries.length} server(s)`}
            />
          ))}
        </List>
      ) : (
        <Text muted size="xs">
          Loading local MCP configurations...
        </Text>
      )}
    </Stack>
  )
}
