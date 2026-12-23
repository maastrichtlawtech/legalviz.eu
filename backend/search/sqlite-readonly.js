"use strict";

// better-sqlite3 gives every connection a 16 MB page cache, held outside the V8
// heap once filled. The server keeps three read-only connections open for its
// lifetime (data.sqlite twice, fulltext.sqlite once), and the files' hot pages
// already sit in the operating system's page cache, which it can reclaim. A
// 2 MB cache per connection measured no slower on varied searches.
const READONLY_CACHE_KIB = 2000;

function openReadonlyDatabase(filePath) {
  // Lazy: the standalone CLI can use JSON indexes without the native driver.
  const Database = require("better-sqlite3");
  const database = new Database(filePath, { readonly: true, fileMustExist: true });
  database.pragma(`cache_size = -${READONLY_CACHE_KIB}`);
  return database;
}

module.exports = { READONLY_CACHE_KIB, openReadonlyDatabase };
