const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');

const { createIdleGcMiddleware } = require('./idle-gc');

function setup(t, options = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = { heap: 100, collections: 0 };
  const middleware = createIdleGcMiddleware({
    quietMs: 1000,
    minGrowthBytes: 50,
    enabled: true,
    heapSize: () => state.heap,
    collect: () => { state.collections += 1; state.heap = 100; },
    ...options,
  });
  const request = () => {
    const res = new EventEmitter();
    let passed = false;
    middleware({}, res, () => { passed = true; });
    assert.ok(passed);
    return () => res.emit('close');
  };
  return { state, request, tick: (ms) => t.mock.timers.tick(ms) };
}

test('collects once after the last open request has been closed for the quiet period', (t) => {
  const { state, request, tick } = setup(t);
  const closeFirst = request();
  const closeSecond = request();
  state.heap = 200;
  closeFirst();
  tick(5000);
  assert.equal(state.collections, 0, 'a request is still open');
  closeSecond();
  tick(999);
  assert.equal(state.collections, 0);
  tick(1);
  assert.equal(state.collections, 1);
  tick(60_000);
  assert.equal(state.collections, 1);
});

test('a new request restarts the quiet period', (t) => {
  const { state, request, tick } = setup(t);
  request()();
  state.heap = 200;
  tick(900);
  const close = request();
  tick(900);
  close();
  tick(999);
  assert.equal(state.collections, 0);
  tick(1);
  assert.equal(state.collections, 1);
});

test('light traffic does not collect, but its growth adds up', (t) => {
  const { state, request, tick } = setup(t);
  for (let i = 0; i < 4; i += 1) {
    request()();
    state.heap += 12;
    tick(1000);
  }
  assert.equal(state.collections, 0);
  request()();
  state.heap += 12;
  tick(1000);
  assert.equal(state.collections, 1);
});

test('is a pass-through when gc is not exposed', (t) => {
  const { state, request, tick } = setup(t, { enabled: false });
  request()();
  state.heap = 1000;
  tick(60_000);
  assert.equal(state.collections, 0);
});
