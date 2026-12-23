const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const Database = require("better-sqlite3");

const { READONLY_CACHE_KIB, openReadonlyDatabase } = require("./sqlite-readonly");

test("read-only connections refuse writes and cap their page cache", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-readonly-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, "data.sqlite");
  assert.throws(() => openReadonlyDatabase(filePath));
  const writable = new Database(filePath);
  writable.exec("CREATE TABLE items (id INTEGER)");
  writable.close();

  const database = openReadonlyDatabase(filePath);
  t.after(() => database.close());
  assert.equal(database.pragma("cache_size", { simple: true }), -READONLY_CACHE_KIB);
  assert.throws(() => database.exec("INSERT INTO items VALUES (1)"), /readonly/);
});
