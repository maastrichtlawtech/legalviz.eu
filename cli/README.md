# LegalViz CLI

With Node.js 24+, download the GDPR as JSON without running a server.

```sh
npx legalviz get 32016R0679
```

On the first run, npm may ask `Ok to proceed? (y)`. Press Enter to install
LegalViz in npm’s cache and run the command.

If a script redirects output to a file, the prompt can end up in the JSON.
Use `npx -y legalviz get 32016R0679 > gdpr.json` to skip confirmation in that case.

For regular use, install LegalViz globally. `eurlex` is an alias for `legalviz`.

```sh
npm install -g legalviz
legalviz --help
legalviz --version
legalviz get 32016R0679 -o gdpr.json
```

To install a local tarball, run `npm install -g ./legalviz-1.0.0.tgz`.
Save XML with `legalviz fetch 32016R0679 -o gdpr.xml`, then run
`legalviz parse gdpr.xml` offline.

## Cache

`legalviz list` shows the cache. Both commands use `CACHE_DIR`, then `FMX_DIR`,
then the platform default.

- Linux uses `$XDG_CACHE_HOME/legalviz` or `~/.cache/legalviz`.
- macOS uses `~/Library/Caches/legalviz`.
- Windows uses `%LOCALAPPDATA%\legalviz\Cache`.

To reuse an old writable cache (including an earlier `eurlex` directory), set `CACHE_DIR` to its absolute path, for example
`export CACHE_DIR="$HOME/legalviz.eu/backend/law-cache"`. No files are moved or deleted during migration.

## Local search

Download `search-cache.json.gz` from a [data release](https://github.com/maastrichtlawtech/legalviz.eu/releases/tag/data-2026-10-05.01)
or run `npm run build:search-cache` in `backend/`. Set `SEARCH_CACHE_PATH` to the
JSON or gzip file. Without an index, `legalviz search` fails locally. It never
forwards queries to a hosted API. Reference resolution may contact the EU.
