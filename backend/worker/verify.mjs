import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import worker from './dist/worker.mjs'

async function request(send, method, headers = {}) {
  return send(new Request('https://api.legalviz.eu/mcp', {
    method: 'POST',
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', method, id: 1 }),
    signal: AbortSignal.timeout(10000),
  }))
}

async function catalogue(send) {
  const response = await request(send, 'tools/list')
  if (!response.ok || response.headers.get('x-legalviz-mcp') !== 'edge') throw new Error('Missing edge response')
  const data = (await response.text()).split('\n').find(line => line.startsWith('data: '))
  const tools = JSON.parse(data.slice(6)).result.tools
  if (!tools.length) throw new Error('Empty tool list')
  return tools
}

async function verifyDiscovery() {
  const response = await request(fetch, 'server/discover', {
    'mcp-method': 'server/discover', 'mcp-protocol-version': '2026-07-28',
  })
  if (response.headers.get('x-legalviz-mcp') !== 'edge' || response.status !== 400 ||
      (await response.json()).error?.code !== -32000) {
    throw new Error('Expected an unsupported discovery version to be rejected at the edge')
  }
}

const expected = await catalogue(request => worker.fetch(request))
for (let attempt = 1; attempt <= 8; attempt++) {
  try {
    if (!isDeepStrictEqual(await catalogue(fetch), expected)) throw new Error('Live MCP catalogue differs from build')
    await verifyDiscovery()
    console.log(`Verified ${expected.length} tools and unsupported discovery at the edge`)
    break
  } catch (error) {
    if (attempt === 8) throw error
    await delay(5000)
  }
}
