const os = require('node:os');
const path = require('node:path');

function cliCacheDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.CACHE_DIR || env.FMX_DIR) return env.CACHE_DIR || env.FMX_DIR;
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    return path.win32.join(local, 'legalviz', 'Cache');
  }
  if (platform === 'darwin') return path.posix.join(home, 'Library', 'Caches', 'legalviz');
  const root = path.posix.isAbsolute(env.XDG_CACHE_HOME || '')
    ? env.XDG_CACHE_HOME
    : path.posix.join(home, '.cache');
  return path.posix.join(root, 'legalviz');
}

module.exports = { cliCacheDir };
