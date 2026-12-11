// 供 `orca plugin check` 与面板测试共用的一组真实感 mock 数据（不触碰任何真实用户配置）。
import type {
  AgentId,
  AgentInstallScanResult,
  BackupRecord,
  CatalogServerDetails,
  CatalogServerSummary,
  CheckUpdatesOutput,
  ExportGlobalJsonInput,
  ExportGlobalJsonOutput,
  InstallResultItem,
  InstallPayload,
  InstallPlanItem,
  InstalledMcpEntry,
  ListInstalledOutput,
  McpServerConfigSpec,
  PlanInstallOutput,
  PluginSettings,
  SearchOutput,
  SyncInput,
  SyncOutput
} from './protocol.ts'

export const settingsFixture: PluginSettings = {
  enableOfficialRegistry: true,
  enableSmithery: true,
  defaultSort: 'relevance',
  defaultConflictPolicy: 'skip',
  defaultTargetAgents: ['codex', 'cursor', 'opencode']
}

/**
 * 8 个 Agent 全量分组：托管 / 漂移 / Orca 全局 / 手动四种归属 + 一个解析失败隔离。
 * `github` 同时存在于 codex / cursor / antigravity，用于验证跨 Agent 分布摘要与同步抽屉。
 */
export function installedFixture(): ListInstalledOutput {
  return {
    agents: [
      {
        agentId: 'codex',
        displayName: 'Codex',
        format: 'toml',
        configPath: 'C:\\Users\\you\\.codex\\config.toml',
        exists: true,
        entries: [
          {
            agentId: 'codex',
            name: 'github',
            ownership: 'mcp-market',
            config: {
              transport: 'stdio',
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
              env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' }
            },
            hasSecrets: true,
            source: 'official-registry',
            sourceId: 'io.github.github/github-mcp-server',
            version: '0.4.1',
            installedAt: Date.now() - 86_400_000,
            updatedAt: Date.now() - 3_600_000,
            configFingerprint: 'fp-github-stdio-01'
          },
          {
            agentId: 'codex',
            name: 'orca-global',
            ownership: 'orca',
            config: { transport: 'http', url: 'https://orca.local/mcp' },
            hasSecrets: false,
            configFingerprint: 'fp-orca-global-00'
          }
        ]
      },
      {
        agentId: 'grok',
        displayName: 'Grok',
        format: 'toml',
        configPath: 'C:\\Users\\you\\.grok\\config.toml',
        exists: true,
        entries: []
      },
      {
        agentId: 'cursor',
        displayName: 'Cursor',
        format: 'json',
        configPath: 'C:\\Users\\you\\.cursor\\mcp.json',
        exists: true,
        entries: [
          {
            agentId: 'cursor',
            name: 'postgres-local',
            ownership: 'mcp-market-modified',
            config: { transport: 'stdio', command: 'uvx', args: ['mcp-server-postgres'] },
            hasSecrets: false,
            source: 'smithery',
            sourceId: 'exa/postgres',
            version: '1.2.0',
            configFingerprint: 'fp-postgres-drift-42'
          },
          {
            agentId: 'cursor',
            name: 'handwritten-sse',
            ownership: 'manual',
            config: { transport: 'sse', url: 'https://internal.example.com/sse' },
            hasSecrets: false,
            configFingerprint: 'fp-manual-sse-11'
          },
          {
            // 与 codex::github 完全一致的手写副本：验证“已存在·一致”与 JSON 兜底比较
            agentId: 'cursor',
            name: 'github',
            ownership: 'manual',
            config: {
              transport: 'stdio',
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
              env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' }
            },
            hasSecrets: true
          }
        ]
      },
      {
        agentId: 'opencode',
        displayName: 'OpenCode',
        format: 'json',
        configPath: 'C:\\Users\\you\\.config\\opencode\\opencode.json',
        exists: true,
        entries: [
          {
            agentId: 'opencode',
            name: 'sqlite-tools',
            ownership: 'manual',
            config: { transport: 'stdio', command: 'bunx', args: ['mcp-sqlite', './data.db'] },
            hasSecrets: false,
            configFingerprint: 'fp-sqlite-manual-31'
          }
        ]
      },
      {
        agentId: 'codebuddy',
        displayName: 'CodeBuddy',
        format: 'json',
        configPath: 'C:\\Users\\you\\.codebuddy\\.mcp.json',
        exists: false,
        entries: []
      },
      {
        agentId: 'copilot',
        displayName: 'GitHub Copilot',
        format: 'json',
        configPath: 'C:\\Users\\you\\.copilot\\mcp-config.json',
        exists: true,
        entries: [
          {
            agentId: 'copilot',
            name: 'exa',
            ownership: 'mcp-market',
            config: { transport: 'http', url: 'https://mcp.exa.ai/mcp', headers: { 'x-api-key': '***REDACTED***' } },
            hasSecrets: true,
            source: 'smithery',
            sourceId: 'exa/exa',
            version: '2.1.0',
            configFingerprint: 'fp-exa-remote-21'
          }
        ]
      },
      {
        agentId: 'antigravity',
        displayName: 'Antigravity',
        format: 'json',
        configPath: 'C:\\Users\\you\\.gemini\\config\\mcp_config.json',
        exists: true,
        entries: [
          {
            // 同名但传输方式不同：验证“已存在·有差异”与“对齐差异副本”预置
            agentId: 'antigravity',
            name: 'github',
            ownership: 'manual',
            config: { transport: 'http', url: 'https://api.githubcopilot.com/mcp/' },
            hasSecrets: false,
            configFingerprint: 'fp-github-http-77'
          }
        ]
      },
      {
        agentId: 'dsh',
        displayName: 'DSH',
        format: 'yaml',
        configPath: 'C:\\Users\\you\\.dsh\\profiles\\acp\\cordis.patch.yml',
        exists: true,
        entries: [],
        parseError: 'YAML 解析失败（第 3 行）：重复的键 mcpServers'
      }
    ],
    activeHint: {
      workspaceName: 'mcp-market-v1',
      runningAgents: [
        {
          agent: 'codex',
          mappedAgentId: 'codex',
          state: 'working',
          title: 'stage-2 panel worker'
        }
      ]
    },
    totalInstalled: 8,
    managedCount: 3
  }
}

/** 空环境：用于核对空状态渲染。 */
export function emptyInstalledFixture(): ListInstalledOutput {
  return {
    agents: installedFixture().agents.map((agent) => ({
      agentId: agent.agentId,
      displayName: agent.displayName,
      format: agent.format,
      configPath: agent.configPath,
      exists: false,
      entries: []
    })),
    activeHint: null,
    totalInstalled: 0,
    managedCount: 0
  }
}

/** 检索结果：覆盖官方注册表 / Smithery、反向域名命名空间、验证、热度与告警。 */
export function searchFixture(): SearchOutput {
  const items: CatalogServerSummary[] = [
    {
      source: 'official-registry',
      sourceId: 'io.github.github/github-mcp-server',
      suggestedName: 'github',
      title: 'GitHub MCP Server',
      description: '读取仓库、Issue 与 Pull Request 的官方 GitHub MCP 服务器。',
      version: '0.4.1',
      transportTypes: ['stdio', 'http'],
      trust: {
        namespace: 'io.github.github',
        isReverseDnsNamespace: true,
        registryStatus: 'active',
        repositoryUrl: 'https://github.com/github/github-mcp-server',
        useCount: 128
      },
      hasRequiredSecrets: true
    },
    {
      source: 'smithery',
      sourceId: 'exa/exa',
      suggestedName: 'exa',
      title: 'Exa Search',
      description: '神经检索 API，适合代码与网页检索场景。',
      version: '2.1.0',
      transportTypes: ['http'],
      trust: {
        namespace: 'exa',
        isReverseDnsNamespace: false,
        registryStatus: 'active',
        websiteUrl: 'https://exa.ai',
        verifiedOnSmithery: true,
        useCount: 4821
      },
      hasRequiredSecrets: true
    },
    {
      source: 'official-registry',
      sourceId: 'com.example/files',
      suggestedName: 'files',
      title: 'Local Files',
      description: '受限目录内的文件读写工具。',
      version: null,
      transportTypes: ['stdio'],
      trust: {
        namespace: 'com.example',
        isReverseDnsNamespace: true,
        registryStatus: 'deprecated',
        repositoryUrl: 'https://github.com/example/files-mcp'
      },
      hasRequiredSecrets: false
    }
  ]
  return {
    items,
    nextCursor: 'cursor-page-2',
    warnings: ['Smithery 触发限流（429），本次结果可能不完整。']
  }
}

/** 单服务器详情：stdio + remote HTTP 两种传输，各带一个敏感字段。 */
export function detailsFixture(): CatalogServerDetails {
  return {
    source: 'official-registry',
    sourceId: 'io.github.github/github-mcp-server',
    suggestedName: 'github',
    title: 'GitHub MCP Server',
    description: '读取仓库、Issue 与 Pull Request 的官方 GitHub MCP 服务器。',
    version: '0.4.1',
    transportTypes: ['stdio', 'http'],
    trust: {
      namespace: 'io.github.github',
      isReverseDnsNamespace: true,
      registryStatus: 'active',
      repositoryUrl: 'https://github.com/github/github-mcp-server'
    },
    hasRequiredSecrets: true,
    transports: [
      {
        id: 'stdio-npx',
        label: 'npx (stdio)',
        transport: 'stdio',
        spec: {
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github']
        },
        fields: [
          {
            target: 'env',
            key: 'GITHUB_TOKEN',
            description: 'GitHub 个人访问令牌（repo 权限）',
            required: true,
            isSecret: true,
            suggestedEnvVar: 'GITHUB_TOKEN'
          }
        ],
        packageType: 'npm',
        packageIdentifier: '@modelcontextprotocol/server-github'
      },
      {
        id: 'remote-http',
        label: 'Remote HTTP',
        transport: 'http',
        spec: { transport: 'http', url: 'https://api.githubcopilot.com/mcp/' },
        fields: [
          {
            target: 'header',
            key: 'Authorization',
            description: 'Bearer 令牌',
            required: true,
            isSecret: true,
            valueTemplate: 'Bearer {value}',
            suggestedEnvVar: 'GITHUB_TOKEN'
          }
        ],
        packageType: 'remote'
      }
    ]
  }
}

/** 备份记录：覆盖 install / overwrite / update / restore / sync / move 六种原因。 */
export function backupsFixture(): BackupRecord[] {
  const now = Date.now()
  return [
    {
      id: 'backup-1',
      agentId: 'codex',
      targetPath: 'C:\\Users\\you\\.codex\\config.toml',
      serverName: 'github',
      reason: 'install',
      existedBefore: true,
      createdAt: now - 7_200_000
    },
    {
      id: 'backup-2',
      agentId: 'cursor',
      targetPath: 'C:\\Users\\you\\.cursor\\mcp.json',
      serverName: 'postgres-local',
      reason: 'overwrite',
      existedBefore: true,
      createdAt: now - 3_600_000
    },
    {
      id: 'backup-3',
      agentId: 'copilot',
      targetPath: 'C:\\Users\\you\\.copilot\\mcp-config.json',
      serverName: 'exa',
      reason: 'update',
      existedBefore: true,
      createdAt: now - 900_000
    },
    {
      id: 'backup-4',
      agentId: 'codex',
      targetPath: 'C:\\Users\\you\\.codex\\config.toml',
      serverName: 'github',
      reason: 'restore',
      existedBefore: false,
      createdAt: now - 300_000
    },
    {
      id: 'backup-5',
      agentId: 'antigravity',
      targetPath: 'C:\\Users\\you\\.gemini\\config\\mcp_config.json',
      serverName: 'github',
      reason: 'sync',
      existedBefore: true,
      createdAt: now - 120_000
    },
    {
      id: 'backup-6',
      agentId: 'cursor',
      targetPath: 'C:\\Users\\you\\.cursor\\mcp.json',
      serverName: 'github',
      reason: 'move',
      existedBefore: true,
      createdAt: now - 60_000
    }
  ]
}

/** 更新检查：1 个有变更（含 diff 与敏感字段），1 个已最新。 */
export function updatesFixture(): CheckUpdatesOutput {
  return {
    candidates: [
      {
        agentId: 'codex',
        serverName: 'github',
        source: 'official-registry',
        sourceId: 'io.github.github/github-mcp-server',
        currentVersion: '0.4.1',
        latestVersion: '0.5.0',
        hasChanges: true,
        diff: [
          { field: 'version', before: '0.4.1', after: '0.5.0' },
          { field: 'args', before: '["-y","@modelcontextprotocol/server-github"]', after: '["-y","@modelcontextprotocol/server-github@0.5.0"]' },
          { field: 'env', before: '["GITHUB_TOKEN"]', after: '["GITHUB_TOKEN","GITHUB_HOST"]' }
        ],
        latestOption: detailsFixture().transports[0],
        warnings: ['新版本新增可选环境变量 GITHUB_HOST']
      },
      {
        agentId: 'copilot',
        serverName: 'exa',
        source: 'smithery',
        sourceId: 'exa/exa',
        currentVersion: '2.1.0',
        latestVersion: '2.1.0',
        hasChanges: false,
        diff: []
      }
    ],
    warnings: []
  }
}

/** 预检查结果模拟：按目标 Agent 与冲突策略给出动作（codex 命中手动条目，其余可新建）。 */
export function planFixture(input: InstallPayload): PlanInstallOutput {
  const items: InstallPlanItem[] = input.targetAgents.map((agentId) => {
    const configPath =
      agentId === 'codex'
        ? 'C:\\Users\\you\\.codex\\config.toml'
        : agentId === 'cursor'
          ? 'C:\\Users\\you\\.cursor\\mcp.json'
          : `C:\\Users\\you\\.${agentId}\\mcp.json`
    const conflict = agentId === 'codex' ? 'exists-manual' : 'none'
    const policy = input.conflictPolicy ?? 'skip'
    const resolvedName =
      conflict === 'none'
        ? input.serverName
        : policy === 'rename'
          ? (input.renameTo ?? `${input.serverName}-2`)
          : input.serverName
    const action: InstallPlanItem['action'] =
      conflict === 'none' ? 'create' : policy === 'skip' ? 'skip' : policy === 'rename' ? 'rename' : 'overwrite'
    return {
      agentId,
      configPath,
      requestedName: input.serverName,
      resolvedName,
      conflict,
      action,
      ...(conflict === 'none'
        ? {}
        : {
            reason:
              action === 'skip'
                ? '存在手动配置（按策略跳过）'
                : action === 'rename'
                  ? `将安装为 "${resolvedName}"`
                  : '将先备份原文件后覆盖写入'
          }),
      before:
        conflict === 'none'
          ? null
          : { transport: 'stdio', command: 'legacy-handwritten-server' },
      after: input.spec
    }
  })
  return {
    items,
    hasConflicts: items.some((item) => item.conflict !== 'none'),
    hasBlocked: false
  }
}

// ---------------------------------------------------------------- 有状态 mock Worker 请求

const SECRET_KEY_RE =
  /(?:api[_-]?key|token|secret|password|passphrase|authorization|bearer|credential|private[_-]?key|access[_-]?key|cookie|x-api-key)/i

function sanitizeEnvVarName(key: string): string {
  const cleaned = key
    .trim()
    .replace(/^\$\{/, '')
    .replace(/\}$/, '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .toUpperCase()
  return !cleaned || /^[0-9]/.test(cleaned) ? `MCP_${cleaned || 'SECRET'}` : cleaned
}

function isEnvRefExpression(value: string): boolean {
  return /^\s*(?:(?:Bearer|Token|Basic|ApiKey|Api-Key)\s+)?\$\{[A-Za-z_][A-Za-z0-9_]*\}\s*$/i.test(
    value
  )
}

/** 与 Worker 的 `redactSpecForGlobalExport` 对齐：明文敏感值改写成 `${VAR}` 占位符。 */
function redactForExport(
  spec: McpServerConfigSpec,
  includeSecrets: boolean
): { spec: McpServerConfigSpec; redactedEnvVars: string[] } {
  if (includeSecrets) return { spec, redactedEnvVars: [] }
  const redactedEnvVars = new Set<string>()
  const out: McpServerConfigSpec = { transport: spec.transport }
  if (spec.command !== undefined) out.command = spec.command
  if (spec.args && spec.args.length > 0) out.args = [...spec.args]
  if (spec.env && Object.keys(spec.env).length > 0) {
    const nextEnv: Record<string, string> = {}
    for (const [key, value] of Object.entries(spec.env)) {
      if (SECRET_KEY_RE.test(key) && value && !isEnvRefExpression(value)) {
        const varName = sanitizeEnvVarName(key)
        nextEnv[key] = /^Bearer\s+/i.test(value) ? `Bearer \${${varName}}` : `\${${varName}}`
        redactedEnvVars.add(varName)
      } else {
        nextEnv[key] = value
      }
    }
    out.env = nextEnv
  }
  if (spec.url !== undefined) out.url = spec.url
  if (spec.headers && Object.keys(spec.headers).length > 0) {
    const nextHeaders: Record<string, string> = {}
    for (const [key, value] of Object.entries(spec.headers)) {
      if (SECRET_KEY_RE.test(key) && value && !isEnvRefExpression(value)) {
        const varName = sanitizeEnvVarName(key)
        nextHeaders[key] = /^Bearer\s+/i.test(value) ? `Bearer \${${varName}}` : `\${${varName}}`
        redactedEnvVars.add(varName)
      } else {
        nextHeaders[key] = value
      }
    }
    out.headers = nextHeaders
  }
  return { spec: out, redactedEnvVars: [...redactedEnvVars] }
}

/** 与 Worker 的 `toGlobalJsonServerEntry` 对齐的标准全局条目形态。 */
function toGlobalJsonEntry(spec: McpServerConfigSpec): Record<string, unknown> {
  if (spec.transport === 'stdio') {
    return {
      command: spec.command ?? '',
      ...(spec.args && spec.args.length > 0 ? { args: [...spec.args] } : {}),
      ...(spec.env && Object.keys(spec.env).length > 0 ? { env: { ...spec.env } } : {})
    }
  }
  return {
    url: spec.url ?? '',
    type: spec.transport,
    ...(spec.headers && Object.keys(spec.headers).length > 0 ? { headers: { ...spec.headers } } : {})
  }
}

function canonicalizeGlobalJsonEntry(entry: Record<string, unknown>): string {
  const sortMap = (value: unknown): Record<string, unknown> | undefined => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const pairs = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b)
    )
    return pairs.length > 0 ? Object.fromEntries(pairs) : undefined
  }
  const normalized: Record<string, unknown> = {}
  if (typeof entry.command === 'string') {
    normalized.command = entry.command
    if (Array.isArray(entry.args) && entry.args.length > 0) normalized.args = entry.args
    const env = sortMap(entry.env)
    if (env) normalized.env = env
  } else {
    normalized.url = entry.url ?? ''
    normalized.type = entry.type ?? 'http'
    const headers = sortMap(entry.headers)
    if (headers) normalized.headers = headers
  }
  return JSON.stringify(normalized)
}

function recomputeTotals(state: ListInstalledOutput): void {
  const entries = state.agents.flatMap((agent) => agent.entries)
  state.totalInstalled = entries.length
  state.managedCount = entries.filter(
    (entry) => entry.ownership === 'mcp-market' || entry.ownership === 'mcp-market-modified'
  ).length
}

function agentIn(
  state: ListInstalledOutput,
  agentId: AgentId
): AgentInstallScanResult | undefined {
  return state.agents.find((agent) => agent.agentId === agentId)
}

/**
 * 在给定已安装列表上模拟 `mcp.sync`：按冲突策略写入目标 Agent，可选迁移移除来源。
 * 供 `orca plugin check` 场景与面板测试注入有状态行为。
 */
export function syncInstalledState(input: SyncInput, state: ListInstalledOutput): SyncOutput {
  const sourceAgent = agentIn(state, input.fromAgentId)
  const source = sourceAgent?.entries.find((entry) => entry.name === input.serverName)
  if (!sourceAgent || !source) {
    throw new Error(`在 ${input.fromAgentId} 中未找到 MCP 条目 "${input.serverName}"`)
  }
  const policy = input.conflictPolicy ?? 'skip'
  const targets = [...new Set(input.targetAgents)].filter((id) => id !== input.fromAgentId)
  if (targets.length === 0) {
    return {
      results: [
        {
          agentId: input.fromAgentId,
          serverName: source.name,
          status: 'skipped',
          conflict: 'none',
          error: '目标仅包含来源自身，已跳过'
        }
      ],
      sourceRemoved: false,
      sourceBackupId: null,
      sourceRemovalMessage: input.removeSource ? '未向其他 Agent 写入，已保留原条目' : null,
      requiresRestartAgents: []
    }
  }

  const results: InstallResultItem[] = []
  const requiresRestartAgents: AgentId[] = []

  for (const agentId of targets) {
    const agent = agentIn(state, agentId)
    if (!agent) continue
    const existing = agent.entries.find((entry) => entry.name === source.name)
    let resolvedName = source.name
    if (existing && existing.ownership === 'orca' && policy !== 'rename') {
      results.push({
        agentId,
        serverName: source.name,
        status: 'blocked',
        conflict: 'orca-managed',
        error: '目标名称受 Orca 托管块保护，拒绝覆盖或修改'
      })
      continue
    }
    if (existing && policy === 'skip') {
      results.push({
        agentId,
        serverName: source.name,
        status: 'skipped',
        conflict: 'exists-manual'
      })
      continue
    }
    if (existing && policy === 'rename') {
      resolvedName = input.renameTo?.trim() || `${source.name}-2`
      if (agent.entries.some((entry) => entry.name === resolvedName)) {
        results.push({
          agentId,
          serverName: resolvedName,
          status: 'skipped',
          conflict: 'exists-manual'
        })
        continue
      }
    }
    agent.entries = agent.entries.filter((entry) => entry.name !== resolvedName)
    const copy: InstalledMcpEntry = {
      ...source,
      agentId,
      name: resolvedName,
      ownership: 'mcp-market',
      source: source.source ?? 'manual',
      sourceId: source.sourceId ?? source.name,
      version: source.version ?? null,
      installedAt: Date.now(),
      updatedAt: Date.now()
    }
    agent.entries.push(copy)
    results.push({
      agentId,
      serverName: resolvedName,
      status: 'installed',
      conflict: existing ? 'exists-manual' : 'none',
      backupId: `backup-sync-${agentId}`
    })
    requiresRestartAgents.push(agentId)
  }

  let sourceRemoved = false
  let sourceBackupId: string | null = null
  let sourceRemovalMessage: string | null = null

  if (input.removeSource) {
    if (source.ownership === 'orca') {
      throw new Error(`条目 "${source.name}" 属于 Orca 托管配置，禁止迁移移除`)
    }
    if (source.ownership === 'mcp-market-modified' && !input.forceRemoveSource) {
      throw new Error(
        `条目 "${source.name}" 已被外部修改（哈希漂移），如需在迁移后移除来源请传 forceRemoveSource: true`
      )
    }
    const hasFailed = results.some((item) => item.status === 'failed' || item.status === 'blocked')
    const hasInstalled = results.some((item) => item.status === 'installed')
    if (hasFailed) {
      sourceRemovalMessage = '部分目标 Agent 写入失败或被阻止，已保留来源条目'
    } else if (!hasInstalled) {
      sourceRemovalMessage = '没有目标 Agent 完成写入（均已跳过），已保留来源条目'
    } else {
      sourceAgent.entries = sourceAgent.entries.filter((entry) => entry.name !== input.serverName)
      sourceRemoved = true
      sourceBackupId = `backup-move-${input.fromAgentId}`
      if (!requiresRestartAgents.includes(input.fromAgentId)) {
        requiresRestartAgents.push(input.fromAgentId)
      }
    }
  }

  recomputeTotals(state)
  return {
    results,
    sourceRemoved,
    sourceBackupId,
    sourceRemovalMessage,
    requiresRestartAgents
  }
}

/** 在给定已安装列表上模拟 `mcp.exportGlobalJson`（含 ${VAR} 脱敏与同名冲突重命名）。 */
export function exportGlobalJsonFrom(
  input: ExportGlobalJsonInput,
  state: ListInstalledOutput
): ExportGlobalJsonOutput {
  const mcpServers: Record<string, Record<string, unknown>> = {}
  const canonicalByKey = new Map<string, string>()
  const redactedEnvVars = new Set<string>()
  const conflicts: string[] = []
  const warnings: string[] = []

  for (const selection of input.selections) {
    const entry = agentIn(state, selection.agentId)?.entries.find(
      (item) => item.name === selection.serverName
    )
    if (!entry) {
      warnings.push(`在 ${selection.agentId} 中未找到条目 "${selection.serverName}"，已跳过`)
      continue
    }
    const redaction = redactForExport(entry.config, input.includeSecrets === true)
    for (const varName of redaction.redactedEnvVars) redactedEnvVars.add(varName)
    const entryObject = toGlobalJsonEntry(redaction.spec)
    const canonical = canonicalizeGlobalJsonEntry(entryObject)

    if (!Object.prototype.hasOwnProperty.call(mcpServers, entry.name)) {
      mcpServers[entry.name] = entryObject
      canonicalByKey.set(entry.name, canonical)
      continue
    }
    if (canonicalByKey.get(entry.name) === canonical) continue

    let uniqueName = `${entry.name}-${selection.agentId}`
    let suffix = 2
    while (
      Object.prototype.hasOwnProperty.call(mcpServers, uniqueName) &&
      canonicalByKey.get(uniqueName) !== canonical
    ) {
      uniqueName = `${entry.name}-${selection.agentId}-${suffix++}`
    }
    if (!Object.prototype.hasOwnProperty.call(mcpServers, uniqueName)) {
      mcpServers[uniqueName] = entryObject
      canonicalByKey.set(uniqueName, canonical)
    }
    conflicts.push(`${entry.name} (${selection.agentId} -> ${uniqueName})`)
    warnings.push(
      `条目 "${entry.name}" 在 ${selection.agentId} 上的配置与已选配置存在差异，已重命名为 "${uniqueName}"`
    )
  }

  return {
    jsonText: JSON.stringify({ mcpServers }, null, 2),
    serverCount: Object.keys(mcpServers).length,
    hasRedactedSecrets: redactedEnvVars.size > 0,
    redactedEnvVars: [...redactedEnvVars],
    conflicts,
    warnings
  }
}

export interface StatefulInstalledMock {
  'mcp.listInstalled': () => ListInstalledOutput
  'mcp.sync': (input: SyncInput) => SyncOutput
  'mcp.exportGlobalJson': (input: ExportGlobalJsonInput) => ExportGlobalJsonOutput
  'mcp.uninstall': (input: { agentId: AgentId; serverName: string; force?: boolean }) => {
    removed: boolean
    agentId: AgentId
    serverName: string
    backupId?: string
    reason?: string
    requiresRestartAgents: AgentId[]
  }
}

/**
 * 有状态的已安装列表 mock：`mcp.sync` 会真实改动内存中的列表（含来源迁移），
 * `mcp.exportGlobalJson` 基于当下的列表生成，因此 Check 场景与面板测试可以复用同一份数据。
 */
export function statefulInstalledMock(): StatefulInstalledMock {
  const state = installedFixture()

  return {
    'mcp.listInstalled': () => state,
    'mcp.sync': (input: SyncInput) => syncInstalledState(input, state),
    'mcp.exportGlobalJson': (input: ExportGlobalJsonInput) => exportGlobalJsonFrom(input, state),
    'mcp.uninstall': (input) => {
      const agent = agentIn(state, input.agentId)
      const entry = agent?.entries.find((item) => item.name === input.serverName)
      if (!agent || !entry) {
        return {
          removed: false,
          agentId: input.agentId,
          serverName: input.serverName,
          reason: '条目不存在',
          requiresRestartAgents: []
        }
      }
      agent.entries = agent.entries.filter((item) => item.name !== input.serverName)
      recomputeTotals(state)
      return {
        removed: true,
        agentId: input.agentId,
        serverName: input.serverName,
        backupId: `backup-uninstall-${input.agentId}`,
        requiresRestartAgents: [input.agentId]
      }
    }
  }
}
