import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from 'orca/testing'
import { EngineError, McpMarketEngine } from './engine.ts'
import { createMemoryStorage } from './ledger.ts'
import { REDACTED_MARKER } from './secrets.ts'

async function withTmpDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-market-engine-'))
  try {
    await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

test('uninstalls manual entries across JSON, TOML, and YAML with backup while protecting Orca blocks', async () => {
  await withTmpDir(async (home) => {
    const cursorPath = path.join(home, '.cursor', 'mcp.json')
    await fs.mkdir(path.dirname(cursorPath), { recursive: true })
    const initialCursor = JSON.stringify(
      {
        theme: 'dark',
        mcpServers: {
          'manual-json': { command: 'npx', args: ['-y', 'demo'] },
          'keep-json': { url: 'https://keep.example.com/mcp' },
          'orca-json': { command: 'orca-mcp', managedBy: 'orca' }
        }
      },
      null,
      2
    ) + '\n'
    await fs.writeFile(cursorPath, initialCursor, 'utf8')

    const codexPath = path.join(home, '.codex', 'config.toml')
    await fs.mkdir(path.dirname(codexPath), { recursive: true })
    const initialCodex = `# Top comment
model = "gpt-6.1"

[mcp_servers.manual-toml]
command = "node"
args = ["srv.js"]

[mcp_servers.manual-toml.env]
FOO = "bar"

[mcp_servers.keep-toml]
url = "https://keep-toml.example.com/mcp"

# BEGIN ORCA MCP SERVERS
[mcp_servers.orca-toml]
command = "orca-mcp"
# END ORCA MCP SERVERS
`
    await fs.writeFile(codexPath, initialCodex, 'utf8')

    const dshPath = path.join(home, '.dsh', 'profiles', 'acp', 'cordis.patch.yml')
    await fs.mkdir(path.dirname(dshPath), { recursive: true })
    const initialDsh = `# Header comment
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    model: test
- insert:
    - id: manual-yaml-id
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: manual-yaml
        transport: stdio
        command: old-yaml-cmd
    - id: keep-yaml-id
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: keep-yaml
        transport: http
        url: https://keep-yaml.example.com/mcp
# BEGIN ORCA MCP SERVERS
- insert:
    - id: orca-yaml-id
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: orca-yaml
        transport: stdio
        command: orca-mcp
# END ORCA MCP SERVERS
`
    await fs.writeFile(dshPath, initialDsh, 'utf8')

    const engine = new McpMarketEngine({ storage: createMemoryStorage(), homeDir: home })

    // 1. Orca 托管块在 JSON / TOML / YAML 下均必须严格拒绝卸载
    await assert.rejects(
      () => engine.uninstall({ agentId: 'cursor', serverName: 'orca-json' }),
      (err: unknown) => err instanceof EngineError && err.code === 'conflict'
    )
    await assert.rejects(
      () => engine.uninstall({ agentId: 'codex', serverName: 'orca-toml' }),
      (err: unknown) => err instanceof EngineError && err.code === 'conflict'
    )
    await assert.rejects(
      () => engine.uninstall({ agentId: 'dsh', serverName: 'orca-yaml' }),
      (err: unknown) => err instanceof EngineError && err.code === 'conflict'
    )

    // 2. 手动条目在 JSON / TOML / YAML 下均可安全卸载，先创建备份并无损保留其余配置
    const resJson = await engine.uninstall({ agentId: 'cursor', serverName: 'manual-json' })
    assert.equal(resJson.removed, true)
    assert.ok(resJson.backupId)
    assert.deepEqual(resJson.requiresRestartAgents, ['cursor'])
    const cursorAfter = JSON.parse(await fs.readFile(cursorPath, 'utf8')) as {
      theme: string
      mcpServers: Record<string, unknown>
    }
    assert.equal(cursorAfter.theme, 'dark')
    assert.equal(cursorAfter.mcpServers['manual-json'], undefined)
    assert.ok(cursorAfter.mcpServers['keep-json'])
    assert.ok(cursorAfter.mcpServers['orca-json'])

    const resToml = await engine.uninstall({ agentId: 'codex', serverName: 'manual-toml' })
    assert.equal(resToml.removed, true)
    assert.ok(resToml.backupId)
    const codexAfter = await fs.readFile(codexPath, 'utf8')
    assert.ok(codexAfter.includes('# Top comment'))
    assert.ok(codexAfter.includes('model = "gpt-6.1"'))
    assert.ok(!codexAfter.includes('manual-toml'))
    assert.ok(codexAfter.includes('[mcp_servers.keep-toml]'))
    assert.ok(codexAfter.includes('[mcp_servers.orca-toml]'))

    const resYaml = await engine.uninstall({ agentId: 'dsh', serverName: 'manual-yaml' })
    assert.equal(resYaml.removed, true)
    assert.ok(resYaml.backupId)
    const dshAfter = await fs.readFile(dshPath, 'utf8')
    assert.ok(dshAfter.includes('# Header comment'))
    assert.ok(dshAfter.includes('- id: llm-pi-ai'))
    assert.ok(!dshAfter.includes('manual-yaml'))
    assert.ok(dshAfter.includes('keep-yaml'))
    assert.ok(dshAfter.includes('orca-yaml'))

    // 3. 备份列表均已落库且可恢复原文件
    const { backups } = await engine.listBackups()
    assert.equal(backups.filter((b) => b.reason === 'uninstall').length, 3)

    const restoreCodex = await engine.restoreBackup(resToml.backupId!)
    assert.equal(restoreCodex.restored, true)
    assert.equal(await fs.readFile(codexPath, 'utf8'), initialCodex)
  })
})

test('configFingerprint matches across identical specs and differs on any config or secret difference', async () => {
  await withTmpDir(async (home) => {
    const literalA = 'sk-literal-secret-alpha-11111'
    const literalB = 'sk-literal-secret-beta-22222'

    const codexPath = path.join(home, '.codex', 'config.toml')
    await fs.mkdir(path.dirname(codexPath), { recursive: true })
    await fs.writeFile(
      codexPath,
      `[mcp_servers.srv-envref]
command = "npx"
args = ["-y", "pkg"]

[mcp_servers.srv-envref.env]
TOKEN = "\${SHARED_TOKEN}"
PUBLIC = "1"

[mcp_servers.srv-secret]
command = "npx"
args = ["-y", "sec"]

[mcp_servers.srv-secret.env]
API_KEY = "${literalA}"
`,
      'utf8'
    )

    const cursorPath = path.join(home, '.cursor', 'mcp.json')
    await fs.mkdir(path.dirname(cursorPath), { recursive: true })
    await fs.writeFile(
      cursorPath,
      JSON.stringify(
        {
          mcpServers: {
            'srv-envref': {
              command: 'npx',
              args: ['-y', 'pkg'],
              // env 键顺序故意不同，指纹仍应一致
              env: { PUBLIC: '1', TOKEN: '${SHARED_TOKEN}' }
            },
            'srv-secret': {
              command: 'npx',
              args: ['-y', 'sec'],
              env: { API_KEY: literalB }
            }
          }
        },
        null,
        2
      ),
      'utf8'
    )

    const copilotPath = path.join(home, '.copilot', 'mcp-config.json')
    await fs.mkdir(path.dirname(copilotPath), { recursive: true })
    await fs.writeFile(
      copilotPath,
      JSON.stringify(
        {
          mcpServers: {
            'srv-secret': {
              type: 'local',
              command: 'npx',
              args: ['-y', 'sec'],
              env: { API_KEY: literalA },
              tools: ['*']
            },
            'srv-diff-args': {
              type: 'local',
              command: 'npx',
              args: ['-y', 'pkg', '--v2'],
              env: { PUBLIC: '1', TOKEN: '${SHARED_TOKEN}' },
              tools: ['*']
            }
          }
        },
        null,
        2
      ),
      'utf8'
    )

    const engine = new McpMarketEngine({ storage: createMemoryStorage(), homeDir: home })
    const listed = await engine.listInstalled()

    const serializedList = JSON.stringify(listed)
    assert.ok(!serializedList.includes(literalA), 'listInstalled must never expose literalA')
    assert.ok(!serializedList.includes(literalB), 'listInstalled must never expose literalB')

    const findEntry = (agentId: string, name: string) =>
      listed.agents.find((a) => a.agentId === agentId)!.entries.find((e) => e.name === name)!

    const codexEnvRef = findEntry('codex', 'srv-envref')
    const cursorEnvRef = findEntry('cursor', 'srv-envref')
    assert.match(codexEnvRef.configFingerprint ?? '', /^[a-f0-9]{64}$/)
    assert.equal(codexEnvRef.configFingerprint, cursorEnvRef.configFingerprint)

    const codexSecret = findEntry('codex', 'srv-secret')
    const cursorSecret = findEntry('cursor', 'srv-secret')
    const copilotSecret = findEntry('copilot', 'srv-secret')
    assert.equal(codexSecret.configFingerprint, copilotSecret.configFingerprint)
    assert.notEqual(codexSecret.configFingerprint, cursorSecret.configFingerprint)

    const copilotDiffArgs = findEntry('copilot', 'srv-diff-args')
    assert.notEqual(codexEnvRef.configFingerprint, copilotDiffArgs.configFingerprint)
  })
})

test('sync copies and moves entries with literal secrets safely, enforces Orca/drift gates, and preserves source on failure', async () => {
  await withTmpDir(async (home) => {
    const storage = createMemoryStorage()
    const engine = new McpMarketEngine({ storage, homeDir: home })
    const secretVal = 'sk-sync-literal-secret-999'

    // 1. 准备来源 Codex（手动条目带明文字面密钥 + Orca 块）与目标 Cursor / Copilot / OpenCode
    const codexPath = path.join(home, '.codex', 'config.toml')
    await fs.mkdir(path.dirname(codexPath), { recursive: true })
    await fs.writeFile(
      codexPath,
      `[mcp_servers.manual-secret]
command = "npx"
args = ["-y", "secret-mcp"]

[mcp_servers.manual-secret.env]
API_KEY = "${secretVal}"
PLAIN_ENV = "hello"

# BEGIN ORCA MCP SERVERS
[mcp_servers.orca-only]
command = "orca-mcp"
# END ORCA MCP SERVERS
`,
      'utf8'
    )

    const cursorPath = path.join(home, '.cursor', 'mcp.json')
    await fs.mkdir(path.dirname(cursorPath), { recursive: true })
    await fs.writeFile(
      cursorPath,
      JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }, null, 2),
      'utf8'
    )

    // 2. 目标仅包含来源自身时安全跳过，不删除来源
    const selfOnly = await engine.sync({
      fromAgentId: 'codex',
      serverName: 'manual-secret',
      targetAgents: ['codex'],
      removeSource: true
    })
    assert.equal(selfOnly.results[0].status, 'skipped')
    assert.equal(selfOnly.sourceRemoved, false)
    assert.equal(selfOnly.sourceBackupId, null)
    assert.ok(selfOnly.sourceRemovalMessage)
    assert.deepEqual(selfOnly.requiresRestartAgents, [])

    // 3. 复制到 Cursor（不移除来源）：明文密钥忠实写入磁盘，但 listInstalled 与 storage 均脱敏
    const copyRes = await engine.sync({
      fromAgentId: 'codex',
      serverName: 'manual-secret',
      targetAgents: ['codex', 'cursor']
    })
    assert.equal(copyRes.results.length, 1)
    assert.equal(copyRes.results[0].agentId, 'cursor')
    assert.equal(copyRes.results[0].status, 'installed')
    assert.equal(copyRes.sourceRemoved, false)
    assert.deepEqual(copyRes.requiresRestartAgents, ['cursor'])

    const cursorRaw = JSON.parse(await fs.readFile(cursorPath, 'utf8')) as {
      mcpServers: Record<string, { env?: Record<string, string> }>
    }
    assert.equal(cursorRaw.mcpServers['manual-secret'].env?.API_KEY, secretVal)
    assert.equal(cursorRaw.mcpServers['manual-secret'].env?.PLAIN_ENV, 'hello')

    // 台账不得包含明文密钥
    for (const k of await storage.keys()) {
      const val = JSON.stringify(await storage.get(k))
      assert.ok(!val.includes(secretVal), `storage key ${k} must not leak literal secret`)
    }

    // listInstalled 对齐指纹且脱敏展示
    const listedAfterCopy = await engine.listInstalled()
    const codexEntry = listedAfterCopy.agents.find((a) => a.agentId === 'codex')!.entries.find((e) => e.name === 'manual-secret')!
    const cursorEntry = listedAfterCopy.agents.find((a) => a.agentId === 'cursor')!.entries.find((e) => e.name === 'manual-secret')!
    assert.equal(cursorEntry.ownership, 'mcp-market')
    assert.equal(cursorEntry.config.env?.API_KEY, REDACTED_MARKER)
    assert.equal(codexEntry.configFingerprint, cursorEntry.configFingerprint)

    // 4. Orca 条目允许复制到其他 Agent，但禁止 removeSource: true
    await assert.rejects(
      () =>
        engine.sync({
          fromAgentId: 'codex',
          serverName: 'orca-only',
          targetAgents: ['cursor'],
          removeSource: true
        }),
      (err: unknown) => err instanceof EngineError && err.code === 'conflict'
    )
    // 验证预检失败前未向 Cursor 写入 orca-only
    const cursorCheckAfterOrcaReject = JSON.parse(await fs.readFile(cursorPath, 'utf8')) as {
      mcpServers: Record<string, unknown>
    }
    assert.equal(cursorCheckAfterOrcaReject.mcpServers['orca-only'], undefined)

    // 5. 若目标包含损坏配置（blocked）且 removeSource: true，已写入成功的保留，但来源绝不删除
    const copilotPath = path.join(home, '.copilot', 'mcp-config.json')
    await fs.mkdir(path.dirname(copilotPath), { recursive: true })
    await fs.writeFile(copilotPath, '{ corrupt json', 'utf8')

    const partialMove = await engine.sync({
      fromAgentId: 'codex',
      serverName: 'manual-secret',
      targetAgents: ['opencode', 'copilot'],
      removeSource: true
    })
    assert.equal(partialMove.results.find((r) => r.agentId === 'opencode')?.status, 'installed')
    assert.equal(partialMove.results.find((r) => r.agentId === 'copilot')?.status, 'blocked')
    assert.equal(partialMove.sourceRemoved, false)
    assert.ok(partialMove.sourceRemovalMessage)
    assert.ok((await fs.readFile(codexPath, 'utf8')).includes('manual-secret'))

    // 6. 所有目标均跳过（skip）且 removeSource: true 时，来源也必须保留
    const skippedMove = await engine.sync({
      fromAgentId: 'codex',
      serverName: 'manual-secret',
      targetAgents: ['cursor'],
      conflictPolicy: 'skip',
      removeSource: true
    })
    assert.equal(skippedMove.results[0].status, 'skipped')
    assert.equal(skippedMove.sourceRemoved, false)
    assert.ok((await fs.readFile(codexPath, 'utf8')).includes('manual-secret'))

    // 7. 漂移条目 mcp-market-modified 在无 forceRemoveSource 时禁止 removeSource，传入后允许迁移并创建 move 备份
    const opencodePath = path.join(home, '.config', 'opencode', 'opencode.json')
    const opencodeRaw = JSON.parse(await fs.readFile(opencodePath, 'utf8')) as {
      mcp: Record<string, { command: string[] }>
    }
    opencodeRaw.mcp['manual-secret'].command.push('--drifted')
    await fs.writeFile(opencodePath, JSON.stringify(opencodeRaw, null, 2), 'utf8')

    await assert.rejects(
      () =>
        engine.sync({
          fromAgentId: 'opencode',
          serverName: 'manual-secret',
          targetAgents: ['antigravity'],
          removeSource: true
        }),
      (err: unknown) => err instanceof EngineError && err.code === 'conflict'
    )

    const movedDrifted = await engine.sync({
      fromAgentId: 'opencode',
      serverName: 'manual-secret',
      targetAgents: ['antigravity'],
      removeSource: true,
      forceRemoveSource: true
    })
    assert.equal(movedDrifted.results[0].status, 'installed')
    assert.equal(movedDrifted.sourceRemoved, true)
    assert.ok(movedDrifted.sourceBackupId)
    assert.deepEqual(movedDrifted.requiresRestartAgents, ['antigravity', 'opencode'])

    const { backups } = await engine.listBackups()
    const moveBackup = backups.find((b) => b.id === movedDrifted.sourceBackupId)
    assert.equal(moveBackup?.reason, 'move')
    assert.ok(backups.some((b) => b.reason === 'sync'))

    // 确认来源 OpenCode 已移除，Antigravity 已收到包含 --drifted 与明文密钥的完整配置
    const agPath = path.join(home, '.gemini', 'config', 'mcp_config.json')
    const agRaw = JSON.parse(await fs.readFile(agPath, 'utf8')) as {
      mcpServers: Record<string, { args?: string[]; env?: Record<string, string> }>
    }
    assert.deepEqual(agRaw.mcpServers['manual-secret'].args, ['-y', 'secret-mcp', '--drifted'])
    assert.equal(agRaw.mcpServers['manual-secret'].env?.API_KEY, secretVal)

    const opencodeAfterMove = JSON.parse(await fs.readFile(opencodePath, 'utf8')) as {
      mcp?: Record<string, unknown>
    }
    assert.equal(opencodeAfterMove.mcp?.['manual-secret'], undefined)
  })
})

test('exportGlobalJson redacts secrets to env placeholders by default, supports includeSecrets, deduplicates identical entries, and suffixes differing conflicts', async () => {
  await withTmpDir(async (home) => {
    const codexPath = path.join(home, '.codex', 'config.toml')
    await fs.mkdir(path.dirname(codexPath), { recursive: true })
    await fs.writeFile(
      codexPath,
      `[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]

[mcp_servers.github.env]
GITHUB_TOKEN = "ghp_literal_secret_123"
LOG_LEVEL = "info"

[mcp_servers.remote-api]
url = "https://alice:urlpass123@mcp.example.com/sse?api_key=qsecret456&mode=live"
transport = "sse"

[mcp_servers.remote-api.http_headers]
Authorization = "Bearer bearer-secret-789"
X-Env-Ref = "Bearer \${ALREADY_REF}"
`,
      'utf8'
    )

    const cursorPath = path.join(home, '.cursor', 'mcp.json')
    await fs.mkdir(path.dirname(cursorPath), { recursive: true })
    await fs.writeFile(
      cursorPath,
      JSON.stringify(
        {
          mcpServers: {
            // 与 Codex 规范等价（仅 env 键序不同 & 字面密钥相同）-> 应当无冲突去重
            github: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
              env: { LOG_LEVEL: 'info', GITHUB_TOKEN: 'ghp_literal_secret_123' }
            }
          }
        },
        null,
        2
      ),
      'utf8'
    )

    const copilotPath = path.join(home, '.copilot', 'mcp-config.json')
    await fs.mkdir(path.dirname(copilotPath), { recursive: true })
    await fs.writeFile(
      copilotPath,
      JSON.stringify(
        {
          mcpServers: {
            // 与 Codex 不同（参数不同）-> 应保留首个 github，并将该条重命名为 github-copilot
            github: {
              type: 'local',
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github@next'],
              env: { GITHUB_TOKEN: '${MY_GH_TOKEN}' },
              tools: ['*']
            }
          }
        },
        null,
        2
      ),
      'utf8'
    )

    const engine = new McpMarketEngine({ storage: createMemoryStorage(), homeDir: home })

    // 1. 默认脱敏导出：字面密钥转为 ${VAR}，已存在的 ${VAR} 保持原样，相同去重，不同重命名并记录 conflict + warning
    const redactedOut = await engine.exportGlobalJson({
      selections: [
        { agentId: 'codex', serverName: 'github' },
        { agentId: 'cursor', serverName: 'github' },
        { agentId: 'copilot', serverName: 'github' },
        { agentId: 'codex', serverName: 'remote-api' },
        { agentId: 'codex', serverName: 'missing-srv' }
      ]
    })

    assert.equal(redactedOut.serverCount, 3)
    assert.equal(redactedOut.hasRedactedSecrets, true)
    assert.ok(redactedOut.redactedEnvVars.includes('GITHUB_TOKEN'))
    assert.ok(redactedOut.redactedEnvVars.includes('MCP_URL_PASSWORD'))
    assert.ok(redactedOut.redactedEnvVars.includes('API_KEY'))
    assert.ok(redactedOut.redactedEnvVars.includes('AUTHORIZATION'))
    assert.ok(!redactedOut.redactedEnvVars.includes('ALREADY_REF'))
    assert.ok(!redactedOut.redactedEnvVars.includes('MY_GH_TOKEN'))

    assert.equal(redactedOut.conflicts.length, 1)
    assert.ok(redactedOut.conflicts[0].includes('github'))
    assert.ok(redactedOut.conflicts[0].includes('github-copilot'))
    assert.equal(redactedOut.warnings.length, 2) // 1 conflict warning + 1 missing-srv warning

    assert.ok(!redactedOut.jsonText.includes('ghp_literal_secret_123'))
    assert.ok(!redactedOut.jsonText.includes('urlpass123'))
    assert.ok(!redactedOut.jsonText.includes('qsecret456'))
    assert.ok(!redactedOut.jsonText.includes('bearer-secret-789'))

    const parsed = JSON.parse(redactedOut.jsonText) as {
      mcpServers: Record<string, { command?: string; args?: string[]; env?: Record<string, string>; url?: string; type?: string; headers?: Record<string, string> }>
    }
    assert.equal(parsed.mcpServers.github.env?.GITHUB_TOKEN, '${GITHUB_TOKEN}')
    assert.equal(parsed.mcpServers.github.env?.LOG_LEVEL, 'info')
    assert.deepEqual(parsed.mcpServers['github-copilot'].args, ['-y', '@modelcontextprotocol/server-github@next'])
    assert.equal(parsed.mcpServers['github-copilot'].env?.GITHUB_TOKEN, '${MY_GH_TOKEN}')
    assert.equal(parsed.mcpServers['remote-api'].type, 'sse')
    assert.equal(
      parsed.mcpServers['remote-api'].url,
      'https://alice:${MCP_URL_PASSWORD}@mcp.example.com/sse?api_key=${API_KEY}&mode=live'
    )
    assert.equal(parsed.mcpServers['remote-api'].headers?.Authorization, 'Bearer ${AUTHORIZATION}')
    assert.equal(parsed.mcpServers['remote-api'].headers?.['X-Env-Ref'], 'Bearer ${ALREADY_REF}')

    // 2. includeSecrets: true 时原样保留明文密钥与 URL 凭据
    const rawOut = await engine.exportGlobalJson({
      selections: [
        { agentId: 'codex', serverName: 'github' },
        { agentId: 'codex', serverName: 'remote-api' }
      ],
      includeSecrets: true
    })
    assert.equal(rawOut.hasRedactedSecrets, false)
    assert.deepEqual(rawOut.redactedEnvVars, [])
    const rawParsed = JSON.parse(rawOut.jsonText) as typeof parsed
    assert.equal(rawParsed.mcpServers.github.env?.GITHUB_TOKEN, 'ghp_literal_secret_123')
    assert.equal(
      rawParsed.mcpServers['remote-api'].url,
      'https://alice:urlpass123@mcp.example.com/sse?api_key=qsecret456&mode=live'
    )
    assert.equal(rawParsed.mcpServers['remote-api'].headers?.Authorization, 'Bearer bearer-secret-789')
  })
})

test('hardening: TOML manual uninstall preserves adjacent Orca/MCP-MARKET fences & comments, DSH YAML Orca markers stay blocked, and sync validates inputs & merges secretFields', async () => {
  await withTmpDir(async (home) => {
    // 1. TOML: manual-top 紧邻 # BEGIN ORCA MCP SERVERS 与 # BEGIN MCP-MARKET fenced-srv
    const codexPath = path.join(home, '.codex', 'config.toml')
    await fs.mkdir(path.dirname(codexPath), { recursive: true })
    await fs.writeFile(
      codexPath,
      `model = "gpt-6.1"

[mcp_servers.manual-top]
command = "node"
# inline comment inside manual-top
args = ["a.js"]

# BEGIN ORCA MCP SERVERS
[mcp_servers.orca-adjacent]
command = "orca-mcp"
# END ORCA MCP SERVERS

[mcp_servers.manual-mid]
command = "node"
args = ["mid.js"]

# detached comment for keep-srv
[mcp_servers.keep-srv]
url = "https://keep.example.com/mcp"

# BEGIN MCP-MARKET fenced-srv
[mcp_servers.fenced-srv]
command = "npx"
args = ["-y", "fenced"]
# END MCP-MARKET fenced-srv
`,
      'utf8'
    )

    // 2. DSH YAML: 同时验证 # BEGIN ORCA 与 managedBy: orca / _orcaManaged: true 标记均被阻断
    const dshPath = path.join(home, '.dsh', 'profiles', 'acp', 'cordis.patch.yml')
    await fs.mkdir(path.dirname(dshPath), { recursive: true })
    await fs.writeFile(
      dshPath,
      `- insert:
    - id: orca-prop-id
      name: '@deepseek-ai/dsh-mcp-client'
      managedBy: orca
      config:
        serverName: orca-prop-dsh
        transport: stdio
        command: orca-mcp
`,
      'utf8'
    )

    const storage = createMemoryStorage()
    const engine = new McpMarketEngine({ storage, homeDir: home })

    // 卸载紧邻 Orca 块的 manual-top：绝不能吞掉 # BEGIN ORCA MCP SERVERS
    const remTop = await engine.uninstall({ agentId: 'codex', serverName: 'manual-top' })
    assert.equal(remTop.removed, true)
    const afterTop = await fs.readFile(codexPath, 'utf8')
    assert.ok(afterTop.includes('# BEGIN ORCA MCP SERVERS'), 'must preserve # BEGIN ORCA MCP SERVERS fence')
    assert.ok(afterTop.includes('# END ORCA MCP SERVERS'), 'must preserve # END ORCA MCP SERVERS fence')
    assert.ok(!afterTop.includes('manual-top'))

    // 再次扫描：orca-adjacent 必须仍然是 orca 归属且拒绝卸载
    const listAfterTop = await engine.listInstalled()
    const orcaAdj = listAfterTop.agents.find((a) => a.agentId === 'codex')!.entries.find((e) => e.name === 'orca-adjacent')
    assert.equal(orcaAdj?.ownership, 'orca')
    await assert.rejects(
      () => engine.uninstall({ agentId: 'codex', serverName: 'orca-adjacent' }),
      (err: unknown) => err instanceof EngineError && err.code === 'conflict'
    )

    // 卸载 manual-mid：必须保留后续节的独立注释与 # BEGIN MCP-MARKET 围栏
    const remMid = await engine.uninstall({ agentId: 'codex', serverName: 'manual-mid' })
    assert.equal(remMid.removed, true)
    const afterMid = await fs.readFile(codexPath, 'utf8')
    assert.ok(afterMid.includes('# detached comment for keep-srv'), 'must preserve detached comment for next section')
    assert.ok(afterMid.includes('# BEGIN MCP-MARKET fenced-srv'), 'must preserve MCP-MARKET fence')

    // DSH YAML managedBy: orca 标记必须识别为 orca 并阻断卸载和迁移
    const dshOrca = listAfterTop.agents.find((a) => a.agentId === 'dsh')!.entries.find((e) => e.name === 'orca-prop-dsh')
    assert.equal(dshOrca?.ownership, 'orca')
    await assert.rejects(
      () => engine.uninstall({ agentId: 'dsh', serverName: 'orca-prop-dsh' }),
      (err: unknown) => err instanceof EngineError && err.code === 'conflict'
    )

    // 3. sync 输入校验：非法 agentId / 保留原型键 / 非法 conflictPolicy
    await assert.rejects(
      () =>
        engine.sync({
          fromAgentId: 'invalid-agent' as never,
          serverName: 'keep-srv',
          targetAgents: ['cursor']
        }),
      (err: unknown) => err instanceof EngineError && err.code === 'invalid_params'
    )
    for (const protoKey of ['__proto__', 'constructor', 'prototype']) {
      await assert.rejects(
        () =>
          engine.sync({
            fromAgentId: 'codex',
            serverName: protoKey,
            targetAgents: ['cursor']
          }),
        (err: unknown) => err instanceof EngineError && err.code === 'invalid_params'
      )
      await assert.rejects(
        () => engine.uninstall({ agentId: 'codex', serverName: protoKey }),
        (err: unknown) => err instanceof EngineError && err.code === 'invalid_params'
      )
    }
    await assert.rejects(
      () =>
        engine.sync({
          fromAgentId: 'codex',
          serverName: 'keep-srv',
          targetAgents: ['cursor'],
          conflictPolicy: 'nuke' as never
        }),
      (err: unknown) => err instanceof EngineError && err.code === 'invalid_params'
    )

    // 4. 漂移源条目的 sync：用户手动把原本 envRef 改为 literal 并新增另一敏感键，同步后目标台账绝不泄密且完整脱敏
    await engine.install({
      serverName: 'drift-sync-srv',
      source: 'manual',
      sourceId: 'manual',
      spec: { transport: 'stdio', command: 'npx', args: ['-y', 'demo'] },
      secrets: [{ target: 'env', key: 'CUSTOM_OPAQUE_CRED', mode: 'envRef', value: 'OPAQUE_VAR' }],
      targetAgents: ['cursor']
    })
    const cursorPath = path.join(home, '.cursor', 'mcp.json')
    const curJson = JSON.parse(await fs.readFile(cursorPath, 'utf8')) as {
      mcpServers: Record<string, { env?: Record<string, string> }>
    }
    const secret1 = 'lit-custom-cred-111'
    const secret2 = 'lit-added-token-222'
    curJson.mcpServers['drift-sync-srv'].env = {
      CUSTOM_OPAQUE_CRED: secret1,
      EXTRA_API_TOKEN: secret2
    }
    await fs.writeFile(cursorPath, JSON.stringify(curJson, null, 2) + '\n', 'utf8')

    const syncDrifted = await engine.sync({
      fromAgentId: 'cursor',
      serverName: 'drift-sync-srv',
      targetAgents: ['codebuddy']
    })
    assert.equal(syncDrifted.results[0].status, 'installed')
    for (const k of await storage.keys()) {
      const dump = JSON.stringify(await storage.get(k))
      assert.ok(!dump.includes(secret1), `storage key ${k} must not leak secret1`)
      assert.ok(!dump.includes(secret2), `storage key ${k} must not leak secret2`)
    }
    const listAfterSync = await engine.listInstalled()
    const cbEntry = listAfterSync.agents
      .find((a) => a.agentId === 'codebuddy')!
      .entries.find((e) => e.name === 'drift-sync-srv')!
    assert.equal(cbEntry.config.env?.CUSTOM_OPAQUE_CRED, REDACTED_MARKER)
    assert.equal(cbEntry.config.env?.EXTRA_API_TOKEN, REDACTED_MARKER)
  })
})

test('hardening: exportGlobalJson handles URL env-ref hosts, malformed percent passwords, custom Bearer headers, ledger secretFields, prototype keys, and non-colliding suffix renames', async () => {
  await withTmpDir(async (home) => {
    const storage = createMemoryStorage()
    const engine = new McpMarketEngine({ storage, homeDir: home })

    // 通过 install 注册一个非启发式键名 CUSTOM_NON_HEURISTIC 为 ledger secretField
    const customSecret = 'opaque-ledger-secret-333'
    await engine.install({
      serverName: 'ledger-sec',
      source: 'manual',
      sourceId: 'manual',
      spec: {
        transport: 'http',
        url: 'https://${MCP_HOST}/sse?api_key=host_query_secret_444&mode=live',
        headers: { 'X-Custom-Header': 'Bearer custom-bearer-555' }
      },
      secrets: [{ target: 'header', key: 'X-Opaque-Field', mode: 'literal', value: customSecret }],
      targetAgents: ['codex']
    })

    // 准备冲突场景：codex::github (A), cursor::github (B), opencode::github-cursor (C)
    // 同时加入畸形百分号密码 URL 与 __proto__ 原型键
    const codexPath = path.join(home, '.codex', 'config.toml')
    await fs.appendFile(
      codexPath,
      `\n[mcp_servers.github]\ncommand = "npx"\nargs = ["a"]\n\n[mcp_servers.malformed-url]\nurl = "https://u:p%ZZw@mcp.example.com/mcp?token=tok666"\n`,
      'utf8'
    )
    const cursorPath = path.join(home, '.cursor', 'mcp.json')
    await fs.mkdir(path.dirname(cursorPath), { recursive: true })
    await fs.writeFile(
      cursorPath,
      '{"mcpServers":{"github":{"command":"npx","args":["b"]},"__proto__":{"command":"evil"}}}\n',
      'utf8'
    )
    const opencodePath = path.join(home, '.config', 'opencode', 'opencode.json')
    await fs.mkdir(path.dirname(opencodePath), { recursive: true })
    await fs.writeFile(
      opencodePath,
      JSON.stringify(
        {
          mcp: {
            'github-cursor': { type: 'local', command: ['npx', 'c'], enabled: true }
          }
        },
        null,
        2
      ) + '\n',
      'utf8'
    )

    const out = await engine.exportGlobalJson({
      selections: [
        { agentId: 'codex', serverName: 'ledger-sec' },
        { agentId: 'codex', serverName: 'malformed-url' },
        { agentId: 'codex', serverName: 'github' },
        { agentId: 'cursor', serverName: 'github' },
        { agentId: 'cursor', serverName: 'github' }, // 重复选择不得重复告警
        { agentId: 'opencode', serverName: 'github-cursor' },
        { agentId: 'cursor', serverName: '__proto__' }
      ]
    })

    // 不得泄露任何明文密钥
    assert.ok(!out.jsonText.includes(customSecret))
    assert.ok(!out.jsonText.includes('host_query_secret_444'))
    assert.ok(!out.jsonText.includes('custom-bearer-555'))
    assert.ok(!out.jsonText.includes('p%ZZw'))
    assert.ok(!out.jsonText.includes('tok666'))

    const parsed = JSON.parse(out.jsonText) as {
      mcpServers: Record<string, { url?: string; args?: string[]; headers?: Record<string, string> }>
    }
    // URL 中包含 ${MCP_HOST} 时仍能正确脱敏查询参数并保留 ${MCP_HOST}
    assert.equal(
      parsed.mcpServers['ledger-sec'].url,
      'https://${MCP_HOST}/sse?api_key=${API_KEY}&mode=live'
    )
    assert.equal(parsed.mcpServers['ledger-sec'].headers?.['X-Opaque-Field'], '${X_OPAQUE_FIELD}')
    assert.equal(
      parsed.mcpServers['ledger-sec'].headers?.['X-Custom-Header'],
      'Bearer ${X_CUSTOM_HEADER}'
    )
    assert.equal(
      parsed.mcpServers['malformed-url'].url,
      'https://u:${MCP_URL_PASSWORD}@mcp.example.com/mcp?token=${TOKEN}'
    )

    // 冲突后缀不得抢占已选的 github-cursor；opencode::github-cursor 必须保留原名，cursor::github 应顺延为 github-cursor-2
    assert.deepEqual(parsed.mcpServers['github'].args, ['a'])
    assert.deepEqual(parsed.mcpServers['github-cursor'].args, ['c'])
    assert.deepEqual(parsed.mcpServers['github-cursor-2'].args, ['b'])
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.mcpServers, '__proto__'), false)
    assert.equal(out.conflicts.length, 1)
    assert.ok(out.conflicts[0].includes('github-cursor-2'))
  })
})
