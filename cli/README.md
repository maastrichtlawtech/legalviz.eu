# LegalViz CLI

With Node.js 24 or later and npm, install the downloaded tarball from its folder.
Use a writable npm prefix whose executables are on your PATH. npm downloads the
dependencies during installation. No API server or source checkout is required.

```sh
npm install -g ./eurlex-1.0.0.tgz
eurlex --help
eurlex --version
eurlex get 32016R0679 -o gdpr.json
```

The last command downloads the GDPR from the EU and writes structured JSON.
To save the original Formex XML for later, run `eurlex fetch 32016R0679 -o gdpr.xml`.
You can then run `eurlex parse gdpr.xml -o gdpr.json` offline.

## Where downloads go

Run `eurlex list` to see the cache directory. The CLI uses `CACHE_DIR` first,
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

`eurlex search` needs a separate index. Download `search-cache.json.gz` from
[a LegalViz data release](https://github.com/maastrichtlawtech/legalviz.eu/releases/tag/data-2026-10-05.01)
or use the output of `npm run build:search-cache` in the repository's `backend` directory.
Point `SEARCH_CACHE_PATH` at the file, compressed or uncompressed.

```sh
export SEARCH_CACHE_PATH="$PWD/search-cache.json.gz"
eurlex search "data protection"
eurlex resolve "Regulation 2016/679"
```

Search never sends queries to a hosted API. Without the index it reports an error.
Reference resolution can contact the EU if the reference is missing locally.
SQLite indexes require the optional `better-sqlite3` driver. If it cannot be
installed, unset `DATA_SQLITE_PATH` and use the JSON index.

## Licence

Like the rest of LegalViz, the CLI is licensed under the GNU Affero General
Public License version 3 only (`AGPL-3.0-only`). See LICENSE in the tarball
or [read the licence online](https://github.com/maastrichtlawtech/legalviz.eu/blob/main/LICENSE).
