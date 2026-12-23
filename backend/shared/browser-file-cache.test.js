const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { chromiumDirectories, createBrowserFileCache } = require('./browser-file-cache');

function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-file-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true }));
  for (const name of ['chromium-1', 'chromium_headless_shell-1', 'firefox-1']) fs.mkdirSync(path.join(root, name));
  const evicted = [];
  const cache = createBrowserFileCache({
    delayMs: 1000, enabled: true, evict: (directories) => evicted.push(directories), ...options,
  });
  const executable = path.join(root, 'chromium-1', 'chrome-linux', 'chrome');
  const expected = ['chromium-1', 'chromium_headless_shell-1'].map((name) => path.join(root, name)).concat('/usr/share/fonts');
  return { cache, evicted, executable, expected, tick: (ms) => t.mock.timers.tick(ms) };
}

test('evicts only the Chromium builds and fonts, once the browser has stayed closed', (t) => {
  const { cache, evicted, executable, expected, tick } = setup(t);
  cache.launched(executable);
  tick(5000);
  cache.closed();
  tick(999);
  assert.deepEqual(evicted, []);
  tick(1);
  assert.deepEqual(evicted.map((directories) => [...directories].sort()), [[...expected].sort()]);
  tick(5000);
  assert.equal(evicted.length, 1);
});

test('a new launch cancels the pending eviction', (t) => {
  const { cache, evicted, executable, tick } = setup(t);
  cache.launched(executable);
  cache.closed();
  tick(500);
  cache.launched(executable);
  tick(5000);
  assert.equal(evicted.length, 0);
  cache.closed();
  tick(1000);
  assert.equal(evicted.length, 1);
});

test('leaves browsers outside a Playwright directory alone', (t) => {
  const { cache, evicted, tick } = setup(t);
  for (const executable of ['/usr/bin/google-chrome', '/opt/missing/chromium-1/chrome-linux/chrome', undefined]) {
    assert.deepEqual(chromiumDirectories(executable), []);
    cache.launched(executable);
    cache.closed();
    tick(5000);
  }
  assert.equal(evicted.length, 0);
});

test('does nothing when disabled', (t) => {
  const { cache, evicted, executable, tick } = setup(t, { enabled: false });
  cache.launched(executable);
  cache.closed();
  tick(5000);
  assert.equal(evicted.length, 0);
});
