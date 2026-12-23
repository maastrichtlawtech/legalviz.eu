'use strict';

const { execFile } = require('child_process');

const EVICT_TIMEOUT_MS = 10_000;

/**
 * Asks the kernel to drop `paths` (files, or directories searched for files
 * over 64 KB) from its page cache. The kernel reclaims cached pages under
 * pressure, but a container far below its memory limit never has any, so files
 * read once stay on the memory graph.
 *
 * Node has no posix_fadvise. GNU dd does: with `iflag=nocache count=0` it reads
 * nothing and only gives the advice. Pages a running process still maps are
 * skipped. This is only an optimisation: it does nothing outside Linux, and
 * failures, such as a dd without the flag, are ignored.
 */
function evictFromFileCache(paths, { platform = process.platform, run = execFile } = {}) {
  if (platform !== 'linux' || paths.length === 0) return;
  run('find', [
    ...paths, '-type', 'f', '-size', '+64k',
    '-exec', 'dd', 'if={}', 'iflag=nocache', 'count=0', 'status=none', ';',
  ], { timeout: EVICT_TIMEOUT_MS }, () => {});
}

module.exports = { evictFromFileCache };
