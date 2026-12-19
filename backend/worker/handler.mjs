// Self-contained so the build can emit a single ES module for the dashboard.
export function createWorker({ init, catalogue, versions }, origin = fetch) {
  const discovery = new Set([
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

  return { async fetch(request) {
    const { pathname } = new URL(request.url)
    const { method, headers } = request
    if (discovery.has(pathname) && ['GET', 'HEAD'].includes(method)) return reply('discovery', 404)
    if (pathname !== '/mcp' && pathname !== '/mcp/') return origin(request)
    if (method === 'OPTIONS') return reply('preflight', 204, null, {
      'Access-Control-Allow-Methods': 'GET,HEAD,PUT,PATCH,POST,DELETE',
      'Access-Control-Allow-Headers': headers.get('access-control-request-headers') || '',
      Vary: 'Access-Control-Request-Headers',
    })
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

  function validInit(params) {
    return typeof params?.protocolVersion === 'string' && isObject(params.capabilities) &&
      typeof params.clientInfo?.name === 'string' && typeof params.clientInfo.version === 'string'
  }

  function handleMessage(request, msg) {
    if (msg?.jsonrpc !== '2.0' || 'result' in msg || 'error' in msg) return origin(request)
    const { id, params } = msg
    if (params !== undefined && !isObject(params)) return origin(request)
    const version = request.headers.get('mcp-protocol-version')
    if (msg.method !== 'initialize' && version !== null && !versions.includes(version)) {
      // Clients probe newer protocols before falling back to initialize. Mirror
      // the SDK's transport error without waking Railway for discovery.
      if (msg.method !== 'server/discover') return origin(request)
      const message = `Bad Request: Unsupported protocol version: ${version} (supported versions: ${versions.join(', ')})`
      return reply('server/discover', 400, JSON.stringify({
        jsonrpc: '2.0', error: { code: -32000, message }, id: null,
      }), { 'Content-Type': 'application/json' })
    }
    if (msg.method === 'notifications/initialized' && id === undefined) return reply('initialized', 202)
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return origin(request)

    return handleCall(request, msg)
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
        payload = { error: { code: -32601, message: 'Method not found' } }
        break
      default:
        return origin(request)
    }
    const data = JSON.stringify({ jsonrpc: '2.0', id, ...payload })
    return reply(msg.method, 200, `event: message\ndata: ${data}\n\n`, { 'Content-Type': 'text/event-stream' })
  }
}
