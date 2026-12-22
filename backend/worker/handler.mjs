// Self-contained so the build can emit a single ES module for the dashboard.
export function createWorker({ homepage, init, catalogue, versions, modern }, origin = fetch) {
  const discovery = new Set([
    '/openapi.json', '/swagger.json', '/manifest.json',
    '/.well-known/mcp/server-card/mcp',
    '/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource',
    '/.well-known/openid-configuration',
    '/.well-known/oauth-protected-resource/mcp', '/mcp/.well-known/oauth-protected-resource',
    '/.well-known/oauth-authorization-server/mcp', '/.well-known/openid-configuration/mcp',
    '/mcp/.well-known/openid-configuration',
  ])

  function reply(kind, status, body = null, headers = {}) {
    // Only fixed labels. Never log client data, request IDs or tool arguments.
    console.log(JSON.stringify({ mcpEdge: kind, status }))
    return new Response(body, { status, headers: {
      'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store',
      'X-LegalViz-MCP': 'edge', ...headers,
    } })
  }

  // Inspect a bounded copy, retaining the original bytes for Railway, including
  // for chunked requests with no Content-Length. Never buffer a tool response.
  async function inspect(request) {
    const limit = 100 * 1024
    if (!request.body || Number(request.headers.get('content-length')) > limit) return null
    const reader = request.clone().body.getReader()
    const decoder = new TextDecoder()
    let bytes = 0
    let text = ''
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) return JSON.parse(text + decoder.decode())
        bytes += value.byteLength
        if (bytes > limit) return null
        text += decoder.decode(value, { stream: true })
      }
    } catch {
      return null
    } finally {
      void reader.cancel().catch(() => {})
    }
  }

  // Match the global cors() middleware in backend/server.js.
  function preflight(headers, kind) {
    const requested = headers.get('access-control-request-headers')
    return reply(kind, 204, null, {
      'Access-Control-Allow-Methods': 'GET,HEAD,PUT,PATCH,POST,DELETE',
      ...(requested && { 'Access-Control-Allow-Headers': requested }),
      'Access-Control-Expose-Headers': 'X-Law-Source',
      Vary: 'Access-Control-Request-Headers',
    })
  }

  function apiRoot(request) {
    if (request.method === 'OPTIONS') return preflight(request.headers, 'rest-preflight')
    if (!['GET', 'HEAD'].includes(request.method)) return origin(request)
    return reply('homepage', 200, request.method === 'HEAD' ? null : JSON.stringify(homepage), {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Expose-Headers': 'X-Law-Source',
    })
  }

  return { async fetch(request) {
    const { hostname, pathname } = new URL(request.url)
    const { method, headers } = request
    if (hostname === 'api.legalviz.eu' && pathname === '/') return apiRoot(request)
    if (hostname === 'api.legalviz.eu' && pathname === '/robots.txt' && ['GET', 'HEAD'].includes(method)) {
      return reply('robots', 200, method === 'HEAD' ? null : 'User-agent: *\nDisallow: /\n', {
        'Content-Type': 'text/plain; charset=utf-8',
      })
    }
    if (hostname === 'api.legalviz.eu' && discovery.has(pathname)) {
      if (method === 'OPTIONS') return preflight(headers, 'rest-preflight')
      if (method === 'GET' || method === 'HEAD') return reply('discovery', 404)
    }
    if (hostname === 'api.legalviz.eu' && pathname.startsWith('/api/')) {
      return method === 'OPTIONS' ? preflight(headers, 'rest-preflight') : origin(request)
    }
    if (pathname !== '/mcp' && pathname !== '/mcp/') return origin(request)
    if (method === 'OPTIONS') return preflight(headers, 'preflight')
    if (['GET', 'HEAD', 'DELETE'].includes(method)) {
      return reply('stateless', 405, method === 'HEAD' ? null : JSON.stringify({
        jsonrpc: '2.0', id: null, error: {
          code: -32000, message: 'Method not allowed. This MCP endpoint is stateless; use POST.',
        },
      }), { Allow: 'POST, OPTIONS', 'Content-Type': 'application/json' })
    }
    if (!canInspect(method, headers)) return origin(request)
    return handleMessage(request, await inspect(request))
  } }

  function canInspect(method, headers) {
    const accept = headers.get('accept') || ''
    return method === 'POST' && !headers.has('content-encoding') &&
      accept.includes('application/json') && accept.includes('text/event-stream') &&
      headers.get('content-type')?.split(';')[0].trim() === 'application/json'
  }

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
  }

  function validClient(client) {
    return typeof client?.name === 'string' && typeof client.version === 'string'
  }

  function validInit(params) {
    return typeof params?.protocolVersion === 'string' && isObject(params.capabilities) && validClient(params.clientInfo)
  }

  function validEnvelope(meta, version) {
    if (meta?.['io.modelcontextprotocol/protocolVersion'] !== version) return false
    const client = meta['io.modelcontextprotocol/clientInfo']
    return isObject(meta['io.modelcontextprotocol/clientCapabilities']) && (client === undefined || validClient(client))
  }

  function validFilter(filter) {
    if (!isObject(filter)) return false
    for (const key of ['toolsListChanged', 'promptsListChanged', 'resourcesListChanged']) {
      if (filter[key] !== undefined && typeof filter[key] !== 'boolean') return false
    }
    const resources = filter.resourceSubscriptions
    return resources === undefined || (Array.isArray(resources) && resources.every(uri => typeof uri === 'string'))
  }

  // Match the SDK's empty subscription: acknowledge no events, then send the
  // terminal result so clients can distinguish completion from a dropped SSE.
  function finishSubscription(id, filter) {
    if (!validFilter(filter)) {
      const error = { code: -32602, message: "Invalid params: 'notifications' is required and must be a valid SubscriptionFilter" }
      return reply('subscriptions/listen', 200, JSON.stringify({ jsonrpc: '2.0', error, id }), { 'Content-Type': 'application/json' })
    }
    const stamp = { 'io.modelcontextprotocol/subscriptionId': id }
    const ack = { jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: { notifications: {}, _meta: stamp } }
    const result = { resultType: 'complete', _meta: { ...stamp, 'io.modelcontextprotocol/serverInfo': init.serverInfo } }
    const body = [ack, { jsonrpc: '2.0', id, result }].map(message => `event: message\ndata: ${JSON.stringify(message)}\n\n`).join('')
    return reply('subscriptions/listen', 200, body, { 'Content-Type': 'text/event-stream' })
  }

  // Leave header mismatches, unfamiliar envelopes and tool calls to the SDK.
  function handleModern(request, { id, method, params }, version) {
    if (!['server/discover', 'tools/list', 'subscriptions/listen', 'ping'].includes(method)) return origin(request)
    if (version !== modern?.revision || request.headers.get('mcp-method') !== method) return origin(request)
    const meta = params?._meta
    if ((method === 'server/discover' || method === 'ping') && meta === undefined) {
      return reply(method, 400, JSON.stringify({ jsonrpc: '2.0', id, error: modern.missingMeta }), { 'Content-Type': 'application/json' })
    }
    if (!validEnvelope(meta, version) || params.cursor !== undefined) return origin(request)
    if (method === 'ping') {
      return reply(method, 404, JSON.stringify({ jsonrpc: '2.0', id, error: modern.pingError }), { 'Content-Type': 'application/json' })
    }
    if (method === 'subscriptions/listen') return finishSubscription(id, params.notifications)
    const result = method === 'server/discover' ? modern.discover : modern.tools
    return reply(method, 200, JSON.stringify({ jsonrpc: '2.0', id, result }), { 'Content-Type': 'application/json' })
  }

  function handleMessage(request, msg) {
    if (msg?.jsonrpc !== '2.0' || 'result' in msg || 'error' in msg) return origin(request)
    const { id, params } = msg
    if (params !== undefined && !isObject(params)) return origin(request)
    const version = request.headers.get('mcp-protocol-version')
    const legacy = params?._meta?.['io.modelcontextprotocol/protocolVersion'] === undefined &&
      (version === null || versions.includes(version))
    if (legacy && msg.method === 'notifications/initialized' && id === undefined) return reply('initialized', 202)
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return origin(request)
    return legacy ? handleCall(request, msg) : handleModern(request, msg, version)
  }

  function handleCall(request, msg) {
    const { id, params } = msg
    let payload
    switch (msg.method) {
      case 'ping':
        payload = { result: {} }
        break
      case 'initialize': {
        const requested = params?.protocolVersion
        if (!validInit(params)) return origin(request)
        payload = { result: { ...init, protocolVersion: versions.includes(requested) ? requested : init.protocolVersion } }
        break
      }
      case 'tools/list':
        if (params?.cursor !== undefined) return origin(request)
        payload = { result: catalogue }
        break
      case 'resources/list':
      case 'resources/templates/list':
      case 'prompts/list':
      case 'server/discover':
      case 'subscriptions/listen':
        payload = { error: { code: -32601, message: 'Method not found' } }
        break
      default:
        return origin(request)
    }
    const data = JSON.stringify({ jsonrpc: '2.0', id, ...payload })
    return reply(msg.method, 200, `event: message\ndata: ${data}\n\n`, { 'Content-Type': 'text/event-stream' })
  }
}
