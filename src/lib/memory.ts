// Harness memory: a timestamped offer cache and a run log.
// Lives in process memory (and /tmp when available) so repeat runs reuse fresh
// distributor data instead of burning API quota, and so the agent can compare
// a new run with the previous one for the same BOM.

import fs from "fs";
import path from "path";
import type { Offer, StrategyKey } from "./types";

const DIR = process.env.MEMORY_DIR || "/tmp/subtier-memory";
const CACHE_FILE = path.join(DIR, "offer-cache.json");
const RUNS_FILE = path.join(DIR, "runs.json");

type CacheEntry = { fetchedAt: string; offers: Omit<Offer, "lineId" | "id">[] };
type RunMemo = { bomKey: string; runId: string; at: string; recommended: StrategyKey; total: number };

const g = globalThis as unknown as {
  __offerCache?: Record<string, CacheEntry>;
  __runs?: RunMemo[];
};

function load<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function save(file: string, data: unknown) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
  } catch {
    // Read-only filesystem: keep in-process memory only.
  }
}

function cache() {
  if (!g.__offerCache) g.__offerCache = load(CACHE_FILE, {});
  return g.__offerCache;
}

function runs() {
  if (!g.__runs) g.__runs = load(RUNS_FILE, []);
  return g.__runs;
}

export function cacheKey(source: string, mpn: string) {
  return `${source}::${mpn.trim().toUpperCase()}`;
}

export function getCached(source: string, mpn: string, maxAgeMin: number): CacheEntry | null {
  const e = cache()[cacheKey(source, mpn)];
  if (!e) return null;
  const age = (Date.now() - Date.parse(e.fetchedAt)) / 60000;
  return age <= maxAgeMin ? e : null;
}

export function putCached(source: string, mpn: string, entry: CacheEntry) {
  cache()[cacheKey(source, mpn)] = entry;
  save(CACHE_FILE, cache());
}

export function lastRunFor(bomKey: string): RunMemo | null {
  const r = runs().filter((x) => x.bomKey === bomKey);
  return r.length ? r[r.length - 1] : null;
}

export function rememberRun(m: RunMemo) {
  const r = runs();
  r.push(m);
  if (r.length > 200) r.splice(0, r.length - 200);
  save(RUNS_FILE, r);
}
