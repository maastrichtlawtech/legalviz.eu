'use strict';

const v8 = require('v8');

// V8 collects only when the process allocates, so whatever the last request
// left behind stays resident while the server is idle. An ordinary gc() frees
// the objects but keeps most of the half-empty heap pages; the last-resort
// flavour also compacts the heap and returns them to the system. `gc` exists
// only under --expose-gc, which the Dockerfile passes; without it this is off.
function returnFreeHeap() {
  global.gc?.({ type: 'major', flavor: 'last-resort' });
}

// The collection stops the event loop for ~0.1 s, so wait until nobody has
// asked for anything for a while.
const DEFAULT_QUIET_MS = 10_000;
// Serving any request regrows V8's young generation by up to 32 MB. Only heap
// growth beyond that is worth a collection, so health checks and other light
// traffic never trigger one.
const DEFAULT_MIN_GROWTH_BYTES = 40 * 1024 * 1024;

/**
 * Express middleware that returns free heap once no request has been open for
 * `quietMs` and the heap has grown by `minGrowthBytes` since the last time.
 */
function createIdleGcMiddleware({
  quietMs = DEFAULT_QUIET_MS,
  minGrowthBytes = DEFAULT_MIN_GROWTH_BYTES,
  collect = returnFreeHeap,
  heapSize = () => v8.getHeapStatistics().total_heap_size,
  enabled = typeof global.gc === 'function',
} = {}) {
  if (!enabled) return (req, res, next) => next();

  let baseline = null;
  let open = 0;
  let timer = null;

  function onQuiet() {
    timer = null;
    if (heapSize() - baseline < minGrowthBytes) return;
    collect();
    baseline = heapSize();
  }

  return (req, res, next) => {
    if (baseline === null) baseline = heapSize();
    open += 1;
    clearTimeout(timer);
    timer = null;
    // `close` fires exactly once, for completed and aborted responses alike.
    res.once('close', () => {
      open -= 1;
      if (open > 0) return;
      timer = setTimeout(onQuiet, quietMs);
      timer.unref();
    });
    next();
  };
}

module.exports = { createIdleGcMiddleware, returnFreeHeap };
