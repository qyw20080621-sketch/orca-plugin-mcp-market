import { assert, test } from 'orca/testing'
import { RegistryClient } from './registry.ts'
import type { FetchLike } from './types.ts'

test('queries Official MCP Registry v0.1 with search= and version=latest and parses packages + remotes', async () => {
  const requestedUrls: string[] = []
  const mockFetch: FetchLike = async (input) => {
    const url = String(input)
    requestedUrls.push(url)
    if (url.startsWith('https://registry.modelcontextprotocol.io/v0.1/servers?')) {
      return new Response(
        JSON.stringify({
          servers: [
            {
              server: {
                name: 'com.notion/mcp',
                title: 'Notion MCP',
                description: 'Official Notion workspace server',
                version: '1.2.0',
                repository: { url: 'https://github.com/makenotion/notion-mcp-server', source: 'github' },
                remotes: [
                  {
                    type: 'streamable-http',
                    url: 'https://mcp.notion.com/mcp',
                    headers: [
                      {
                        name: 'Authorization',
                        description: 'Bearer token',
                        isRequired: true,
                        isSecret: true,
                        value: 'Bearer {notion_token}'
                      }
                    ]
                  }
                ]
              },
              _meta: {
                'io.modelcontextprotocol.registry/official': {
                  status: 'active',
                  updatedAt: '2026-10-01T00:00:00Z'
                }
              }
            },
            {
              server: {
                name: 'io.github.example/fs',
                description: 'Local FS server',
                version: '0.4.1',
                packages: [
                  {
                    registryType: 'npm',
                    identifier: '@example/mcp-fs',
                    version: '0.4.1',
                    runtimeHint: 'npx',
                    runtimeArguments: [{ type: 'positional', value: '-y' }],
                    environmentVariables: [
                      { name: 'FS_API_KEY', isRequired: true, isSecret: true }
                    ]
                  }
                ]
              },
              _meta: {
                'io.modelcontextprotocol.registry/official': {
                  status: 'active'
                }
              }
            }
          ],
          metadata: { nextCursor: 'next-123' }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }

    if (url.startsWith('https://api.smithery.ai/servers')) {
      return new Response('Internal Server Error', { status: 500 })
    }

    throw new Error(`Unexpected URL: ${url}`)
  }

  const client = new RegistryClient(mockFetch)
  const res = await client.search(
    { query: 'notion', source: 'all', limit: 10 },
    { enableOfficialRegistry: true, enableSmithery: true }
  )

  const officialUrl = requestedUrls.find((u) => u.includes('registry.modelcontextprotocol.io'))
  assert.ok(officialUrl, 'should call Official MCP Registry')
  assert.ok(officialUrl.includes('search=notion'), 'must use search= query parameter')
  assert.ok(officialUrl.includes('version=latest'), 'must include version=latest')
  assert.ok(!officialUrl.includes('q=notion'), 'must NOT use q= parameter')

  assert.equal(res.items.length, 2)
  assert.equal(res.nextCursor, 'next-123')
  // Smithery 500 必须优雅降级为 warning 而不崩溃
  assert.equal(res.warnings.length, 1)
  assert.match(res.warnings[0], /Smithery/)

  const notion = res.items[0]
  assert.equal(notion.source, 'official-registry')
  assert.equal(notion.suggestedName, 'notion-mcp')
  assert.equal(notion.trust.namespace, 'com.notion')
  assert.equal(notion.trust.isReverseDnsNamespace, true)
  assert.equal(notion.trust.registryStatus, 'active')
  assert.equal(notion.trust.repositoryUrl, 'https://github.com/makenotion/notion-mcp-server')
  assert.equal(notion.hasRequiredSecrets, true)
  assert.deepEqual(notion.transportTypes, ['http'])
})

test('parses Smithery list + detail connections and filters client-side', async () => {
  const mockFetch: FetchLike = async (input) => {
    const url = String(input)
    if (url.includes('/servers?page=1&pageSize=100')) {
      return new Response(
        JSON.stringify({
          servers: [
            {
              qualifiedName: 'brave',
              namespace: 'brave',
              displayName: 'Brave Search',
              description: 'Search the web',
              verified: true,
              useCount: 87500,
              remote: true
            },
            {
              qualifiedName: 'github',
              namespace: 'github',
              displayName: 'GitHub',
              description: 'Repo tools',
              verified: true,
              useCount: 42000,
              remote: false
            }
          ]
        }),
        { status: 200 }
      )
    }
    if (url === 'https://api.smithery.ai/servers/brave') {
      return new Response(
        JSON.stringify({
          qualifiedName: 'brave',
          displayName: 'Brave Search',
          description: 'Search the web',
          verified: true,
          useCount: 87500,
          remote: true,
          deploymentUrl: 'https://brave.run.tools',
          connections: [
            {
              type: 'http',
              deploymentUrl: 'https://brave.run.tools',
              configSchema: {
                required: ['braveApiKey'],
                properties: {
                  braveApiKey: { type: 'string', title: 'Brave API Key' }
                }
              }
            }
          ]
        }),
        { status: 200 }
      )
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const client = new RegistryClient(mockFetch)
  const res = await client.search(
    { query: 'brave', source: 'smithery' },
    { enableOfficialRegistry: false, enableSmithery: true }
  )
  assert.equal(res.items.length, 1)
  assert.equal(res.items[0].sourceId, 'brave')
  assert.equal(res.items[0].trust.verifiedOnSmithery, true)
  assert.equal(res.items[0].trust.useCount, 87500)

  const detail = await client.getServerDetails('smithery', 'brave')
  assert.equal(detail.transports.length, 1)
  assert.equal(detail.transports[0].spec.url, 'https://brave.run.tools')
  assert.equal(detail.transports[0].fields[0].isSecret, true)
  assert.equal(detail.transports[0].fields[0].required, true)
})

test('parses pypi and oci packages from Official MCP Registry v0.1', async () => {
  const mockFetch: FetchLike = async () =>
    new Response(
      JSON.stringify({
        server: {
          name: 'io.github.org/multi',
          version: '0.5.0',
          packages: [
            {
              registryType: 'pypi',
              identifier: 'mcp-server-git',
              packageArguments: [{ type: 'named', name: '--repository', value: '/repo' }]
            },
            {
              registryType: 'oci',
              identifier: 'ghcr.io/org/mcp-tool:0.5.0'
            }
          ]
        }
      }),
      { status: 200 }
    )

  const client = new RegistryClient(mockFetch)
  const details = await client.getServerDetails('official-registry', 'io.github.org/multi')
  assert.equal(details.transports.length, 2)
  assert.equal(details.transports[0].spec.command, 'uvx')
  assert.deepEqual(details.transports[0].spec.args, ['mcp-server-git', '--repository', '/repo'])
  assert.equal(details.transports[1].spec.command, 'docker')
  assert.deepEqual(details.transports[1].spec.args, ['run', '-i', '--rm', 'ghcr.io/org/mcp-tool:0.5.0'])
})

test('merges Official Registry before Smithery deterministically under relevance sort regardless of latency', async () => {
  const mockFetch: FetchLike = async (input) => {
    const url = String(input)
    if (url.includes('registry.modelcontextprotocol.io')) {
      await new Promise((r) => setTimeout(r, 35))
      return new Response(
        JSON.stringify({
          servers: [
            {
              server: {
                name: 'com.official/demo',
                title: 'Official Demo',
                version: '1.0.0',
                remotes: [{ type: 'streamable-http', url: 'https://official.example.com/mcp' }]
              }
            }
          ]
        }),
        { status: 200 }
      )
    }
    return new Response(
      JSON.stringify({
        servers: [
          {
            qualifiedName: 'smithery-demo',
            displayName: 'Smithery Demo',
            description: 'demo',
            remote: true
          }
        ]
      }),
      { status: 200 }
    )
  }

  const client = new RegistryClient(mockFetch)
  const out = await client.search(
    { query: 'demo', source: 'all', sort: 'relevance', limit: 10 },
    { enableOfficialRegistry: true, enableSmithery: true }
  )
  assert.equal(out.items.length, 2)
  assert.equal(out.items[0].source, 'official-registry')
  assert.equal(out.items[1].source, 'smithery')
})
