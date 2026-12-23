'use strict';

const fs = require('fs');
const path = require('path');

const { evictFromFileCache } = require('./file-cache');

// Running Chromium once leaves ~200 MB of its own binaries and ~90 MB of system
// fonts in the page cache; see file-cache.js for why they stay there.
const FONT_DIRECTORY = '/usr/share/fonts';
const DEFAULT_DELAY_MS = 10_000;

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

/**
 * Drops Chromium's files and the fonts it read from the page cache once it has
 * been closed for `delayMs`. A launch in the meantime cancels it, so
 * back-to-back fetches keep their warm start.
 */
function createBrowserFileCache({
  delayMs = DEFAULT_DELAY_MS,
  evict = evictFromFileCache,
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
        evict([...directories, FONT_DIRECTORY]);
      }, delayMs);
      timer.unref();
    },
  };
}

module.exports = { chromiumDirectories, createBrowserFileCache };
