import { isOutage } from './upstream.js';

// Small shared TTL cache. Every visitor hitting /api/anime/top, for example,
// reuses the same cached page instead of triggering a fresh Jikan/AniList
// call each time — this is the main lever that keeps us well under Jikan's
// rate limit even with many concurrent site visitors.
//
// Capped at MAX_ENTRIES, least recently used first out: some keys come from
// free text (studio and voice-actor names), and an uncapped Map would grow
// until the 512 MB instance ran out of memory.
//
// Third-party data opts into stale-while-refresh with { stale: true }: once
// its TTL is up, the old value is still served for up to STALE_MS while one
// background call refreshes it, so visitors don't wait on a provider for data
// we already hold. A refresh that fails with an outage keeps the old value;
// a definitive answer (a 404) drops it.

const MAX_ENTRIES = Number(process.env.CACHE_MAX_ENTRIES) || 5000;
const STALE_MS = 24 * 60 * 60 * 1000;
const store = new Map();
// Loads in progress, so twenty visitors arriving on a cold cache share one
// upstream call instead of sending twenty.
const inFlight = new Map();

export function cacheGet(key) {
  const hit = store.get(key);
  if (!hit) return undefined;
  const now = Date.now();
  if (now > hit.expiresAt) {
    if (now >= hit.staleUntil) store.delete(key);
    return undefined;
  }
  // Map keeps insertion order; re-inserting marks this key most recently used.
  store.delete(key);
  store.set(key, hit);
  return hit.value;
}

export function cacheSet(key, value, ttlMs, staleMs = 0) {
  const expiresAt = Date.now() + ttlMs;
  store.delete(key);
  store.set(key, { value, expiresAt, staleUntil: staleMs ? expiresAt + staleMs : 0 });
  while (store.size > MAX_ENTRIES) store.delete(store.keys().next().value);
}

export function cacheSize() {
  return store.size;
}

function load(key, ttlMs, fn, staleMs) {
  const loading = (async () => {
    try {
      const value = await fn();
      cacheSet(key, value, ttlMs, staleMs);
      return value;
    } catch (err) {
      if (!isOutage(err)) store.delete(key);
      throw err;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, loading);
  return loading;
}

export async function cached(key, ttlMs, fn, { stale = false } = {}) {
  const hit = cacheGet(key);
  if (hit !== undefined) return hit;
  const old = store.get(key);
  if (old && Date.now() < old.staleUntil) {
    if (!inFlight.has(key)) load(key, ttlMs, fn, STALE_MS).catch(() => {});
    return old.value;
  }
  if (inFlight.has(key)) return inFlight.get(key);
  return load(key, ttlMs, fn, stale ? STALE_MS : 0);
}

// Test hooks: an empty cache, as after a restart; every entry past its TTL,
// as after a quiet spell.
export function cacheClear() {
  store.clear();
}

export function cacheExpire() {
  for (const entry of store.values()) entry.expiresAt = Date.now() - 1;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (now > entry.expiresAt && now >= entry.staleUntil) store.delete(key);
  }
}, 10 * 60 * 1000).unref();
