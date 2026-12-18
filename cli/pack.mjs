// Stage only CLI runtime files. Never copy a checkout's caches or search/data.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import backend from '../backend/package.json' with { type: 'json' };

const files = [
  'bin/eurlex.js', 'bin/cache-dir.js',
  'search/search-index.js', 'search/legal-cache-store.js', 'search/law-corpus-store.js',
  'search/persisted-search-index.js', 'search/search-ranking.js', 'search/title-index.js',
  'shared/ai-model-config.js', 'shared/api-utils.js', 'shared/reference-utils.js',
  'shared/legal-reference-core.mjs', 'shared/fmx-service.js', 'shared/law-mirror.js',
  'shared/fmx-parser-node.js', 'shared/formex-parser/fmxParser.mjs',
  'shared/formex-parser/languages.mjs', 'shared/formex-parser/url.mjs',
  'shared/recital-title-service.js', 'shared/openrouter-chat.js', 'shared/concurrency.js',
  'shared/ai-digest-utils.js', 'shared/law-queries.js', 'shared/case-law-parser.js',
];

const manifest = {
  name: 'eurlex',
  version: backend.version,
  private: true,
  description: 'Download, parse and search EU legislation with LegalViz',
  license: 'SEE LICENSE IN LICENSE',
  engines: { node: '>=24' },
  bin: { eurlex: backend.bin.eurlex },
  dependencies: {
    'adm-zip': backend.optionalDependencies['adm-zip'],
    jsdom: backend.dependencies.jsdom,
    minisearch: backend.dependencies.minisearch,
  },
  optionalDependencies: { 'better-sqlite3': backend.dependencies['better-sqlite3'] },
};

const output = resolve(process.argv[2] || '.');
const stage = mkdtempSync(join(tmpdir(), 'eurlex-pack-'));
try {
  mkdirSync(output, { recursive: true });
  for (const file of files) {
    const target = join(stage, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(new URL('../backend/' + file, import.meta.url), target);
  }
  copyFileSync(new URL('../LICENSE', import.meta.url), join(stage, 'LICENSE'));
  copyFileSync(new URL('./README.md', import.meta.url), join(stage, 'README.md'));
  writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  execFileSync('npm', ['pack'], {
    cwd: stage, stdio: 'inherit', shell: process.platform === 'win32',
  });
  const tarball = manifest.name + '-' + manifest.version + '.tgz';
  copyFileSync(join(stage, tarball), join(output, tarball));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
