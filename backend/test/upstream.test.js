// The shared upstream fetch helper (timeout, circuit breaker, pacing) and the
// cache's stale-while-refresh, against a local HTTP server.

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.NODE_ENV = 'test';
const { upstreamFetch, isOutage, resetUpstreams } = await import('../src/lib/upstream.js');
const { cached, cacheClear } = await import('../src/lib/cache.js');

let server;
let base;
let hits = 0;
let reply = (_req, res) => res.end('ok');

before(async () => {
  server = http.createServer((req, res) => { hits += 1; reply(req, res); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => { server.closeAllConnections(); server.close(); });

beforeEach(() => {
  resetUpstreams();
  cacheClear();
  hits = 0;
  reply = (_req, res) => res.end('ok');
});

const status = (code) => (_req, res) => { res.statusCode = code; res.end(); };

test('a hanging upstream is cut off at the timeout with a 504', async () => {
  reply = () => {}; // never answers
  const started = Date.now();
  await assert.rejects(upstreamFetch(`${base}/hang`, { timeoutMs: 150 }), (err) => err.status === 504);
  assert.ok(Date.now() - started < 1000, 'gave up long before Node’s own 300 s');
});

test('five failures in a row open the circuit: later calls fail at once without going out', async (t) => {
  reply = status(503);
  for (let i = 0; i < 5; i += 1) assert.equal((await upstreamFetch(`${base}/x`)).status, 503); // eslint-disable-line no-await-in-loop
  await assert.rejects(upstreamFetch(`${base}/x`), (err) => err.status === 503 && err.circuitOpen);
  assert.equal(hits, 5, 'the sixth call never reached the server');

  // After the cooldown a single trial call goes out; a second one waits it out.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(30_001);
  reply = (_req, res) => setTimeout(() => res.end('back'), 50);
  const trial = upstreamFetch(`${base}/x`);
  await assert.rejects(upstreamFetch(`${base}/x`), (err) => err.circuitOpen);
  assert.equal((await trial).status, 200);
  assert.equal((await upstreamFetch(`${base}/x`)).status, 200, 'a good trial call closes the circuit');
});

test('a failed trial call reopens the circuit', async (t) => {
  reply = status(500);
  for (let i = 0; i < 5; i += 1) await upstreamFetch(`${base}/y`); // eslint-disable-line no-await-in-loop
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(30_001);
  assert.equal((await upstreamFetch(`${base}/y`)).status, 500);
  await assert.rejects(upstreamFetch(`${base}/y`), (err) => err.circuitOpen);
});

test('not-found answers and rate limits are told apart', async () => {
  reply = status(404);
  for (let i = 0; i < 8; i += 1) assert.equal((await upstreamFetch(`${base}/missing`)).status, 404); // eslint-disable-line no-await-in-loop
  assert.equal(hits, 8, 'a 404 is an answer, not a failure');
  assert.equal(isOutage({ status: 404 }), false);
  assert.equal(isOutage({ status: 403 }), false);
  for (const s of [undefined, 408, 429, 500, 503, 504]) assert.equal(isOutage({ status: s }), true, String(s));
});

test('paced calls to one host start at least the gap apart', async () => {
  // Timed as each call goes out: when the server reads it depends on load.
  const starts = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (...args) => { starts.push(performance.now()); return realFetch(...args); };
  try {
    await Promise.all([1, 2, 3].map(() => upstreamFetch(`${base}/paced`, { minGapMs: 60 })));
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(starts[1] - starts[0] >= 55 && starts[2] - starts[1] >= 55, JSON.stringify(starts));
});

test('calls queued for a paced host stop waiting once its circuit opens', async () => {
  reply = status(503);
  const started = Date.now();
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => upstreamFetch(`${base}/queued`, { minGapMs: 200 })));
  const elapsed = Date.now() - started;
  assert.equal(hits, 5, 'only the calls before the circuit opened went out');
  assert.equal(results.filter((r) => r.status === 'rejected' && r.reason.circuitOpen).length, 7);
  assert.ok(elapsed < 1500, `the other seven didn't wait their turn (${elapsed} ms, ~2.2 s if they had)`);
});

test('stale-while-refresh: an expired value is served at once while one call refreshes it', async () => {
  let version = 1;
  let calls = 0;
  const load = async () => { calls += 1; await new Promise((r) => setTimeout(r, 40)); return `v${version}`; };
  assert.equal(await cached('swr', 10, load, { stale: true }), 'v1');
  await new Promise((r) => setTimeout(r, 20));
  version = 2;
  const started = Date.now();
  assert.equal(await cached('swr', 10, load, { stale: true }), 'v1', 'the old value, without waiting');
  assert.equal(await cached('swr', 10, load, { stale: true }), 'v1');
  assert.ok(Date.now() - started < 30);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(calls, 2, 'one background refresh, not one per visitor');
  assert.equal(await cached('swr', 10, load, { stale: true }), 'v2');
});

test('stale-while-refresh: an outage keeps the old value, a definitive answer drops it', async () => {
  await cached('keep', 5, async () => 'old', { stale: true });
  await cached('drop', 5, async () => 'old', { stale: true });
  await new Promise((r) => setTimeout(r, 10));
  const fail = (s) => async () => { throw Object.assign(new Error('nope'), { status: s }); };
  assert.equal(await cached('keep', 5, fail(503), { stale: true }), 'old');
  assert.equal(await cached('drop', 5, fail(404), { stale: true }), 'old');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(await cached('keep', 5, fail(503), { stale: true }), 'old');
  await assert.rejects(cached('drop', 5, fail(404), { stale: true }), (err) => err.status === 404);
});

test('without the stale option an expired value is never served', async () => {
  await cached('plain', 5, async () => 'old');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(await cached('plain', 5, async () => 'new'), 'new');
});
