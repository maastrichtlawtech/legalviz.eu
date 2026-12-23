"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");

const { enrichSearchRecord } = require("./search-ranking");
const {
  MemorySearchRecords,
  PersistedSearchRecords,
  SEARCH_RECORDS_SCHEMA,
  writeSearchRecords,
} = require("./search-records");

function fixtureRecords() {
  return [
    ["32016R0679", "General Data Protection Regulation (GDPR)", "reg/2016/679"],
    ["32020R0123", "Widget Safety Act (WSA)", "reg/2020/123"],
    ["32020R0123", "Widget Safety Act, second row (WSA)", "reg/2020/123"],
    ["32000L0031", "Directive on electronic commerce", "dir/2000/31"],
    ["32001D0001(01)", "Decision with a punctuated number", "dec/2001/1"],
  ].map(([celex, title, eli]) => enrichSearchRecord({
    celex, title, eli: `http://data.europa.eu/eli/${eli}/oj`, inForce: true, eurovoc: ["privacy"],
  }));
}

function openPersisted(t, records) {
  const database = new Database(":memory:");
  t.after(() => database.close());
  database.exec(`CREATE TABLE citations (kind TEXT, source_celex TEXT, target_celex TEXT);${SEARCH_RECORDS_SCHEMA}`);
  const cite = database.prepare("INSERT INTO citations VALUES (?, ?, ?)");
  for (const [kind, source] of [["legislation", "A"], ["legislation", "A"], ["legislation", "B"], ["case-law", "C"]]) {
    cite.run(kind, source, "32016R0679");
  }
  assert.equal(writeSearchRecords(database, records), records.length);
  return new PersistedSearchRecords(database);
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test("disk and memory records answer every lookup alike", (t) => {
  const persisted = openPersisted(t, fixtureRecords());
  const memory = new MemorySearchRecords(fixtureRecords());

  assert.equal(persisted.count, memory.count);
  assert.deepEqual([...persisted.all()], plain(memory.all()));
  assert.deepEqual([...persisted.uniqueReferences()].sort(), [...memory.uniqueReferences()].sort());

  for (const celex of ["32016R0679", "32020R0123", "32001D0001(01)", "39999R9999", null]) {
    assert.deepEqual(persisted.byCelex(celex), plain(memory.byCelex(celex)), String(celex));
  }
  for (const eli of ["reg/2016/679", "reg/2020/123", "dir/2000/31", "reg/1999/1"]) {
    const key = `http://data.europa.eu/eli/${eli}/oj`;
    assert.deepEqual(persisted.byEli(key), plain(memory.byEli(key)), key);
  }
  for (const key of ["regulation|2016|679", "regulation|2020|123", "directive|2000|31", "decision|1|1", null]) {
    assert.deepEqual(persisted.byReference(key), plain(memory.byReference(key)), String(key));
  }
  for (const key of ["gdpr", "regulation", "ecommerce", "32016r0679", "decision 32001d0001 01", "none"]) {
    for (const max of [undefined, 1, 2]) {
      assert.deepEqual(persisted.byAlias(key, max), plain(memory.byAlias(key, max)), `${key} ${max}`);
    }
  }
});

test("the last row of a duplicated CELEX wins and its reference is ambiguous", (t) => {
  const persisted = openPersisted(t, fixtureRecords());
  assert.match(persisted.byCelex("32020R0123").title, /second row/);
  assert.equal(persisted.byReference("regulation|2020|123"), null);
  assert.equal(persisted.byAlias("regulation").length, 3);
});

test("citation counts are distinct citing acts of legislation", (t) => {
  const { citationCounts } = openPersisted(t, fixtureRecords());
  assert.equal(citationCounts.get("32016R0679"), 2);
  assert.equal(citationCounts.get("32020R0123"), undefined);
});
