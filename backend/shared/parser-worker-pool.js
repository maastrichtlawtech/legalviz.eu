"use strict";

const path = require("path");
const { Worker } = require("worker_threads");

const { ClientError } = require("./api-utils");
const { parseFmxXml: defaultParseFmxXml } = require("./fmx-parser-node");
const { parseEurlexHtmlToCombined: defaultParseEurlexHtmlToCombined } = require("./eurlex-html-parser");
const {
  DEFAULT_QUEUE_LIMIT,
  DEFAULT_TASK_DEADLINE_MS,
  WorkerLossError,
  WorkerPoolOverloadError,
  WorkerStartupError,
  WorkerStructuredCloneError,
  createWorkerPool,
} = require("./worker-pool");

// Two workers allow one large parse to proceed while another request is being
// handled, but keep the serving process well below the memory footprint of a
// broad build. The 640 MB per-worker cap matches the build-side default: a
// large act plus its jsdom tree needs headroom, while the cap still bounds a
// malformed or unexpectedly large request. Set PARSER_POOL_SIZE=0 to disable.
const DEFAULT_PARSER_POOL_SIZE = 2;
const DEFAULT_PARSER_WORKER_HEAP_MB = 640;
// The largest 1995 HTML act measured at 383 KB retained about 10 MB per parse
// while its worker was kept in the same event-loop turn: 40 parses reached
// 465 MB against the 640 MB cap. A 40-task interval leaves measured headroom
// for parser variance while amortising the roughly one-second worker startup.
// Set PARSER_WORKER_RECYCLE_TASKS=0 to disable; the generic pool remains off by
// default so build-side callers keep their existing lifetime behavior.
const DEFAULT_PARSER_WORKER_RECYCLE_TASKS = 40;
// An idle worker never collects the garbage its last parse left behind, and
// on a quiet server that was most of the process's resident memory: after a
// run of large acts one idle worker still held ~850 MB of heap. Retiring a
// worker after 15 seconds idle hands that back; the next parse pays the roughly
// one-second worker startup again. That still covers the overlapping requests
// of one law view, while an isolated view no longer holds ~200 MB for a full
// minute. Set PARSER_WORKER_IDLE_MS=0 to keep workers for the life of the
// process.
const DEFAULT_PARSER_WORKER_IDLE_MS = 15_000;
const MAX_CONSECUTIVE_POOL_FAILURES = 3;

function envInteger(name, fallback, { min = 0 } = {}) {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isInteger(value) && value >= min ? value : fallback;
}

// Rebuilds the error a worker reported. Callers branch on ClientError's status
// and code (`law_not_found` drops a stale cached page, for example).
function documentError(reported) {
  const message = reported?.message || "Parser worker reported an unknown error";
  const { client } = reported || {};
  const error = client
    ? new ClientError(message, client.statusCode, client.code, client.details)
    : new Error(message);
  if (reported?.stack) error.stack = reported.stack;
  return error;
}

function createParserPool(options = {}) {
  const poolSize = options.poolSize === undefined
    ? envInteger("PARSER_POOL_SIZE", DEFAULT_PARSER_POOL_SIZE)
    : options.poolSize;
  const workerHeapMb = options.workerHeapMb === undefined
    ? envInteger("PARSER_WORKER_HEAP_MB", DEFAULT_PARSER_WORKER_HEAP_MB, { min: 1 })
    : options.workerHeapMb;
  const recycleAfter = options.recycleAfter === undefined
    ? envInteger("PARSER_WORKER_RECYCLE_TASKS", DEFAULT_PARSER_WORKER_RECYCLE_TASKS)
    : options.recycleAfter;
  const idleTimeoutMs = options.idleTimeoutMs === undefined
    ? envInteger("PARSER_WORKER_IDLE_MS", DEFAULT_PARSER_WORKER_IDLE_MS)
    : options.idleTimeoutMs;
  const parseFmxXmlInline = options.parseFmxXml || defaultParseFmxXml;
  const parseEurlexHtmlToCombinedInline = options.parseEurlexHtmlToCombined || defaultParseEurlexHtmlToCombined;

  function parseInline(kind, input, lang) {
    return kind === "fmx"
      ? parseFmxXmlInline(input)
      : parseEurlexHtmlToCombinedInline(input, lang);
  }

  if (!Number.isInteger(poolSize) || poolSize < 0) {
    throw new Error(`Parser pool size must be a non-negative integer, got ${poolSize}`);
  }
  if (!Number.isInteger(workerHeapMb) || workerHeapMb < 1) {
    throw new Error(`Parser worker heap must be a positive integer, got ${workerHeapMb}`);
  }
  if (!Number.isInteger(recycleAfter) || recycleAfter < 0) {
    throw new Error(`Parser worker recycle threshold must be a non-negative integer, got ${recycleAfter}`);
  }

  if (poolSize === 0) {
    return {
      enabled: false,
      parseFmxXml: (input) => parseInline("fmx", input),
      parseEurlexHtmlToCombined: (input, lang) => parseInline("html", input, lang),
      close: async () => {},
    };
  }

  const pool = createWorkerPool({
    poolSize,
    startOnDemand: true,
    queueLimit: options.queueLimit === undefined ? DEFAULT_QUEUE_LIMIT : options.queueLimit,
    taskDeadlineMs: options.taskDeadlineMs === undefined ? DEFAULT_TASK_DEADLINE_MS : options.taskDeadlineMs,
    recycleAfter,
    idleTimeoutMs,
    workerFactory: options.spawnWorker || (() => new Worker(path.join(__dirname, "parser-worker.js"), {
      resourceLimits: { maxOldGenerationSizeMb: workerHeapMb },
    })),
  });
  let consecutiveFailures = 0;
  let disabled = false;
  let closePromise = null;

  async function close() {
    if (!closePromise) closePromise = pool.close();
    await closePromise;
  }

  async function parse(kind, input, lang) {
    if (disabled) return parseInline(kind, input, lang);

    let reply;
    try {
      reply = await pool.run({ kind, input, lang });
    } catch (error) {
      if (error instanceof WorkerLossError) {
        throw new ClientError(
          "Parser worker was lost; please retry shortly",
          503,
          "parser_worker_unavailable",
        );
      }
      if (error instanceof WorkerPoolOverloadError) {
        throw new ClientError(
          "Parser workers are busy; please retry shortly",
          503,
          "parser_pool_overloaded",
        );
      }
      if (!(error instanceof WorkerStartupError || error instanceof WorkerStructuredCloneError)) {
        throw error;
      }

      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_POOL_FAILURES) {
        disabled = true;
        await close();
      }
      return parseInline(kind, input, lang);
    }

    if (!reply?.ok) {
      // A document-level parser error is not a worker failure, so it stays out
      // of the pool failure classifier above. Parsing the document again here
      // would fail the same way, block the event loop, and load jsdom into the
      // serving process for good.
      throw documentError(reply?.error);
    }

    consecutiveFailures = 0;
    return reply.result;
  }

  return {
    enabled: true,
    parseFmxXml: (input) => parse("fmx", input),
    parseEurlexHtmlToCombined: (input, lang = "ENG") => parse("html", input, lang),
    close,
  };
}

module.exports = {
  DEFAULT_PARSER_POOL_SIZE,
  DEFAULT_PARSER_WORKER_HEAP_MB,
  DEFAULT_PARSER_WORKER_RECYCLE_TASKS,
  DEFAULT_PARSER_WORKER_IDLE_MS,
  DEFAULT_PARSER_QUEUE_LIMIT: DEFAULT_QUEUE_LIMIT,
  DEFAULT_PARSER_TASK_DEADLINE_MS: DEFAULT_TASK_DEADLINE_MS,
  createParserPool,
};
