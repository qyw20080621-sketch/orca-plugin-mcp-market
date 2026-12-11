// 面板端到端测试：用 `orca/testing` 的真实运行时 + mock 宿主/Worker 覆盖三条主流程与异常态。
import { assert, hostError, mockHost, mount, test } from 'orca/testing'
import type { TestElement, TestPanel } from 'orca/testing'
import * as panel from './panel'
import {
  backupsFixture,
  detailsFixture,
  installedFixture,
  planFixture,
  searchFixture,
  settingsFixture,
  updatesFixture
} from './fixtures.ts'
import type {
  ApplyUpdateInput,
  ApplyUpdateOutput,
  BackupRecord,
  CatalogServerDetails,
  CheckUpdatesOutput,
  InstallOutput,
  InstallPayload,
  ListInstalledOutput,
  PlanInstallOutput,
  PluginSettings,
  RestoreBackupInput,
  RestoreBackupOutput,
  SearchInput,
  SearchOutput,
  UninstallInput,
  UninstallOutput
} from './protocol.ts'

interface HostOptions {
  installed?: ListInstalledOutput
  /** 首次 listInstalled 抛错，用于验证错误态与重试。 */
  installedFailureOnce?: Error
  search?: SearchOutput
  details?: CatalogServerDetails
  settings?: PluginSettings
  backups?: BackupRecord[]
  plan?: (input: InstallPayload) => PlanInstallOutput
  install?: (input: InstallPayload) => InstallOutput
  uninstall?: (input: UninstallInput) => UninstallOutput
  updates?: CheckUpdatesOutput
  applyUpdate?: (input: ApplyUpdateInput) => ApplyUpdateOutput
}

interface RecordedCall {
  name: string
  input?: unknown
}

function makeHost(options: HostOptions = {}): {
  host: ReturnType<typeof mockHost>
  calls: RecordedCall[]
  inputsOf: (name: string) => unknown[]
} {
  const calls: RecordedCall[] = []
  const record = (name: string, input?: unknown): void => {
    calls.push({ name, input })
  }
  let installedAttempts = 0

  const host = mockHost({
    requests: {
      'mcp.listInstalled': () => {
        record('mcp.listInstalled')
        installedAttempts += 1
        if (options.installedFailureOnce && installedAttempts === 1) {
          throw options.installedFailureOnce
        }
        return options.installed ?? installedFixture()
      },
      'mcp.getSettings': () => {
        record('mcp.getSettings')
        return options.settings ?? settingsFixture
      },
      'mcp.listBackups': () => {
        record('mcp.listBackups')
        return { backups: options.backups ?? backupsFixture() }
      },
      'mcp.search': (input: SearchInput | undefined) => {
        record('mcp.search', input)
        return options.search ?? searchFixture()
      },
      'mcp.serverDetails': (input: { source: 'official-registry' | 'smithery'; sourceId: string }) => {
        record('mcp.serverDetails', input)
        return options.details ?? detailsFixture()
      },
      'mcp.planInstall': (input: InstallPayload) => {
        record('mcp.planInstall', input)
        return options.plan ? options.plan(input) : planFixture(input)
      },
      'mcp.install': (input: InstallPayload) => {
        record('mcp.install', input)
        if (options.install) return options.install(input)
        return {
          results: input.targetAgents.map((agentId) => ({
            agentId,
            serverName: input.serverName,
            status: 'installed' as const,
            conflict: 'none' as const
          })),
          requiresRestartAgents: [...input.targetAgents]
        }
      },
      'mcp.uninstall': (input: UninstallInput) => {
        record('mcp.uninstall', input)
        if (options.uninstall) return options.uninstall(input)
        return {
          removed: true,
          agentId: input.agentId,
          serverName: input.serverName,
          backupId: 'backup-test',
          requiresRestartAgents: [input.agentId]
        }
      },
      'mcp.checkUpdates': () => {
        record('mcp.checkUpdates')
        return options.updates ?? updatesFixture()
      },
      'mcp.applyUpdate': (input: ApplyUpdateInput) => {
        record('mcp.applyUpdate', input)
        if (options.applyUpdate) return options.applyUpdate(input)
        return {
          updated: true,
          agentId: input.agentId,
          serverName: input.serverName,
          fromVersion: '0.4.1',
          toVersion: '0.5.0',
          backupId: 'backup-update',
          requiresRestartAgents: [input.agentId]
        }
      },
      'mcp.restoreBackup': (input: RestoreBackupInput) => {
        record('mcp.restoreBackup', input)
        return {
          restored: true,
          agentId: 'codex',
          targetPath: 'C:\\Users\\you\\.codex\\config.toml',
          safetyBackupId: 'backup-safety',
          requiresRestartAgents: ['codex']
        } satisfies RestoreBackupOutput
      },
      'mcp.updateSettings': (input: Partial<PluginSettings>) => {
        record('mcp.updateSettings', input)
        return { ...(options.settings ?? settingsFixture), ...input }
      }
    }
  })

  return {
    host,
    calls,
    inputsOf: (name: string) => calls.filter((call) => call.name === name).map((call) => call.input)
  }
}

/** 按可见文本 + 可选路径片段定位按钮（同一文本可能出现在多个 Agent 分组里）。 */
function button(view: TestPanel, text: string, pathIncludes?: string): TestElement {
  const candidates = view.findAll({ role: 'button', text })
  const hit = pathIncludes ? candidates.find((el) => el.path.includes(pathIncludes)) : candidates[0]
  assert.ok(hit, `button "${text}" not found${pathIncludes ? ` inside ${pathIncludes}` : ''}`)
  return hit
}

function exact(text: string): RegExp {
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
}

function lastInput(calls: RecordedCall[], name: string): unknown {
  const inputs = calls.filter((call) => call.name === name).map((call) => call.input)
  return inputs[inputs.length - 1]
}

test('installed tab groups all 8 agents with ownership badges, active hint and isolated parse error', async () => {
  const { host } = makeHost()
  const view = await mount(panel, { host })

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])

  assert.ok(view.find({ text: 'MCP Market' }), 'header title')
  assert.ok(view.find({ text: /6 installed · 3 managed/ }), 'stats badge')

  // 8 个 Agent 分组（配置路径每个 Agent 唯一，覆盖空分组与解析失败的分组）
  const fixture = installedFixture()
  assert.equal(fixture.agents.length, 8)
  for (const agent of fixture.agents) {
    assert.ok(view.find({ text: exact(agent.configPath) }), `missing group for ${agent.agentId}`)
  }

  // 四种归属徽章
  for (const label of ['Managed', 'Locally modified', 'Orca global', 'Manual / external']) {
    assert.ok(view.find({ text: label }), `ownership badge ${label}`)
  }

  // 活跃 Agent 提示
  assert.ok(view.find({ text: 'Active' }), 'active badge')
  assert.ok(view.find({ text: /Active agents: Codex/ }), 'active workspace hint')

  // 解析错误仅隔离该 Agent
  assert.ok(view.find({ text: exact('YAML 解析失败（第 3 行）：重复的键 mcpServers') }), 'parse error')

  // orca / manual 条目的卸载按钮必须禁用
  const uninstallButtons = view.findAll({ role: 'button', text: 'Uninstall' })
  assert.equal(uninstallButtons.length, 6)
  assert.equal(uninstallButtons.filter((element) => element.disabled).length, 3)
  assert.equal(uninstallButtons.filter((element) => !element.disabled).length, 3)

  await view.unmount()
})

test('empty agent groups can be hidden and shown again', async () => {
  const { host } = makeHost()
  const view = await mount(panel, { host })
  const grokPath = installedFixture().agents.find((agent) => agent.agentId === 'grok')!.configPath

  assert.ok(view.find({ text: exact(grokPath) }), 'empty group visible by default')
  await view.toggle({ role: 'switch', label: 'Show empty agents' })
  assert.equal(view.find({ text: exact(grokPath) }), null, 'empty group hidden')
  assert.ok(view.find({ text: /4 agents without servers are hidden/ }))

  await view.toggle({ role: 'switch', label: 'Show empty agents' })
  assert.ok(view.find({ text: exact(grokPath) }), 'empty group restored')
  await view.unmount()
})

test('switching tabs renders discover results with transparent trust signals', async () => {
  const { host, calls } = makeHost()
  const view = await mount(panel, { host })

  await view.select({ role: 'tablist' }, 'discover')
  // 首次进入“发现”页自动浏览一次（Worker 使用设置里的默认排序）
  assert.deepEqual(lastInput(calls, 'mcp.search'), { source: 'all', sort: 'relevance', limit: 20 })

  assert.ok(view.find({ label: 'Search MCP servers' }), 'search input')
  assert.ok(view.find({ label: 'Source' }), 'source filter')
  assert.ok(view.find({ label: 'Sort' }), 'sort selector')
  assert.ok(view.find({ text: /3 results/ }), 'result count')

  // 来源 + 反向域名命名空间 + 验证 + 热度 + 注册表状态 + 传输类型
  assert.ok(view.find({ text: 'Official Registry' }))
  assert.ok(view.find({ text: 'Smithery' }))
  assert.ok(view.find({ text: 'io.github.github' }))
  assert.ok(view.find({ text: 'Reverse-DNS namespace' }))
  assert.ok(view.find({ text: 'Verified on Smithery' }))
  assert.ok(view.find({ text: /Used 4821 times/ }))
  assert.ok(view.find({ text: /Registry status: deprecated/ }))
  assert.ok(view.find({ text: 'stdio' }))
  // 非阻塞警告
  assert.ok(view.find({ text: /Smithery 触发限流/ }))
  // 明确不存在“官方认证”之类的虚假背书
  assert.equal(view.find({ text: /Official Certified/i }), null)
  assert.ok(view.find({ text: /not an Orca certification/ }), 'transparency note')

  // 搜索 + 排序触发新的检索参数
  await view.type({ label: 'Search MCP servers' }, 'postgres', { submit: true })
  assert.equal((lastInput(calls, 'mcp.search') as SearchInput).query, 'postgres')
  await view.select({ label: 'Sort' }, 'popular')
  assert.equal((lastInput(calls, 'mcp.search') as SearchInput).sort, 'popular')

  // 切到数据源页
  await view.select({ role: 'tablist' }, 'sources')
  assert.ok(view.find({ label: 'Enable Smithery' }))
  assert.ok(view.find({ text: /4 backup records/ }))
  await view.select({ role: 'tablist' }, 'installed')
  assert.ok(view.find({ text: /6 installed · 3 managed/ }))

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('install flow pre-checks conflicts, resolves with rename and shows the restart banner', async () => {
  const { host, calls } = makeHost()
  const view = await mount(panel, { host })
  await view.select({ role: 'tablist' }, 'discover')

  await view.press(button(view, 'Install / configure'))
  assert.ok(view.find({ text: 'Configure install' }), 'drawer title')
  assert.ok(view.find({ label: 'Transport option' }), 'transport select')
  assert.equal(view.valueOf({ label: 'Server name' }), 'github')
  // 默认目标来自活跃 Agent（只有一个，绝不静默全选 8 个）
  assert.equal(view.valueOf({ role: 'checkbox', label: 'Codex (active)' }), true)
  assert.equal(view.valueOf({ role: 'checkbox', label: 'Grok' }), false)
  // 敏感字段默认 envRef 引用模式
  assert.equal(view.valueOf({ label: 'Write mode' }), 'envRef')
  assert.ok(view.find({ text: /Writes \$\{GITHUB_TOKEN\}/ }))

  // 冲突预检查（fixture 中 codex 命中手动条目）
  assert.deepEqual((lastInput(calls, 'mcp.planInstall') as InstallPayload).targetAgents, ['codex'])
  assert.ok(view.find({ text: 'Pre-check result' }))
  assert.ok(view.find({ text: 'Manual entry exists' }))
  assert.ok(view.find({ text: 'Skip' }))

  // 改成“另起名”，预检查立即重算
  await view.select({ label: 'Conflict policy' }, 'rename')
  assert.ok(view.find({ text: 'Write as new name' }))
  assert.ok(view.find({ text: 'Will be written as github-2' }))

  await view.press(button(view, 'Install'))
  const installInput = calls.find((call) => call.name === 'mcp.install')?.input as InstallPayload
  assert.equal(installInput.serverName, 'github')
  assert.equal(installInput.conflictPolicy, 'rename')
  assert.deepEqual(installInput.targetAgents, ['codex'])
  assert.equal(installInput.spec.transport, 'stdio')
  assert.equal(installInput.spec.command, 'npx')
  assert.deepEqual(installInput.secrets, [
    { target: 'env', key: 'GITHUB_TOKEN', mode: 'envRef', value: 'GITHUB_TOKEN' }
  ])

  // 安装结果 + 持久重启横幅
  assert.ok(view.find({ text: 'Install results' }))
  assert.ok(view.find({ text: /Start a new session for Codex to pick up the new MCP config/ }))
  assert.ok(view.find({ text: /Start a new session \(restart the agent\) for Codex/ }))

  await view.press({ label: 'Dismiss restart notice' })
  assert.equal(view.find({ text: /Start a new session \(restart the agent\)/ }), null)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('install flow honours skip and overwrite, and never installs over an Orca-managed block', async () => {
  const { host, calls } = makeHost()
  const view = await mount(panel, { host })
  await view.select({ role: 'tablist' }, 'discover')

  // 默认 skip：仍会调用 install，由 Worker 按策略跳过冲突 Agent
  await view.press(button(view, 'Install / configure'))
  assert.equal(view.valueOf({ label: 'Conflict policy' }), 'skip')
  await view.press(button(view, 'Install'))
  assert.equal((lastInput(calls, 'mcp.install') as InstallPayload).conflictPolicy, 'skip')
  await view.press(button(view, 'Done'))

  // overwrite：明确提示“备份后覆盖”
  await view.press(button(view, 'Install / configure'))
  await view.select({ label: 'Conflict policy' }, 'overwrite')
  assert.ok(view.find({ text: 'Back up + overwrite' }))
  await view.press(button(view, 'Install'))
  assert.equal((lastInput(calls, 'mcp.install') as InstallPayload).conflictPolicy, 'overwrite')
  await view.unmount()
})

test('an Orca-managed conflict blocks the install button', async () => {
  const blockedPlan = (input: InstallPayload): PlanInstallOutput => ({
    items: [
      {
        agentId: 'codex',
        configPath: 'C:\\Users\\you\\.codex\\config.toml',
        requestedName: input.serverName,
        resolvedName: input.serverName,
        conflict: 'orca-managed',
        action: 'blocked',
        reason: '目标名称受 Orca 托管块保护，拒绝覆盖或修改',
        before: { transport: 'http', url: 'https://orca.local/mcp' },
        after: input.spec
      }
    ],
    hasConflicts: true,
    hasBlocked: true
  })
  const { host, calls } = makeHost({ plan: blockedPlan })
  const view = await mount(panel, { host })
  await view.select({ role: 'tablist' }, 'discover')
  await view.press(button(view, 'Install / configure'))

  assert.ok(view.find({ text: 'Orca-managed block' }))
  assert.ok(view.find({ text: exact('目标名称受 Orca 托管块保护，拒绝覆盖或修改') }))
  assert.ok(view.find({ text: /blocked target exists; install is disabled/ }))
  assert.equal(button(view, 'Install').disabled, true)
  assert.equal(calls.filter((call) => call.name === 'mcp.install').length, 0)
  await view.unmount()
})

test('manual add reuses the planInstall → install pipeline with env fields', async () => {
  const { host, calls } = makeHost()
  const view = await mount(panel, { host })
  await view.select({ role: 'tablist' }, 'discover')

  const manuals = view.findAll({ type: 'Collapsible', label: 'Manual add' })
  assert.equal(manuals.length, 1)
  await view.toggle(manuals[0]!)
  await view.press(button(view, 'Open manual add'))

  assert.ok(view.find({ text: 'Add MCP server manually' }))
  assert.equal(view.valueOf({ label: 'Transport' }), 'stdio')

  await view.type({ label: 'Server name' }, 'internal-db')
  await view.type({ label: 'Command' }, 'npx')
  await view.type({ label: 'Arguments (one per line)' }, '-y\n@acme/mcp-db')
  await view.type(view.findAll({ role: 'textbox', label: 'Key' })[0]!, 'LOG_LEVEL')
  await view.type(view.findAll({ role: 'textbox', label: 'Value' })[0]!, 'debug')
  await view.settled()

  const planInput = lastInput(calls, 'mcp.planInstall') as InstallPayload
  assert.equal(planInput.source, 'manual')
  assert.equal(planInput.sourceId, '')
  assert.equal(planInput.spec.transport, 'stdio')
  assert.equal(planInput.spec.command, 'npx')
  assert.deepEqual(planInput.spec.args, ['-y', '@acme/mcp-db'])
  assert.equal(planInput.spec.env?.LOG_LEVEL, 'debug')
  assert.ok(view.find({ text: 'Pre-check result' }))

  await view.press(button(view, 'Install'))
  const installInput = lastInput(calls, 'mcp.install') as InstallPayload
  assert.equal(installInput.serverName, 'internal-db')
  assert.equal(installInput.spec.command, 'npx')
  assert.deepEqual(installInput.targetAgents, ['codex'])
  assert.ok(view.find({ text: 'Install results' }))
  await view.unmount()
})

test('uninstall needs confirmation and drift entries need an explicit force', async () => {
  const { host, calls } = makeHost()
  const view = await mount(panel, { host })

  // 托管条目：二次确认
  await view.press(button(view, 'Uninstall', 'codex::github'))
  assert.ok(view.find({ text: /Uninstall\? The agent config file is backed up first\./ }))
  await view.press(button(view, 'Confirm uninstall'))
  assert.deepEqual(calls.find((call) => call.name === 'mcp.uninstall')?.input, {
    agentId: 'codex',
    serverName: 'github'
  })

  // 漂移条目：先给出警告，必须显式 force
  await view.press(button(view, 'Uninstall', 'cursor::postgres-local'))
  assert.ok(view.find({ text: /drifted from the managed config/ }))
  assert.equal(calls.filter((call) => call.name === 'mcp.uninstall').length, 1)
  await view.press(button(view, 'Force uninstall'))
  const uninstallInputs = calls
    .filter((call) => call.name === 'mcp.uninstall')
    .map((call) => call.input) as UninstallInput[]
  assert.equal(uninstallInputs.length, 2)
  assert.deepEqual(uninstallInputs[1], {
    agentId: 'cursor',
    serverName: 'postgres-local',
    force: true
  })

  // 卸载同样触发重启横幅
  assert.ok(view.find({ text: /Start a new session \(restart the agent\)/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('check updates opens the inline diff and applying it clears the update markers', async () => {
  const { host, calls } = makeHost()
  const view = await mount(panel, { host })

  await view.press(button(view, 'Check updates'))
  assert.ok(view.find({ text: 'Update check' }))
  assert.ok(view.find({ text: '1 available' }))
  // 唯一候选自动展开差异视图
  assert.ok(view.find({ text: /Current 0\.4\.1 → latest 0\.5\.0/ }))
  const diff = view.find({ role: 'grid', label: 'Update diff' })
  assert.ok(diff, 'update diff table')
  assert.ok(view.find({ role: 'status' }) && view.findAll({ text: 'Update available' }).length === 1)

  await view.press(button(view, 'Apply update'))
  const applyInput = calls.find((call) => call.name === 'mcp.applyUpdate')?.input as ApplyUpdateInput
  assert.equal(applyInput.agentId, 'codex')
  assert.equal(applyInput.serverName, 'github')
  assert.deepEqual(applyInput.secrets, [
    { target: 'env', key: 'GITHUB_TOKEN', mode: 'envRef', value: 'GITHUB_TOKEN' }
  ])

  assert.ok(view.find({ text: 'Updated to 0.5.0' }))
  assert.ok(view.find({ text: /Start a new session \(restart the agent\)/ }))
  // 已应用的候选不再显示为“有可用更新”
  assert.equal(view.find({ text: 'Update available' }), null)
  assert.equal(view.find({ text: 'Apply update' }), null)
  assert.ok(view.find({ text: 'Up to date' }))
  await view.unmount()
})

test('sources tab persists settings and restores a backup with confirmation', async () => {
  const { host, calls } = makeHost()
  const view = await mount(panel, { host })
  await view.select({ role: 'tablist' }, 'sources')

  assert.ok(view.find({ text: /4 backup records/ }))
  assert.ok(view.find({ text: 'Before install' }))
  assert.ok(view.find({ text: 'Before overwrite' }))

  // 设置开关
  await view.toggle({ role: 'switch', label: 'Enable Smithery' })
  assert.equal(view.valueOf({ role: 'switch', label: 'Enable Smithery' }), false)
  assert.deepEqual((lastInput(calls, 'mcp.updateSettings') as Partial<PluginSettings>), {
    enableSmithery: false
  })

  await view.select({ label: 'Default sort' }, 'popular')
  assert.deepEqual((lastInput(calls, 'mcp.updateSettings') as Partial<PluginSettings>), {
    defaultSort: 'popular'
  })

  await view.toggle({ role: 'checkbox', label: 'Cursor' })
  assert.deepEqual((lastInput(calls, 'mcp.updateSettings') as Partial<PluginSettings>), {
    defaultTargetAgents: ['codex', 'opencode']
  })

  // 备份恢复：二次确认后调用 restoreBackup
  await view.press(button(view, 'Restore', 'backup-1'))
  assert.ok(view.find({ text: /Restoring overwrites the current config/ }))
  await view.press(button(view, 'Confirm restore'))
  assert.deepEqual(calls.find((call) => call.name === 'mcp.restoreBackup')?.input, {
    backupId: 'backup-1'
  })
  assert.ok(view.find({ text: 'Restored (safety backup created)' }))
  assert.ok(view.find({ text: /Start a new session \(restart the agent\) for Codex/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('installed tab shows a failure state and recovers on retry', async () => {
  const { host } = makeHost({
    installedFailureOnce: hostError('action_failed', '配置目录不可读')
  })
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /Could not read local MCP configs/ }))
  assert.ok(view.find({ text: '配置目录不可读' }))

  await view.press(button(view, 'Retry'))
  assert.ok(view.find({ text: /6 installed · 3 managed/ }))
  assert.ok(view.find({ text: exact('C:\\Users\\you\\.codex\\config.toml') }))
  await view.unmount()
})

test('zh-CN locale renders Chinese copy', async () => {
  const { host } = makeHost()
  const view = await mount(panel, { host, locale: 'zh-CN' })

  assert.ok(view.find({ text: /统一管理 8 个本地编码 Agent/ }))
  assert.ok(view.find({ text: '托管' }), 'managed badge')
  assert.ok(view.find({ text: '已被本地修改' }), 'drift badge')
  assert.ok(view.find({ text: '当前活跃' }), 'active badge')
  assert.ok(view.find({ text: '刷新' }), 'refresh button')
  assert.ok(view.find({ text: '检查更新' }), 'check updates button')
  assert.ok(view.find({ text: /共 6 个服务器/ }), 'counts summary')
  await view.unmount()
})

test('P2 bridge section exports a global JSON snippet without refusals', async () => {
  const { host } = makeHost()
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /Per-agent installs write straight into/ }), 'scope note')
  const sections = view.findAll({ type: 'Collapsible', label: 'Global / Orca Settings (P2 bridge)' })
  assert.equal(sections.length, 1)
  await view.toggle(sections[0]!)

  const code = view.find({ type: 'Code' })
  assert.ok(code, 'snippet code block')
  assert.match(code.text, /mcpServers/)
  assert.match(code.text, /"command"/)

  await view.press(button(view, 'Export JSON snippet'))
  assert.equal(host.callsOf('files.saveAs').length, 1)
  assert.ok(view.find({ text: 'Exported' }))
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('secret write-mode switch clears env var name on literal and never leaks literal into envRef', async () => {
  const { host, calls } = makeHost()
  const view = await mount(panel, { host })
  await view.select({ role: 'tablist' }, 'discover')
  await view.press(button(view, 'Install / configure'))

  // 默认 envRef 值为 GITHUB_TOKEN
  assert.equal(view.valueOf({ label: 'Write mode' }), 'envRef')
  assert.equal(view.valueOf({ label: 'Env var name' }), 'GITHUB_TOKEN')

  // 切到 literal 时，自动清空变量名，避免误将 GITHUB_TOKEN 当密钥写入
  await view.select({ label: 'Write mode' }, 'literal')
  assert.equal(view.valueOf({ label: 'Value' }), '')

  // 填入明文密钥后再切回 envRef，明文密钥不得残留于明文输入框
  await view.type({ label: 'Value' }, 'ghp_super_secret_token')
  await view.select({ label: 'Write mode' }, 'envRef')
  assert.equal(view.valueOf({ label: 'Env var name' }), 'GITHUB_TOKEN')

  // rename 输入框修改时立即触发 planInstall 重算，无需按回车
  await view.select({ label: 'Conflict policy' }, 'rename')
  await view.type({ label: 'New name (optional)' }, 'github-custom')
  await view.settled()
  assert.equal((lastInput(calls, 'mcp.planInstall') as InstallPayload).renameTo, 'github-custom')
  assert.ok(view.find({ text: 'Will be written as github-custom' }))

  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('uninstalling a server clears stale update markers and manual add plans without env vars', async () => {
  const { host, calls } = makeHost()
  const view = await mount(panel, { host })

  // 先检查更新，出现 1 available 与 Update available
  await view.press(button(view, 'Check updates'))
  assert.ok(view.find({ text: '1 available' }))

  // 卸载 codex::github 后，过期的更新提示应被清除
  await view.press(button(view, 'Uninstall', 'codex::github'))
  await view.press(button(view, 'Confirm uninstall'))
  assert.equal(view.find({ text: '1 available' }), null)
  assert.ok(view.find({ text: 'Up to date' }))

  // 手动添加仅填名称与命令（不填 env）也自动触发 planInstall
  await view.select({ role: 'tablist' }, 'discover')
  const manuals = view.findAll({ type: 'Collapsible', label: 'Manual add' })
  await view.toggle(manuals[0]!)
  await view.press(button(view, 'Open manual add'))
  await view.type({ label: 'Server name' }, 'bare-cli')
  await view.type({ label: 'Command' }, 'uvx')
  await view.settled()
  assert.equal((lastInput(calls, 'mcp.planInstall') as InstallPayload).serverName, 'bare-cli')
  assert.equal((lastInput(calls, 'mcp.planInstall') as InstallPayload).spec.command, 'uvx')

  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('installer drawer renders inline inside Discover card and Manual add section rather than above Tabs', async () => {
  const { host } = makeHost()
  const view = await mount(panel, { host })
  await view.select({ role: 'tablist' }, 'discover')

  // 点击第一个结果卡的 Install / configure：抽屉必须在被点卡片内就地展开（路径包含该卡片 key）
  await view.press(button(view, 'Install / configure'))
  const catalogHeading = view.find({ text: 'Configure install' })
  assert.ok(catalogHeading, 'inline catalog drawer heading')
  assert.match(
    catalogHeading.path,
    /official-registry-io\.github\.github\/github-mcp-server/,
    'catalog drawer must render inline inside the clicked result card'
  )
  // 当前打开卡片的按钮切换为 Close installer
  assert.ok(view.find({ role: 'button', text: 'Close installer' }))

  // 切到 Installed 时显示紧凑提醒，点击 Return to installer 回到发现页
  await view.select({ role: 'tablist' }, 'installed')
  assert.ok(view.find({ text: /Install draft open:/ }))
  await view.press(button(view, 'Return to installer'))
  assert.ok(view.find({ text: 'Configure install' }))
  await view.press(button(view, 'Close installer'))
  assert.equal(view.find({ text: 'Configure install' }), null)

  // 点击 Open manual add：手动添加抽屉必须在 Collapsible(Manual add) 内就地展开
  const manuals = view.findAll({ type: 'Collapsible', label: 'Manual add' })
  await view.toggle(manuals[0]!)
  await view.press(button(view, 'Open manual add'))
  const manualHeading = view.find({ text: 'Add MCP server manually' })
  assert.ok(manualHeading, 'inline manual drawer heading')
  assert.ok(
    manualHeading.path.startsWith(`${manuals[0]!.path}/`),
    `manual drawer (${manualHeading.path}) must render inside Manual add section (${manuals[0]!.path})`
  )
  await view.press(button(view, 'Close manual add'))
  assert.equal(view.find({ text: 'Add MCP server manually' }), null)

  assert.deepEqual(view.errors, [])
  await view.unmount()
})
