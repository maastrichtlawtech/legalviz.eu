const { test, before } = require('node:test');
const assert = require('node:assert/strict');
const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
const { createLegalVizHandler } = require('./mcp-http');
const { registerTools } = require('./register-tools');

const url = 'https://api.legalviz.eu/mcp';
const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json' };
let worker;
before(async () => {
  const { buildWorker } = await import('../worker/build.mjs');
  const source = await buildWorker();
  // Exercise the standalone dashboard file. Any unexpected network call fails.
  const original = global.fetch;
  try {
    global.fetch = () => assert.fail('Unexpected origin request');
    worker = (await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))).default;
  } finally {
    global.fetch = original;
  }
});

test('the API homepage serves shared documentation without intercepting other hosts or paths', async () => {
  const root = new URL('/', url);
  const response = await worker.fetch(new Request(root));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-legalviz-mcp'), 'edge');
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(await response.json(), require('../routes/api-homepage.json'));
  const head = await worker.fetch(new Request(root, { method: 'HEAD' }));
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal((await worker.fetch(new Request(root, { method: 'OPTIONS' }))).status, 204);
  const { createWorker } = await import('../worker/handler.mjs');
  const proxy = createWorker({}, request => request);
  for (const request of [new Request('https://legalviz.eu/'), new Request(new URL('/health', url)),
    new Request(root, { method: 'POST' })]) assert.equal(await proxy.fetch(request), request);
});

test('modern ping returns the SDK response at the edge, including the original request ID', async () => {
  const handler = createLegalVizHandler({});
  const version = '2026-07-28';
  const _meta = { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} };
  try {
    for (const [id, params] of [[0, { _meta }], ['probe\n1', { _meta }], [2, undefined]]) {
      const request = new Request(url, {
        method: 'POST',
        headers: { ...headers, 'mcp-method': 'ping', 'mcp-protocol-version': version },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: 'ping', params }),
      });
      const expected = await handler.fetch(request.clone());
      const actual = await worker.fetch(request);
      assert.equal(actual.headers.get('x-legalviz-mcp'), 'edge');
      assert.equal(actual.status, expected.status);
      assert.equal(actual.headers.get('content-type'), expected.headers.get('content-type'));
      assert.deepEqual(await actual.json(), await expected.json());
    }
  } finally {
    await handler.close();
  }
});

test('only the API robots file disallows crawling and never contacts Railway', async () => {
  const robots = 'https://api.legalviz.eu/robots.txt';
  for (const method of ['GET', 'HEAD']) {
    const response = await worker.fetch(new Request(robots, { method }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.equal(response.headers.get('x-legalviz-mcp'), 'edge');
    assert.equal(await response.text(), method === 'GET' ? 'User-agent: *\nDisallow: /\n' : '');
  }
  const { createWorker } = await import('../worker/handler.mjs');
  const proxy = createWorker({}, request => request);
  for (const request of [
    new Request('https://legalviz.eu/robots.txt'),
    new Request(robots + '.bak'),
    new Request(robots, { method: 'POST' }),
  ]) assert.equal(await proxy.fetch(request), request);
});

test('the SDK can connect, ping and list all registered tools without Railway', async () => {
  const client = new Client({ name: 'worker-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: (input, init) => worker.fetch(new Request(input, init)),
  });
  try {
    await client.connect(transport);
    assert.equal(client.getServerCapabilities().tools.listChanged, false);
    assert.deepEqual(await client.ping(), {});
    const names = [];
    registerTools({ registerTool: name => names.push(name) }, {});
    assert.deepEqual((await client.listTools()).tools.map(t => t.name), names);
  } finally {
    await client.close();
  }
});

test('modern discovery and tool listing negotiate directly at the edge without legacy fallback', async () => {
  const client = new Client({ name: 'worker-test', version: '2' }, { versionNegotiation: { mode: 'auto' } });
  const calls = [];
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: async (input, init) => {
      const request = new Request(input, init);
      calls.push(request.headers.get('mcp-method'));
      return worker.fetch(request);
    },
  });
  try {
    await client.connect(transport);
    assert.equal(client.getProtocolEra(), 'modern');
    assert.equal(client.getServerCapabilities().tools.listChanged, false);
    assert.equal(client.getServerVersion().websiteUrl, 'https://github.com/maastrichtlawtech/legalviz.eu');
    const names = [];
    registerTools({ registerTool: name => names.push(name) }, {});
    assert.deepEqual((await client.listTools()).tools.map(t => t.name), names);
    assert.deepEqual(calls, ['server/discover', 'tools/list']);
  } finally {
    await client.close();
  }
});

async function rpc(method, params) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 'a\nb', method, params });
  const res = await worker.fetch(new Request(url + '/?test', { method: 'POST', headers, body }));
  assert.equal(res.headers.get('x-legalviz-mcp'), 'edge');
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const message = JSON.parse((await res.text()).split('\ndata: ')[1]);
  assert.equal(message.id, 'a\nb');
  return message;
}

test('negotiates legacy versions and preserves the legacy method-not-found response', async () => {
  const params = { capabilities: {}, clientInfo: { name: 'test', version: '1' } };
  const { LATEST_PROTOCOL_VERSION } = require('@modelcontextprotocol/server');
  for (const version of ['2025-03-26', 'future']) {
    const { result } = await rpc('initialize', { ...params, protocolVersion: version });
    assert.equal(result.serverInfo.websiteUrl, 'https://github.com/maastrichtlawtech/legalviz.eu');
    assert.equal(result.protocolVersion, version === 'future' ? LATEST_PROTOCOL_VERSION : version);
  }
  for (const method of ['resources/list', 'resources/templates/list', 'prompts/list', 'server/discover', 'subscriptions/listen']) {
    assert.equal((await rpc(method)).error.code, -32601);
  }
});

test('subscriptions finish at the edge with the same frames and validation errors as the SDK', async () => {
  const handler = createLegalVizHandler({});
  const method = 'subscriptions/listen';
  const version = '2026-07-28';
  const _meta = { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} };
  try {
    for (const [id, notifications] of [
      [0, { toolsListChanged: true }],
      ['a\nb', { resourcesListChanged: true, promptsListChanged: true, resourceSubscriptions: ['file:///test'] }],
      [2, {}], [3, undefined], [4, { toolsListChanged: 'yes' }], [5, { resourceSubscriptions: [1] }],
    ]) {
      const request = new Request(url, {
        method: 'POST', signal: AbortSignal.timeout(2000),
        headers: { ...headers, 'mcp-method': method, 'mcp-protocol-version': version },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params: { _meta, notifications } }),
      });
      const expected = await handler.fetch(request.clone());
      const actual = await worker.fetch(request);
      assert.equal(actual.headers.get('x-legalviz-mcp'), 'edge');
      assert.equal(actual.status, expected.status);
      assert.equal(actual.headers.get('content-type'), expected.headers.get('content-type'));
      assert.equal(await actual.text(), await expected.text());
    }
  } finally {
    await handler.close();
  }
});

test('a header-only discovery probe gets the SDK missing envelope error at the edge', async () => {
  const handler = createLegalVizHandler({});
  const request = new Request(url, {
    method: 'POST',
    headers: { ...headers, 'mcp-method': 'server/discover', 'mcp-protocol-version': '2026-07-28' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'server/discover', params: {} }),
  });
  try {
    const expected = await handler.fetch(request.clone());
    const actual = await worker.fetch(request);
    assert.equal(actual.headers.get('x-legalviz-mcp'), 'edge');
    assert.equal(actual.status, 400);
    assert.equal(actual.status, expected.status);
    assert.equal(actual.headers.get('content-type'), expected.headers.get('content-type'));
    assert.deepEqual(await actual.json(), await expected.json());
  } finally {
    await handler.close();
  }
});

test('modern calls reach the SDK and mismatched discovery headers cannot select a cached result', async () => {
  const { createWorker } = await import('../worker/handler.mjs');
  const revision = '2026-07-28';
  const forwarded = [];
  const handler = createLegalVizHandler({ legalCacheStore: { searchLaws: () => [] } });
  const edge = createWorker({ versions: [], modern: { revision } }, request => {
    forwarded.push(request.headers.get('mcp-method'));
    return handler.fetch(request);
  });
  const meta = {
    'io.modelcontextprotocol/protocolVersion': revision,
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const send = (method, params, extra) => edge.fetch(new Request(url, {
    method: 'POST',
    headers: { ...headers, 'mcp-method': method, 'mcp-protocol-version': revision, ...extra },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { _meta: meta, ...params } }),
  }));
  try {
    const result = await send('tools/call', { name: 'search_eu_law', arguments: { query: 'GDPR' } },
      { 'mcp-name': 'search_eu_law' });
    assert.equal((await result.json()).result.resultType, 'complete');
    const mismatch = await send('tools/list', {}, { 'mcp-method': 'server/discover' });
    assert.equal((await mismatch.json()).error.code, -32020);
    const invalid = await send('server/discover', { _meta: { ...meta, 'io.modelcontextprotocol/clientCapabilities': null } });
    assert.equal((await invalid.json()).error.code, -32602);
    assert.deepEqual(forwarded, ['tools/call', 'server/discover', 'server/discover']);
  } finally {
    await handler.close();
  }
});

test('REST preflights mirror Express CORS without contacting Railway', async () => {
  for (const [path, requested] of [
    ['/api/laws/32016R0679/parsed?lang=ENG', 'content-type,x-legalviz-client'],
    ['/api/meta', null],
  ]) {
    const request = new Request(new URL(path, url), {
      method: 'OPTIONS',
      headers: { Origin: 'https://legalviz.eu', 'Access-Control-Request-Method': 'GET' },
    });
    if (requested) request.headers.set('Access-Control-Request-Headers', requested);
    const response = await worker.fetch(request);
    assert.equal(response.status, 204);
    assert.equal(response.body, null);
    assert.equal(response.headers.get('x-legalviz-mcp'), 'edge');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('access-control-allow-methods'), 'GET,HEAD,PUT,PATCH,POST,DELETE');
    assert.equal(response.headers.get('access-control-allow-headers'), requested);
    assert.equal(response.headers.get('access-control-expose-headers'), 'X-Law-Source');
    assert.equal(response.headers.get('access-control-allow-credentials'), null);
    assert.equal(response.headers.get('vary'), 'Access-Control-Request-Headers');
  }
});

test('REST forwarding preserves requests and responses, including headers and streaming bodies', async () => {
  const { createWorker } = await import('../worker/handler.mjs');
  for (const method of ['GET', 'HEAD', 'POST', 'DELETE', 'OPTIONS']) {
    const target = method === 'OPTIONS' ? '/api-other' : '/api/search?q=test';
    const request = new Request(new URL(target, url), { method, headers: { 'x-legalviz-client': 'web' } });
    const response = new Response('stream', { headers: { 'X-Law-Source': 'mirror' } });
    const proxy = createWorker({}, incoming => {
      assert.equal(incoming, request);
      return response;
    });
    assert.equal(await proxy.fetch(request), response);
  }
  const other = new Request('https://legalviz.eu/api/meta', { method: 'OPTIONS' });
  assert.equal(await createWorker({}, req => req).fetch(other), other);
});

test('preflight, stateless probes and known missing discovery documents stay local', async () => {
  const preflight = await worker.fetch(new Request(url, {
    method: 'OPTIONS', headers: { 'access-control-request-headers': 'mcp-protocol-version' },
  }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'mcp-protocol-version');
  for (const method of ['GET', 'DELETE', 'HEAD']) {
    assert.equal((await worker.fetch(new Request(url, { method }))).status, 405);
  }
  for (const path of ['/.well-known/oauth-protected-resource', '/mcp/.well-known/openid-configuration']) {
    assert.equal((await worker.fetch(new Request(new URL(path, url)))).status, 404);
  }
});

test('missing API documents stay at the edge without shadowing the website or adjacent paths', async () => {
  const { createWorker } = await import('../worker/handler.mjs');
  const proxy = createWorker({}, request => request);
  for (const path of ['/openapi.json', '/swagger.json', '/manifest.json']) {
    const target = new URL(path, url);
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const response = await worker.fetch(new Request(target + '?v=1', { method }));
      assert.equal(response.status, method === 'OPTIONS' ? 204 : 404);
      assert.equal(response.headers.get('x-legalviz-mcp'), 'edge');
      assert.equal(response.body, null);
    }
    for (const request of [
      new Request(new URL(path, 'https://legalviz.eu/')),
      new Request(target + '.bak'),
      new Request(target, { method: 'POST' }),
    ]) assert.equal(await proxy.fetch(request), request);
  }
});

test('Mistral server-card probes get the origin 404 at the edge without claiming other discovery paths', async () => {
  const card = new URL('/.well-known/mcp/server-card/mcp', url);
  for (const method of ['GET', 'HEAD']) {
    const response = await worker.fetch(new Request(card, { method }));
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('x-legalviz-mcp'), 'edge');
    assert.equal(await response.text(), '');
  }
  const { createWorker } = await import('../worker/handler.mjs');
  const proxy = createWorker({}, request => request);
  for (const request of [new Request(card + '-other'), new Request(card, { method: 'POST' })]) {
    assert.equal(await proxy.fetch(request), request);
  }
});

test('preserves tool calls, batches, unsupported inputs, unrelated paths and streamed responses', async () => {
  const { createWorker } = await import('../worker/handler.mjs');
  const tool = { jsonrpc: '2.0', id: 0, method: 'tools/call', params: { name: 'resolve' } };
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  for (const [value, extra, path = '/mcp'] of [
    [tool], [[ping, tool]], ['{'], [{ ...ping, method: 'custom' }],
    [tool, { 'mcp-method': 'server/discover', 'mcp-protocol-version': '2026-07-28' }],
    [ping, { accept: 'application/json' }], [ping, { 'mcp-protocol-version': 'unknown' }],
    [{ ...ping, params: { pad: 'x'.repeat(102401) } }],
    [ping, {}, '/mcp-other'], [ping, {}, '/.well-known/security.txt'], [ping, {}, '/api/search'],
  ]) {
    const body = typeof value === 'string' ? value : '  ' + JSON.stringify(value);
    const request = new Request(new URL(path + '?q=1', url), {
      method: 'POST', headers: { ...headers, ...extra, authorization: 'Bearer test' }, body,
    });
    const response = new Response('stream', { status: 429, headers: { 'retry-after': '5' } });
    const proxy = createWorker({ versions: [] }, async forwarded => {
      assert.equal(forwarded, request);
      assert.equal(await forwarded.text(), body);
      return response;
    });
    assert.equal(await proxy.fetch(request), response);
  }
});
