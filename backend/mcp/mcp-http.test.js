const test = require('node:test');
const assert = require('node:assert/strict');

const { describeBody } = require('./mcp-http');

test('describeBody names the JSON-RPC method', () => {
  assert.equal(describeBody({ jsonrpc: '2.0', id: 1, method: 'initialize' }), 'initialize');
  assert.equal(describeBody({ jsonrpc: '2.0', method: 'notifications/initialized' }), 'notifications/initialized');
  assert.equal(describeBody({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), 'tools/list');
});

test('describeBody logs the tool name and structural arguments', () => {
  const summary = describeBody({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_law_part', arguments: { celex: '32016R0679', part: 'article', number: '17', lang: 'EN' } },
  });
  assert.equal(summary, 'tools/call get_law_part celex=32016R0679 part=article number=17 lang=EN');
});

test('describeBody never logs query text, only its length', () => {
  const summary = describeBody({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'search_eu_law', arguments: { query: '  my private search phrase  ' } },
  });
  assert.equal(summary, 'tools/call search_eu_law query.len=24');
  assert.ok(!summary.includes('private'));
});

test('describeBody keeps a hostile argument from forging a log line', () => {
  const summary = describeBody({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'get_law_part', arguments: { celex: '3\n[MCP] forged 200 0ms' } },
  });
  assert.ok(!summary.includes('\n'));
  assert.equal(summary, 'tools/call get_law_part celex=3 [MCP] forged 200 0ms');
});

test('describeBody truncates an overlong argument', () => {
  const summary = describeBody({
    jsonrpc: '2.0',
    id: 6,
    method: 'tools/call',
    params: { name: 'get_law_part', arguments: { celex: 'X'.repeat(200) } },
  });
  assert.ok(summary.endsWith('…'));
  assert.ok(summary.length < 120);
});

test('describeBody caps a batch request', () => {
  const batch = Array.from({ length: 9 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/list' }));
  assert.equal(describeBody(batch), 'tools/list + tools/list + tools/list + tools/list + tools/list + 4 more');
  assert.equal(describeBody([]), 'empty batch');
});

test('describeBody survives a malformed or absent body', () => {
  assert.equal(describeBody(undefined), 'no body');
  assert.equal(describeBody(null), 'malformed');
  assert.equal(describeBody('nonsense'), 'malformed');
  assert.equal(describeBody({ jsonrpc: '2.0', id: 7, result: {} }), 'response');
  assert.equal(describeBody({ jsonrpc: '2.0' }), 'malformed');
});

test('Express serves legacy and modern clients on one stateless endpoint', async (t) => {
  const express = require('express');
  const { once } = require('node:events');
  const { Client, StreamableHTTPClientTransport } = require('@modelcontextprotocol/client');
  const { registerMcpEndpoint } = require('./mcp-http');
  const app = express();
  const calls = [];
  app.use(express.json());
  registerMcpEndpoint(app, {
    rateLimitMiddleware: (_req, _res, next) => next(),
    legalCacheStore: { searchLaws: query => [{ celex: '32016R0679', title: query }] },
    analytics: { recordMcpTool: name => calls.push(name) },
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = new URL(`http://127.0.0.1:${server.address().port}/mcp`);
  for (const mode of ['legacy', { pin: '2026-07-28' }]) {
    const client = new Client({ name: 'integration', version: '1' }, { versionNegotiation: { mode } });
    try {
      await client.connect(new StreamableHTTPClientTransport(url));
      assert.equal(client.getProtocolEra(), mode === 'legacy' ? 'legacy' : 'modern');
      assert.equal(client.getServerCapabilities().tools.listChanged, false);
      const { tools } = await client.listTools();
      assert.ok(tools.some(tool => tool.name === 'search_eu_law'));
      const result = await client.callTool({ name: 'search_eu_law', arguments: { query: 'GDPR' } });
      assert.equal(JSON.parse(result.content[0].text).results[0].celex, '32016R0679');
    } finally {
      await client.close();
    }
  }
  assert.deepEqual(calls, ['search_eu_law', 'search_eu_law']);
});
