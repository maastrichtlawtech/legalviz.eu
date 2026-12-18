const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
async function deploy(...args) { return (await import('../worker/deploy.mjs')).deploy(...args); }

const source = Buffer.from('export default {}');
const tag = createHash('sha256').update(source).digest('hex');
const env = {
  CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'test-token',
  CLOUDFLARE_WORKER_NAME: 'legalviz-mcp', GITHUB_SHA: 'abc',
};

function fixture({ active = {}, changed = false, fail = false, percentage = 100 } = {}) {
  const writes = [];
  let reads = 0;
  async function send(url, options) {
    const base = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/workers/`;
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    assert.equal(options.redirect, 'error');
    const route = options.method + ' ' + url.slice(base.length);
    assert.ok(url.startsWith(base));
    if (options.body) writes.push(JSON.parse(options.body));
    const ok = result => Response.json({ success: true, result });
    switch (route) {
      case 'GET scripts/legalviz-mcp/deployments':
        reads++;
        return ok({ deployments: [{ id: changed ? reads : 1, versions: [{ version_id: 'old', percentage }] }] });
      case 'GET workers/legalviz-mcp/versions/old':
        return ok({ compatibility_date: '2026-01-01', compatibility_flags: [], ...active });
      case 'POST workers/legalviz-mcp/versions':
        if (fail) return Response.json({ success: false, errors: [{ code: 123 }] }, { status: 403 });
        return ok({ id: 'new' });
      case 'POST scripts/legalviz-mcp/deployments':
        return ok({ id: 2 });
      default:
        assert.fail(route);
    }
  }
  return { send, writes };
}

test('uploads the exact module, retains compatibility and deploys its version', async () => {
  const { send, writes } = fixture();
  await deploy(source, env, send);
  const [version, deployment] = writes;
  assert.equal(version.annotations['workers/tag'], tag);
  assert.equal(version.compatibility_date, '2026-01-01');
  assert.equal(version.modules[0].name, version.main_module);
  assert.deepEqual(Buffer.from(version.modules[0].content_base64, 'base64'), source);
  assert.deepEqual(deployment, { strategy: 'percentage', versions: [{ version_id: 'new', percentage: 100 }] });
});

test('unchanged build skips both writes', async () => {
  const { send, writes } = fixture({ active: { annotations: { 'workers/tag': tag } } });
  await deploy(source, env, send);
  assert.deepEqual(writes, []);
});

test('protects gradual rollouts, bound Workers and concurrent changes, and stops on API errors', async () => {
  for (const [options, error, count] of [
    [{ percentage: 50 }, /gradual rollout/, 0],
    [{ active: { bindings: [{ type: 'kv_namespace' }] } }, /bindings/, 0],
    [{ changed: true }, /concurrent deployment/, 1],
    [{ fail: true }, /403, codes 123/, 1],
  ]) {
    const { send, writes } = fixture(options);
    await assert.rejects(deploy(source, env, send), error);
    assert.equal(writes.length, count);
  }
  await assert.rejects(deploy(source, { ...env, CLOUDFLARE_API_TOKEN: '' }, assert.fail), /CLOUDFLARE_API_TOKEN/);
});
