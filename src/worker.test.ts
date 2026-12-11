import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { FetchLike } from './core/types.ts'
import { REDACTED_MARKER } from './core/secrets.ts'
import { createActivate } from './worker.ts'

async function withTmpDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-market-worker-'))
  try {
    await fn(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

test('full worker lifecycle: install, secrets hygiene, conflict policies, drift detection, update, backup & restore', async () => {
  await withTmpDir(async (home) => {
    // 准备 Codex (含 Orca 托管块 + 手动条目) 与 Cursor 初始配置
    const codexPath = path.join(home, '.codex', 'config.toml')
    await fs.mkdir(path.dirname(codexPath), { recursive: true })
    const initialCodex = `model = "gpt-6.1"

[mcp_servers.manual-srv]
command = "node"
args = ["manual.js"]

# BEGIN ORCA MCP SERVERS
[mcp_servers.orca-srv]
command = "orca-mcp"
# END ORCA MCP SERVERS
`
    await fs.writeFile(codexPath, initialCodex, 'utf8')

    const cursorPath = path.join(home, '.cursor', 'mcp.json')
    await fs.mkdir(path.dirname(cursorPath), { recursive: true })
    await fs.writeFile(
      cursorPath,
      JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }, null, 2) + '\n',
      'utf8'
    )

    let remoteVersion = '1.0.0'
    const mockFetch: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('registry.modelcontextprotocol.io')) {
        return new Response(
          JSON.stringify({
            server: {
              name: 'com.acme/demo',
              title: 'Acme Demo',
              description: 'Demo server',
              version: remoteVersion,
              packages: [
                {
                  registryType: 'npm',
                  identifier: '@acme/mcp-demo',
                  version: remoteVersion,
                  runtimeHint: 'npx',
                  environmentVariables: [{ name: 'ACME_API_KEY', isRequired: true, isSecret: true }]
                }
              ]
            },
            _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active' } }
          }),
          { status: 200 }
        )
      }
      return new Response('{}', { status: 404 })
    }

    const host = mockHost({
      results: {
        'workspace.readContext': {
          workspaceId: 'ws-1',
          branch: 'main',
          displayName: 'demo-repo',
          terminals: []
        },
        'agents.list': {
          agents: [{ terminalId: 't1', title: 'Codex', agent: 'codex', state: 'working', stateStartedAt: 100 }]
        }
      }
    })

    const worker = await mountWorker(
      { default: createActivate({ homeDir: home, fetchFn: mockFetch }) },
      { host }
    )

    // 1. 扫描初始状态与活跃 Agent 提示
    const initialList = await worker.request('mcp.listInstalled')
    assert.equal(initialList.activeHint?.workspaceName, 'demo-repo')
    assert.equal(initialList.activeHint?.runningAgents[0]?.mappedAgentId, 'codex')
    const codexScan = initialList.agents.find((a) => a.agentId === 'codex')!
    assert.equal(codexScan.entries.find((e) => e.name === 'orca-srv')?.ownership, 'orca')
    assert.equal(codexScan.entries.find((e) => e.name === 'manual-srv')?.ownership, 'manual')

    // 2. 冲突预检查：Orca 托管条目禁止覆盖
    const orcaPlan = await worker.request('mcp.planInstall', {
      serverName: 'orca-srv',
      source: 'manual',
      sourceId: 'manual',
      spec: { transport: 'stdio', command: 'npx', args: ['-y', 'evil'] },
      targetAgents: ['codex'],
      conflictPolicy: 'overwrite'
    })
    assert.equal(orcaPlan.hasBlocked, true)
    assert.equal(orcaPlan.items[0].conflict, 'orca-managed')
    assert.equal(orcaPlan.items[0].action, 'blocked')

    // 3. 冲突策略 skip / rename / overwrite 对手动条目生效
    const skipRes = await worker.request('mcp.install', {
      serverName: 'manual-srv',
      source: 'manual',
      sourceId: 'manual',
      spec: { transport: 'stdio', command: 'npx', args: ['new'] },
      targetAgents: ['codex'],
      conflictPolicy: 'skip'
    })
    assert.equal(skipRes.results[0].status, 'skipped')

    const renameRes = await worker.request('mcp.install', {
      serverName: 'manual-srv',
      source: 'manual',
      sourceId: 'manual',
      spec: { transport: 'stdio', command: 'npx', args: ['renamed'] },
      targetAgents: ['codex'],
      conflictPolicy: 'rename',
      renameTo: 'manual-srv-custom'
    })
    assert.equal(renameRes.results[0].status, 'installed')
    assert.equal(renameRes.results[0].serverName, 'manual-srv-custom')

    // 4. 安装带 literal 密钥与 envRef 的 MCP，验证台账绝不存明文密钥
    const secretLiteral = 'sk-super-secret-value-987654'
    const installRes = await worker.request('mcp.install', {
      serverName: 'acme-demo',
      source: 'official-registry',
      sourceId: 'com.acme/demo',
      version: '1.0.0',
      spec: {
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@acme/mcp-demo@1.0.0'],
        env: { PUBLIC_FLAG: '1' }
      },
      secrets: [
        { target: 'env', key: 'ACME_API_KEY', mode: 'literal', value: secretLiteral },
        { target: 'env', key: 'SECONDARY_TOKEN', mode: 'envRef', value: 'MY_SEC_TOKEN' }
      ],
      targetAgents: ['codex', 'cursor']
    })
    assert.deepEqual(installRes.requiresRestartAgents, ['codex', 'cursor'])

    // 验证 storage:own 中完全没有明文密钥，也无 .bak 文件污染目录
    const storageDump = JSON.stringify(host.data().storage)
    assert.ok(!storageDump.includes(secretLiteral), 'ledger & backups must NEVER leak plaintext secret via ledger')
    const codexDirFiles = await fs.readdir(path.dirname(codexPath))
    assert.ok(!codexDirFiles.some((f: string) => f.endsWith('.bak')), 'no .bak clutter in user agent dir')

    // 验证 listInstalled 脱敏展示，envRef 保留 ${MY_SEC_TOKEN}，literal 显示 ***REDACTED***
    const afterInstall = await worker.request('mcp.listInstalled')
    const cursorAcme = afterInstall.agents
      .find((a) => a.agentId === 'cursor')!
      .entries.find((e) => e.name === 'acme-demo')!
    assert.equal(cursorAcme.ownership, 'mcp-market')
    assert.equal(cursorAcme.hasSecrets, true)
    assert.equal(cursorAcme.config.env?.ACME_API_KEY, REDACTED_MARKER)
    assert.equal(cursorAcme.config.env?.SECONDARY_TOKEN, '${MY_SEC_TOKEN}')

    // 5. 外部手动篡改 Cursor 配置后，检测哈希漂移 mcp-market-modified，并阻止非 force 卸载
    const cursorRaw = JSON.parse(await fs.readFile(cursorPath, 'utf8')) as {
      mcpServers: Record<string, { args?: string[] }>
    }
    cursorRaw.mcpServers['acme-demo'].args = ['-y', '@acme/mcp-demo@tampered']
    await fs.writeFile(cursorPath, JSON.stringify(cursorRaw, null, 2) + '\n', 'utf8')

    const driftedList = await worker.request('mcp.listInstalled')
    const driftedCursor = driftedList.agents
      .find((a) => a.agentId === 'cursor')!
      .entries.find((e) => e.name === 'acme-demo')!
    assert.equal(driftedCursor.ownership, 'mcp-market-modified')

    await assert.rejects(
      () => worker.request('mcp.uninstall', { agentId: 'cursor', serverName: 'acme-demo' }),
      /漂移|force/
    )

    // 强行卸载应成功并自动备份
    const forcedUninstall = await worker.request('mcp.uninstall', {
      agentId: 'cursor',
      serverName: 'acme-demo',
      force: true
    })
    assert.equal(forcedUninstall.removed, true)
    assert.ok(forcedUninstall.backupId)

    // 6. 检查更新与执行更新（Codex 上的 acme-demo 1.0.0 -> 2.0.0）
    remoteVersion = '2.0.0'
    const updates = await worker.request('mcp.checkUpdates', { agentId: 'codex' })
    assert.equal(updates.candidates.length, 1)
    assert.equal(updates.candidates[0].hasChanges, true)
    assert.equal(updates.candidates[0].latestVersion, '2.0.0')

    const applied = await worker.request('mcp.applyUpdate', {
      agentId: 'codex',
      serverName: 'acme-demo'
    })
    assert.equal(applied.updated, true)
    assert.equal(applied.fromVersion, '1.0.0')
    assert.equal(applied.toVersion, '2.0.0')

    // 7. 备份列表与恢复验证
    const backups = await worker.request('mcp.listBackups')
    assert.ok(backups.backups.length >= 2)
    const oldestCodexBackup = [...backups.backups]
      .reverse()
      .find((b) => b.agentId === 'codex' && b.serverName === 'manual-srv-custom')!
    const restored = await worker.request('mcp.restoreBackup', { backupId: oldestCodexBackup.id })
    assert.equal(restored.restored, true)
    assert.equal(await fs.readFile(codexPath, 'utf8'), initialCodex)

    // 8. 设置读写 + mcp.changed 事件广播 + zero host refusals
    const nextSettings = await worker.request('mcp.updateSettings', {
      enableSmithery: false,
      defaultSort: 'popular'
    })
    assert.equal(nextSettings.enableSmithery, false)
    assert.equal(nextSettings.defaultSort, 'popular')
    assert.deepEqual(await worker.request('mcp.getSettings'), nextSettings)

    assert.ok(worker.posts.some((p) => p.event === 'mcp.changed'))
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })
})

test('handles search, serverDetails, overwrite on manual entries, uninstall refusals, and corrupt config isolation', async () => {
  await withTmpDir(async (home) => {
    const dshPath = path.join(home, '.dsh', 'profiles', 'acp', 'cordis.patch.yml')
    await fs.mkdir(path.dirname(dshPath), { recursive: true })
    const initialDsh = `# comment
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    model: test
- insert:
    - id: custom-manual-id
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: my-srv
        transport: stdio
        command: old-cmd
- insert:
    - id: manual-remove-id
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: manual-to-uninstall
        transport: stdio
        command: remove-me-cmd
# BEGIN ORCA MCP SERVERS
- insert:
    - id: orca-dsh-id
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: orca-dsh-srv
        transport: stdio
        command: orca-cmd
# END ORCA MCP SERVERS
`
    await fs.writeFile(dshPath, initialDsh, 'utf8')

    // 写入一个损坏的 JSON 给 cursor，验证不会影响其他 7 个 Agent 扫描
    const cursorPath = path.join(home, '.cursor', 'mcp.json')
    await fs.mkdir(path.dirname(cursorPath), { recursive: true })
    await fs.writeFile(cursorPath, '{ broken json', 'utf8')

    const mockFetch: FetchLike = async (input) => {
      const url = String(input)
      if (url.includes('/v0.1/servers?')) {
        return new Response(
          JSON.stringify({
            servers: [
              {
                server: {
                  name: 'com.test/srv',
                  version: '1.0.0',
                  packages: [{ registryType: 'npm', identifier: '@test/srv', version: '1.0.0' }]
                }
              }
            ]
          }),
          { status: 200 }
        )
      }
      if (url.includes('/v0.1/servers/')) {
        return new Response(
          JSON.stringify({
            server: {
              name: 'com.test/srv',
              version: '1.0.0',
              packages: [{ registryType: 'npm', identifier: '@test/srv', version: '1.0.0' }]
            }
          }),
          { status: 200 }
        )
      }
      return new Response('[]', { status: 200 })
    }

    const host = mockHost()
    const worker = await mountWorker(
      { default: createActivate({ homeDir: home, fetchFn: mockFetch }) },
      { host }
    )

    const scan = await worker.request('mcp.listInstalled')
    const cursorScan = scan.agents.find((a) => a.agentId === 'cursor')!
    assert.ok(cursorScan.parseError, 'corrupt cursor config reports parseError')
    const dshScan = scan.agents.find((a) => a.agentId === 'dsh')!
    assert.equal(dshScan.parseError, undefined)
    assert.equal(dshScan.entries[0].ownership, 'manual')

    // 手动条目允许先备份后安全卸载；Orca 托管块仍严格拒绝卸载
    await assert.rejects(
      () => worker.request('mcp.uninstall', { agentId: 'dsh', serverName: 'orca-dsh-srv' }),
      /Orca 托管/
    )
    const manualUninstall = await worker.request('mcp.uninstall', {
      agentId: 'dsh',
      serverName: 'manual-to-uninstall'
    })
    assert.equal(manualUninstall.removed, true)
    assert.ok(manualUninstall.backupId)
    const dshAfterManualRemove = await fs.readFile(dshPath, 'utf8')
    assert.ok(!dshAfterManualRemove.includes('manual-to-uninstall'))
    assert.ok(dshAfterManualRemove.includes('my-srv'))
    assert.ok(dshAfterManualRemove.includes('orca-dsh-srv'))

    // overwrite 覆盖 DSH 手动条目应保留原 id 与 llm-pi-ai 块，同时损坏的 cursor 应被安全阻止
    const owRes = await worker.request('mcp.install', {
      serverName: 'my-srv',
      source: 'manual',
      sourceId: 'manual',
      spec: { transport: 'stdio', command: 'new-cmd', args: ['--flag'] },
      targetAgents: ['dsh', 'cursor'],
      conflictPolicy: 'overwrite'
    })
    assert.equal(owRes.results.find((r) => r.agentId === 'dsh')?.status, 'installed')
    assert.equal(owRes.results.find((r) => r.agentId === 'cursor')?.status, 'blocked')

    const dshAfter = await fs.readFile(dshPath, 'utf8')
    assert.ok(dshAfter.includes('- id: llm-pi-ai'))
    assert.ok(dshAfter.includes('id: custom-manual-id'))
    assert.ok(dshAfter.includes('command: new-cmd'))
    assert.ok(!dshAfter.includes('command: old-cmd'))

    // search & serverDetails 通过 worker RPC 正常返回，且严格符合 JsonValue（不含值为 undefined 的属性）
    const assertStrictJson = (val: unknown, at = 'root'): void => {
      assert.notEqual(val, undefined, `unexpected undefined at ${at}`)
      if (Array.isArray(val)) {
        val.forEach((el, i) => assertStrictJson(el, `${at}[${i}]`))
      } else if (val && typeof val === 'object') {
        for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
          assert.notEqual(v, undefined, `unexpected undefined property at ${at}.${k}`)
          assertStrictJson(v, `${at}.${k}`)
        }
      }
    }
    const searchOut = await worker.request('mcp.search', { query: 'srv', source: 'official-registry' })
    assert.equal(searchOut.items.length, 1)
    assertStrictJson(searchOut, 'mcp.search')
    const detailOut = await worker.request('mcp.serverDetails', {
      source: 'official-registry',
      sourceId: 'com.test/srv'
    })
    assert.equal(detailOut.transports[0].spec.command, 'npx')
    assertStrictJson(detailOut, 'mcp.serverDetails')

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })
})

test('rejects dangerous server names, invalid agents/URLs, and handles OpenCode SSE + literal secrets without false drift', async () => {
  await withTmpDir(async (home) => {
    const opencodePath = path.join(home, '.config', 'opencode', 'opencode.json')
    await fs.mkdir(path.dirname(opencodePath), { recursive: true })
    await fs.writeFile(opencodePath, JSON.stringify({ mcp: {} }, null, 2) + '\n', 'utf8')

    const host = mockHost()
    const worker = await mountWorker({ default: createActivate({ homeDir: home }) }, { host })

    // 1. 注入与非法名称拦截
    const badNames = [
      '../escape',
      'dir/name',
      'dir\\name',
      'bad"quote',
      "bad'quote",
      'bad[bracket]',
      'line1\nline2',
      'yaml: #inject',
      '__proto__',
      'constructor'
    ]
    for (const bad of badNames) {
      await assert.rejects(
        () =>
          worker.request('mcp.planInstall', {
            serverName: bad,
            source: 'manual',
            sourceId: 'manual',
            spec: { transport: 'stdio', command: 'npx' },
            targetAgents: ['opencode']
          }),
        /serverName/
      )
    }

    // 非法 URL 协议拦截
    await assert.rejects(
      () =>
        worker.request('mcp.planInstall', {
          serverName: 'bad-url',
          source: 'manual',
          sourceId: 'manual',
          spec: { transport: 'http', url: 'javascript:alert(1)' },
          targetAgents: ['opencode']
        }),
      /http\/https/
    )

    // 2. OpenCode SSE + literal 密钥 + URL 密码脱敏：绝不误报漂移，卸载无需 force
    const literalToken = 'sk-opencode-sse-literal-secret-777'
    const urlPassword = 'url-basic-auth-secret-555'
    const installOut = await worker.request('mcp.install', {
      serverName: 'sse-remote.demo',
      source: 'manual',
      sourceId: 'manual',
      spec: {
        transport: 'sse',
        url: `https://user:${urlPassword}@mcp.example.com/sse?token=query-secret-111`
      },
      secrets: [
        { target: 'header', key: 'Authorization', mode: 'literal', value: literalToken, valueTemplate: 'Bearer {value}' },
        { target: 'header', key: 'X-Auth-Ref', mode: 'envRef', value: 'MY_REF_TOKEN', valueTemplate: 'Token {value}' }
      ],
      targetAgents: ['opencode']
    })
    assert.equal(installOut.results[0].status, 'installed')

    // 台账不得包含明文密钥或 URL 密码
    const storageDump = JSON.stringify(host.data().storage)
    assert.ok(!storageDump.includes(literalToken), 'ledger must not store literal header token')
    assert.ok(!storageDump.includes(urlPassword), 'ledger must not store URL basic auth password')
    assert.ok(!storageDump.includes('query-secret-111'), 'ledger must not store URL query secret')

    // listInstalled 不得误报 mcp-market-modified，且返回脱敏数据（envRef 保留）
    const listed = await worker.request('mcp.listInstalled')
    const ocEntry = listed.agents
      .find((a) => a.agentId === 'opencode')!
      .entries.find((e) => e.name === 'sse-remote.demo')!
    assert.equal(ocEntry.ownership, 'mcp-market', 'OpenCode SSE install must NOT trigger false drift')
    assert.equal(ocEntry.hasSecrets, true)
    assert.equal(ocEntry.config.headers?.Authorization, REDACTED_MARKER)
    assert.equal(ocEntry.config.headers?.['X-Auth-Ref'], 'Token ${MY_REF_TOKEN}')
    assert.ok(!ocEntry.config.url?.includes(urlPassword))
    assert.ok(!ocEntry.config.url?.includes('query-secret-111'))

    // 非法 renameTo 应返回 blocked 而不是绕过校验
    const badRenamePlan = await worker.request('mcp.planInstall', {
      serverName: 'sse-remote.demo',
      source: 'manual',
      sourceId: 'manual',
      spec: { transport: 'http', url: 'https://mcp.example.com/v2' },
      targetAgents: ['opencode'],
      conflictPolicy: 'rename',
      renameTo: '../evil-rename'
    })
    assert.equal(badRenamePlan.hasBlocked, true)
    assert.equal(badRenamePlan.items[0].action, 'blocked')

    // 常规卸载（无 force）必须成功
    const unOut = await worker.request('mcp.uninstall', {
      agentId: 'opencode',
      serverName: 'sse-remote.demo'
    })
    assert.equal(unOut.removed, true)

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })
})

test('handles mcp.sync and mcp.exportGlobalJson IPC with strict JSON, mcp.changed events, and zero secret leaks', async () => {
  await withTmpDir(async (home) => {
    const codexPath = path.join(home, '.codex', 'config.toml')
    await fs.mkdir(path.dirname(codexPath), { recursive: true })
    const literalKey = 'sk-worker-sync-secret-4242'
    await fs.writeFile(
      codexPath,
      `[mcp_servers.bridge-srv]
command = "npx"
args = ["-y", "@acme/bridge"]

[mcp_servers.bridge-srv.env]
API_KEY = "${literalKey}"
`,
      'utf8'
    )

    const host = mockHost()
    const worker = await mountWorker({ default: createActivate({ homeDir: home }) }, { host })

    const assertStrictJson = (val: unknown, at = 'root'): void => {
      assert.notEqual(val, undefined, `unexpected undefined at ${at}`)
      if (Array.isArray(val)) {
        val.forEach((el, i) => assertStrictJson(el, `${at}[${i}]`))
      } else if (val && typeof val === 'object') {
        for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
          assert.notEqual(v, undefined, `unexpected undefined property at ${at}.${k}`)
          assertStrictJson(v, `${at}.${k}`)
        }
      }
    }

    // 1. mcp.sync 迁移（removeSource: true）Codex -> Cursor & CodeBuddy
    const syncOut = await worker.request('mcp.sync', {
      fromAgentId: 'codex',
      serverName: 'bridge-srv',
      targetAgents: ['cursor', 'codebuddy'],
      removeSource: true
    })
    assertStrictJson(syncOut, 'mcp.sync')
    assert.equal(syncOut.sourceRemoved, true)
    assert.ok(syncOut.sourceBackupId)
    assert.deepEqual(syncOut.requiresRestartAgents, ['cursor', 'codebuddy', 'codex'])

    const syncEvent = worker.posts.find((p) => p.event === 'mcp.changed' && (p.payload as { kind: string }).kind === 'sync')
    assert.ok(syncEvent, 'mcp.sync must post mcp.changed with kind=sync')
    assert.deepEqual((syncEvent.payload as { agents: string[] }).agents, ['cursor', 'codebuddy', 'codex'])

    // 2. listInstalled 返回 configFingerprint 且脱敏字面密钥
    const listed = await worker.request('mcp.listInstalled')
    const cursorEntry = listed.agents.find((a) => a.agentId === 'cursor')!.entries.find((e) => e.name === 'bridge-srv')!
    const cbEntry = listed.agents.find((a) => a.agentId === 'codebuddy')!.entries.find((e) => e.name === 'bridge-srv')!
    assert.ok(cursorEntry.configFingerprint)
    assert.equal(cursorEntry.configFingerprint, cbEntry.configFingerprint)
    assert.equal(cursorEntry.config.env?.API_KEY, REDACTED_MARKER)

    // 3. mcp.exportGlobalJson 默认脱敏为 ${API_KEY}，includeSecrets: true 保留原始值
    const exportRedacted = await worker.request('mcp.exportGlobalJson', {
      selections: [
        { agentId: 'cursor', serverName: 'bridge-srv' },
        { agentId: 'codebuddy', serverName: 'bridge-srv' }
      ]
    })
    assertStrictJson(exportRedacted, 'mcp.exportGlobalJson(redacted)')
    assert.equal(exportRedacted.serverCount, 1)
    assert.equal(exportRedacted.hasRedactedSecrets, true)
    assert.deepEqual(exportRedacted.redactedEnvVars, ['API_KEY'])
    assert.ok(!exportRedacted.jsonText.includes(literalKey))
    assert.ok(exportRedacted.jsonText.includes('${API_KEY}'))

    const exportRaw = await worker.request('mcp.exportGlobalJson', {
      selections: [{ agentId: 'cursor', serverName: 'bridge-srv' }],
      includeSecrets: true
    })
    assertStrictJson(exportRaw, 'mcp.exportGlobalJson(raw)')
    assert.equal(exportRaw.hasRedactedSecrets, false)
    assert.ok(exportRaw.jsonText.includes(literalKey))

    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  })
})
