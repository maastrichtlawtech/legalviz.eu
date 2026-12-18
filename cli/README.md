# LegalViz CLI

Use Node.js 24 or later. Both `legalviz` and its alias `eurlex` run the same CLI
and share the same cache. No API server or checkout is required.

```sh
npm install -g legalviz
legalviz --help
legalviz --version
legalviz get 32016R0679 -o gdpr.json
```

For a one-off command, run `npx legalviz get 32016R0679`. If you have a local
tarball, install it with `npm install -g ./legalviz-1.0.0.tgz`.

`legalviz get 32016R0679` downloads the GDPR from the EU and writes structured JSON.
To save the original Formex XML for later, run `legalviz fetch 32016R0679 -o gdpr.xml`.
You can then run `legalviz parse gdpr.xml -o gdpr.json` offline.

## Where downloads go

Run `legalviz list` to see the cache directory. The CLI uses `CACHE_DIR` first,
then the legacy `FMX_DIR`, then the platform default.

| Platform | Default |
| --- | --- |
| Linux | `$XDG_CACHE_HOME/eurlex` if absolute, otherwise `~/.cache/eurlex` |
| macOS | `~/Library/Caches/eurlex` |
| Windows | `%LOCALAPPDATA%\eurlex\Cache` (defaults to `AppData\Local` under your profile) |

To reuse an old writable cache, set `CACHE_DIR` to its absolute path, e.g.
`export CACHE_DIR="$HOME/legalviz.eu/backend/law-cache"` in a POSIX shell.
For a read-only cache, copy the files you want to the new directory yourself.
The upgrade never moves or deletes old files. The API server keeps its own defaults.

## Local search

`legalviz search` needs a separate index. Download `search-cache.json.gz` from
[a LegalViz data release](https://github.com/maastrichtlawtech/legalviz.eu/releases/tag/data-2026-10-05.01)
or use the output of `npm run build:search-cache` in the repository's `backend` directory.
Point `SEARCH_CACHE_PATH` at the file, compressed or uncompressed.

```sh
export SEARCH_CACHE_PATH="$PWD/search-cache.json.gz"
legalviz search "data protection"
legalviz resolve "Regulation 2016/679"
```

Search never sends queries to a hosted API. Without the index it reports an error.
Reference resolution can contact the EU if the reference is missing locally.
SQLite indexes require the optional `better-sqlite3` driver. If it cannot be
installed, unset `DATA_SQLITE_PATH` and use the JSON index.

## Licence

Like the rest of LegalViz, the CLI is licensed under the GNU Affero General
Public License version 3 only (`AGPL-3.0-only`). See LICENSE in the tarball
or [read the licence online](https://github.com/maastrichtlawtech/legalviz.eu/blob/main/LICENSE).
