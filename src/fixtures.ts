// 供 `orca plugin check` 与面板测试共用的一组真实感 mock 数据（不触碰任何真实用户配置）。
import type {
  BackupRecord,
  CatalogServerDetails,
  CatalogServerSummary,
  CheckUpdatesOutput,
  InstallPayload,
  InstallPlanItem,
  ListInstalledOutput,
  PlanInstallOutput,
  PluginSettings,
  SearchOutput
} from './protocol.ts'

export const settingsFixture: PluginSettings = {
  enableOfficialRegistry: true,
  enableSmithery: true,
  defaultSort: 'relevance',
  defaultConflictPolicy: 'skip',
  defaultTargetAgents: ['codex', 'cursor', 'opencode']
}

/** 8 个 Agent 全量分组：托管 / 漂移 / Orca 全局 / 手动四种归属 + 一个解析失败隔离。 */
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
            updatedAt: Date.now() - 3_600_000
          },
          {
            agentId: 'codex',
            name: 'orca-global',
            ownership: 'orca',
            config: { transport: 'http', url: 'https://orca.local/mcp' },
            hasSecrets: false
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
            version: '1.2.0'
          },
          {
            agentId: 'cursor',
            name: 'handwritten-sse',
            ownership: 'manual',
            config: { transport: 'sse', url: 'https://internal.example.com/sse' },
            hasSecrets: false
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
            hasSecrets: false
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
            version: '2.1.0'
          }
        ]
      },
      {
        agentId: 'antigravity',
        displayName: 'Antigravity',
        format: 'json',
        configPath: 'C:\\Users\\you\\.gemini\\config\\mcp_config.json',
        exists: true,
        entries: []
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
    totalInstalled: 6,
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

/** 备份记录：覆盖 install / overwrite / update / restore 四种原因。 */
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
