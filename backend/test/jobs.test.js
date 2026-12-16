// Background jobs (lib/jobs.js) and the token-protected trigger an external
// scheduler calls while the server would otherwise be asleep.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NODE_ENV = 'test';
for (const key of ['TURSO_DATABASE_URL', 'RESEND_API_KEY', 'SMTP_USER', 'SMTP_PASS', 'YOUTUBE_API_KEY']) process.env[key] = '';
process.env.DB_PATH = path.join(os.tmpdir(), `aninest-jobs-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
const TOKEN = 'test-jobs-token-0123456789abcdef';

const { createApp } = await import('../src/app.js');
const { db } = await import('../src/lib/db.js');
const { runDueJobs } = await import('../src/lib/jobs.js');
const { setWarmupSources } = await import('../src/lib/cacheWarmup.js');

let server;
let base;
before(async () => {
  setWarmupSources({ lists: async () => [], pause: async () => {} });
  process.env.JOBS_TOKEN = TOKEN;
  server = createApp().listen(0);
  delete process.env.JOBS_TOKEN;
  await new Promise((resolve) => { server.on('listening', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => { server.close(resolve); });
  db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(process.env.DB_PATH + suffix, { force: true });
});

const run = (headers = {}) => fetch(`${base}/api/jobs/run`, { method: 'POST', headers });
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const byJob = (jobs) => Object.fromEntries(jobs.map((j) => [j.job, j]));

test('the trigger needs the bearer token, and needs no session or CSRF token', async () => {
  assert.equal((await run()).status, 401);
  assert.equal((await run(bearer('wrong'))).status, 401);
  assert.equal((await run({ Authorization: TOKEN })).status, 401, 'the Bearer scheme is required');
  const res = await run(bearer(TOKEN));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('without JOBS_TOKEN the trigger does not exist', async () => {
  const bare = createApp().listen(0);
  await new Promise((resolve) => { bare.on('listening', resolve); });
  const res = await fetch(`http://127.0.0.1:${bare.address().port}/api/jobs/run`, { method: 'POST', headers: bearer(TOKEN) });
  await new Promise((resolve) => { bare.close(resolve); });
  assert.equal(res.status, 404);
});

test('due jobs run once, then wait their interval; jobs this deployment lacks are off', async () => {
  await db.execute('DELETE FROM job_runs');
  const first = await (await run(bearer(TOKEN))).json();
  const jobs = byJob(first.jobs);
  assert.equal(first.failed, 0);
  for (const name of ['prune', 'prediction-reminders', 'manga-updates', 'cache-warmup']) assert.equal(jobs[name].ok, true, name);
  assert.deepEqual(jobs['manga-updates'].result, { tracked: 0, checked: 0, notified: 0 });
  assert.equal(jobs.digests.skipped, 'off', 'no mail service configured');
  assert.equal(jobs['watch-sources'].skipped, 'off', 'no YouTube key configured');

  const again = byJob((await (await run(bearer(TOKEN))).json()).jobs);
  for (const name of ['prune', 'prediction-reminders', 'manga-updates', 'cache-warmup']) assert.equal(again[name].skipped, 'not due', name);

  // Two hours on, only the hourly jobs are due again.
  await db.execute({ sql: 'UPDATE job_runs SET started_at = started_at - ?', args: [2 * 60 * 60 * 1000] });
  const later = byJob((await (await run(bearer(TOKEN))).json()).jobs);
  assert.equal(later.prune.ok, true);
  assert.equal(later['prediction-reminders'].ok, true);
  assert.equal(later['manga-updates'].skipped, 'not due');
  assert.equal(later['cache-warmup'].skipped, 'not due');
});

test('a failing job is recorded and the others still run', async () => {
  const report = await runDueJobs({
    'test-broken': { everyMs: 1000, run: async () => { throw new Error('upstream exploded'); } },
    'test-fine': { everyMs: 1000, run: async () => ({ done: 1 }) },
  });
  assert.deepEqual(report.map((r) => [r.job, r.ok]), [['test-broken', false], ['test-fine', true]]);
  const row = (await db.execute("SELECT ok, result, finished_at FROM job_runs WHERE name = 'test-broken'")).rows[0];
  assert.equal(row.ok, 0);
  assert.match(row.result, /upstream exploded/);
  assert.ok(row.finished_at);
});

test('two triggers at once claim each job only once', async () => {
  let runs = 0;
  const slow = { 'test-slow': { everyMs: 60_000, run: async () => { runs += 1; await new Promise((r) => setTimeout(r, 50)); return {}; } } };
  const [a, b] = await Promise.all([runDueJobs(slow), runDueJobs(slow)]);
  assert.equal(runs, 1);
  assert.deepEqual([a[0].ok ?? a[0].skipped, b[0].ok ?? b[0].skipped].sort(), [true, 'not due'].sort());
});
