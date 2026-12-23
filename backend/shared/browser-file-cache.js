'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Running Chromium once leaves ~200 MB of its own binaries in the operating
// system's page cache. The kernel reclaims that under pressure, but a container
// far below its memory limit never has any, so it stays on the memory graph.
const DEFAULT_DELAY_MS = 10_000;
const EVICT_TIMEOUT_MS = 10_000;

/**
 * Playwright's Chromium directories next to `executablePath`, which looks like
 * <browsers>/chromium-1208/chrome-linux/chrome. A headless launch runs the
 * sibling chromium_headless_shell-1208 instead, so return every Chromium build.
 * Returns [] for any other layout, such as a system-wide Chrome.
 */
function chromiumDirectories(executablePath) {
  if (!executablePath) return [];
  const build = path.resolve(executablePath, '../..');
  if (!/^chromium[a-z_]*-\d+$/.test(path.basename(build))) return [];
  const root = path.dirname(build);
  try {
    return fs.readdirSync(root)
      .filter((name) => /^chromium[a-z_]*-\d+$/.test(name))
      .map((name) => path.join(root, name));
  } catch {
    return [];
  }
}

// Node has no posix_fadvise. GNU dd does: with `iflag=nocache count=0` it reads
// nothing and asks the kernel to drop the file's cached pages. Pages a running
// browser still maps are skipped, so a concurrent launch is safe. This is only
// an optimisation: failures, such as a dd without the flag, are ignored.
function evictFiles(directories) {
  execFile('find', [
    ...directories, '-type', 'f', '-size', '+64k',
    '-exec', 'dd', 'if={}', 'iflag=nocache', 'count=0', 'status=none', ';',
  ], { timeout: EVICT_TIMEOUT_MS }, () => {});
}

/**
 * Drops Chromium's files from the page cache once it has been closed for
 * `delayMs`. A launch in the meantime cancels it, so back-to-back fetches keep
 * their warm start.
 */
function createBrowserFileCache({
  delayMs = DEFAULT_DELAY_MS,
  evict = evictFiles,
  enabled = process.platform === 'linux',
} = {}) {
  let directories = [];
  let timer = null;

  return {
    launched(executablePath) {
      clearTimeout(timer);
      timer = null;
      directories = enabled ? chromiumDirectories(executablePath) : [];
    },
    closed() {
      clearTimeout(timer);
      timer = null;
      if (directories.length === 0) return;
      timer = setTimeout(() => {
        timer = null;
        evict(directories);
      }, delayMs);
      timer.unref();
    },
  };
}

module.exports = { chromiumDirectories, createBrowserFileCache };
