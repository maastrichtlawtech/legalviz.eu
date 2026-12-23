"use strict";

// The act records behind search results and CELEX/ELI/reference/alias lookups.
// The JSON-cache store holds them in memory (MemorySearchRecords). Production
// reads them from data.sqlite on demand (PersistedSearchRecords): ~80k records
// and their lookup maps cost ~100 MB of heap and had to be parsed on every
// start, while a search needs a few hundred of them. The Docker data build
// writes the tables with writeSearchRecords, so keep this file's imports to
// what the Dockerfile's data-builder stage copies.

const { structuralAliases } = require("./search-ranking");
const { normalizeCelexLookupKey } = require("./title-index");

const SEARCH_RECORDS_SCHEMA = `
  -- What sqliteSearchRecords serves, in serving order.
  CREATE TABLE search_records (
    ordinal INTEGER PRIMARY KEY,
    celex TEXT,
    record_json TEXT NOT NULL
  ) STRICT;
  CREATE INDEX search_records_celex ON search_records (celex);
  CREATE TABLE search_record_keys (
    kind TEXT NOT NULL CHECK (kind IN ('eli', 'reference', 'alias')),
    key TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    PRIMARY KEY (kind, key, ordinal)
  ) STRICT, WITHOUT ROWID;
  -- Citing acts per cited act, for the ranking prior.
  CREATE TABLE citation_counts (
    celex TEXT PRIMARY KEY,
    count INTEGER NOT NULL
  ) STRICT, WITHOUT ROWID;
`;

function normalizeEliLookupKey(eli) {
  const normalized = String(eli || "")
    .trim()
    .replace(/\/+$/, "")
    .replace(/^https:/i, "http:")
    .toLowerCase();
  return normalized || null;
}

function normalizeReferenceNumber(value) {
  if (value == null) return null;
  const digits = String(value).trim();
  if (!/^\d+$/.test(digits)) return null;
  return String(Number.parseInt(digits, 10));
}

function normalizeOfficialReferenceLookupKey(reference) {
  const actType = String(reference?.actType || "").trim().toLowerCase();
  const year = String(reference?.year || "").trim();
  const number = normalizeReferenceNumber(reference?.number);

  if (!actType || !year || !number) return null;
  return `${actType}|${year}|${number}`;
}

function referenceKeyOf(record) {
  return normalizeOfficialReferenceLookupKey({
    actType: record.type,
    year: record.celexYear,
    number: record.celexNumber,
  });
}

// Structural aliases are answered from the CELEX lookup; see structuralAliases.
function namedAliases(record) {
  const structural = structuralAliases(record);
  return (record.aliases || []).filter((alias) => !structural.includes(alias));
}

// Almost every lookup has one record. Only allocate a bucket on collision.
// Preserve insertion order (including duplicate rows) for alias ranking.
function addLookup(index, key, record) {
  const match = index.get(key);
  if (!match) index.set(key, record);
  else if (Array.isArray(match)) match.push(record);
  else index.set(key, [match, record]);
}

function allMatches(index, key) {
  const match = index.get(key);
  if (!match) return [];
  return Array.isArray(match) ? match : [match];
}

// Both classes answer: `count`, `all()` (serving order), `byCelex(key)` (the
// last record of a duplicated CELEX), `byEli(key)` and `byReference(key)` (null
// when ambiguous), `byAlias(key, max)` (matches in serving order), and
// `uniqueReferences()`. Keys are already normalised.
class MemorySearchRecords {
  constructor(records) {
    this.records = records;
    this.celexes = new Map();
    this.elis = new Map();
    this.references = new Map();
    this.aliases = new Map();
    for (const record of records) {
      if (Array.isArray(record.aliases)) record.aliases = namedAliases(record);
      const celex = normalizeCelexLookupKey(record.celex);
      if (celex) this.celexes.set(celex, record);
      const eli = normalizeEliLookupKey(record.eli);
      if (eli) addLookup(this.elis, eli, record);
      const reference = referenceKeyOf(record);
      if (reference) addLookup(this.references, reference, record);
      for (const alias of record.aliases || []) addLookup(this.aliases, alias, record);
    }
  }

  get count() {
    return this.records.length;
  }

  all() {
    return this.records;
  }

  byCelex(key) {
    return this.celexes.get(key) || null;
  }

  byEli(key) {
    const matches = allMatches(this.elis, key);
    return matches.length === 1 ? matches[0] : null;
  }

  byReference(key) {
    const matches = allMatches(this.references, key);
    return matches.length === 1 ? matches[0] : null;
  }

  byAlias(key, max = Infinity) {
    return allMatches(this.aliases, key).slice(0, max);
  }

  * uniqueReferences() {
    for (const [key, record] of this.references) {
      if (!Array.isArray(record)) yield [key, record.celex];
    }
  }
}

class PersistedSearchRecords {
  constructor(database) {
    this.database = database;
    this.count = database.prepare("SELECT COUNT(*) AS count FROM search_records").get().count;
    this.celexStatement = database.prepare(
      "SELECT record_json FROM search_records WHERE celex = ? ORDER BY ordinal DESC LIMIT 1"
    ).pluck();
    this.keyStatement = database.prepare(`
      SELECT records.record_json
      FROM search_record_keys AS keys
      JOIN search_records AS records ON records.ordinal = keys.ordinal
      WHERE keys.kind = ? AND keys.key = ?
      ORDER BY keys.ordinal
      LIMIT ?
    `).pluck();
    this.citationCountStatement = database.prepare(
      "SELECT count FROM citation_counts WHERE celex = ?"
    ).pluck();
    // Stands in for the Map of citing-act counts the ranking prior reads.
    this.citationCounts = { get: (celex) => this.citationCountStatement.get(celex) };
  }

  * all() {
    const rows = this.database.prepare("SELECT record_json FROM search_records ORDER BY ordinal").pluck();
    for (const json of rows.iterate()) yield JSON.parse(json);
  }

  byCelex(key) {
    const json = key && this.celexStatement.get(key);
    return json ? JSON.parse(json) : null;
  }

  // SQLite reads a negative limit as "no limit".
  byKey(kind, key, max) {
    return key ? this.keyStatement.all(kind, key, Number.isFinite(max) ? max : -1) : [];
  }

  byEli(key) {
    const matches = this.byKey("eli", key, 2);
    return matches.length === 1 ? JSON.parse(matches[0]) : null;
  }

  byReference(key) {
    const matches = this.byKey("reference", key, 2);
    return matches.length === 1 ? JSON.parse(matches[0]) : null;
  }

  byAlias(key, max = Infinity) {
    return this.byKey("alias", key, max).map((json) => JSON.parse(json));
  }

  * uniqueReferences() {
    const rows = this.database.prepare(`
      SELECT keys.key, records.celex
      FROM (
        SELECT key, MIN(ordinal) AS ordinal FROM search_record_keys
        WHERE kind = 'reference' GROUP BY key HAVING COUNT(*) = 1
      ) AS keys
      JOIN search_records AS records ON records.ordinal = keys.ordinal
    `).raw();
    yield* rows.iterate();
  }
}

// Writes `records` (from sqliteSearchRecords) and returns how many. Call it
// after the citations are inserted: the per-act counts are derived from them.
function writeSearchRecords(database, records) {
  const insertRecord = database.prepare(
    "INSERT INTO search_records (ordinal, celex, record_json) VALUES (?, ?, ?)"
  );
  const insertKey = database.prepare(
    "INSERT INTO search_record_keys (kind, key, ordinal) VALUES (?, ?, ?)"
  );
  records.forEach((record, ordinal) => {
    const aliases = namedAliases(record);
    insertRecord.run(ordinal, normalizeCelexLookupKey(record.celex), JSON.stringify({ ...record, aliases }));
    const eli = normalizeEliLookupKey(record.eli);
    if (eli) insertKey.run("eli", eli, ordinal);
    const reference = referenceKeyOf(record);
    if (reference) insertKey.run("reference", reference, ordinal);
    for (const alias of aliases) insertKey.run("alias", alias, ordinal);
  });
  database.exec(`
    INSERT INTO citation_counts (celex, count)
    SELECT target_celex, COUNT(DISTINCT source_celex)
    FROM citations
    WHERE kind = 'legislation'
    GROUP BY target_celex
  `);
  return records.length;
}

module.exports = {
  MemorySearchRecords,
  PersistedSearchRecords,
  SEARCH_RECORDS_SCHEMA,
  normalizeEliLookupKey,
  normalizeOfficialReferenceLookupKey,
  normalizeReferenceNumber,
  writeSearchRecords,
};
