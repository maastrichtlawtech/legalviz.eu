// The release pin PR, not the creation of a candidate release, selects the
// dataset. Read the same immutable manifests on every Pages deployment.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

function pin(dockerfile, name) {
  // The data builder and the corpus fetcher each declare DATA_RELEASE_REPO.
  const values = new Set([...dockerfile.matchAll(new RegExp(`^ARG ${name}=(\\S+)$`, 'gm'))].map(match => match[1]))
  if (values.size !== 1) throw new Error(`Expected one distinct ${name} in backend/Dockerfile`)
  return [...values][0]
}

function download(repo, tag, asset) {
  const json = execFileSync('gh', ['release', 'download', tag, '--repo', repo, '--pattern', asset, '--output', '-'], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  })
  return JSON.parse(json)
}

function timestamp(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new Error('Missing or invalid release manifest timestamp')
  }
  return value
}

export function datasetMeta(dockerfile, readManifest = download) {
  const repo = pin(dockerfile, 'DATA_RELEASE_REPO')
  const data = pin(dockerfile, 'DATA_RELEASE_TAG')
  const fulltext = pin(dockerfile, 'FULLTEXT_RELEASE_TAG')
  const corpus = pin(dockerfile, 'CORPUS_RELEASE_TAG')
  for (const [train, tag] of Object.entries({ data, fulltext, corpus })) {
    execFileSync('.github/scripts/release-tags.sh', ['validate', train, tag])
  }
  const manifest = readManifest(repo, data, 'data.sqlite.manifest.json')
  const index = readManifest(repo, fulltext, 'fulltext.sqlite.manifest.json')
  return {
    data: { tag: data, builtAt: timestamp(manifest.builtAt), generatedAt: timestamp(manifest.source.search.generatedAt) },
    citationGraph: { generatedAt: manifest.source.citationGraph?.generatedAt ?? null },
    fulltext: { tag: fulltext, generatedAt: timestamp(index.generatedAt) },
    corpus: { tag: corpus },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const meta = datasetMeta(readFileSync('backend/Dockerfile', 'utf8'))
  writeFileSync('dist/dataset-meta.json', JSON.stringify(meta, null, 2) + '\n')
  console.log(`Published metadata for ${meta.data.tag}, ${meta.fulltext.tag} and ${meta.corpus.tag}`)
}
