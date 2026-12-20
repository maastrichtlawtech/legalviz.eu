import { afterEach, expect, it, vi } from "vitest";
import { datasetMeta } from "../../.github/scripts/dataset-meta.mjs";
import { fetchDatasetMeta } from "./formexApi.js";

const pins = `ARG DATA_RELEASE_REPO=maastrichtlawtech/legalviz.eu
ARG DATA_RELEASE_TAG=data-2026-12-05.01
ARG FULLTEXT_RELEASE_TAG=fulltext-2026-11-05.01
ARG DATA_RELEASE_REPO=maastrichtlawtech/legalviz.eu
ARG CORPUS_RELEASE_TAG=corpus-2026-12-05.01`;

afterEach(() => vi.unstubAllGlobals());

it("publishes the pinned build date separately from older source dates and independent full-text releases", () => {
  const builtAt = "2026-12-05T12:59:00.729Z";
  const generatedAt = "2026-08-27T14:18:11.213Z";
  const manifests = {
    "data-2026-12-05.01": { builtAt, source: { search: { generatedAt } } },
    "fulltext-2026-11-05.01": { generatedAt: "2026-11-05T12:00:00Z" },
    "fulltext-2026-12-05.01": { generatedAt: "2026-12-05T13:00:00Z" },
  };
  const read = vi.fn((repo, tag) => manifests[tag]);
  const first = datasetMeta(pins, read);
  expect(first.data).toEqual({ tag: "data-2026-12-05.01", builtAt, generatedAt });
  expect(first.citationGraph.generatedAt).toBeNull();
  expect(first.fulltext.generatedAt).toBe("2026-11-05T12:00:00Z");
  const next = datasetMeta(pins.replace("fulltext-2026-11", "fulltext-2026-12"), read);
  expect(next.data).toEqual(first.data);
  expect(next.fulltext.generatedAt).toBe("2026-12-05T13:00:00Z");
});

it("fails publication on conflicting release pins or missing timestamps", () => {
  expect(() => datasetMeta(pins + "\nARG DATA_RELEASE_TAG=data-v4", vi.fn())).toThrow(/DATA_RELEASE_TAG/);
  expect(() => datasetMeta(pins, () => ({}))).toThrow(/timestamp/);
});

it("loads only the same-origin static file, even when it is unavailable", async () => {
  const meta = { data: { builtAt: "2026-12-05T12:59:00.729Z" } };
  const get = vi.fn().mockResolvedValueOnce(Response.json(meta)).mockResolvedValueOnce(new Response("", { status: 404 }));
  vi.stubGlobal("fetch", get);
  await expect(fetchDatasetMeta()).resolves.toEqual(meta);
  await expect(fetchDatasetMeta()).rejects.toMatchObject({ status: 404 });
  expect(get.mock.calls.map(([url]) => url)).toEqual(["/dataset-meta.json", "/dataset-meta.json"]);
});
