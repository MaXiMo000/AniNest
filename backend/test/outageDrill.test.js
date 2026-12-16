// Outage drill: how much of AniNest still works while every data provider it
// depends on (AniList, Jikan, MangaDex, AnimeThemes) is down, and how fast.
//
// The real app runs against a simulated provider world (globalThis.fetch is
// replaced for every host but the app itself). First a warm-up: ordinary
// traffic while the providers are healthy, the way the site fills its caches
// in normal use. Then every stored copy is aged by a week, so the server has
// to try the providers first, and its memory is cleared, as after waking from
// sleep: the worst case. Then the same visitor traffic is replayed while the
// providers refuse connections, hang, or answer 503, and the drill reports
// the share of requests answered and the latency. One run instead keeps the
// server's memory (entries expired, as after a quiet hour): an outage that
// starts while the server is up.
//
// Run on its own with `npm run drill`. Production timeouts and breaker
// settings are used throughout, so the numbers are honest, and the test
// fails if they regress.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NODE_ENV = 'test';
for (const key of ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'YOUTUBE_API_KEY', 'TURNSTILE_SECRET_KEY']) process.env[key] = '';
process.env.DB_PATH = path.join(os.tmpdir(), `aninest-drill-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
process.env.RATE_LIMIT = '100000';

const { createApp } = await import('../src/app.js');
const { db } = await import('../src/lib/db.js');
const { cacheClear, cacheExpire } = await import('../src/lib/cache.js');
const { resetUpstreams } = await import('../src/lib/upstream.js');

// ---- The simulated providers -------------------------------------------------

const realFetch = globalThis.fetch;
let mode = 'up'; // 'up' | 'refuse' | 'hang' | 'error'
const PROVIDER_LATENCY_MS = 40;
const IMG = 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/x.jpg';

const media = (idMal) => ({
  id: idMal, idMal, title: { romaji: `Show ${idMal}`, english: `Show ${idMal}` }, coverImage: { large: IMG, extraLarge: IMG },
  averageScore: 80, popularity: 5000, episodes: 12, format: 'TV', season: 'FALL', seasonYear: 2026, status: 'FINISHED',
  source: 'MANGA', description: `A synopsis for show ${idMal}.`, genres: ['Action', 'Drama'], studios: { nodes: [{ name: 'Studio' }] },
  trailer: null, siteUrl: `https://anilist.co/anime/${idMal}`,
});

function anilist(_url, init) {
  const { query, variables } = JSON.parse(init.body);
  if (query.includes('characters(')) {
    return { data: { Media: { characters: { edges: [{ role: 'MAIN', node: { name: { full: 'Hero' }, image: { large: IMG } }, voiceActors: [{ name: { full: 'Voice' }, image: { large: IMG } }] }] } } } };
  }
  if (query.includes('Media(idMal')) return { data: { Media: { ...media(variables.idMal), recommendations: { nodes: [{ mediaRecommendation: media(variables.idMal + 100) }] } } } };
  return { data: { Page: { pageInfo: { hasNextPage: true }, media: Array.from({ length: 20 }, (_, i) => media(9000 + i)) } } };
}

function jikan(url) {
  if (url.pathname.endsWith('/genres/anime')) return { data: [{ mal_id: 1, name: 'Action' }] };
  if (/\/anime\/\d+\/themes$/.test(url.pathname)) return { data: { openings: ['"Song" by Band (eps 1-12)'], endings: [] } };
  if (/\/anime\/\d+\/(characters|recommendations)$/.test(url.pathname)) return { data: [] };
  if (/\/anime\/\d+\/full$/.test(url.pathname)) return { data: { mal_id: Number(url.pathname.split('/')[3]), title: 'Show' } };
  return { data: [{ mal_id: 1, title: 'Show' }], pagination: { has_next_page: false } };
}

const animethemes = () => ({
  anime: [{ animethemes: [{ slug: 'OP1', type: 'OP', song: { title: 'Song', artists: [{ name: 'Band' }] }, animethemeentries: [{ videos: [{ link: 'https://v.animethemes.moe/x.webm', resolution: 720 }] }] }] }],
});

const manga = (id) => ({
  id,
  attributes: { title: { en: `Manga ${id.slice(-2)}` }, altTitles: [], description: { en: 'A manga.' }, contentRating: 'safe', tags: [], status: 'ongoing', year: 2020, originalLanguage: 'ja' },
  relationships: [{ type: 'cover_art', attributes: { fileName: 'cover.jpg' } }, { type: 'author', attributes: { name: 'Author' } }],
});
const mangadex = (url) => (url.pathname === '/manga'
  ? { data: Array.from({ length: 20 }, (_, i) => manga(`00000000-0000-4000-9000-${String(i).padStart(12, '0')}`)), total: 100 }
  : { data: manga(url.pathname.split('/')[2]) });

const PROVIDERS = { 'graphql.anilist.co': anilist, 'api.jikan.moe': jikan, 'api.animethemes.moe': animethemes, 'api.mangadex.org': mangadex };
const calls = new Map();

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.hostname === '127.0.0.1') return realFetch(input, init);
  calls.set(url.hostname, (calls.get(url.hostname) || 0) + 1);
  const provider = PROVIDERS[url.hostname];
  if (!provider || mode === 'refuse') throw new TypeError('fetch failed');
  if (mode === 'hang') {
    return new Promise((_, reject) => {
      if (init.signal?.aborted) reject(init.signal.reason);
      init.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });
  }
  if (mode === 'error') return Response.json({ error: 'Service unavailable' }, { status: 503 });
  await new Promise((r) => { setTimeout(r, PROVIDER_LATENCY_MS); });
  return Response.json(provider(url, init));
};

// ---- Visitor traffic -------------------------------------------------------

// What visitors ask for, weighted the way traffic falls: popular titles far
// more than the long tail (1/rank), detail pages more than lists.
const ANIME = Array.from({ length: 30 }, (_, i) => 5001 + i);
const MANGA = Array.from({ length: 12 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
const QUERIES = ['frieren', 'one piece', 'cowboy bebop', 'mushishi', 'monster', 'haikyu', 'mob psycho', 'trigun', 'vinland', 'nana', 'ping pong', 'dorohedoro'];

function catalog() {
  const out = [];
  ANIME.forEach((id, i) => {
    const w = 1 / (i + 1);
    out.push([`/api/anime/${id}/full`, 4 * w], [`/api/anime/${id}/characters`, 2 * w], [`/api/anime/${id}/recommendations`, 2 * w], [`/api/anime/${id}/themes`, w]);
  });
  out.push(['/api/anime/top?page=1', 6], ['/api/anime/top?page=2', 2], ['/api/anime/top?page=3', 1], ['/api/anime/season/now', 4], ['/api/anime/genres', 3]);
  QUERIES.forEach((q, i) => out.push([`/api/anime/search?q=${encodeURIComponent(q)}`, 3 / (i + 1)]));
  MANGA.forEach((id, i) => out.push([`/api/manga/${id}`, 3 / (i + 1)]));
  out.push(['/api/manga/search?sort=popular&page=1', 3], ['/api/manga/search?sort=popular&page=2', 1]);
  return out;
}

function sample(count, seed) {
  let s = seed >>> 0;
  const rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const entries = catalog();
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  return Array.from({ length: count }, () => {
    let r = rand() * total;
    return entries.find(([, w]) => (r -= w) <= 0)?.[0] ?? entries[0][0];
  });
}

const VISITORS = 10; // requests in flight at once

let base;
async function replay(urls) {
  const queue = [...urls];
  const results = [];
  await Promise.all(Array.from({ length: VISITORS }, async () => {
    while (queue.length) {
      const url = queue.shift();
      const started = performance.now();
      // eslint-disable-next-line no-await-in-loop
      const res = await realFetch(base + url);
      // eslint-disable-next-line no-await-in-loop
      await res.arrayBuffer();
      results.push({ url, ok: res.status === 200, ms: performance.now() - started });
    }
  }));
  return results;
}

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const share = (rows) => (rows.length ? rows.filter((r) => r.ok).length / rows.length : 1);

// ---- The drill -------------------------------------------------------------

let server;
before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => { server.on('listening', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  globalThis.fetch = realFetch;
  await new Promise((resolve) => { server.close(resolve); });
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DB_PATH + suffix, { force: true });
});

// The running-server case goes first, while memory still holds the warm-up.
const SCENARIOS = [
  { mode: 'hang', label: 'every provider hangs, server already running', restart: false },
  { mode: 'refuse', label: 'every provider refuses connections, server just woke', restart: true },
  { mode: 'error', label: 'every provider answers 503, server just woke', restart: true },
  { mode: 'hang', label: 'every provider hangs (never answers), server just woke', restart: true },
];
const isSearch = (url) => url.includes('/search?');

test('outage drill: what visitors still get while every data provider is down', { timeout: 240_000 }, async (t) => {
  // Before the outage: the site in normal use fills its caches.
  mode = 'up';
  const warm = await replay(sample(400, 1));
  assert.equal(share(warm), 1, 'with healthy providers every request is answered');
  const seen = new Set(warm.map((r) => r.url));
  // Stored copies are written in the background; wait for the last of them.
  let rows = -1;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const now = Number((await db.execute('SELECT COUNT(*) AS n FROM api_cache')).rows[0].n);
    if (now === rows) break;
    rows = now;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => { setTimeout(r, 100); });
  }
  await db.execute({ sql: 'UPDATE api_cache SET fetched_at = fetched_at - ?', args: [7 * 24 * 60 * 60 * 1000] });

  const traffic = sample(300, 2);
  const report = [];
  for (const { mode: scenario, label, restart } of SCENARIOS) {
    // After a restart nothing is in memory; otherwise everything there is past its TTL.
    if (restart) cacheClear(); else cacheExpire();
    resetUpstreams(); // no circuit has seen a failure yet
    calls.clear();
    mode = scenario;
    // eslint-disable-next-line no-await-in-loop
    const results = await replay(traffic);
    const ms = results.map((r) => r.ms);
    report.push({
      label,
      answered: share(results),
      pagesSeen: share(results.filter((r) => seen.has(r.url) && !isSearch(r.url))),
      searchesSeen: share(results.filter((r) => seen.has(r.url) && isSearch(r.url))),
      p50: percentile(ms, 50),
      p95: percentile(ms, 95),
      max: Math.max(...ms),
      slowOver1s: ms.filter((v) => v > 1000).length,
      providerCalls: [...calls.values()].reduce((a, b) => a + b, 0),
      restart,
    });
  }
  mode = 'up';

  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  const ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
  const unseen = traffic.filter((u) => !seen.has(u)).length;
  t.diagnostic(`warm-up: ${warm.length} requests over ${seen.size} addresses; outage: ${traffic.length} requests, ${VISITORS} at a time, every stored copy a week old, ${unseen} requests for addresses never visited before`);
  t.diagnostic('| Outage | All requests answered | Pages visited before | Searches made before | p50 | p95 | max | > 1 s | Calls to providers |');
  t.diagnostic('|---|---|---|---|---|---|---|---|---|');
  for (const r of report) {
    t.diagnostic(`| ${r.label} | ${pct(r.answered)} | ${pct(r.pagesSeen)} | ${pct(r.searchesSeen)} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.max)} | ${r.slowOver1s} | ${r.providerCalls} |`);
  }

  for (const r of report) {
    assert.equal(r.pagesSeen, 1, `${r.label}: every page visited before the outage is answered`);
    assert.ok(r.p95 < 2000, `${r.label}: p95 ${ms(r.p95)}`);
    assert.ok(r.providerCalls < 100, `${r.label}: circuit breakers stop the calls (${r.providerCalls} made)`);
  }
  // Free-text searches are kept in memory only (their key space has no
  // bound), so they survive an outage while the server runs, not a restart.
  assert.equal(report.find((r) => !r.restart).searchesSeen, 1);
});
