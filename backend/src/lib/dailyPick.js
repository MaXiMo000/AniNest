import { db } from './db.js';

// Shared by both dailies: picks today's answer deterministically from the
// date's hash, but never one of the recent answers. Every instance reads the
// same history, so they still agree on the pick (and the INSERT ... ON
// CONFLICT in each daily settles any race).
//
// The no-repeat window is the last ~80% of the pool's size in days (capped
// at a year), so a pool of 250 anime can't repeat for ~200 days, and the
// candidate list never runs dry.
const MAX_WINDOW_DAYS = 365;
const DISTRACTOR_COUNT = 12; // 3 per round x 4 rounds

export function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

// djb2 - simple and deterministic, not cryptographic. All we need is "the
// same date string always maps to the same pool index."
export function hashStr(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i += 1) hash = ((hash << 5) + hash + str.charCodeAt(i)) >>> 0;
  return hash;
}

export function repeatWindow(poolSize) {
  return Math.max(0, Math.min(MAX_WINDOW_DAYS, Math.floor(poolSize * 0.8)));
}

// Pure: `recentIds` are the ids of recent answers (any order).
export function pickFresh(pool, recentIds, seed, key) {
  const recent = new Set(recentIds.map(String));
  const candidates = pool.filter((item) => !recent.has(String(key(item))));
  const list = candidates.length ? candidates : pool;
  return list[seed % list.length];
}

// The ids of the newest `limit` answers from `table`.`column`, before today.
export async function recentAnswers(table, column, limit, today) {
  if (!limit) return [];
  const rows = await db.execute({
    sql: `SELECT ${column} AS id FROM ${table} WHERE date < ? ORDER BY date DESC LIMIT ?`,
    args: [today, limit],
  });
  return rows.rows.map((r) => r.id);
}

// The puzzle's wrong answers, `count` of them: walks the pool from the
// answer's place with a date-derived stride, so the choice is deterministic
// without being "the next twelve alphabetically". Never the answer, never two
// with the same title.
export function pickDistractors(pool, answer, seed, idOf = (m) => m.id, count = DISTRACTOR_COUNT) {
  const out = [];
  const seenTitles = new Set([answer.title.toLowerCase()]);
  const start = Math.max(0, pool.findIndex((m) => idOf(m) === idOf(answer)));
  const stride = (seed % Math.max(1, pool.length - 1)) + 1;
  for (let step = 1; out.length < count && step <= pool.length * 2; step += 1) {
    const m = pool[(start + step * stride) % pool.length];
    const key = m.title.toLowerCase();
    if (idOf(m) === idOf(answer) || seenTitles.has(key)) continue;
    seenTitles.add(key);
    out.push({ id: idOf(m), title: m.title });
  }
  return out;
}
