import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from 'orca/testing'
import type { AgentId, McpServerConfigSpec } from '../protocol.ts'
import { getAgentAdapter } from './adapters/index.ts'

async function withTmpHome(fn: (home: string) => Promise<void>): Promise<void> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-market-adapters-'))
  try {
    await fn(tmp)
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

const CODEX_FIXTURE = `# Global Codex config
model = "gpt-6.1-sol"

[features]
memories = true

[mcp_servers.node_repl]
command = "node_repl.exe"
args = []

# BEGIN ORCA MCP SERVERS
[mcp_servers.orca-builtin]
command = "orca-mcp"
args = ["--stdio"]
# END ORCA MCP SERVERS

[plugins."browser@openai-bundled"]
enabled = true
`

const GROK_FIXTURE = `[cli]
installer = "internal"

[[marketplace.sources]]
name = "xAI Official"
git = "https://github.com/xai-org/plugin-marketplace.git"

[mcp_servers.magpie-artifacts]
command = 'C:\\Tools\\magpie.exe'
args = ["mcp", "artifacts"]

# BEGIN ORCA MCP SERVERS
[mcp_servers.orca-grok]
url = "http://127.0.0.1:9999/mcp"
# END ORCA MCP SERVERS
`

const CURSOR_FIXTURE = `{
  "mcpServers": {
    "magpie-artifacts": {
      "command": "C:\\\\Tools\\\\magpie.exe",
      "args": [
        "mcp",
        "artifacts"
      ]
    }
  }
}
`

const OPENCODE_FIXTURE = `{
  "providers": {
    "magpie": {
      "name": "magpie"
    }
  },
  "mcp": {
    "magpie-artifacts": {
      "type": "local",
      "command": [
        "C:\\\\Tools\\\\magpie.exe",
        "mcp",
        "artifacts"
      ],
      "enabled": true
    }
  },
  "model": "magpie/group/smart-split"
}
`

const CODEBUDDY_FIXTURE = `{
  "mcpServers": {
    "magpie-artifacts": {
      "type": "stdio",
      "command": "C:\\\\Tools\\\\magpie.exe",
      "args": [
        "mcp",
        "artifacts"
      ],
      "env": {}
    }
  }
}
`

const COPILOT_FIXTURE = `{
  "mcpServers": {
    "magpie-artifacts": {
      "type": "local",
      "command": "C:\\\\Tools\\\\magpie.exe",
      "args": [
        "mcp",
        "artifacts"
      ],
      "tools": [
        "*"
      ]
    }
  }
}
`

const DSH_FIXTURE = `# Your patch layer for this dsh profile
# \`!!js\` expressions allowed
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      magpie:
        displayName: Magpie
        apiKeyEnv: MAGPIE_GATEWAY_KEY
- insert:
    - id: magpie-mcp-magpie-artifacts
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: magpie-artifacts
        transport: stdio
        command: C:\\Tools\\magpie.exe
        args:
          - mcp
          - artifacts
`

const STDIO_SPEC: McpServerConfigSpec = {
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@modelcontextprotocol/server-filesystem', 'C:\\workspace'],
  env: { FS_ROOT: '${WORKSPACE_DIR}' }
}

const REMOTE_SPEC: McpServerConfigSpec = {
  transport: 'http',
  url: 'https://mcp.example.com/mcp',
  headers: { Authorization: 'Bearer ${EXAMPLE_TOKEN}' }
}

test('round-trips all non-empty real-world fixtures byte-for-byte on install + uninstall', async () => {
  await withTmpHome(async (home) => {
    const cases: { agentId: AgentId; fixture: string; expectedNames: string[]; orcaName?: string }[] = [
      { agentId: 'codex', fixture: CODEX_FIXTURE, expectedNames: ['node_repl', 'orca-builtin'], orcaName: 'orca-builtin' },
      { agentId: 'grok', fixture: GROK_FIXTURE, expectedNames: ['magpie-artifacts', 'orca-grok'], orcaName: 'orca-grok' },
      { agentId: 'cursor', fixture: CURSOR_FIXTURE, expectedNames: ['magpie-artifacts'] },
      { agentId: 'opencode', fixture: OPENCODE_FIXTURE, expectedNames: ['magpie-artifacts'] },
      { agentId: 'codebuddy', fixture: CODEBUDDY_FIXTURE, expectedNames: ['magpie-artifacts'] },
      { agentId: 'copilot', fixture: COPILOT_FIXTURE, expectedNames: ['magpie-artifacts'] },
      { agentId: 'dsh', fixture: DSH_FIXTURE, expectedNames: ['magpie-artifacts'] }
    ]

    for (const c of cases) {
      const adapter = getAgentAdapter(c.agentId)
      const cfgPath = adapter.resolveConfigPath(home)
      await fs.mkdir(path.dirname(cfgPath), { recursive: true })
      await fs.writeFile(cfgPath, c.fixture, 'utf8')

      const beforeRead = await adapter.read(cfgPath)
      assert.equal(beforeRead.parseError, undefined, `${c.agentId} should parse cleanly`)
      assert.deepEqual(
        beforeRead.records.map((r) => r.name),
        c.expectedNames,
        `${c.agentId} should read expected existing servers`
      )
      if (c.orcaName) {
        const orcaRec = beforeRead.records.find((r) => r.name === c.orcaName)
        assert.equal(orcaRec?.orcaManaged, true, `${c.agentId} should mark Orca block`)
      }

      // 安装新服务器
      await adapter.upsert(cfgPath, 'fs-demo', STDIO_SPEC)
      const afterInstallRaw = await fs.readFile(cfgPath, 'utf8')
      assert.ok(!afterInstallRaw.includes('_mcpMarket'), `${c.agentId} must have zero schema pollution`)

      const midRead = await adapter.read(cfgPath)
      const installed = midRead.records.find((r) => r.name === 'fs-demo')
      assert.deepEqual(installed?.spec, STDIO_SPEC, `${c.agentId} should round-trip stdio spec`)

      if (c.agentId === 'opencode') {
        const parsed = JSON.parse(afterInstallRaw) as Record<string, Record<string, unknown>>
        assert.deepEqual(parsed.mcp['fs-demo'], {
          type: 'local',
          command: ['npx', '-y', '@modelcontextprotocol/server-filesystem', 'C:\\workspace'],
          environment: { FS_ROOT: '${WORKSPACE_DIR}' },
          enabled: true
        })
      }

      // 卸载后必须与原 fixture 字节级完全一致
      const removed = await adapter.remove(cfgPath, 'fs-demo')
      assert.equal(removed, true)
      const afterRemoveRaw = await fs.readFile(cfgPath, 'utf8')
      assert.equal(
        afterRemoveRaw,
        c.fixture,
        `${c.agentId} after uninstall must be byte-for-byte identical to original fixture`
      )
    }
  })
})

test('antigravity handles 0-byte mcp_config.json safely and supports remote HTTP roundtrip', async () => {
  await withTmpHome(async (home) => {
    const adapter = getAgentAdapter('antigravity')
    const cfgPath = adapter.resolveConfigPath(home)
    await fs.mkdir(path.dirname(cfgPath), { recursive: true })
    await fs.writeFile(cfgPath, '', 'utf8')

    const emptyScan = await adapter.read(cfgPath)
    assert.equal(emptyScan.exists, true)
    assert.equal(emptyScan.parseError, undefined)
    assert.deepEqual(emptyScan.records, [])

    await adapter.upsert(cfgPath, 'remote-demo', REMOTE_SPEC)
    const afterInstall = await adapter.read(cfgPath)
    assert.equal(afterInstall.records.length, 1)
    assert.deepEqual(afterInstall.records[0].spec, REMOTE_SPEC)

    const removed = await adapter.remove(cfgPath, 'remote-demo')
    assert.equal(removed, true)
    const afterRemove = await adapter.read(cfgPath)
    assert.equal(afterRemove.parseError, undefined)
    assert.deepEqual(afterRemove.records, [])
  })
})

test('preserves 4-space indent, CRLF line endings, and DSH llm-pi-ai comments/blocks', async () => {
  await withTmpHome(async (home) => {
    const cursor = getAgentAdapter('cursor')
    const cursorPath = cursor.resolveConfigPath(home)
    await fs.mkdir(path.dirname(cursorPath), { recursive: true })
    const crlf4 = '{\r\n    "customKey": true,\r\n    "mcpServers": {\r\n        "a": {\r\n            "command": "echo"\r\n        }\r\n    }\r\n}\r\n'
    await fs.writeFile(cursorPath, crlf4, 'utf8')

    await cursor.upsert(cursorPath, 'b', REMOTE_SPEC)
    const mid = await fs.readFile(cursorPath, 'utf8')
    assert.ok(mid.includes('\r\n    "customKey": true,\r\n'))
    await cursor.remove(cursorPath, 'b')
    assert.equal(await fs.readFile(cursorPath, 'utf8'), crlf4)

    // 验证 DSH 在无任何改动时支持远端 HTTP/SSE 与原 id 保留
    const dsh = getAgentAdapter('dsh')
    const dshPath = dsh.resolveConfigPath(home)
    await fs.mkdir(path.dirname(dshPath), { recursive: true })
    await fs.writeFile(dshPath, DSH_FIXTURE, 'utf8')

    const res1 = await dsh.upsert(dshPath, 'remote.srv', REMOTE_SPEC)
    assert.equal(res1.originalId, 'mcp-market-remote-srv')
    const res2 = await dsh.upsert(dshPath, 'remote.srv', { ...REMOTE_SPEC, url: 'https://v2.example.com/mcp' })
    assert.equal(res2.originalId, 'mcp-market-remote-srv')

    const dshRaw = await fs.readFile(dshPath, 'utf8')
    assert.ok(dshRaw.includes('# `!!js` expressions allowed'))
    assert.ok(dshRaw.includes('displayName: Magpie'))

    await dsh.remove(dshPath, 'remote.srv')
    assert.equal(await fs.readFile(dshPath, 'utf8'), DSH_FIXTURE)
  })
})

test('DSH overwrite of first sibling in multi-entry insert block preserves next sibling and trailing items', async () => {
  await withTmpHome(async (home) => {
    const dsh = getAgentAdapter('dsh')
    const dshPath = dsh.resolveConfigPath(home)
    await fs.mkdir(path.dirname(dshPath), { recursive: true })

    const multiSibling = `# header comment
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    model: test
- insert:
    - id: first-srv-id
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: first-srv
        transport: stdio
        command: old-cmd1
    # keep this comment for second-srv
    - id: second-srv-id
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: second-srv
        transport: stdio
        command: cmd2
- id: trailing-item
  name: "@deepseek-ai/other"
`
    await fs.writeFile(dshPath, multiSibling, 'utf8')

    await dsh.upsert(
      dshPath,
      'first-srv',
      { transport: 'stdio', command: 'new-cmd1', args: ['--v2'] },
      { replaceExisting: true }
    )

    const rawAfter = await fs.readFile(dshPath, 'utf8')
    assert.ok(rawAfter.includes('- id: second-srv-id'), 'must NOT swallow next sibling - id line')
    assert.ok(rawAfter.includes('# keep this comment for second-srv'), 'must preserve sibling comment')
    assert.ok(rawAfter.includes('- id: trailing-item'), 'must preserve trailing top-level item')
    assert.ok(rawAfter.includes('- id: llm-pi-ai'), 'must preserve llm-pi-ai block')

    const readBack = await dsh.read(dshPath)
    assert.equal(readBack.parseError, undefined)
    assert.deepEqual(
      readBack.records.map((r) => r.name).sort(),
      ['first-srv', 'second-srv']
    )
    assert.equal(readBack.records.find((r) => r.name === 'second-srv')?.spec.command, 'cmd2')
    assert.equal(readBack.records.find((r) => r.name === 'first-srv')?.spec.command, 'new-cmd1')
  })
})

test('TOML handles CRLF, dotted/hyphenated names, quoted bracket headers in Orca blocks, and JSON ignores prototype keys', async () => {
  await withTmpHome(async (home) => {
    const codex = getAgentAdapter('codex')
    const codexPath = codex.resolveConfigPath(home)
    await fs.mkdir(path.dirname(codexPath), { recursive: true })

    const crlfToml =
      '# CRLF config\r\n' +
      'model = "gpt-6.1"\r\n' +
      '\r\n' +
      '# BEGIN ORCA MCP SERVERS\r\n' +
      '[mcp_servers."orca[1]"] # [keep]\r\n' +
      'command = "orca-mcp"\r\n' +
      '# END ORCA MCP SERVERS\r\n'
    await fs.writeFile(codexPath, crlfToml, 'utf8')

    const initial = await codex.read(codexPath)
    assert.equal(initial.parseError, undefined)
    assert.equal(initial.records.find((r) => r.name === 'orca[1]')?.orcaManaged, true)

    await codex.upsert(codexPath, 'com.acme.demo-1', STDIO_SPEC)
    const afterInstall = await codex.read(codexPath)
    assert.equal(afterInstall.parseError, undefined)
    assert.deepEqual(afterInstall.records.find((r) => r.name === 'com.acme.demo-1')?.spec, STDIO_SPEC)

    assert.equal(await codex.remove(codexPath, 'com.acme.demo-1'), true)
    assert.equal(await fs.readFile(codexPath, 'utf8'), crlfToml, 'CRLF TOML must round-trip byte-for-byte')

    // JSON adapter must not match prototype keys like toString / constructor
    const cursor = getAgentAdapter('cursor')
    const cursorPath = cursor.resolveConfigPath(home)
    await fs.mkdir(path.dirname(cursorPath), { recursive: true })
    await fs.writeFile(cursorPath, CURSOR_FIXTURE, 'utf8')
    assert.equal(await cursor.remove(cursorPath, 'toString'), false)
    assert.equal(await cursor.remove(cursorPath, 'constructor'), false)
    assert.equal(await fs.readFile(cursorPath, 'utf8'), CURSOR_FIXTURE)
  })
})
