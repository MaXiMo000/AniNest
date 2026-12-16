import { db } from './db.js';
import { logger } from './logger.js';
import { pruneExpiredSessions } from './auth.js';
import { pruneLoginFailures } from './loginThrottle.js';
import { isMailEnabled } from './mailer.js';
import { runDigests } from './digest.js';
import { runPredictionReminders } from './predictions.js';
import { pollMangaUpdates } from './mangaUpdates.js';
import { checkWatchSources } from './watchSourceHealth.js';
import { isConfigured as youtubeConfigured } from './youtube.js';
import { warmPopular } from './cacheWarmup.js';
import { pruneAiUsage } from './vibeAi.js';

// Background jobs. The hosting plan puts the server to sleep when nobody is
// using it, and in-process timers sleep with it, so a job runs whenever it is
// due and something asks: the timer below while the server is awake, or the
// scheduled GitHub Action (.github/workflows/jobs.yml) through
// POST /api/jobs/run, which also wakes the server. job_runs records when each
// job last started, so the two never overlap or repeat one another.

const HOUR_MS = 60 * 60 * 1000;
// A run up to 10% early still counts as due, so a scheduler that fires a few
// minutes early doesn't push a job back a whole cycle.
const EARLY_OK = 0.1;

export const JOBS = {
  prune: { everyMs: HOUR_MS, run: async () => { await Promise.all([pruneExpiredSessions(), pruneLoginFailures(), pruneAiUsage()]); return {}; } },
  // Only sends on Sundays from 09:00 UTC; an hourly check catches up from there.
  digests: { everyMs: HOUR_MS, enabled: isMailEnabled, run: async () => ({ sent: await runDigests() }) },
  'prediction-reminders': { everyMs: HOUR_MS, run: async () => { await runPredictionReminders(); return {}; } },
  'manga-updates': { everyMs: 6 * HOUR_MS, enabled: () => process.env.MANGA_POLL !== 'off', run: () => pollMangaUpdates() },
  'watch-sources': { everyMs: 24 * HOUR_MS, enabled: youtubeConfigured, run: () => checkWatchSources() },
  'cache-warmup': { everyMs: 12 * HOUR_MS, enabled: () => process.env.WARM_CACHE !== 'off', run: async () => ({ warmed: await warmPopular() }) },
};

async function claim(name, everyMs, now) {
  const res = await db.execute({
    sql: `INSERT INTO job_runs (name, started_at) VALUES (?, ?)
          ON CONFLICT(name) DO UPDATE SET started_at = excluded.started_at, finished_at = NULL, ok = NULL, result = NULL
          WHERE job_runs.started_at <= ?`,
    args: [name, now, now - everyMs * (1 - EARLY_OK)],
  });
  return Number(res.rowsAffected) > 0;
}

// Runs every enabled job that is due, one after another; one failing doesn't
// stop the rest. Returns what happened to each job.
export async function runDueJobs(jobs = JOBS) {
  const report = [];
  for (const [name, job] of Object.entries(jobs)) {
    if (job.enabled && !job.enabled()) { report.push({ job: name, skipped: 'off' }); continue; }
    // eslint-disable-next-line no-await-in-loop
    if (!(await claim(name, job.everyMs, Date.now()))) { report.push({ job: name, skipped: 'not due' }); continue; }
    const started = Date.now();
    let entry;
    try {
      // eslint-disable-next-line no-await-in-loop
      entry = { job: name, ok: true, result: await job.run() };
    } catch (err) {
      logger.error({ err, job: name }, 'background job failed');
      entry = { job: name, ok: false, result: { error: String(err?.message || err).slice(0, 300) } };
    }
    entry.ms = Date.now() - started;
    // eslint-disable-next-line no-await-in-loop
    await db.execute({
      sql: 'UPDATE job_runs SET finished_at = ?, ok = ?, result = ? WHERE name = ?',
      args: [Date.now(), entry.ok ? 1 : 0, JSON.stringify(entry.result ?? {}), name],
    });
    report.push(entry);
  }
  return report;
}

const TICK_MS = 10 * 60 * 1000;
const FIRST_TICK_MS = 2 * 60 * 1000; // a fresh boot serves visitors first

// The in-process trigger, started from server.js (never by the test suite).
export function startJobs() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const ran = (await runDueJobs()).filter((r) => !r.skipped);
      if (ran.length) logger.info({ ran }, 'background jobs finished');
    } catch (err) {
      logger.error({ err }, 'background jobs could not run');
    } finally {
      running = false;
    }
  };
  setTimeout(tick, FIRST_TICK_MS).unref();
  setInterval(tick, TICK_MS).unref();
}
