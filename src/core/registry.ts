import type {
  CatalogServerDetails,
  CatalogServerSummary,
  CatalogTransportOption,
  McpFieldDescriptor,
  McpServerConfigSpec,
  SearchInput,
  SearchOutput,
  SortMode,
  TransportKind
} from '../protocol.ts'
import { isLikelySecretKey, sanitizeEnvVarName } from './secrets.ts'
import type { FetchLike } from './types.ts'

const OFFICIAL_REGISTRY_BASE = 'https://registry.modelcontextprotocol.io/v0.1'
const SMITHERY_API_BASE = 'https://api.smithery.ai'
const DEFAULT_TIMEOUT_MS = 10_000
const SMITHERY_CACHE_TTL_MS = 3 * 60_000

interface OfficialArgument {
  type?: string
  name?: string
  value?: string
  default?: string
  isRequired?: boolean
}

interface OfficialEnvVar {
  name?: string
  description?: string
  isRequired?: boolean
  isSecret?: boolean
  default?: string
}

interface OfficialHeader {
  name?: string
  description?: string
  isRequired?: boolean
  isSecret?: boolean
  value?: string
  default?: string
}

interface OfficialPackage {
  registryType?: string
  identifier?: string
  version?: string
  runtimeHint?: string
  transport?: { type?: string }
  runtimeArguments?: OfficialArgument[]
  packageArguments?: OfficialArgument[]
  environmentVariables?: OfficialEnvVar[]
}

interface OfficialRemote {
  type?: string
  url?: string
  headers?: OfficialHeader[]
}

interface OfficialServerObject {
  name?: string
  title?: string
  description?: string
  version?: string
  websiteUrl?: string
  repository?: { url?: string; source?: string }
  icons?: { src?: string }[]
  packages?: OfficialPackage[]
  remotes?: OfficialRemote[]
}

interface OfficialServerWrapper {
  server?: OfficialServerObject
  _meta?: {
    'io.modelcontextprotocol.registry/official'?: {
      status?: string
      updatedAt?: string
      publishedAt?: string
      isLatest?: boolean
    }
  }
}

interface SmitheryListItem {
  qualifiedName?: string
  namespace?: string
  displayName?: string
  description?: string
  iconUrl?: string
  verified?: boolean
  useCount?: number
  remote?: boolean
  homepage?: string
  createdAt?: string
}

interface SmitheryConnection {
  type?: string
  deploymentUrl?: string
  stdioFunction?: string
  command?: string
  args?: string[]
  configSchema?: {
    required?: string[]
    properties?: Record<
      string,
      {
        type?: string
        title?: string
        description?: string
        default?: unknown
      }
    >
  }
}

interface SmitheryDetailResponse {
  qualifiedName?: string
  displayName?: string
  description?: string
  iconUrl?: string
  verified?: boolean
  useCount?: number
  remote?: boolean
  deploymentUrl?: string
  homepage?: string
  connections?: SmitheryConnection[]
}

export function deriveSuggestedServerName(rawName: string): string {
  const parts = rawName.split('/')
  const ns = parts.length > 1 ? parts[0] : ''
  const tail = parts.length > 1 ? parts.slice(1).join('-') : rawName
  const genericTails = new Set(['mcp', 'server', 'mcp-server', 'official'])
  let base = tail
  if (genericTails.has(tail.toLowerCase()) && ns) {
    const nsSegs = ns.split('.').filter(Boolean)
    const brand = nsSegs[nsSegs.length - 1] ?? ns
    base = `${brand}-${tail}`
  }
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return slug || 'mcp-server'
}

function extractOfficialArgs(args?: OfficialArgument[]): string[] {
  if (!Array.isArray(args)) return []
  const out: string[] = []
  for (const a of args) {
    if (a.type === 'named' && a.name) {
      out.push(a.name)
      if (a.value) out.push(a.value)
      else if (a.default) out.push(a.default)
    } else if (a.value) {
      out.push(a.value)
    } else if (a.default) {
      out.push(a.default)
    }
  }
  return out
}

function buildPackageTransportOption(pkg: OfficialPackage, idx: number): CatalogTransportOption | null {
  if (!pkg.identifier) return null
  const regType = (pkg.registryType || 'npm').toLowerCase()
  const runtimeArgs = extractOfficialArgs(pkg.runtimeArguments)
  const packageArgs = extractOfficialArgs(pkg.packageArguments)

  let command = pkg.runtimeHint || ''
  let args: string[] = []
  let packageType: CatalogTransportOption['packageType'] = 'npm'

  if (regType === 'npm') {
    command = command || 'npx'
    const baseRuntime = runtimeArgs.length > 0 ? runtimeArgs : command === 'npx' ? ['-y'] : []
    const pkgRef = pkg.version ? `${pkg.identifier}@${pkg.version}` : pkg.identifier
    args = [...baseRuntime, pkgRef, ...packageArgs]
    packageType = 'npm'
  } else if (regType === 'pypi') {
    command = command || 'uvx'
    args = [...runtimeArgs, pkg.identifier, ...packageArgs]
    packageType = 'pypi'
  } else if (regType === 'oci') {
    command = command || 'docker'
    const baseDocker = runtimeArgs.length > 0 ? runtimeArgs : ['run', '-i', '--rm']
    args = [...baseDocker, pkg.identifier, ...packageArgs]
    packageType = 'oci'
  } else {
    command = command || 'npx'
    args = [...runtimeArgs, pkg.identifier, ...packageArgs]
  }

  const fields: McpFieldDescriptor[] = []
  const defaultEnv: Record<string, string> = {}

  for (const envVar of pkg.environmentVariables ?? []) {
    if (!envVar.name) continue
    const isSecret = Boolean(envVar.isSecret) || isLikelySecretKey(envVar.name)
    fields.push({
      target: 'env',
      key: envVar.name,
      ...(envVar.description !== undefined ? { description: envVar.description } : {}),
      required: Boolean(envVar.isRequired),
      isSecret,
      ...(envVar.default !== undefined ? { defaultValue: envVar.default } : {}),
      suggestedEnvVar: envVar.name
    })
    if (!isSecret && envVar.default !== undefined) {
      defaultEnv[envVar.name] = envVar.default
    }
  }

  const spec: McpServerConfigSpec = {
    transport: 'stdio',
    command,
    ...(args.length > 0 ? { args } : {}),
    ...(Object.keys(defaultEnv).length > 0 ? { env: defaultEnv } : {})
  }

  return {
    id: `pkg-${regType}-${idx}`,
    label: `${regType.toUpperCase()} (${command} ${pkg.identifier})`,
    transport: 'stdio',
    spec,
    fields,
    packageType,
    packageIdentifier: pkg.identifier
  }
}

function buildRemoteTransportOption(remote: OfficialRemote, idx: number): CatalogTransportOption | null {
  if (!remote.url) return null
  const transport: TransportKind = remote.type === 'sse' ? 'sse' : 'http'
  const fields: McpFieldDescriptor[] = []
  const defaultHeaders: Record<string, string> = {}

  for (const h of remote.headers ?? []) {
    if (!h.name) continue
    const isSecret = Boolean(h.isSecret) || isLikelySecretKey(h.name)
    fields.push({
      target: 'header',
      key: h.name,
      ...(h.description !== undefined ? { description: h.description } : {}),
      required: Boolean(h.isRequired),
      isSecret,
      ...(h.default !== undefined ? { defaultValue: h.default } : {}),
      ...(h.value !== undefined ? { valueTemplate: h.value } : {}),
      suggestedEnvVar: sanitizeEnvVarName(h.name)
    })
    if (!isSecret && h.default !== undefined) {
      defaultHeaders[h.name] = h.default
    }
  }

  return {
    id: `remote-${transport}-${idx}`,
    label: `${transport.toUpperCase()} (${remote.url})`,
    transport,
    spec: {
      transport,
      url: remote.url,
      ...(Object.keys(defaultHeaders).length > 0 ? { headers: defaultHeaders } : {})
    },
    fields,
    packageType: 'remote'
  }
}

export function parseOfficialWrapper(wrapper: OfficialServerWrapper): CatalogServerDetails | null {
  const srv = wrapper.server
  if (!srv || !srv.name) return null
  const meta = wrapper._meta?.['io.modelcontextprotocol.registry/official']
  const namespace = srv.name.includes('/') ? srv.name.split('/')[0] : srv.name

  const transports: CatalogTransportOption[] = [];
  (srv.packages ?? []).forEach((pkg, i) => {
    const opt = buildPackageTransportOption(pkg, i)
    if (opt) transports.push(opt)
  });
  (srv.remotes ?? []).forEach((rem, i) => {
    const opt = buildRemoteTransportOption(rem, i)
    if (opt) transports.push(opt)
  })

  const transportTypes = Array.from(new Set(transports.map((t) => t.transport)))
  const hasRequiredSecrets = transports.some((t) =>
    t.fields.some((f) => f.isSecret && f.required)
  )

  const updatedAt = meta?.updatedAt ?? meta?.publishedAt
  const iconUrl = srv.icons?.[0]?.src

  return {
    source: 'official-registry',
    sourceId: srv.name,
    suggestedName: deriveSuggestedServerName(srv.name),
    title: srv.title || srv.name,
    description: srv.description || '',
    version: srv.version ?? null,
    transportTypes: transportTypes.length > 0 ? transportTypes : ['stdio'],
    trust: {
      namespace,
      isReverseDnsNamespace: namespace.includes('.'),
      ...(meta?.status !== undefined ? { registryStatus: meta.status } : {}),
      ...(srv.repository?.url !== undefined ? { repositoryUrl: srv.repository.url } : {}),
      ...(srv.websiteUrl !== undefined ? { websiteUrl: srv.websiteUrl } : {})
    },
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(iconUrl !== undefined ? { iconUrl } : {}),
    hasRequiredSecrets,
    transports
  }
}

function summarizeDetails(details: CatalogServerDetails): CatalogServerSummary {
  return {
    source: details.source,
    sourceId: details.sourceId,
    suggestedName: details.suggestedName,
    title: details.title,
    description: details.description,
    version: details.version,
    transportTypes: details.transportTypes,
    trust: details.trust,
    ...(details.updatedAt !== undefined ? { updatedAt: details.updatedAt } : {}),
    ...(details.iconUrl !== undefined ? { iconUrl: details.iconUrl } : {}),
    hasRequiredSecrets: details.hasRequiredSecrets
  }
}

export function parseSmitheryListItem(item: SmitheryListItem): CatalogServerSummary | null {
  if (!item.qualifiedName) return null
  const ns = item.namespace || item.qualifiedName.split('/')[0] || item.qualifiedName
  return {
    source: 'smithery',
    sourceId: item.qualifiedName,
    suggestedName: deriveSuggestedServerName(item.qualifiedName),
    title: item.displayName || item.qualifiedName,
    description: item.description || '',
    version: null,
    transportTypes: item.remote ? ['http'] : ['stdio'],
    trust: {
      namespace: ns,
      isReverseDnsNamespace: ns.includes('.'),
      ...(item.homepage !== undefined ? { websiteUrl: item.homepage } : {}),
      verifiedOnSmithery: Boolean(item.verified),
      ...(typeof item.useCount === 'number' ? { useCount: item.useCount } : {})
    },
    ...(item.createdAt !== undefined ? { updatedAt: item.createdAt } : {}),
    ...(item.iconUrl !== undefined ? { iconUrl: item.iconUrl } : {}),
    hasRequiredSecrets: false
  }
}

export function parseSmitheryDetail(detail: SmitheryDetailResponse): CatalogServerDetails | null {
  if (!detail.qualifiedName) return null
  const ns = detail.qualifiedName.split('/')[0] || detail.qualifiedName
  const transports: CatalogTransportOption[] = []

  const conns = detail.connections ?? []
  conns.forEach((conn, idx) => {
    const isRemoteConn =
      conn.type === 'http' ||
      conn.type === 'sse' ||
      Boolean(conn.deploymentUrl) ||
      (!conn.command && Boolean(detail.deploymentUrl))
    const isStdioConn = conn.type === 'stdio' || (!isRemoteConn && Boolean(conn.command))
    const fields: McpFieldDescriptor[] = []
    const requiredSet = new Set(conn.configSchema?.required ?? [])
    const props = conn.configSchema?.properties ?? {}
    for (const [key, prop] of Object.entries(props)) {
      const envKey = sanitizeEnvVarName(key)
      const desc = prop.description || prop.title
      fields.push({
        target: isStdioConn ? 'env' : 'header',
        key: isStdioConn ? envKey : key,
        ...(desc !== undefined ? { description: desc } : {}),
        required: requiredSet.has(key),
        isSecret: isLikelySecretKey(key) || isLikelySecretKey(prop.title || ''),
        ...(prop.default !== undefined ? { defaultValue: String(prop.default) } : {}),
        suggestedEnvVar: envKey
      })
    }

    if (isRemoteConn) {
      const url = conn.deploymentUrl || detail.deploymentUrl || ''
      if (!url) return
      const transport: TransportKind = conn.type === 'sse' ? 'sse' : 'http'
      transports.push({
        id: `smithery-${transport}-${idx}`,
        label: `Smithery ${transport.toUpperCase()} (${url})`,
        transport,
        spec: { transport, url },
        fields,
        packageType: 'remote'
      })
    } else if (conn.command) {
      transports.push({
        id: `smithery-stdio-${idx}`,
        label: `Smithery STDIO (${conn.command})`,
        transport: 'stdio',
        spec: {
          transport: 'stdio',
          command: conn.command,
          ...(conn.args && conn.args.length > 0 ? { args: conn.args } : {})
        },
        fields
      })
    }
  })

  if (transports.length === 0 && detail.deploymentUrl) {
    transports.push({
      id: 'smithery-http-default',
      label: `Smithery HTTP (${detail.deploymentUrl})`,
      transport: 'http',
      spec: { transport: 'http', url: detail.deploymentUrl },
      fields: [],
      packageType: 'remote'
    })
  }

  const transportTypes = Array.from(new Set(transports.map((t) => t.transport)))
  const hasRequiredSecrets = transports.some((t) => t.fields.some((f) => f.isSecret && f.required))

  return {
    source: 'smithery',
    sourceId: detail.qualifiedName,
    suggestedName: deriveSuggestedServerName(detail.qualifiedName),
    title: detail.displayName || detail.qualifiedName,
    description: detail.description || '',
    version: null,
    transportTypes: transportTypes.length > 0 ? transportTypes : detail.remote ? ['http'] : ['stdio'],
    trust: {
      namespace: ns,
      isReverseDnsNamespace: ns.includes('.'),
      ...(detail.homepage !== undefined ? { websiteUrl: detail.homepage } : {}),
      verifiedOnSmithery: Boolean(detail.verified),
      ...(typeof detail.useCount === 'number' ? { useCount: detail.useCount } : {})
    },
    ...(detail.iconUrl !== undefined ? { iconUrl: detail.iconUrl } : {}),
    hasRequiredSecrets,
    transports
  }
}

function sortItems(items: CatalogServerSummary[], sort: SortMode): CatalogServerSummary[] {
  if (sort === 'relevance') return items
  const copy = items.slice()
  if (sort === 'popular') {
    copy.sort((a, b) => (b.trust.useCount ?? -1) - (a.trust.useCount ?? -1))
  } else if (sort === 'updated') {
    copy.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
  } else if (sort === 'name') {
    copy.sort((a, b) => a.title.localeCompare(b.title))
  }
  return copy
}

export class RegistryClient {
  private readonly fetchFn: FetchLike
  private smitheryCache: { fetchedAt: number; items: CatalogServerSummary[] } | null = null

  constructor(fetchFn: FetchLike = fetch) {
    this.fetchFn = fetchFn
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
    try {
      const res = await this.fetchFn(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal
      })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`)
      }
      return (await res.json()) as T
    } finally {
      clearTimeout(timer)
    }
  }

  async searchOfficial(params: {
    query?: string
    limit: number
    cursor?: string
  }): Promise<{ items: CatalogServerSummary[]; nextCursor?: string }> {
    const url = new URL(`${OFFICIAL_REGISTRY_BASE}/servers`)
    url.searchParams.set('version', 'latest')
    url.searchParams.set('limit', String(params.limit))
    if (params.query && params.query.trim()) {
      url.searchParams.set('search', params.query.trim())
    }
    if (params.cursor) {
      url.searchParams.set('cursor', params.cursor)
    }

    const data = await this.fetchJson<{
      servers?: OfficialServerWrapper[]
      metadata?: { nextCursor?: string }
    }>(url.toString())

    const items: CatalogServerSummary[] = []
    for (const wrapper of data.servers ?? []) {
      const parsed = parseOfficialWrapper(wrapper)
      if (parsed) items.push(summarizeDetails(parsed))
    }

    return {
      items,
      nextCursor: data.metadata?.nextCursor
    }
  }

  async fetchOfficialDetails(sourceId: string): Promise<CatalogServerDetails> {
    const encoded = encodeURIComponent(sourceId)
    try {
      const wrapper = await this.fetchJson<OfficialServerWrapper>(
        `${OFFICIAL_REGISTRY_BASE}/servers/${encoded}/versions/latest`
      )
      const parsed = parseOfficialWrapper(wrapper)
      if (parsed) return parsed
    } catch {
      // 某些服务端名在单点接口不可用时回退 search 精确匹配
    }

    const searchRes = await this.fetchJson<{ servers?: OfficialServerWrapper[] }>(
      `${OFFICIAL_REGISTRY_BASE}/servers?search=${encodeURIComponent(sourceId)}&version=latest&limit=20`
    )
    const exact = (searchRes.servers ?? []).find((w) => w.server?.name === sourceId)
    const parsed = exact ? parseOfficialWrapper(exact) : null
    if (!parsed) {
      throw new Error(`未在 Official MCP Registry 中找到 "${sourceId}"`)
    }
    return parsed
  }

  async searchSmithery(params: {
    query?: string
    page: number
    limit: number
  }): Promise<{ items: CatalogServerSummary[]; nextPage?: number }> {
    // 注意：实测 api.smithery.ai/servers?q= 返回 500 且 ?search= 被忽略，因此拉取热门列表后本地过滤
    const q = (params.query ?? '').trim().toLowerCase()
    const now = Date.now()
    let pool: CatalogServerSummary[]

    if (!q && params.page > 1) {
      const data = await this.fetchJson<{
        servers?: SmitheryListItem[]
        pagination?: { currentPage?: number; totalPages?: number }
      }>(`${SMITHERY_API_BASE}/servers?page=${params.page}&pageSize=${params.limit}`)
      const items = (data.servers ?? [])
        .map(parseSmitheryListItem)
        .filter((x): x is CatalogServerSummary => x !== null)
      const hasMore =
        (data.pagination?.currentPage ?? params.page) < (data.pagination?.totalPages ?? params.page)
      return { items, nextPage: hasMore ? params.page + 1 : undefined }
    }

    if (this.smitheryCache && now - this.smitheryCache.fetchedAt < SMITHERY_CACHE_TTL_MS) {
      pool = this.smitheryCache.items
    } else {
      const data = await this.fetchJson<{ servers?: SmitheryListItem[] }>(
        `${SMITHERY_API_BASE}/servers?page=1&pageSize=100`
      )
      pool = (data.servers ?? [])
        .map(parseSmitheryListItem)
        .filter((x): x is CatalogServerSummary => x !== null)
      this.smitheryCache = { fetchedAt: now, items: pool }
    }

    if (!q) {
      return {
        items: pool.slice(0, params.limit),
        nextPage: pool.length >= params.limit ? 2 : undefined
      }
    }

    const filtered = pool.filter(
      (item) =>
        item.sourceId.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
    )
    return { items: filtered.slice(0, params.limit) }
  }

  async fetchSmitheryDetails(sourceId: string): Promise<CatalogServerDetails> {
    const data = await this.fetchJson<SmitheryDetailResponse>(
      `${SMITHERY_API_BASE}/servers/${encodeURIComponent(sourceId)}`
    )
    const parsed = parseSmitheryDetail(data)
    if (!parsed) {
      throw new Error(`未在 Smithery 中找到 "${sourceId}"`)
    }
    return parsed
  }

  async search(
    input: SearchInput,
    options: { enableOfficialRegistry: boolean; enableSmithery: boolean }
  ): Promise<SearchOutput> {
    const sourceFilter = input.source ?? 'all'
    const sort = input.sort ?? 'relevance'
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 50)
    const warnings: string[] = []
    let officialItems: CatalogServerSummary[] = []
    let smitheryItems: CatalogServerSummary[] = []
    let nextCursor: string | undefined
    let nextPage: number | undefined

    const wantOfficial =
      options.enableOfficialRegistry &&
      (sourceFilter === 'all' || sourceFilter === 'official-registry')
    const wantSmithery =
      options.enableSmithery && (sourceFilter === 'all' || sourceFilter === 'smithery')

    const tasks: Promise<void>[] = []

    if (wantOfficial) {
      tasks.push(
        this.searchOfficial({ query: input.query, limit, cursor: input.cursor })
          .then((res) => {
            officialItems = res.items
            nextCursor = res.nextCursor
          })
          .catch((err) => {
            warnings.push(`Official MCP Registry 查询失败: ${(err as Error).message}`)
          })
      )
    }

    if (wantSmithery) {
      tasks.push(
        this.searchSmithery({ query: input.query, page: input.page ?? 1, limit })
          .then((res) => {
            smitheryItems = res.items
            nextPage = res.nextPage
          })
          .catch((err) => {
            warnings.push(`Smithery 不可用（已优雅降级）: ${(err as Error).message}`)
          })
      )
    }

    await Promise.all(tasks)
    const items = [...officialItems, ...smitheryItems]

    return {
      items: sortItems(items, sort),
      ...(nextCursor ? { nextCursor } : {}),
      ...(nextPage ? { nextPage } : {}),
      warnings
    }
  }

  async getServerDetails(
    source: 'official-registry' | 'smithery',
    sourceId: string
  ): Promise<CatalogServerDetails> {
    if (source === 'official-registry') {
      return this.fetchOfficialDetails(sourceId)
    }
    return this.fetchSmitheryDetails(sourceId)
  }
}
