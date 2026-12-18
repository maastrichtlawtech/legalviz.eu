const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
const backendDir = path.join(__dirname, "..");
const cliPath = path.join(__dirname, "legalviz.js");
const fixturePath = path.join(backendDir, "search", "__fixtures__", "search-fixture.json");

async function runCli(args, env = {}) {
  return execFileAsync(process.execPath, [cliPath, ...args], {
    cwd: backendDir,
    env: {
      ...process.env,
      ...env,
    },
  });
}

function createFetchBlocker() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "legalviz-cli-fetch-"));
  const modulePath = path.join(tempDir, "block-fetch.js");
  fs.writeFileSync(modulePath, "global.fetch = async () => { throw new Error('fetch should not be called'); };\n", "utf8");
  return modulePath;
}

test("legalviz search uses the configured cache file", async () => {
  const { stdout } = await runCli(["search", "payment services directive"], {
    SEARCH_CACHE_PATH: fixturePath,
  });
  const payload = JSON.parse(stdout);

  assert.equal(payload.results[0]?.celex, "32015L2366");
});

test("legalviz search fails cleanly when cache file is unavailable", async () => {
  await assert.rejects(
    runCli(["search", "gdpr"], {
      SEARCH_CACHE_PATH: path.join(os.tmpdir(), `missing-cache-${Date.now()}.json`),
    }),
    (error) => {
      assert.match(error.stderr, /Search cache not available/);
      return true;
    }
  );
});

test("legalviz resolve uses the legal cache before network fetches", async () => {
  const fetchBlocker = createFetchBlocker();
  const { stdout } = await runCli(["resolve", "Directive 2015/2366"], {
    NODE_OPTIONS: `--require ${fetchBlocker}`,
    SEARCH_CACHE_PATH: fixturePath,
  });
  const payload = JSON.parse(stdout);

  assert.equal(payload.resolved?.celex, "32015L2366");
  assert.equal(payload.resolved?.source, "search-cache");
});

test("legalviz resolve-url uses the legal cache before network fetches", async () => {
  const fetchBlocker = createFetchBlocker();
  const { stdout } = await runCli(["resolve-url", "https://eur-lex.europa.eu/eli/dir/2015/2366/oj"], {
    NODE_OPTIONS: `--require ${fetchBlocker}`,
    SEARCH_CACHE_PATH: fixturePath,
  });
  const payload = JSON.parse(stdout);

  assert.equal(payload.resolved?.celex, "32015L2366");
  assert.equal(payload.resolved?.source, "search-cache");
});

test("legalviz resolve rejects an invalid --lang instead of silently defaulting to ENG", async () => {
  await assert.rejects(
    runCli(["resolve", "Directive 2015/2366", "--lang", "XX"], {
      SEARCH_CACHE_PATH: fixturePath,
    }),
    (error) => {
      assert.match(error.stderr, /Invalid language code: XX/);
      return true;
    }
  );
});

test("legalviz resolve-url rejects an invalid --lang instead of silently defaulting to ENG", async () => {
  await assert.rejects(
    runCli(["resolve-url", "https://eur-lex.europa.eu/eli/dir/2015/2366/oj", "--lang", "XX"], {
      SEARCH_CACHE_PATH: fixturePath,
    }),
    (error) => {
      assert.match(error.stderr, /Invalid language code: XX/);
      return true;
    }
  );
});

test("CLI cache defaults and overrides are independent of the install path", () => {
  const { cliCacheDir } = require("./cache-dir");
  const home = "/home/user";
  const env = { XDG_CACHE_HOME: "/xdg" };
  assert.equal(cliCacheDir({}, "linux", home), "/home/user/.cache/legalviz");
  assert.equal(cliCacheDir({ XDG_CACHE_HOME: "relative" }, "linux", home), "/home/user/.cache/legalviz");
  assert.equal(cliCacheDir(env, "linux", home), "/xdg/legalviz");
  assert.equal(cliCacheDir(env, "darwin", home), "/home/user/Library/Caches/legalviz");
  assert.equal(cliCacheDir({ LOCALAPPDATA: "D:\\Local" }, "win32", "C:\\User"), "D:\\Local\\legalviz\\Cache");
  assert.equal(cliCacheDir({}, "win32", "C:\\User"), "C:\\User\\AppData\\Local\\legalviz\\Cache");
  assert.equal(cliCacheDir({ ...env, FMX_DIR: "/legacy" }, "linux", home), "/legacy");
  assert.equal(cliCacheDir({ CACHE_DIR: "/new", FMX_DIR: "/legacy" }, "linux", home), "/new");
});

test("help and version work without a writable cache", async () => {
  const env = { CACHE_DIR: cliPath };
  assert.equal((await runCli(["--version"], env)).stdout.trim(), require("../package.json").version);
  assert.match((await runCli(["--help"], env)).stdout, /--version/);
});

test("fetch writes only to the selected cache and keeps stdout parseable", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "legalviz-fetch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mock = path.join(dir, "cellar.cjs");
  const xml = '<ACT><ENACTING.TERMS><DIVISION><ARTICLE IDENTIFIER="001"><TI.ART>Article 1</TI.ART><ALINEA>Example</ALINEA></ARTICLE></DIVISION></ENACTING.TERMS></ACT>';
  fs.writeFileSync(mock, `
    const uri = "https://publications.europa.eu/resource/oj/L_202401689.ENG.fmx4";
    const xml = ${JSON.stringify(xml)};
    let calls = 0;
    global.fetch = async () => {
      const link = [uri, uri + ".1.xml"][calls++];
      return new Response(link ? '<rdf:resource="' + link + '" />' : xml,
        { headers: { "content-length": String(xml.length) } });
    };
  `);
  const legacy = path.join(dir, "legacy");
  const current = path.join(dir, "current");
  const env = {
    NODE_OPTIONS: '--require "' + mock + '"',
    SEARCH_CACHE_PATH: fixturePath,
    FULLTEXT_SQLITE_PATH: path.join(dir, "unused.sqlite"),
    FMX_DIR: legacy,
    CACHE_DIR: current,
  };
  for (const cache of [current, legacy]) {
    const { stdout } = await runCli(["fetch", "32024R1689"], env);
    assert.equal(stdout, xml);
    assert.equal(fs.readFileSync(path.join(cache, "L_202401689.ENG.fmx4.1.xml"), "utf8"), xml);
    if (cache === current) assert.equal(fs.existsSync(legacy), false);
    env.CACHE_DIR = "";
  }
  const parsed = await runCli(["parse", path.join(current, "L_202401689.ENG.fmx4.1.xml")], env);
  assert.equal(JSON.parse(parsed.stdout).articles.length, 1);
});
