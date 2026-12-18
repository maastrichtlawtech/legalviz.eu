#!/usr/bin/env bash
# Run from the repository root with the root development dependencies installed.
set -euo pipefail

output=${1:-}
work=$(mktemp -d)
trap 'chmod -R u+w "$work" && rm -rf "$work"' EXIT
node cli/pack.mjs "$work"
cp src/__fixtures__/gdpr.fmx.xml backend/search/__fixtures__/search-fixture.json LICENSE "$work/"
version=$(node -p "require('./cli/package.json').version")
cd "$work"
npm install --global --prefix "$work/install" --no-audit --no-fund "./legalviz-$version.tgz"
chmod -R a-w install
package="$work/install/lib/node_modules/legalviz"
test ! -w "$package"
cmp LICENSE "$package/LICENSE"
test ! -e "$package/search/data"
test ! -e "$package/server.js"
test "$work/install/bin/legalviz" -ef "$work/install/bin/eurlex"

export PATH="$work/install/bin:$PATH" HOME="$work/home" XDG_CACHE_HOME="$work/cache"
unset CACHE_DIR FMX_DIR DATA_SQLITE_PATH NODE_PATH
export SEARCH_CACHE_PATH="$work/search-fixture.json"
echo 'global.fetch = () => { throw Error("Unexpected network request") }' > offline.cjs
export NODE_OPTIONS='--require=./offline.cjs'
for command in legalviz eurlex; do
  test "$(command -v "$command")" = "$work/install/bin/$command"
  test "$("$command" --version)" = "$version"
  "$command" --help > "$command.txt"
done
cmp legalviz.txt eurlex.txt
legalviz parse gdpr.fmx.xml -o parsed.json
eurlex resolve 'Regulation 2016/679' > resolved.json
legalviz search gdpr > results.json
legalviz list > cache.json
eurlex list | cmp - cache.json

node <<'JS'
const assert = require('node:assert/strict');
assert.equal(require('./parsed.json').articles.length, 99);
assert.equal(require('./resolved.json').resolved.celex, '32016R0679');
assert.equal(require('./results.json').results[0].celex, '32016R0679');
if (process.platform === 'linux') {
  assert.equal(require('./cache.json').cacheDir, process.env.XDG_CACHE_HOME + '/legalviz');
}
JS

# Pass the same bytes tested above to the publishing job.
if [[ -n "$output" ]]; then
  cp "legalviz-$version.tgz" "$output/"
fi
