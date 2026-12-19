import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import worker from './dist/worker.mjs'

// This runs in the deployment job with only Node and the generated module.
const revision = '2026-07-28'
async function request(send, method, modern) {
  const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' }
  const body = { jsonrpc: '2.0', method, id: 1 }
  if (modern) {
    headers['mcp-method'] = method
    headers['mcp-protocol-version'] = revision
    body.params = { _meta: {
      'io.modelcontextprotocol/protocolVersion': revision,
      'io.modelcontextprotocol/clientCapabilities': {},
    } }
  }
  const response = await send(new Request('https://api.legalviz.eu/mcp', {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  }))
  if (!response.ok || response.headers.get('x-legalviz-mcp') !== 'edge') throw new Error(`Missing edge response for ${method}`)
  const text = await response.text()
  const data = modern ? text : text.split('\n').find(line => line.startsWith('data: '))?.slice(6)
  const { result, id } = JSON.parse(data)
  if (id !== body.id || !result) throw new Error(`Invalid response for ${method}`)
  return result
}

async function metadata(send) {
  const discovery = await request(send, 'server/discover', true)
  const modern = await request(send, 'tools/list', true)
  const legacy = await request(send, 'tools/list', false)
  if (!discovery.supportedVersions?.includes(revision) || !modern.tools?.length || !legacy.tools?.length) {
    throw new Error('Missing discovery revision or tool catalogue')
  }
  return { discovery, modern, legacy }
}

const expected = await metadata(request => worker.fetch(request))
for (let attempt = 1; attempt <= 8; attempt++) {
  try {
    if (!isDeepStrictEqual(await metadata(fetch), expected)) throw new Error('Live MCP metadata differs from build')
    console.log(`Verified ${expected.modern.tools.length} tools, modern discovery and legacy listing at the edge`)
    break
  } catch (error) {
    if (attempt === 8) throw error
    await delay(5000)
  }
}
