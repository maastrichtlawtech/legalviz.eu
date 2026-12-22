import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import worker from './dist/worker.mjs'

// This runs in the deployment job with only Node and the generated module.
const revision = '2026-07-28'
async function request(send, method, modern) {
  const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' }
  const body = { jsonrpc: '2.0', method, id: 1 }
  if (method === 'initialize') {
    body.params = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'legalviz-check', version: '1' } }
  }
  if (modern) {
    headers['mcp-method'] = method
    headers['mcp-protocol-version'] = revision
    body.params = { _meta: {
      'io.modelcontextprotocol/protocolVersion': revision,
      'io.modelcontextprotocol/clientCapabilities': {},
    } }
    if (method === 'subscriptions/listen') body.params.notifications = { toolsListChanged: true }
  }
  const response = await send(new Request('https://api.legalviz.eu/mcp', {
    method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
  }))
  if (response.headers.get('x-legalviz-mcp') !== 'edge') throw new Error(`Missing edge response for ${method}`)
  if (modern && method === 'ping') return modernPingError(response, body.id)
  if (!response.ok) throw new Error(`Unexpected HTTP ${response.status} for ${method}`)
  const text = await response.text()
  if (method === 'subscriptions/listen') return subscriptionFrames(text, body.id)
  const data = modern ? text : text.split('\n').find(line => line.startsWith('data: '))?.slice(6)
  const { result, id } = JSON.parse(data)
  if (id !== body.id || !result) throw new Error(`Invalid response for ${method}`)
  return result
}

async function modernPingError(response, requestId) {
  const { error, id } = await response.json()
  if (response.status !== 404 || id !== requestId || error?.code !== -32601) throw new Error('Unexpected modern ping response')
  return error
}

function subscriptionFrames(text, id) {
  const frames = text.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
  const [ack, end] = frames
  if (frames.length !== 2 || ack.method !== 'notifications/subscriptions/acknowledged' ||
      !isDeepStrictEqual(ack.params.notifications, {}) || end.id !== id || end.result?.resultType !== 'complete') {
    throw new Error('Expected an empty, completed edge subscription')
  }
  return frames
}

async function verifyPreflight(send) {
  const requested = 'content-type,x-legalviz-client'
  const response = await send(new Request('https://api.legalviz.eu/api/meta', {
    method: 'OPTIONS', signal: AbortSignal.timeout(10000),
    headers: {
      Origin: 'https://legalviz.eu',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': requested,
    },
  }))
  const headers = response.headers
  if (response.status !== 204 || headers.get('x-legalviz-mcp') !== 'edge' ||
      headers.get('access-control-allow-origin') !== '*' ||
      headers.get('access-control-allow-headers') !== requested ||
      !headers.get('access-control-allow-methods')?.split(',').includes('GET')) {
    throw new Error('Expected REST preflight at the edge')
  }
}

async function apiHomepage(send) {
  const root = await send(new Request('https://api.legalviz.eu/', { signal: AbortSignal.timeout(10000) }))
  if (root.status !== 200 || root.headers.get('x-legalviz-mcp') !== 'edge') throw new Error('Missing API homepage at the edge')
  return root.json()
}

async function verifyDiscoveryPaths(send) {
  for (const path of ['/.well-known/mcp/server-card/mcp', '/openapi.json', '/swagger.json', '/manifest.json']) {
    const response = await send(new Request(new URL(path, 'https://api.legalviz.eu'), {
      signal: AbortSignal.timeout(10000),
    }))
    if (response.status !== 404 || response.headers.get('x-legalviz-mcp') !== 'edge') {
      throw new Error(`Expected the missing ${path} to be handled at the edge`)
    }
  }
}

async function metadata(send) {
  const homepage = await apiHomepage(send)
  const ping = await request(send, 'ping', true)
  await request(send, 'ping', false)
  const discovery = await request(send, 'server/discover', true)
  const init = await request(send, 'initialize', false)
  if (discovery.capabilities?.tools?.listChanged !== false || init.capabilities?.tools?.listChanged !== false) {
    throw new Error('Tool-list notifications must be disabled')
  }
  const subscription = await request(send, 'subscriptions/listen', true)
  const modern = await request(send, 'tools/list', true)
  const legacy = await request(send, 'tools/list', false)
  await verifyPreflight(send)
  await verifyDiscoveryPaths(send)
  if (!discovery.supportedVersions?.includes(revision) || !modern.tools?.length || !legacy.tools?.length) {
    throw new Error('Missing discovery revision or tool catalogue')
  }
  return { homepage, ping, discovery, init, subscription, modern, legacy }
}

const expected = await metadata(request => worker.fetch(request))
for (let attempt = 1; attempt <= 8; attempt++) {
  try {
    if (!isDeepStrictEqual(await metadata(fetch), expected)) throw new Error('Live MCP metadata differs from build')
    console.log(`Verified API homepage, ${expected.modern.tools.length} tools, both ping formats, subscription completion and REST preflight at the edge`)
    break
  } catch (error) {
    if (attempt === 8) throw error
    await delay(5000)
  }
}
