import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import manifest from './package.json' with { type: 'json' };

// Trace imports, then ship the original sources so Node keeps its normal
// CommonJS, ESM and __dirname behaviour. npm installs external packages.
const backend = resolve(import.meta.dirname, '../backend');
const { metafile } = await build({
  absWorkingDir: backend,
  entryPoints: [manifest.bin.legalviz],
  platform: 'node', packages: 'external',
  bundle: true, write: false, metafile: true,
});

const dependencies = Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies });
for (const { imports } of Object.values(metafile.inputs)) {
  for (const { external, path } of imports) {
    if (!external || isBuiltin(path)) continue;
    if (!dependencies.some(name => path === name || path.startsWith(name + '/'))) {
      throw new Error('Declare ' + path + ' in cli/package.json');
    }
  }
}

const stage = mkdtempSync(join(tmpdir(), 'legalviz-pack-'));
try {
  for (const file of Object.keys(metafile.inputs)) {
    if (file === 'package.json') continue; // --version reads the CLI manifest below.
    if (!/^(bin|shared|search)\//.test(file) || file.startsWith('search/data/')) {
      throw new Error('Unexpected CLI input: ' + file);
    }
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    copyFileSync(join(backend, file), join(stage, file));
  }
  for (const file of ['package.json', 'README.md', '../LICENSE']) {
    copyFileSync(join(import.meta.dirname, file), join(stage, basename(file)));
  }
  const output = resolve(process.argv[2] || '.');
  mkdirSync(output, { recursive: true });
  execFileSync('npm', ['pack'], {
    cwd: stage, stdio: 'inherit', shell: process.platform === 'win32',
    env: { ...process.env, npm_config_pack_destination: output },
  });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
