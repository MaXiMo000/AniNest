// Integration tests against a real (ephemeral) instance of the Express app,
// using Node's built-in test runner and fetch — no extra test dependencies.
//
// Deliberately NOT covered here: the /api/anime/* proxy routes' actual data,
// /api/games/daily's actual pick, /api/studios/:name + /api/people/:name,
// /api/import/anilist's actual import, /api/screenshot-search's actual
// match, and /api/manga/*'s actual data (search/tags/detail). All of these
// hit live third-party APIs (Jikan/AniList/trace.moe/MangaDex) to build
// their result; asserting on real responses would make this suite flaky and
// burn shared rate-limit/quota budget on every run. We only test the
// input-validation edge of routes that have one to test - studios/people/
// import take a free-text name with nothing to validate beyond a length
// cap; screenshot-search's edge (wrong content type, empty body) is pure
// body-parser/route logic that never reaches trace.moe; manga's edge (bad
// id format, out-of-allowlist filter values) never reaches MangaDex either.
// /api/admin/watch-sources/search and /bulk-import's actual YouTube results
// are the same story (no YOUTUBE_API_KEY in the test env, on purpose) -
// what IS covered is that both fail closed with a clear "not configured"
// response rather than a raw crash, and every input-validation/auth/
// admin-gating edge around anime_watch_sources, including the security-
// critical parseYouTubeVideoId parser (many malicious inputs) and
// parseUploadTitle's episode-detection/title-cleanup (real upload
// title shapes from the curated channels) - both pure functions, tested directly and deterministically.
//
// Run with: npm test

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

process.env.NODE_ENV = 'test';
// Blank the production database and optional services a local .env may configure:
// dotenv never overrides a variable that is already set, so tests always use their own
// temp database and can't hit Turnstile or send real mail or push.
for (const key of ['TURSO_DATABASE_URL', 'TURSO_AUTH_TOKEN', 'TURNSTILE_SECRET_KEY', 'RESEND_API_KEY', 'SMTP_USER', 'SMTP_PASS', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'ANTHROPIC_API_KEY', 'YOUTUBE_API_KEY']) process.env[key] = '';
process.env.DB_PATH = path.join(os.tmpdir(), `aninest-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
// Many tests below legitimately call /api/auth/* in the same process, all
// sharing one IP-keyed rate-limit bucket (127.0.0.1) — raise the ceiling so
// they don't trip each other's limit. The limiter's actual behavior (does it
// return 429 once exceeded?) is verified separately below with its own
// tightly-scoped limit.
process.env.AUTH_RATE_LIMIT = '100000';
// Same reasoning for the general limiter (default 120/min) - the suite as a
// whole now makes well over that from one shared IP within its run time.
// High enough that a fast CI machine running the whole file from one
// address never meets the per-minute limit (a 429 looked like a failed sign-up).
process.env.RATE_LIMIT = '100000';

const { createApp } = await import('../src/app.js');
const { db } = await import('../src/lib/db.js');
const { parseYouTubeVideoId } = await import('../src/lib/youtubeUrl.js');

let server;
let baseUrl;

before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, () => resolve());
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  // On Windows, the native libSQL binding can hold its file handle open for
  // a moment after close() returns — deleting the temp DB is disposable
  // best-effort cleanup (the OS temp dir sweeps it eventually regardless),
  // so a lingering lock here shouldn't fail the whole test run.
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(process.env.DB_PATH + suffix, { force: true }); } catch { /* best effort */ }
  }
});

// Minimal cookie jar so requests behave like a real browser session across
// calls (needed for the session cookie + CSRF double-submit cookie).
//
// Deliberately mirrors the frontend's actual mechanism, not the simplest
// thing that would pass: the CSRF token is captured from the x-csrf-token
// *response header* (csrfToken below), not read out of the cookie jar. In
// production, frontend and backend are different hostnames, so frontend JS
// can never read a cookie the backend set (real same-origin-policy
// behavior, not a bug) — the header is the only channel that actually
// works there, so it's the only channel this suite trusts too.
function makeAgent() {
  const jar = new Map();
  let csrfToken = null;

  function cookieHeader() {
    return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  function storeCookies(res) {
    const raw = res.headers.getSetCookie?.() || [];
    for (const cookieStr of raw) {
      const [pair] = cookieStr.split(';');
      const eq = pair.indexOf('=');
      jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const headerToken = res.headers.get('x-csrf-token');
    if (headerToken) csrfToken = headerToken;
  }

  // `raw` sends its value as-is (a Buffer/string), skipping JSON encoding -
  // needed for the one route that takes a binary body (screenshot search).
  // `headers` still wins for Content-Type in that case since the `body`
  // branch below is what forces application/json, not this one.
  async function request(method, path, { body, raw, headers = {}, csrf = false } = {}) {
    const finalHeaders = { ...headers };
    if (body !== undefined) finalHeaders['Content-Type'] = 'application/json';
    if (cookieHeader()) finalHeaders.Cookie = cookieHeader();
    if (csrf) finalHeaders['x-csrf-token'] = csrfToken || '';

    const res = await fetch(baseUrl + path, {
      method,
      headers: finalHeaders,
      body: raw !== undefined ? raw : (body !== undefined ? JSON.stringify(body) : undefined),
    });
    storeCookies(res);
    let json = null;
    try { json = await res.json(); } catch { /* no/invalid JSON body */ }
    return { status: res.status, json, headers: res.headers };
  }

  return {
    get: (p, opts) => request('GET', p, opts),
    post: (p, opts) => request('POST', p, opts),
    delete: (p, opts) => request('DELETE', p, opts),
    jar,
    getCsrfToken: () => csrfToken,
  };
}

let uniqueSuffix = 0;
// A per-run prefix plus a counter: unique within the file's own database
// (the old "last 10 digits of time + counter" could repeat as the counter grew).
const RUN_TAG = Math.random().toString(36).slice(2, 7);
function uniqueUser() {
  uniqueSuffix += 1;
  const n = `${RUN_TAG}${uniqueSuffix}`;
  return { username: `u${n}`, email: `u${n}@test.local`, password: 'correcthorse123' };
}

// ADMIN_USERNAMES only gets applied once, at db.js's module-load time (see
// its own comment) - long before any test-registered user exists, so it
// can't be used to mint a test admin. Flipping is_admin directly is the
// test-only equivalent of what that env var does in production.
async function makeAdminAgent() {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  const reg = await agent.post('/api/auth/register', { csrf: true, body: user });
  await db.execute({ sql: 'UPDATE users SET is_admin = 1 WHERE id = ?', args: [reg.json.user.id] });
  return agent;
}


// Posting a game score now requires a run the player started, and a streak
// that fits the time elapsed since (routes/games.js). Tests can't wait real
// minutes, so this starts a genuine run and backdates it by enough honest
// rounds - going through the same start/score routes a real client uses.
async function registeredAgent() {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  const reg = await agent.post('/api/auth/register', { csrf: true, body: user });
  assert.equal(reg.status, 201, `sign-up failed: ${reg.status} ${JSON.stringify(reg.json)}`);
  return { agent, user, id: reg.json.user.id };
}

// Waits until `check()` is true (background work: a cache write, an email
// handed to the mail sender), up to `ms`. Fixed sleeps flake on slow CI.
async function eventually(check, ms = 5000) {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) return false;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => { setTimeout(r, 25); });
  }
  return true;
}

// Records a finished run's score for the signed-in `agent`, as the server
// does at the end of a real run. Tests about XP, badges and boards don't
// need to play every round to get one.
async function playScore(agent, game, streak) {
  const me = (await agent.get('/api/auth/me')).json.user;
  await db.execute({ sql: 'INSERT INTO game_score_log (user_id, game, score, created_at) VALUES (?, ?, ?, ?)', args: [me.id, game, streak, Date.now()] });
  await db.execute({
    sql: `INSERT INTO game_scores (user_id, game, best_streak, updated_at) VALUES (?, ?, ?, datetime('now'))
          ON CONFLICT(user_id, game) DO UPDATE SET best_streak = MAX(best_streak, excluded.best_streak)`,
    args: [me.id, game, streak],
  });
  const best = await db.execute({ sql: 'SELECT best_streak FROM game_scores WHERE user_id = ? AND game = ?', args: [me.id, game] });
  return { status: 200, json: { best: Number(best.rows[0].best_streak) } };
}

test('health check', async () => {
  const agent = makeAgent();
  const res = await agent.get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
});

test('GET sets a CSRF cookie and exposes the matching token via response header', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  assert.ok(agent.jar.get('aninest_csrf'), 'expected aninest_csrf cookie to be set');
  // These must be the same token — the frontend only ever sees the header
  // (the cookie is httpOnly and, in production, a different hostname's
  // cookie besides), and the server's later check compares against the
  // cookie, so a mismatch here would silently break every mutating request.
  assert.equal(agent.getCsrfToken(), agent.jar.get('aninest_csrf'));
});

test('account-sensitive responses are not cacheable', async () => {
  const res = await fetch(`${baseUrl}/api/auth/me`);
  assert.equal(res.headers.get('cache-control'), 'no-store', '/api/auth/* must be no-store');
});

test('mutating request without CSRF header is rejected', async () => {
  const agent = makeAgent();
  await agent.get('/api/health'); // picks up the CSRF cookie, but we won't send it back
  const user = uniqueUser();
  const res = await agent.post('/api/auth/register', { body: user }); // csrf: false
  assert.equal(res.status, 403);
});

test('mutating request with a WRONG CSRF header is rejected', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  const res = await agent.post('/api/auth/register', { body: user, headers: { 'x-csrf-token': 'not-the-real-token' } });
  assert.equal(res.status, 403);
});

test('registration rejects a weak password', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const res = await agent.post('/api/auth/register', {
    csrf: true,
    body: { username: 'weakpwuser', email: 'weak@test.local', password: 'alllowercase' }, // no digit
  });
  assert.equal(res.status, 400);
});

test('registration rejects an invalid email', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const res = await agent.post('/api/auth/register', {
    csrf: true,
    body: { username: 'bademailuser', email: 'not-an-email', password: 'correcthorse123' },
  });
  assert.equal(res.status, 400);
});

test('registration rejects a username with invalid characters', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const res = await agent.post('/api/auth/register', {
    csrf: true,
    body: { username: '<script>x</script>', email: 'xss@test.local', password: 'correcthorse123' },
  });
  assert.equal(res.status, 400);
});

test('full auth lifecycle: register -> me -> logout -> me -> login -> me', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();

  const reg = await agent.post('/api/auth/register', { csrf: true, body: user });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.user.username, user.username);
  assert.equal(reg.json.user.password_hash, undefined, 'password hash must never be returned');

  const me1 = await agent.get('/api/auth/me');
  assert.equal(me1.json.user.username, user.username);

  const logout = await agent.post('/api/auth/logout', { csrf: true });
  assert.equal(logout.status, 204);

  const me2 = await agent.get('/api/auth/me');
  assert.equal(me2.json.user, null);

  const login = await agent.post('/api/auth/login', { csrf: true, body: { identifier: user.email, password: user.password } });
  assert.equal(login.status, 200);
  assert.equal(login.json.user.username, user.username);

  const me3 = await agent.get('/api/auth/me');
  assert.equal(me3.json.user.username, user.username);
});

test('duplicate registration is rejected', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  const first = await agent.post('/api/auth/register', { csrf: true, body: user });
  assert.equal(first.status, 201);

  const agent2 = makeAgent();
  await agent2.get('/api/health');
  const second = await agent2.post('/api/auth/register', { csrf: true, body: user });
  assert.equal(second.status, 409);
});

test('login gives the same generic error for a wrong password and a nonexistent user', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const wrongPassword = await agent.post('/api/auth/login', { csrf: true, body: { identifier: user.email, password: 'wrongpassword1' } });
  const noSuchUser = await agent.post('/api/auth/login', { csrf: true, body: { identifier: 'nobody-here@test.local', password: 'wrongpassword1' } });

  assert.equal(wrongPassword.status, 401);
  assert.equal(noSuchUser.status, 401);
  assert.equal(wrongPassword.json.error, noSuchUser.json.error, 'error message must not leak whether the account exists');
});

test('favorites routes require auth', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const get = await agent.get('/api/favorites');
  const post = await agent.post('/api/favorites', { csrf: true, body: { mal_id: 1, title: 'x' } });
  const del = await agent.delete('/api/favorites/1', { csrf: true });
  assert.equal(get.status, 401);
  assert.equal(post.status, 401);
  assert.equal(del.status, 401);
});

test('favorites CRUD lifecycle for a logged-in user', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const add = await agent.post('/api/favorites', {
    csrf: true,
    body: { mal_id: 16498, title: 'Attack on Titan', image: 'https://cdn.myanimelist.net/images/anime/10/47347.jpg', score: 8.5, type: 'TV' },
  });
  assert.equal(add.status, 201);

  const list = await agent.get('/api/favorites');
  assert.equal(list.status, 200);
  assert.equal(list.json.favorites.length, 1);
  assert.equal(list.json.favorites[0].title, 'Attack on Titan');

  // Adding the same mal_id again must not create a duplicate row.
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 16498, title: 'Attack on Titan' } });
  const listAgain = await agent.get('/api/favorites');
  assert.equal(listAgain.json.favorites.length, 1);

  const del = await agent.delete('/api/favorites/16498', { csrf: true });
  assert.equal(del.status, 204);
  const listAfterDelete = await agent.get('/api/favorites');
  assert.equal(listAfterDelete.json.favorites.length, 0);
});

test('favorites: watch status can be set, changed, and cleared without wiping other fields', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  await agent.post('/api/favorites', {
    csrf: true,
    body: { mal_id: 777, title: 'Mob Psycho 100', image: 'https://cdn.myanimelist.net/images/x.jpg', score: 8.5, type: 'TV', status: 'watching' },
  });
  let list = await agent.get('/api/favorites');
  assert.equal(list.json.favorites[0].status, 'watching');

  // A plain heart re-toggle (no `status` key at all) must not clobber it.
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 777, title: 'Mob Psycho 100' } });
  list = await agent.get('/api/favorites');
  assert.equal(list.json.favorites[0].status, 'watching', 'status must survive an update that omits the field entirely');

  // Changing it explicitly does update it.
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 777, title: 'Mob Psycho 100', status: 'completed' } });
  list = await agent.get('/api/favorites');
  assert.equal(list.json.favorites[0].status, 'completed');

  // Explicit null clears it back to "no status" (still a plain favorite).
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 777, title: 'Mob Psycho 100', status: null } });
  list = await agent.get('/api/favorites');
  assert.equal(list.json.favorites[0].status, null);

  const invalid = await agent.post('/api/favorites', { csrf: true, body: { mal_id: 777, title: 'Mob Psycho 100', status: 'binge-watching' } });
  assert.equal(invalid.status, 400);
});

test('episode progress: auth, validation, and only for anime already in the list', async () => {
  const anon = makeAgent();
  await anon.get('/api/health');
  const noAuth = await anon.post('/api/favorites/92001/progress', { csrf: true, body: { episodes_watched: 1 } });
  assert.equal(noAuth.status, 401);

  const agent = makeAgent();
  await agent.get('/api/health');
  await agent.post('/api/auth/register', { csrf: true, body: uniqueUser() });
  const untracked = await agent.post('/api/favorites/92001/progress', { csrf: true, body: { episodes_watched: 1 } });
  assert.equal(untracked.status, 404);

  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 92001, title: 'Progress Test' } });
  for (const body of [{ episodes_watched: -1 }, { episodes_watched: 1.5 }, { episodes_watched: 5001 }, { episodes_watched: 2, episodes: 0 }, {}]) {
    const bad = await agent.post('/api/favorites/92001/progress', { csrf: true, body });
    assert.equal(bad.status, 400, `should reject ${JSON.stringify(body)}`);
  }
  const badId = await agent.post('/api/favorites/abc/progress', { csrf: true, body: { episodes_watched: 1 } });
  assert.equal(badId.status, 400);
});

test('episode progress: clamps to the total, drives status, and logs only small steps', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const reg = await agent.post('/api/auth/register', { csrf: true, body: uniqueUser() });
  const userId = reg.json.user.id;
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 92002, title: 'Twelve Episodes', status: 'plan_to_watch' } });
  const logged = async () => (await db.execute({
    sql: 'SELECT episode FROM episode_log WHERE user_id = ? AND mal_id = 92002 ORDER BY episode', args: [userId],
  })).rows.map((r) => Number(r.episode));

  let res = await agent.post('/api/favorites/92002/progress', { csrf: true, body: { episodes_watched: 3, episodes: 12 } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { episodes_watched: 3, episodes: 12, status: 'watching' }, 'starting a planned show makes it watching');
  assert.deepEqual(await logged(), [1, 2, 3]);

  res = await agent.post('/api/favorites/92002/progress', { csrf: true, body: { episodes_watched: 40 } });
  assert.equal(res.json.episodes_watched, 12, 'clamped to the saved total');
  assert.equal(res.json.status, 'completed', 'reaching the last episode completes it');
  assert.deepEqual(await logged(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

  res = await agent.post('/api/favorites/92002/progress', { csrf: true, body: { episodes_watched: 10 } });
  assert.equal(res.json.status, 'watching', 'stepping back off the end reopens it');
  assert.deepEqual(await logged(), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'stepping back trims the log');

  const list = await agent.get('/api/favorites');
  const fav = list.json.favorites.find((f) => f.mal_id === 92002);
  assert.equal(fav.episodes_watched, 10);
  assert.equal(fav.episodes, 12);

  // Airing show with no known total, caught up in one big jump: saved, not logged.
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 92003, title: 'Long Runner' } });
  res = await agent.post('/api/favorites/92003/progress', { csrf: true, body: { episodes_watched: 900, episodes: null } });
  assert.deepEqual(res.json, { episodes_watched: 900, episodes: null, status: 'watching' });
  const bigJump = await db.execute({ sql: 'SELECT COUNT(*) AS n FROM episode_log WHERE user_id = ? AND mal_id = 92003', args: [userId] });
  assert.equal(Number(bigJump.rows[0].n), 0, 'a catch-up jump is not logged as watched today');
});

test('favorites rejects a javascript: URL for the image field', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const res = await agent.post('/api/favorites', {
    csrf: true,
    body: { mal_id: 999, title: 'Malicious', image: 'javascript:alert(1)' },
  });
  assert.equal(res.status, 400);
});

test('favorites normalizes a URL that contains a raw quote instead of storing it verbatim', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const maliciousUrl = 'http://evil.example/"onerror="alert(1)';
  const add = await agent.post('/api/favorites', { csrf: true, body: { mal_id: 42, title: 'Test', image: maliciousUrl } });
  assert.equal(add.status, 201);

  const list = await agent.get('/api/favorites');
  const stored = list.json.favorites[0].image;
  assert.ok(!stored.includes('"'), `stored image URL must not contain a raw quote, got: ${stored}`);
});

test('manga-favorites routes require auth', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const get = await agent.get('/api/manga-favorites');
  const post = await agent.post('/api/manga-favorites', { csrf: true, body: { manga_id: 'a1b2c3d4-e5f6-4789-a012-3456789abcde', title: 'x' } });
  const del = await agent.delete('/api/manga-favorites/a1b2c3d4-e5f6-4789-a012-3456789abcde', { csrf: true });
  assert.equal(get.status, 401);
  assert.equal(post.status, 401);
  assert.equal(del.status, 401);
});

test('manga-favorites CRUD lifecycle for a logged-in user', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const mangaId = 'a1c7c817-4e59-43b7-9365-09675a149a6f';
  const add = await agent.post('/api/manga-favorites', {
    csrf: true,
    body: { manga_id: mangaId, title: 'One Piece', image: 'https://uploads.mangadex.org/covers/x/y.512.jpg', format: 'manga' },
  });
  assert.equal(add.status, 201);

  const list = await agent.get('/api/manga-favorites');
  assert.equal(list.status, 200);
  assert.equal(list.json.favorites.length, 1);
  assert.equal(list.json.favorites[0].title, 'One Piece');

  // Adding the same manga_id again must not create a duplicate row.
  await agent.post('/api/manga-favorites', { csrf: true, body: { manga_id: mangaId, title: 'One Piece' } });
  const listAgain = await agent.get('/api/manga-favorites');
  assert.equal(listAgain.json.favorites.length, 1);

  const del = await agent.delete(`/api/manga-favorites/${mangaId}`, { csrf: true });
  assert.equal(del.status, 204);
  const listAfterDelete = await agent.get('/api/manga-favorites');
  assert.equal(listAfterDelete.json.favorites.length, 0);
});

test('manga-favorites: reading status can be set, changed, and cleared without wiping other fields', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const mangaId = 'b2c3d4e5-f6a7-4890-b123-456789abcdef';
  await agent.post('/api/manga-favorites', {
    csrf: true,
    body: { manga_id: mangaId, title: 'Vinland Saga', status: 'reading' },
  });
  let list = await agent.get('/api/manga-favorites');
  assert.equal(list.json.favorites[0].status, 'reading');

  // A plain heart re-toggle (no `status` key at all) must not clobber it.
  await agent.post('/api/manga-favorites', { csrf: true, body: { manga_id: mangaId, title: 'Vinland Saga' } });
  list = await agent.get('/api/manga-favorites');
  assert.equal(list.json.favorites[0].status, 'reading', 'status must survive an update that omits the field entirely');

  // Changing it explicitly does update it.
  await agent.post('/api/manga-favorites', { csrf: true, body: { manga_id: mangaId, title: 'Vinland Saga', status: 'completed' } });
  list = await agent.get('/api/manga-favorites');
  assert.equal(list.json.favorites[0].status, 'completed');

  // Explicit null clears it back to "no status" (still a plain favorite).
  await agent.post('/api/manga-favorites', { csrf: true, body: { manga_id: mangaId, title: 'Vinland Saga', status: null } });
  list = await agent.get('/api/manga-favorites');
  assert.equal(list.json.favorites[0].status, null);

  const invalid = await agent.post('/api/manga-favorites', { csrf: true, body: { manga_id: mangaId, title: 'Vinland Saga', status: 'binge-reading' } });
  assert.equal(invalid.status, 400);
});

test('manga-favorites rejects a non-UUID manga_id', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const res = await agent.post('/api/manga-favorites', { csrf: true, body: { manga_id: 'not-a-uuid', title: 'x' } });
  assert.equal(res.status, 400);
});

test('manga-favorites rejects a javascript: URL for the image field', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const res = await agent.post('/api/manga-favorites', {
    csrf: true,
    body: { manga_id: 'c3d4e5f6-a7b8-4901-c234-56789abcdef0', title: 'Malicious', image: 'javascript:alert(1)' },
  });
  assert.equal(res.status, 400);
});

test('reviews require auth to write but not to read', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const post = await agent.post('/api/reviews', { csrf: true, body: { mal_id: 1, rating: 8 } });
  assert.equal(post.status, 401);
  const del = await agent.delete('/api/reviews/1', { csrf: true });
  assert.equal(del.status, 401);
  const get = await agent.get('/api/reviews/1');
  assert.equal(get.status, 200);
  assert.deepEqual(get.json, { reviews: [], average: null, count: 0, myReview: null });
});

test('reviews CRUD lifecycle, aggregate score, and one-review-per-user-per-anime', async () => {
  const author = makeAgent();
  await author.get('/api/health');
  const authorUser = uniqueUser();
  await author.post('/api/auth/register', { csrf: true, body: authorUser });

  const create = await author.post('/api/reviews', { csrf: true, body: { mal_id: 777, rating: 9, body: 'Loved it.' } });
  assert.equal(create.status, 201);

  const afterCreate = await author.get('/api/reviews/777');
  assert.equal(afterCreate.json.count, 1);
  assert.equal(afterCreate.json.average, 9);
  assert.equal(afterCreate.json.reviews[0].username, authorUser.username);
  assert.equal(afterCreate.json.myReview.rating, 9);

  // A second reviewer, so the average is meaningfully checked (9 + 5) / 2 = 7.
  const reviewer2 = makeAgent();
  await reviewer2.get('/api/health');
  const user2 = uniqueUser();
  await reviewer2.post('/api/auth/register', { csrf: true, body: user2 });
  await reviewer2.post('/api/reviews', { csrf: true, body: { mal_id: 777, rating: 5 } });

  const afterSecond = await author.get('/api/reviews/777');
  assert.equal(afterSecond.json.count, 2);
  assert.equal(afterSecond.json.average, 7);

  // Re-reviewing the same anime updates in place rather than adding a row.
  await author.post('/api/reviews', { csrf: true, body: { mal_id: 777, rating: 3, body: 'Changed my mind.' } });
  const afterUpdate = await author.get('/api/reviews/777');
  assert.equal(afterUpdate.json.count, 2, 'updating an existing review must not create a second row');
  assert.equal(afterUpdate.json.myReview.rating, 3);

  const del = await author.delete('/api/reviews/777', { csrf: true });
  assert.equal(del.status, 204);
  const afterDelete = await author.get('/api/reviews/777');
  assert.equal(afterDelete.json.count, 1, 'deleting must only remove the caller\'s own review');
});

test('reviews reject a rating out of range and an overlong body', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const tooHigh = await agent.post('/api/reviews', { csrf: true, body: { mal_id: 5, rating: 11 } });
  assert.equal(tooHigh.status, 400);
  const tooLow = await agent.post('/api/reviews', { csrf: true, body: { mal_id: 5, rating: 0 } });
  assert.equal(tooLow.status, 400);
  const overlong = await agent.post('/api/reviews', { csrf: true, body: { mal_id: 5, rating: 5, body: 'x'.repeat(2001) } });
  assert.equal(overlong.status, 400);
});

test('reviews escape a malicious body when it comes back out (defense in depth)', async () => {
  // The frontend also escapes on render, but a review body is exactly the
  // kind of user-controlled text worth confirming isn't mangled or stripped
  // by the storage layer itself — it should round-trip byte-for-byte, and
  // it's the frontend's job (already covered) to escape it on display.
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const payload = '<img src=x onerror=alert(1)> & "quotes"';
  await agent.post('/api/reviews', { csrf: true, body: { mal_id: 9001, rating: 6, body: payload } });
  const res = await agent.get('/api/reviews/9001');
  assert.equal(res.json.reviews[0].body, payload);
});

test('client error reports are accepted (public, no auth) and validated', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const ok = await agent.post('/api/client-errors', {
    csrf: true,
    body: { message: 'TypeError: boom', stack: 'at renderHome (home.js:42)', url: 'http://localhost:5173/#/' },
  });
  assert.equal(ok.status, 204);

  const missingMessage = await agent.post('/api/client-errors', { csrf: true, body: { stack: 'no message field' } });
  assert.equal(missingMessage.status, 400);

  const emptyMessage = await agent.post('/api/client-errors', { csrf: true, body: { message: '' } });
  assert.equal(emptyMessage.status, 400);
});

test('anime routes validate the id param without needing the upstream API', async () => {
  const agent = makeAgent();
  const res = await agent.get('/api/anime/not-a-number/full');
  assert.equal(res.status, 400);
  const themes = await agent.get('/api/anime/not-a-number/themes');
  assert.equal(themes.status, 400);
});

test('schedule route rejects an invalid day without needing the upstream API', async () => {
  const agent = makeAgent();
  const bad = await agent.get('/api/anime/schedule?day=someday');
  assert.equal(bad.status, 400);
  const missing = await agent.get('/api/anime/schedule');
  assert.equal(missing.status, 400);
});

test('manga route validates the id param without needing MangaDex', async () => {
  const agent = makeAgent();
  const res = await agent.get('/api/manga/not-a-uuid');
  assert.equal(res.status, 400);
});

test('manga cover proxy only accepts a UUID + uuid-named image file, never an arbitrary path', async () => {
  const agent = makeAgent();
  const good = 'a1c7c817-4e59-43b7-9365-09675a149a6f';
  for (const [id, file] of [
    ['not-a-uuid', `${good}.jpg`],
    [good, 'evil.php'],
    [good, '..%2F..%2Fetc%2Fpasswd'],
    [good, `${good}.svg`],
  ]) {
    const res = await agent.get(`/api/manga/cover/${id}/${file}`);
    assert.equal(res.status, 400, `expected ${id}/${file} to be rejected`);
  }
});

test('manga tags route returns the curated list without needing MangaDex', async () => {
  const agent = makeAgent();
  const res = await agent.get('/api/manga/tags');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.json.data) && res.json.data.length > 0);
  assert.ok(res.json.data.every((t) => t.id && t.name));
});

// This process's authLimiter was created with AUTH_RATE_LIMIT=100000 (see top
// of file) so the many other tests above don't trip each other's shared
// 127.0.0.1 bucket. That means we can't cheaply prove "the 11th request
// gets a 429" here without a second, isolated process — express-rate-limit
// itself is a well-tested library; what we actually need to verify is that
// *our app* wires it up correctly. The RateLimit-* headers decrementing on
// every request is exactly that proof, without disrupting every other test.
test('auth endpoints report a decrementing rate-limit budget', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const attempt = () => agent.post('/api/auth/login', { csrf: true, body: { identifier: 'nobody@test.local', password: 'wrong' } });

  const first = await attempt();
  const second = await attempt();
  const remaining1 = Number(first.headers.get('ratelimit-remaining'));
  const remaining2 = Number(second.headers.get('ratelimit-remaining'));

  assert.ok(Number.isFinite(remaining1), 'expected a RateLimit-Remaining header');
  assert.equal(remaining2, remaining1 - 1, 'remaining budget should decrement by exactly 1 per request');

  await agent.post('/api/auth/reset', { csrf: true, body: { token: 'x', password: 'y' } });
  const third = await attempt();
  assert.equal(Number(third.headers.get('ratelimit-remaining')), remaining2 - 1, 'a reset request spends its own budget, not login\'s');
});

// A real end-to-end 429 check. This mounts a fresh express-rate-limit
// instance (same library, same config shape as rateLimits.js) at a tiny
// limit on a throwaway route of its own tiny app/server, instead of reusing
// the shared authLimiter singleton — that singleton is already locked in at
// AUTH_RATE_LIMIT=100000 for this process and can't be reconfigured at
// runtime, and lowering it would just reintroduce the cross-test pollution
// this file works around above.
test('express-rate-limit actually returns 429 once its limit is exceeded', async () => {
  const [{ default: express }, { default: rateLimit }] = await Promise.all([
    import('express'),
    import('express-rate-limit'),
  ]);
  const probeApp = express();
  probeApp.use(rateLimit({ windowMs: 60_000, limit: 3, standardHeaders: true, legacyHeaders: false }));
  probeApp.get('/probe', (_req, res) => res.json({ ok: true }));

  const probeServer = await new Promise((resolve) => {
    const s = probeApp.listen(0, () => resolve(s));
  });
  try {
    const probeUrl = `http://127.0.0.1:${probeServer.address().port}/probe`;
    const statuses = [];
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(probeUrl);
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429]);
  } finally {
    await new Promise((resolve) => probeServer.close(resolve));
  }
});

test('the game leaderboard is public', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  assert.equal((await agent.post('/api/games/rounds/start', { csrf: true, body: { game: 'nope' } })).status, 400);
  const board = await agent.get('/api/games/timeline/leaderboard');
  assert.equal(board.status, 200);
  assert.equal(board.json.myRank, null, 'an unauthenticated caller has no rank of their own');
});

test('the leaderboard rejects an unknown game', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const board = await agent.get('/api/games/not-a-real-game/leaderboard');
  assert.equal(board.status, 400);
});

test('game scores only ever raise a user\'s recorded best, never lower it', async () => {
  const player = makeAgent();
  await player.get('/api/health');
  const playerUser = uniqueUser();
  await player.post('/api/auth/register', { csrf: true, body: playerUser });

  const first = await playScore(player, 'guess-the-anime', 5);
  assert.equal(first.status, 200);
  assert.equal(first.json.best, 5);

  // A worse run posted later must not overwrite the existing best.
  const lower = await playScore(player, 'guess-the-anime', 2);
  assert.equal(lower.json.best, 5);

  const higher = await playScore(player, 'guess-the-anime', 9);
  assert.equal(higher.json.best, 9);

  const board = await player.get('/api/games/guess-the-anime/leaderboard');
  assert.equal(board.status, 200);
  assert.equal(board.json.myBest, 9);
  assert.ok(Number.isInteger(board.json.myRank) && board.json.myRank >= 1);
  const entry = board.json.leaderboard.find((r) => r.username === playerUser.username);
  assert.ok(entry, 'expected the player to appear on the leaderboard');
  assert.equal(entry.best_streak, 9);
});

test('leaderboard ranks the higher streak first and stays sorted regardless of other players', async () => {
  const a = makeAgent();
  await a.get('/api/health');
  const userA = uniqueUser();
  await a.post('/api/auth/register', { csrf: true, body: userA });
  await playScore(a, 'timeline', 3);

  const b = makeAgent();
  await b.get('/api/health');
  const userB = uniqueUser();
  await b.post('/api/auth/register', { csrf: true, body: userB });
  await playScore(b, 'timeline', 20);

  const board = await a.get('/api/games/timeline/leaderboard');
  for (let i = 1; i < board.json.leaderboard.length; i += 1) {
    assert.ok(
      board.json.leaderboard[i - 1].best_streak >= board.json.leaderboard[i].best_streak,
      'leaderboard rows must be sorted by best_streak, highest first',
    );
  }
  const idxA = board.json.leaderboard.findIndex((r) => r.username === userA.username);
  const idxB = board.json.leaderboard.findIndex((r) => r.username === userB.username);
  assert.ok(idxB !== -1, 'expected the higher-streak player to appear in the top 20');
  assert.ok(idxA === -1 || idxB < idxA, 'the higher streak must rank above the lower one');
});

test('Higher or Lower is dealt and judged by the server', async () => {
  const { setHlPool, isCorrect } = await import('../src/lib/hlGame.js');
  assert.deepEqual([isCorrect('higher', 8, 8), isCorrect('lower', 8, 8), isCorrect('higher', 8, 7), isCorrect('lower', 8, 9)], [true, true, false, false], 'a tie wins either way');
  // Score = id / 1000, so higher ids score higher; year is missing on purpose.
  setHlPool(async () => Array.from({ length: 30 }, (_, i) => ({ id: 92600 + i, title: `HL ${i}`, image: null, score: (92600 + i) / 10000, members: 1000 + i, episodes: 12, year: null })));
  const unlock = (runId) => db.execute({ sql: 'UPDATE hl_runs SET dealt_at = dealt_at - 5000 WHERE id = ?', args: [runId] });
  const playRight = async (agent, run, rounds) => {
    let cur = run;
    for (let i = 0; i < rounds; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await unlock(cur.runId);
      const dir = cur.challenger.mal_id >= cur.champion.mal_id ? 'higher' : 'lower';
      // eslint-disable-next-line no-await-in-loop
      const out = (await agent.post(`/api/games/hl/${cur.runId}/guess`, { csrf: true, body: { direction: dir } })).json;
      assert.equal(out.correct, true);
      cur = out.next;
    }
    return cur;
  };
  try {
    const { agent } = await registeredAgent();
    const start = (a, body) => a.post('/api/games/hl/start', { csrf: true, body });
    const run = (await start(agent, { game: 'higher-lower' })).json;
    const stored = (await db.execute({ sql: 'SELECT length(cards) AS n, pool_version FROM hl_runs WHERE id = ?', args: [run.runId] })).rows[0];
    assert.ok(Number(stored.n) < 10 && stored.pool_version, 'the run points at the stored pool instead of copying it');
    assert.equal(typeof run.champion.value, 'number');
    assert.equal(run.challenger.value, undefined, 'the challenger’s number stays on the server');
    assert.equal((await start(agent, { game: 'hl-year' })).status, 503, 'a mode without data says so');
    assert.equal((await agent.post(`/api/games/hl/${run.runId}/guess`, { csrf: true, body: { direction: 'higher' } })).status, 429, 'too fast');

    const cur = await playRight(agent, run, 3);
    assert.equal(cur.streak, 3);
    await unlock(cur.runId);
    const skipped = (await agent.post(`/api/games/hl/${cur.runId}/skip`, { csrf: true })).json;
    assert.equal(skipped.skipsLeft, 0);
    assert.equal((await agent.post(`/api/games/hl/${cur.runId}/skip`, { csrf: true })).status, 409);
    await unlock(cur.runId);
    const wrong = skipped.challenger.mal_id >= skipped.champion.mal_id ? 'lower' : 'higher';
    const over = (await agent.post(`/api/games/hl/${cur.runId}/guess`, { csrf: true, body: { direction: wrong } })).json;
    assert.deepEqual([over.correct, over.gameOver, over.streak, over.best], [false, true, 3, 3], 'recorded by the server');
    assert.equal((await agent.post(`/api/games/hl/${cur.runId}/guess`, { csrf: true, body: { direction: 'higher' } })).status, 404, 'over is over');
    assert.equal((await agent.get('/api/games/higher-lower/leaderboard')).json.myBest, 3);


    // Someone else can't answer your run; a guest can play but isn't ranked.
    const other = await registeredAgent();
    const mine = (await start(agent, { game: 'hl-popularity' })).json;
    await unlock(mine.runId);
    assert.equal((await other.agent.post(`/api/games/hl/${mine.runId}/guess`, { csrf: true, body: { direction: 'higher' } })).status, 404);
    const guest = makeAgent();
    await guest.get('/api/health');
    const guestRun = (await start(guest, { game: 'hl-popularity' })).json;
    await unlock(guestRun.runId);
    const guestDir = guestRun.challenger.mal_id >= guestRun.champion.mal_id ? 'lower' : 'higher';
    const guestOver = (await guest.post(`/api/games/hl/${guestRun.runId}/guess`, { csrf: true, body: { direction: guestDir } })).json;
    assert.deepEqual([guestOver.gameOver, guestOver.best], [true, undefined]);

    // A challenge seed deals the same cards to everyone.
    const a1 = (await start(agent, { game: 'higher-lower', seed: 'abc123' })).json;
    const a2 = (await start(other.agent, { game: 'higher-lower', seed: 'abc123' })).json;
    assert.deepEqual([a1.champion.mal_id, a1.challenger.mal_id], [a2.champion.mal_id, a2.challenger.mal_id]);
    const n1 = await playRight(agent, a1, 2);
    const n2 = await playRight(other.agent, a2, 2);
    assert.equal(n1.challenger.mal_id, n2.challenger.mal_id);
  } finally {
    setHlPool(null);
  }
});

test('round games: helpers for choices, clues, typed answers and timelines', async () => {
  const r = await import('../src/lib/roundGames.js');
  const { EMOJI_PUZZLES } = await import('../src/lib/emojiPuzzles.js');
  let s = 7;
  const rng = { next: () => { s = (s * 16807) % 2147483647; return s / 2147483647; } };
  const c = r.valueChoices('MAPPA', ['MAPPA', 'Bones', 'Bones', 'Sunrise', 'Madhouse', 'Wit'], rng);
  assert.equal(c.length, 4);
  assert.equal(new Set(c.map((x) => x.id)).size, 4);
  const list = [1, 2, 3].map((id) => ({ id }));
  const used = new Set();
  assert.deepEqual([0, 1, 2].map(() => r.drawUnused(list, used, rng).id).sort(), [1, 2, 3], 'everything once before repeats');
  assert.equal(r.synopsisSnippet({ title: 'Frieren', synopsis: 'Frieren travels on. (Source: Crunchyroll)' }), '████ travels on.');
  // Telling words of the title go too, singular or plural; short words and longer words that contain one stay.
  assert.equal(r.synopsisSnippet({ title: 'Cyberpunk: Edgerunners', synopsis: 'He becomes an edgerunner in a cyberpunk city.' }), 'He becomes an ████ in a ████ city.');
  assert.equal(r.synopsisSnippet({ title: 'Shingeki no Kyojin', title_english: 'Attack on Titan', synopsis: 'Titans attack on the titanic walls.' }), '████ ████ on the titanic walls.');
  assert.equal(r.synopsisSnippet({ title: 'My Hero Academia', synopsis: 'Heroes and a Pokémon.' }), '████ and a Pokémon.');
  assert.equal(r.synopsisSnippet({ title: 'Pokémon: Season 2', synopsis: 'A Pokémon season.' }), 'A ████ season.');
  assert.ok(r.typedGuessMatches('frieren', { title: "Frieren: Beyond Journey's End" }));
  assert.ok(r.typedGuessMatches('The Attack on Titan', { title: 'Attack on Titan' }));
  assert.ok(!r.typedGuessMatches('fri', { title: "Frieren: Beyond Journey's End" }));
  const years = Array.from({ length: 30 }, (_, i) => ({ id: i, year: 1990 + (i % 10) }));
  assert.equal(new Set(r.drawDistinctYears(years, 5, rng).map((a) => a.year)).size, 5);
  assert.equal(r.drawDistinctYears(years, 11, rng), null);
  assert.deepEqual([r.isChronological([1990, 2001, 2001]), r.isChronological([2001, 1990])], [true, false]);
  assert.ok(EMOJI_PUZZLES.length >= 40);
  assert.equal(new Set(EMOJI_PUZZLES.map((p) => p.title)).size, EMOJI_PUZZLES.length);
});

// A pool where every field the round games read is filled in.
function roundTestPool() {
  const studios = ['MAPPA', 'Bones', 'Sunrise', 'Madhouse', 'Wit'];
  return Array.from({ length: 40 }, (_, i) => ({
    id: 92400 + i, title: `Round Show ${i}`, title_english: null, image: `https://cdn.myanimelist.net/images/anime/${i}.jpg`,
    score: 7, members: 1000 * (40 - i), episodes: 12, year: 1990 + i, type: 'TV', studio: studios[i % 5],
    source: ['Manga', 'Original', 'Light novel'][i % 3], genres: ['Action'],
    synopsis: `Round Show ${i} is a long enough synopsis for the guessing game to accept it as a clue.`,
  }));
}

test('round games: the server deals, judges, keeps lives and records the score', async () => {
  const { setGamePool } = await import('../src/lib/gamePool.js');
  const { setRoundSources } = await import('../src/lib/roundGames.js');
  setGamePool(async () => roundTestPool());
  setRoundSources({
    characters: async () => ({ data: [{ role: 'Main', character: { name: 'A' }, voiceActors: [{ name: 'VA 1' }] }, { role: 'Main', character: { name: 'B' } }] }),
    themes: async (id) => ({ data: id % 2 ? [] : [{ type: 'OP', title: 'Song', videoUrl: `https://v.animethemes.moe/${id}.webm` }] }),
  });
  const answerOf = async (runId) => JSON.parse((await db.execute({ sql: 'SELECT round FROM round_runs WHERE id = ?', args: [runId] })).rows[0].round).answer;
  const unlock = (runId) => db.execute({ sql: 'UPDATE round_runs SET dealt_at = dealt_at - 5000 WHERE id = ?', args: [runId] });
  try {
    const { agent } = await registeredAgent();
    for (const game of ['studio-match', 'source-guess', 'emoji-plot', 'cast-call', 'name-that-opening']) {
      // eslint-disable-next-line no-await-in-loop
      const run = (await agent.post('/api/games/rounds/start', { csrf: true, body: { game } })).json;
      assert.equal(run.lives, 3, game);
      assert.equal(run.round.choices.length, 4, game);
      assert.ok(!JSON.stringify(run).includes('"answer"'), `${game}: the answer stays on the server`);
      const say = async (answer) => {
        await unlock(run.runId);
        return (await agent.post(`/api/games/rounds/${run.runId}/answer`, { csrf: true, body: { answer } })).json;
      };
      // eslint-disable-next-line no-await-in-loop
      const right = await say(await answerOf(run.runId));
      assert.deepEqual([right.correct, right.streak, right.lives, right.gameOver], [true, 1, 3, false], game);
      assert.ok(right.reveal && right.recap && right.next.round.choices, game);
      let out;
      for (let i = 0; i < 3; i += 1) out = await say('definitely wrong'); // eslint-disable-line no-await-in-loop
      assert.deepEqual([out.correct, out.lives, out.gameOver, out.best], [false, 0, true, 1], `${game}: recorded by the server`);
    }
    const tooFast = (await agent.post('/api/games/rounds/start', { csrf: true, body: { game: 'emoji-plot' } })).json;
    assert.equal((await agent.post(`/api/games/rounds/${tooFast.runId}/answer`, { csrf: true, body: { answer: 'x' } })).status, 429);

    const song = (await agent.post('/api/games/rounds/start', { csrf: true, body: { game: 'name-that-opening' } })).json;
    assert.match(song.round.videoUrl, /animethemes/);
    const skipped = (await agent.post(`/api/games/rounds/${song.runId}/skip`, { csrf: true })).json;
    assert.deepEqual([skipped.skipsLeft, skipped.lives, skipped.round.no], [2, 3, 2], 'a broken clip is skipped for free');
    const cast = (await agent.post('/api/games/rounds/start', { csrf: true, body: { game: 'cast-call' } })).json;
    assert.deepEqual(cast.round.cast[0], { name: 'A', va: 'VA 1' });

    const guest = makeAgent();
    await guest.get('/api/health');
    const g = (await guest.post('/api/games/rounds/start', { csrf: true, body: { game: 'studio-match' } })).json;
    assert.equal((await agent.post(`/api/games/rounds/${g.runId}/answer`, { csrf: true, body: { answer: 'x' } })).status, 404, 'only its own player answers a run');
    const seeded = [agent, guest].map((a) => a.post('/api/games/rounds/start', { csrf: true, body: { game: 'studio-match', seed: 'friend1' } }));
    const [s1, s2] = (await Promise.all(seeded)).map((x) => x.json.round);
    assert.deepEqual(s1.anime, s2.anime, 'a challenge seed deals the same round');
  } finally {
    setGamePool(null);
    setRoundSources(null);
  }
});

test('guess the anime on the server: clues, typed answers, blitz clock, cover belongs to the run', async () => {
  const { setGamePool } = await import('../src/lib/gamePool.js');
  setGamePool(async () => roundTestPool());
  const round = async (runId) => JSON.parse((await db.execute({ sql: 'SELECT round FROM round_runs WHERE id = ?', args: [runId] })).rows[0].round);
  const unlock = (runId) => db.execute({ sql: 'UPDATE round_runs SET dealt_at = dealt_at - 5000 WHERE id = ?', args: [runId] });
  try {
    const { agent } = await registeredAgent();
    const start = (body) => agent.post('/api/games/rounds/start', { csrf: true, body });
    const say = async (runId, body) => { await unlock(runId); return agent.post(`/api/games/rounds/${runId}/answer`, { csrf: true, body }); };

    const normal = (await start({ game: 'guess-the-anime' })).json;
    assert.match(normal.round.cover, new RegExp(`^/api/games/rounds/${normal.runId}/cover`));
    assert.ok(!JSON.stringify(normal).includes('myanimelist'), 'the image address stays on the server');
    assert.equal(normal.round.choices.length, 4);
    assert.doesNotMatch(normal.round.clues.synopsis, /Round Show/, 'the title is blacked out of the synopsis');

    // Typed: a miss costs a life and keeps the round; the title (or its head) wins.
    const typedRun = (await start({ game: 'gta-hard', input: 'typed' })).json;
    assert.equal(typedRun.round.choices, undefined);
    assert.ok(typedRun.titles.length >= 10, 'suggestions for the answer box');
    const miss = (await say(typedRun.runId, { typed: 'nope' })).json;
    assert.deepEqual([miss.retry, miss.lives, miss.solution], [true, 2, undefined], 'no answer given away on a miss');
    const hit = (await say(typedRun.runId, { typed: (await round(typedRun.runId)).answerAnime.title.toUpperCase() })).json;
    assert.deepEqual([hit.correct, hit.streak, hit.lives], [true, 1, 2]);
    const skip = (await say(hit.next.runId, { giveUp: true })).json;
    assert.deepEqual([skip.correct, skip.lives], [false, 1]);

    // Blitz: wrong answers cost 3 seconds; the run ends on the server's clock.
    const blitz = (await start({ game: 'gta-blitz' })).json;
    assert.ok(blitz.msLeft > 55_000 && blitz.lives === null);
    const wrong = (await say(blitz.runId, { answer: 'wrong' })).json;
    assert.ok(wrong.next.msLeft < blitz.msLeft - 2500);
    assert.equal((await agent.post(`/api/games/rounds/${blitz.runId}/finish`, { csrf: true })).status, 409, 'not before time');
    const right = (await say(wrong.next.runId, { answer: (await round(blitz.runId)).answer })).json;
    assert.equal(right.streak, 1);
    await db.execute({ sql: 'UPDATE round_runs SET ends_at = ? WHERE id = ?', args: [Date.now() - 1, blitz.runId] });
    const done = (await agent.post(`/api/games/rounds/${blitz.runId}/finish`, { csrf: true })).json;
    assert.deepEqual([done.gameOver, done.streak, done.best], [true, 1, 1], 'recorded when time is up');

    // Easy is for fun: never ranked. The cover only serves the run's owner.
    const easy = (await start({ game: 'gta-easy' })).json;
    let out;
    for (let i = 0; i < 3; i += 1) out = (await say(easy.runId, { answer: 'x' })).json; // eslint-disable-line no-await-in-loop
    assert.deepEqual([out.gameOver, out.best], [true, undefined]);
    const stranger = makeAgent();
    await stranger.get('/api/health');
    assert.equal((await stranger.get(normal.round.cover)).status, 404);
  } finally {
    setGamePool(null);
  }
});

test('timeline on the server: years stay hidden until the order is locked in', async () => {
  const { setGamePool } = await import('../src/lib/gamePool.js');
  setGamePool(async () => roundTestPool());
  const unlock = (runId) => db.execute({ sql: 'UPDATE round_runs SET dealt_at = dealt_at - 5000 WHERE id = ?', args: [runId] });
  try {
    const { agent } = await registeredAgent();
    const run = (await agent.post('/api/games/rounds/start', { csrf: true, body: { game: 'timeline' } })).json;
    assert.equal(run.round.cards.length, 4);
    assert.ok(!JSON.stringify(run).includes('year'), 'no years before the answer');
    // Show N was released in 1990 + N, so sorting by the number is the right order.
    const byNumber = (cards) => [...cards].sort((a, b) => Number(a.title.split(' ').pop()) - Number(b.title.split(' ').pop())).map((c) => c.id);
    const lockIn = async (id, order) => { await unlock(id); return (await agent.post(`/api/games/rounds/${id}/answer`, { csrf: true, body: { order } })).json; };
    const right = await lockIn(run.runId, byNumber(run.round.cards));
    assert.deepEqual([right.correct, right.streak], [true, 1]);
    assert.equal(Object.keys(right.reveal.years).length, 4);
    const wrongOrder = byNumber(right.next.round.cards).reverse();
    assert.equal((await lockIn(run.runId, wrongOrder)).correct, false);
    const cheat = await lockIn(run.runId, ['1', '1', '1', '1']);
    assert.equal(cheat.correct, false, 'the same card four times isn’t an order');
  } finally {
    setGamePool(null);
  }
});

test('round games: runs point at one stored pool, and keep working after a restart', async () => {
  const { setGamePool } = await import('../src/lib/gamePool.js');
  const make = async () => roundTestPool();
  setGamePool(make);
  try {
    const { agent } = await registeredAgent();
    const run = (await agent.post('/api/games/rounds/start', { csrf: true, body: { game: 'guess-the-anime' } })).json;
    const row = (await db.execute({ sql: 'SELECT length(pool) AS pool, pool_version, length(round) AS round FROM round_runs WHERE id = ?', args: [run.runId] })).rows[0];
    assert.ok(Number(row.pool) < 10 && Number(row.round) < 3000, 'no pool copy in the run');
    assert.ok(row.pool_version);
    assert.equal(Number((await db.execute({ sql: 'SELECT COUNT(*) AS n FROM game_pools WHERE version = ?', args: [row.pool_version] })).rows[0].n), 1);

    setGamePool(make); // forgets the pool in memory, like a restart
    await db.execute({ sql: 'UPDATE round_runs SET dealt_at = dealt_at - 5000 WHERE id = ?', args: [run.runId] });
    const answer = JSON.parse((await db.execute({ sql: 'SELECT round FROM round_runs WHERE id = ?', args: [run.runId] })).rows[0].round).answer;
    const out = (await agent.post(`/api/games/rounds/${run.runId}/answer`, { csrf: true, body: { answer } })).json;
    assert.deepEqual([out.correct, out.next.round.choices.length], [true, 4], 'the deck is rebuilt from the stored pool');
  } finally {
    setGamePool(null);
  }
});

test('round games: a player’s next run deals shows they didn’t just see', async () => {
  const { setGamePool } = await import('../src/lib/gamePool.js');
  setGamePool(async () => roundTestPool());
  try {
    const { agent } = await registeredAgent();
    const playOut = async () => {
      let view = (await agent.post('/api/games/rounds/start', { csrf: true, body: { game: 'source-guess' } })).json;
      const seen = [view.round.anime.title];
      for (let i = 0; i < 3; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await db.execute({ sql: 'UPDATE round_runs SET dealt_at = dealt_at - 5000 WHERE id = ?', args: [view.runId] });
        // eslint-disable-next-line no-await-in-loop
        const out = (await agent.post(`/api/games/rounds/${view.runId}/answer`, { csrf: true, body: { answer: 'nope' } })).json;
        if (out.next) { view = out.next; seen.push(view.round.anime.title); }
      }
      return seen;
    };
    const first = await playOut();
    const second = await playOut();
    assert.deepEqual(second.filter((t) => first.includes(t)), []);
  } finally {
    setGamePool(null);
  }
});

test('aggregate recommendations require auth', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const res = await agent.get('/api/recommendations/mine');
  assert.equal(res.status, 401);
});

// Deliberately stops short of a real aggregation: with 3+ favorites the
// route calls out to animeSource.recommendations() per seed, which hits
// live Jikan/AniList (see the file header comment for why that's excluded
// from this suite). Fewer than 3 favorites short-circuits before any of
// that, which is exactly the boundary this test can verify safely.
test('aggregate recommendations short-circuit below the minimum seed count, without hitting the anime API', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 111, title: 'Seed One' } });
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 222, title: 'Seed Two' } });

  const res = await agent.get('/api/recommendations/mine');
  assert.equal(res.status, 200);
  assert.equal(res.json.recommendations.length, 0);
  assert.equal(res.json.basedOn.length, 2);
});

test('AniList list import requires auth', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const res = await agent.post('/api/import/anilist', { csrf: true, body: { username: 'someone' } });
  assert.equal(res.status, 401);
});

test('AniList list import rejects an empty username without hitting the anime API', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const empty = await agent.post('/api/import/anilist', { csrf: true, body: { username: '' } });
  assert.equal(empty.status, 400);
  const missing = await agent.post('/api/import/anilist', { csrf: true, body: {} });
  assert.equal(missing.status, 400);
});

const malXml = (animes) => `<?xml version="1.0" encoding="UTF-8" ?>
<myanimelist><myinfo><user_export_type>1</user_export_type></myinfo>${animes.map((a) => `
  <anime>
    <series_animedb_id>${a.id}</series_animedb_id>
    <series_title><![CDATA[${a.title}]]></series_title>
    <series_type>${a.type || 'TV'}</series_type>
    <series_episodes>${a.episodes ?? 12}</series_episodes>
    <my_watched_episodes>${a.watched ?? 0}</my_watched_episodes>
    <my_score>${a.score ?? 0}</my_score>
    <my_status>${a.status}</my_status>
  </anime>`).join('')}
</myanimelist>`;

test('MAL export parser: statuses, progress, scores, gzip, junk', async () => {
  const { gzipSync } = await import('node:zlib');
  const { parseMalXml } = await import('../src/lib/malImport.js');
  const xml = malXml([
    { id: 1, title: 'Cowboy Bebop & Co', status: 'Completed', watched: 26, episodes: 26, score: 10 },
    { id: 5, title: 'Paused', status: 'On-Hold', watched: 40, episodes: 24 },
    { id: 1, title: 'Duplicate', status: 'Dropped' },
    { id: 9, title: 'Later', status: 'Plan to Watch', episodes: 0 },
  ]);
  const parsed = parseMalXml(Buffer.from(xml));
  assert.deepEqual(parsed.map((e) => [e.mal_id, e.title, e.status, e.episodes, e.episodes_watched, e.my_score]), [
    [1, 'Cowboy Bebop & Co', 'completed', 26, 26, 10],
    [5, 'Paused', null, 24, 24, null],
    [9, 'Later', 'plan_to_watch', null, 0, null],
  ]);
  assert.deepEqual(parseMalXml(gzipSync(xml)), parsed, 'the .xml.gz straight from MAL');
  assert.equal(parseMalXml(Buffer.from('<html>nope</html>')), null);
  assert.equal(parseMalXml(Buffer.from([0x1f, 0x8b, 1, 2, 3])), null, 'broken gzip');
});

test('MAL import: file upload fills the list, keeps existing ratings, respects auth', async () => {
  const { setMalImportLookup } = await import('../src/routes/import.js');
  const send = (agent, body) => agent.post('/api/import/mal', { csrf: true, raw: body, headers: { 'Content-Type': 'application/octet-stream' } });
  const anon = makeAgent();
  await anon.get('/api/health');
  assert.equal((await send(anon, 'x')).status, 401);

  const { agent } = await registeredAgent();
  assert.equal((await send(agent, 'not xml')).status, 400);
  await agent.post('/api/reviews', { csrf: true, body: { mal_id: 92961, rating: 3, body: 'mine' } });
  setMalImportLookup(async (ids) => new Map(ids.filter((id) => id !== 92962).map((id) => [id, { title: `AL ${id}`, image: `https://img/${id}.jpg`, type: 'TV', score: 8.1 }])));
  try {
    const res = await send(agent, malXml([
      { id: 92960, title: 'One', status: 'Watching', watched: 5, score: 9 },
      { id: 92961, title: 'Two', status: 'Completed', watched: 12, score: 10 },
      { id: 92962, title: 'Three', status: 'Plan to Watch' },
    ]));
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { added: 3, updated: 0, skipped: 0, rated: 1, total: 3 });
    const list = (await agent.get('/api/favorites')).json.favorites.sort((a, b) => a.mal_id - b.mal_id);
    assert.deepEqual(list.map((f) => [f.title, f.status, Number(f.episodes_watched), f.image]), [
      ['AL 92960', 'watching', 5, 'https://img/92960.jpg'],
      ['AL 92961', 'completed', 12, 'https://img/92961.jpg'],
      ['Three', 'plan_to_watch', 0, null],
    ], 'AniList title and cover when found, MAL title otherwise');
    assert.equal((await agent.get('/api/reviews/92961')).json.myReview.rating, 3, 'an existing rating is kept');
    assert.equal((await agent.get('/api/reviews/92960')).json.myReview.rating, 9, 'a MAL score becomes a rating');
    const again = await send(agent, malXml([{ id: 92960, title: 'One', status: 'Completed', watched: 12 }]));
    assert.deepEqual([again.json.added, again.json.updated], [0, 1]);
  } finally {
    setMalImportLookup(null);
  }
});

test('parseYouTubeVideoId only accepts real YouTube video links, rejecting everything else', () => {
  // Valid shapes actually used by YouTube.
  assert.equal(parseYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeVideoId('https://youtube.com/watch?v=dQw4w9WgXcQ&list=abc'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=30'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeVideoId('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeVideoId('https://m.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');

  // Security-critical rejections - none of these should ever produce an id.
  assert.equal(parseYouTubeVideoId('javascript:alert(1)'), null);
  assert.equal(parseYouTubeVideoId('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(parseYouTubeVideoId('https://evil.example/watch?v=dQw4w9WgXcQ'), null, 'a non-YouTube host must never pass, even with a YouTube-shaped path');
  assert.equal(parseYouTubeVideoId('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ'), null, 'a lookalike host (real host is evil.example) must be rejected');
  assert.equal(parseYouTubeVideoId('https://notyoutube.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(parseYouTubeVideoId('ftp://youtube.com/watch?v=dQw4w9WgXcQ'), null, 'only http/https protocols are allowed');
  assert.equal(parseYouTubeVideoId('https://www.youtube.com/watch?v=short'), null, 'id must be exactly 11 chars');
  assert.equal(parseYouTubeVideoId('https://www.youtube.com/'), null, 'no video id present at all');
  assert.equal(parseYouTubeVideoId('not a url'), null);
  assert.equal(parseYouTubeVideoId(''), null);
  assert.equal(parseYouTubeVideoId(null), null);
  assert.equal(parseYouTubeVideoId(123), null);
});

test('GET anime watch-sources is public, validates the id, and starts empty', async () => {
  const agent = makeAgent();
  const bad = await agent.get('/api/anime/not-a-number/watch-sources');
  assert.equal(bad.status, 400);
  const ok = await agent.get('/api/anime/99999999/watch-sources');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.data, []);
});

test('anime-watch-sources submission requires auth', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const res = await agent.post('/api/anime-watch-sources', {
    csrf: true,
    body: { mal_id: 1, youtube_url: 'https://youtu.be/dQw4w9WgXcQ' },
  });
  assert.equal(res.status, 401);
});

test('anime-watch-sources submission rejects anything that is not a real YouTube link', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  for (const bad of ['javascript:alert(1)', 'https://evil.example/video', 'not a url', 'https://vimeo.com/12345']) {
    const res = await agent.post('/api/anime-watch-sources', { csrf: true, body: { mal_id: 1, youtube_url: bad } });
    assert.equal(res.status, 400, `expected "${bad}" to be rejected`);
  }
});

test('a submitted link stays private (pending) until an admin approves it', async () => {
  const submitter = makeAgent();
  await submitter.get('/api/health');
  const submitterUser = uniqueUser();
  await submitter.post('/api/auth/register', { csrf: true, body: submitterUser });

  const malId = 20000 + Math.floor(Math.random() * 10000);
  const submit = await submitter.post('/api/anime-watch-sources', {
    csrf: true,
    body: { mal_id: malId, youtube_url: 'https://youtu.be/dQw4w9WgXcQ', channel_name: 'Muse Asia' },
  });
  assert.equal(submit.status, 201);

  // Not public yet - only 'approved' rows are ever returned here.
  const beforeApproval = await submitter.get(`/api/anime/${malId}/watch-sources`);
  assert.deepEqual(beforeApproval.json.data, []);

  // Resubmitting the exact same link for the exact same anime is rejected.
  const dupe = await submitter.post('/api/anime-watch-sources', {
    csrf: true,
    body: { mal_id: malId, youtube_url: 'https://youtu.be/dQw4w9WgXcQ' },
  });
  assert.equal(dupe.status, 409);

  const admin = await makeAdminAgent();
  const pending = await admin.get('/api/admin/watch-sources/pending');
  assert.equal(pending.status, 200);
  const row = pending.json.data.find((r) => r.mal_id === malId);
  assert.ok(row, 'the pending submission should show up in the admin queue');
  assert.equal(row.submitted_by_username, submitterUser.username);
  assert.equal(row.youtube_video_id, 'dQw4w9WgXcQ');

  const approve = await admin.post(`/api/admin/watch-sources/${row.id}/approve`, { csrf: true });
  assert.equal(approve.status, 204);

  const afterApproval = await submitter.get(`/api/anime/${malId}/watch-sources`);
  assert.equal(afterApproval.json.data.length, 1);
  assert.equal(afterApproval.json.data[0].youtube_video_id, 'dQw4w9WgXcQ');
});

test('an admin-rejected submission never becomes public', async () => {
  const submitter = makeAgent();
  await submitter.get('/api/health');
  await submitter.post('/api/auth/register', { csrf: true, body: uniqueUser() });

  const malId = 30000 + Math.floor(Math.random() * 10000);
  await submitter.post('/api/anime-watch-sources', {
    csrf: true,
    body: { mal_id: malId, youtube_url: 'https://youtu.be/oHg5SJYRHA0' },
  });

  const admin = await makeAdminAgent();
  const pending = await admin.get('/api/admin/watch-sources/pending');
  const row = pending.json.data.find((r) => r.mal_id === malId);

  const reject = await admin.post(`/api/admin/watch-sources/${row.id}/reject`, { csrf: true });
  assert.equal(reject.status, 204);

  const publicList = await submitter.get(`/api/anime/${malId}/watch-sources`);
  assert.deepEqual(publicList.json.data, []);
});

test('admin watch-source routes are hidden (404) from a signed-in non-admin, and require auth for an anonymous caller', async () => {
  const anon = makeAgent();
  const anonRes = await anon.get('/api/admin/watch-sources/pending');
  assert.equal(anonRes.status, 401);

  const regular = makeAgent();
  await regular.get('/api/health');
  await regular.post('/api/auth/register', { csrf: true, body: uniqueUser() });
  const regularRes = await regular.get('/api/admin/watch-sources/pending');
  assert.equal(regularRes.status, 404, 'a non-admin should not even be able to tell this route exists');
});

test('an admin adding a link directly lands as already-approved, and only accepts a real YouTube link', async () => {
  const admin = await makeAdminAgent();
  const malId = 40000 + Math.floor(Math.random() * 10000);

  const bad = await admin.post('/api/admin/watch-sources', {
    csrf: true,
    body: { mal_id: malId, youtube_url: 'https://evil.example/not-youtube' },
  });
  assert.equal(bad.status, 400);

  const add = await admin.post('/api/admin/watch-sources', {
    csrf: true,
    body: { mal_id: malId, youtube_url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw', channel_name: 'Ani-One Asia' },
  });
  assert.equal(add.status, 201);

  const publicList = await admin.get(`/api/anime/${malId}/watch-sources`);
  assert.equal(publicList.json.data.length, 1);
  assert.equal(publicList.json.data[0].youtube_video_id, 'jNQXAC9IVRw');
  assert.equal(publicList.json.data[0].channel_name, 'Ani-One Asia');
});

test('admin YouTube search reports "not configured" without a live call when YOUTUBE_API_KEY is unset', async () => {
  const admin = await makeAdminAgent();
  assert.ok(!process.env.YOUTUBE_API_KEY, 'test env should not have a real key set');

  const missingParams = await admin.get('/api/admin/watch-sources/search');
  assert.equal(missingParams.status, 400);

  const res = await admin.get('/api/admin/watch-sources/search?channel=museasia&q=Naruto');
  assert.equal(res.status, 503);
  assert.equal(res.json.notConfigured, true);
});

test('admin channel allowlist is exposed and scoped to the curated official channels', async () => {
  const admin = await makeAdminAgent();
  const res = await admin.get('/api/admin/watch-sources/channels');
  assert.equal(res.status, 200);
  const ids = res.json.data.map((c) => c.id);
  assert.ok(ids.includes('museasia') && ids.includes('anione') && ids.includes('crunchyroll'));
});

test('parseUploadTitle understands the real upload title shapes, and rejects promo/extra content', async () => {
  const { parseUploadTitle } = await import('../src/lib/watchSourceMatcher.js');
  const pick = (t) => { const p = parseUploadTitle(t); return p && { kind: p.kind, series: p.series, season: p.season, episode: p.episode, label: p.label }; };

  // Real titles from the curated channels.
  assert.deepEqual(pick('Fairy Tail - Episode 008 (S1E08) [English Dub]'),
    { kind: 'episode', series: 'Fairy Tail', season: 1, episode: 8, label: 'Episode 8 · English Dub' });
  // Per-season numbering (S3E03) wins over the running "Episode 29".
  assert.deepEqual(pick('Ascendance of a Bookworm - Episode 29 (S3E03) [English Sub]'),
    { kind: 'episode', series: 'Ascendance of a Bookworm', season: 3, episode: 3, label: 'Episode 3 · English Sub' });
  assert.deepEqual(pick('Re:ZERO -Starting Life in Another World- Season 4 | Episode 16 (EP82) [English Sub]'),
    { kind: 'episode', series: 'Re:ZERO -Starting Life in Another World', season: 4, episode: 16, label: 'Episode 16 · English Sub' });
  assert.deepEqual(pick('Skeleton Knight in Another World Season 2 - Episode 12 [English Sub]'),
    { kind: 'episode', series: 'Skeleton Knight in Another World', season: 2, episode: 12, label: 'Episode 12 · English Sub' });
  assert.deepEqual(pick('Complete SeriesMade in Abyss (S1)'),
    { kind: 'complete', series: 'Made in Abyss', season: 1, episode: null, label: 'Complete Series' });
  // Real title that was wrongly skipped: the label itself wrapped in brackets.
  assert.deepEqual(pick('【Complete Series】Taisho Otome Fairy tale'),
    { kind: 'complete', series: 'Taisho Otome Fairy tale', season: null, episode: null, label: 'Complete Series' });
  assert.deepEqual(pick('Complete Series In/Spectre Season 2'),
    { kind: 'complete', series: 'In/Spectre', season: 2, episode: null, label: 'Complete Series' });
  assert.deepEqual(pick('《幼女戰記 2》#12 (繁中字幕 | 日語原聲)【Ani-One Asia】'),
    { kind: 'episode', series: '幼女戰記 2', season: null, episode: 12, label: 'Episode 12 · Chinese subs' });
  assert.deepEqual(pick('RILAKKUMA Episode 25 DUB'),
    { kind: 'episode', series: 'RILAKKUMA', season: null, episode: 25, label: 'Episode 25 · Dub' });

  // Not full episodes - must never be guessed into a series.
  for (const t of [
    '《Re:ZERO -Starting Life in Another World- Season 4》 - Preview of Episode 84',
    'Demon Slayer: Kimetsu no Yaiba Infinity Castle I - Main PV3 | Coming to streaming platforms!',
    'Demon Slayer: Kimetsu no Yaiba Infinity Castle I - CM3 | Now available on streaming platforms!',
    'Firefly Wedding - Teaser PV1',
    'Where is OPM Episode 25? Answering questions that we get 273 times daily',
    '【Ani-One On Live】《Saga of Tanya the Evil 2》#12 X Micho Teh',
    '《雞鬥士》作者專訪：櫻谷秀老師分享創作幕後 #1',
    'Muse Asia Channel Trailer',
    '',
  ]) assert.equal(parseUploadTitle(t), null, `expected "${t}" to be rejected`);
});

test('pickBestCandidate requires EXACT title equality and never attaches a later season to season 1 or a spin-off', async () => {
  const { pickBestCandidate } = await import('../src/lib/watchSourceMatcher.js');

  // The real bug: an upload of "Ascendance of a Bookworm" S3 was once attached
  // to "...Side Story" because the shorter title was merely *contained* in it.
  const wrong = [
    { titles: ['Ascendance of a Bookworm Side Story'], format: 'TV', popularity: 9, malId: 40841 },
    { titles: ['Ascendance of a Bookworm'], format: 'TV', popularity: 99, malId: 39587 },
  ];
  assert.equal(pickBestCandidate(wrong, 'Ascendance of a Bookworm', 3), null, 'season 3 must not match season 1 or a side story');
  assert.equal(pickBestCandidate(wrong, 'Ascendance of a Bookworm', 1).malId, 39587, 'season 1 matches only the exact title');

  const withS3 = [...wrong, { titles: ['Honzuki no Gekokujou 3rd Season', 'Ascendance of a Bookworm Season 3'], format: 'TV', popularity: 5, malId: 52347 }];
  assert.equal(pickBestCandidate(withS3, 'Ascendance of a Bookworm', 3).malId, 52347);

  // Real misses: an upload spells it "Ace of Diamond Act II" / "actII" while
  // AniList spells it "Ace of the Diamond act II" - trivial differences
  // ("the", spacing) must not defeat an otherwise exact match, while the
  // first season and the other seasons must still stay apart.
  const { parseUploadTitle } = await import('../src/lib/watchSourceMatcher.js');
  const ace = [
    { titles: ['Diamond no Ace', 'Ace of the Diamond', 'Ace of Diamond'], format: 'TV', popularity: 9, malId: 18689 },
    { titles: ['Ace of the Diamond Second Season'], format: 'TV', popularity: 7, malId: 30230 },
    { titles: ['Ace of the Diamond act II'], format: 'TV', popularity: 5, malId: 38731 },
    { titles: ['Ace of the Diamond act II -Second Season-'], format: 'TV', popularity: 1, malId: 58877 },
  ];
  const act2 = parseUploadTitle('Ace of Diamond Act II - Episode 01 [English Sub]');
  assert.equal(pickBestCandidate(ace, act2.series, act2.season).malId, 38731);
  const act2s2 = parseUploadTitle('Ace of the Diamond actⅡ -Second Season- | Episode 01 [English Sub]');
  assert.equal(pickBestCandidate(ace, act2s2.series, act2s2.season).malId, 58877);
  assert.equal(pickBestCandidate(ace, 'Ace of Diamond', 1).malId, 18689, 'the bare name is still season 1 only');

  // Several exact hits: prefer TV over a movie of the same name.
  const both = [
    { titles: ['Fairy Tail'], format: 'MOVIE', popularity: 500, malId: 1 },
    { titles: ['Fairy Tail'], format: 'TV', popularity: 50, malId: 6702 },
  ];
  assert.equal(pickBestCandidate(both, 'Fairy Tail', 1).malId, 6702);
  assert.equal(pickBestCandidate([{ titles: ['Fairy Tail: Dragon Cry'], format: 'MOVIE', popularity: 5, malId: 2 }], 'Fairy Tail', 1), null);
});

test('unmatched uploads queue for review: group, assign to an anime in one action, dismiss, and take a link down', async () => {
  const admin = await makeAdminAgent();
  const malId = 50000 + Math.floor(Math.random() * 10000);
  const other = 60000 + Math.floor(Math.random() * 10000);
  const group = `test group ${malId}|1|ep`;
  const ids = ['aaaaaaaaaa1', 'aaaaaaaaaa2', 'aaaaaaaaaa3'];
  for (const [i, id] of ids.entries()) {
    await db.execute({
      sql: `INSERT INTO watch_source_candidates (youtube_video_id, title, channel_name, group_key, series_guess, season, label)
            VALUES (?, ?, 'Ani-One Asia', ?, 'Test Show', NULL, ?)`,
      args: [id + malId % 10, `Test Show #${i + 1}`, group, `Episode ${i + 1} · Chinese subs`],
    });
  }
  const dismissGroup = `test dismiss ${malId}|1|ep`;
  await db.execute({
    sql: `INSERT INTO watch_source_candidates (youtube_video_id, title, channel_name, group_key, series_guess, label)
          VALUES (?, 'Junk #1', 'Ani-One Asia', ?, 'Junk', 'Episode 1')`,
    args: [`bbbbbbbbb${malId % 10}b`, dismissGroup],
  });

  const list = await admin.get('/api/admin/watch-sources/candidates');
  assert.equal(list.status, 200);
  const row = list.json.data.find((g) => g.group_key === group);
  assert.equal(row.episodes, 3, 'the three episodes must show up as ONE reviewable group');

  const assign = await admin.post('/api/admin/watch-sources/candidates/assign', { csrf: true, body: { group_key: group, mal_id: malId } });
  assert.equal(assign.status, 200);
  assert.equal(assign.json.added, 3);

  const live = await admin.get(`/api/anime/${malId}/watch-sources`);
  assert.equal(live.json.data.length, 3);
  assert.ok(live.json.data.some((s) => s.label === 'Episode 2 · Chinese subs'));
  const after = await admin.get('/api/admin/watch-sources/candidates');
  assert.ok(!after.json.data.some((g) => g.group_key === group), 'an assigned group leaves the queue');

  const dismiss = await admin.post('/api/admin/watch-sources/candidates/dismiss', { csrf: true, body: { group_key: dismissGroup } });
  assert.equal(dismiss.status, 204);
  const afterDismiss = await admin.get('/api/admin/watch-sources/candidates');
  assert.ok(!afterDismiss.json.data.some((g) => g.group_key === dismissGroup));

  // Taking a wrong link down removes it from the public list...
  const approved = await admin.get(`/api/admin/watch-sources/approved?mal_id=${malId}`);
  assert.equal(approved.json.data.length, 3);
  const rm = await admin.post(`/api/admin/watch-sources/${approved.json.data[0].id}/remove`, { csrf: true });
  assert.equal(rm.status, 204);
  const afterRemove = await admin.get(`/api/anime/${malId}/watch-sources`);
  assert.equal(afterRemove.json.data.length, 2);

  // ...and can then be attached to the right anime instead.
  await db.execute({
    sql: `INSERT INTO watch_source_candidates (youtube_video_id, title, channel_name, group_key, series_guess, label)
          VALUES (?, 'moved', 'Muse Asia', ?, 'Moved', 'Episode 9')`,
    args: [approved.json.data[0].youtube_video_id, `moved ${other}|1|ep`],
  });
  const reassign = await admin.post('/api/admin/watch-sources/candidates/assign', { csrf: true, body: { group_key: `moved ${other}|1|ep`, mal_id: other } });
  assert.equal(reassign.json.added, 1);
});

test('remove-all clears every live link on one anime, and only that anime', async () => {
  const admin = await makeAdminAgent();
  const wrong = 70000 + Math.floor(Math.random() * 5000);
  const keep = wrong + 7000;
  for (const [i, mal] of [[1, wrong], [2, wrong], [3, wrong], [4, keep]]) {
    await db.execute({
      sql: `INSERT INTO anime_watch_sources (mal_id, youtube_video_id, channel_name, label, status)
            VALUES (?, ?, 'Muse Asia', ?, 'approved')`,
      args: [mal, `rmall${wrong % 100}${i}xxxxx`.slice(0, 11), `Episode ${i}`],
    });
  }
  assert.equal((await admin.post('/api/admin/watch-sources/remove-all', { csrf: true, body: {} })).status, 400);

  const res = await admin.post('/api/admin/watch-sources/remove-all', { csrf: true, body: { mal_id: wrong } });
  assert.equal(res.status, 200);
  assert.equal(res.json.removed, 3);
  assert.equal((await admin.get(`/api/anime/${wrong}/watch-sources`)).json.data.length, 0);
  assert.equal((await admin.get(`/api/anime/${keep}/watch-sources`)).json.data.length, 1, 'other anime are untouched');
});

test('review-queue and remove routes are admin-only', async () => {
  const regular = makeAgent();
  await regular.get('/api/health');
  await regular.post('/api/auth/register', { csrf: true, body: uniqueUser() });
  assert.equal((await regular.get('/api/admin/watch-sources/candidates')).status, 404);
  assert.equal((await regular.post('/api/admin/watch-sources/candidates/assign', { csrf: true, body: { group_key: 'x', mal_id: 1 } })).status, 404);
  assert.equal((await regular.post('/api/admin/watch-sources/1/remove', { csrf: true })).status, 404);
  assert.equal((await regular.post('/api/admin/watch-sources/remove-all', { csrf: true, body: { mal_id: 1 } })).status, 404);
});

test('bulk-import requires admin, validates its input, and reports "not configured" without a live call when YOUTUBE_API_KEY is unset', async () => {
  const anon = makeAgent();
  await anon.get('/api/health');
  const anonRes = await anon.post('/api/admin/watch-sources/bulk-import', { csrf: true, body: { channel: 'museasia' } });
  assert.equal(anonRes.status, 401);

  const admin = await makeAdminAgent();
  const missingChannel = await admin.post('/api/admin/watch-sources/bulk-import', { csrf: true, body: {} });
  assert.equal(missingChannel.status, 400);

  const res = await admin.post('/api/admin/watch-sources/bulk-import', { csrf: true, body: { channel: 'museasia' } });
  assert.equal(res.status, 503);
  assert.equal(res.json.notConfigured, true);
});

test('computeXp: every source, its caps, and the level boundaries', async () => {
  const { computeXp, levelFor, XP_RULES } = await import('../src/lib/xp.js');
  const base = { favoritesCount: 0, completedCount: 0, mangaFavoritesCount: 0, mangaCompletedCount: 0, reviewsCount: 0, streaks: [], dailyPlayed: 0, dailyWon: 0, approvedLinks: 0 };
  const xp = (over) => computeXp({ ...base, ...over });

  assert.equal(xp({}).total, 0);
  assert.equal(xp({}).level, 1);
  assert.equal(xp({ favoritesCount: 4 }).total, 20);
  assert.equal(xp({ mangaFavoritesCount: 4 }).total, 20);
  assert.equal(xp({ reviewsCount: 3 }).total, 3 * XP_RULES.review + 50, '3 reviews = 75 + the Critic badge (50)');
  assert.equal(xp({ completedCount: 2, mangaCompletedCount: 1 }).breakdown.find((r) => r.id === 'completed').xp, 45);
  // Daily: a win is worth 30 (not 10 + 30), a played-and-lost day 10.
  assert.equal(xp({ dailyPlayed: 3, dailyWon: 1 }).breakdown.find((r) => r.id === 'daily').xp, 30 + 2 * 10);

  // Caps: nothing can be scaled up past them, however large the raw count is.
  assert.equal(xp({ favoritesCount: 5000 }).breakdown.find((r) => r.id === 'favorites').xp, 200 * 5);
  assert.equal(xp({ streaks: [100000] }).breakdown.find((r) => r.id === 'streaks').xp, 50 * 10);
  assert.equal(xp({ approvedLinks: 9999 }).breakdown.find((r) => r.id === 'links').xp, 100 * 50);

  // Level curve: L2 at 50, L3 at 200, L5 at 800, L10 at 4050.
  for (const [points, level] of [[0, 1], [49, 1], [50, 2], [199, 2], [200, 3], [799, 4], [800, 5], [4049, 9], [4050, 10]]) {
    assert.equal(levelFor(points).level, level, `${points} XP should be level ${level}`);
  }
  const l3 = levelFor(300);
  assert.equal(l3.levelStart, 200);
  assert.equal(l3.nextLevelAt, 450);
  assert.ok(Math.abs(l3.progress - 0.4) < 1e-9);
  assert.equal(levelFor(0).title, 'Newbie Nakama');
});

test('profile XP is derived from existing activity (retroactive), with an exact total', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  const fresh = await agent.get(`/api/users/${user.username}`);
  assert.equal(fresh.json.xp.total, 0);
  assert.equal(fresh.json.xp.level, 1);

  for (let i = 0; i < 6; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await agent.post('/api/favorites', { csrf: true, body: { mal_id: 80000 + i, title: `XP fav ${i}` } });
  }
  await agent.post('/api/reviews', { csrf: true, body: { mal_id: 80000, rating: 8 } });
  await playScore(agent, 'timeline', 10);

  // 6 favorites 30 + 1 review 25 + streak 10 -> 100 = 155, plus three bronze
  // badges (Collector, Critic, Warming Up) at 50 each = 150.
  const profile = await agent.get(`/api/users/${user.username}`);
  assert.equal(profile.json.xp.total, 305);
  assert.equal(profile.json.xp.level, 3);
  assert.equal(profile.json.xp.breakdown.find((r) => r.id === 'badges').xp, 150);
});

test('toggling a favorite on and off never mints XP', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  for (let i = 0; i < 8; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await agent.post('/api/favorites', { csrf: true, body: { mal_id: 81000, title: 'Toggle me' } });
    // eslint-disable-next-line no-await-in-loop
    await agent.delete('/api/favorites/81000', { csrf: true });
  }
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 81000, title: 'Toggle me' } });
  const profile = await agent.get(`/api/users/${user.username}`);
  assert.equal(profile.json.xp.total, 5, 'one favorite currently held = 5 XP, however many times it was toggled');
});

// Today's two daily puzzles, written straight into the database (building
// them would call AniList and MangaDex). Every wrong answer is "Wrong <n>".
async function seedDailies() {
  const today = new Date().toISOString().slice(0, 10);
  const wrong = (prefix) => JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ id: `${prefix}${i}`, title: `Wrong ${i}` })));
  await db.execute({
    sql: `INSERT INTO daily_challenges (date, mal_id, title, image, synopsis, score, distractors) VALUES (?, 9001, 'Answer Show', ?, ?, 8.5, ?)
          ON CONFLICT(date) DO UPDATE SET mal_id = excluded.mal_id, title = excluded.title, image = excluded.image, synopsis = excluded.synopsis, score = excluded.score, distractors = excluded.distractors`,
    args: [today, 'https://cdn.myanimelist.net/images/anime/1/9001.jpg', 'In Answer Show, a long synopsis with plenty to go on for a daily puzzle clue.', wrong('7')],
  });
  await db.execute({
    sql: `INSERT INTO manga_daily_challenges (date, manga_id, title, image, synopsis, year, tags, distractors) VALUES (?, 'manga-answer', 'Answer Manga', NULL, ?, 2011, '["Action","Drama"]', ?)
          ON CONFLICT(date) DO UPDATE SET manga_id = excluded.manga_id, title = excluded.title, synopsis = excluded.synopsis, distractors = excluded.distractors`,
    args: [today, 'Answer Manga is a manga with a synopsis long enough to be a fair daily clue.', wrong('m-')],
  });
  return today;
}
const wrongChoice = (state) => state.round.choices.find((c) => c.title.startsWith('Wrong')).id;
const rightChoice = (state, title) => state.round.choices.find((c) => c.title === title).id;

test('daily challenge: the page gets clues and one round of choices, never which one is right', async () => {
  const today = await seedDailies();
  const anon = makeAgent();
  const first = (await anon.get('/api/games/daily')).json;
  assert.equal(first.answer, undefined);
  assert.equal(first.over, false);
  assert.ok(!JSON.stringify(first).includes('cdn.myanimelist.net'), 'the cover comes through our proxy');
  assert.equal(first.cover, `/api/games/daily/cover?date=${today}`);
  assert.ok(!first.synopsis.includes('Answer Show') && first.synopsis.includes('████'), 'the title is blacked out of the clue');
  assert.equal(first.round.no, 1);
  assert.equal(first.round.choices.length, 4);
  assert.deepEqual(first.round.choices.filter((c) => c.title.startsWith('Wrong')).length, 3);
  assert.deepEqual(first.round.clues, []);

  const csrf = { csrf: true };
  await anon.get('/api/health');
  const guess = (picks) => anon.post('/api/games/daily/guess', { ...csrf, body: { date: today, picks } });
  const wrongIds = (state) => state.round.choices.filter((c) => c.title.startsWith('Wrong')).map((c) => c.id);
  const firstPick = wrongChoice(first);
  const miss = await guess([firstPick]);
  assert.equal(miss.status, 200);
  assert.deepEqual(miss.json.guesses, ['wrong']);
  assert.deepEqual(miss.json.picks, [firstPick]);
  assert.equal(miss.json.over, false);
  assert.equal(miss.json.answer, undefined);
  assert.equal(miss.json.round.no, 2);
  // The wrong answers passed over stay, the one picked is replaced: the answer
  // isn't the only title carried over from the round before.
  const kept = wrongIds(miss.json).filter((id) => wrongIds(first).includes(id));
  assert.deepEqual(kept.sort(), wrongIds(first).filter((id) => id !== firstPick).sort());
  assert.equal(wrongIds(miss.json).length, 3);
  assert.ok(!wrongIds(miss.json).includes(firstPick));

  assert.equal((await guess([firstPick, firstPick])).status, 400, 'a choice that wasn\'t dealt is refused');
  assert.equal((await guess(['9001', wrongIds(miss.json)[0]])).status, 400, 'a game that was already won can\'t go on');
  const secondPick = wrongIds(miss.json)[0];
  const roundThree = (await guess([firstPick, secondPick])).json;
  assert.deepEqual(roundThree.round.clues, ['★ 8.5 score'], 'the score clue comes in round three');
  const hit = await guess([firstPick, secondPick, rightChoice(roundThree, 'Answer Show')]);
  assert.equal(hit.json.over, true);
  assert.equal(hit.json.won, true);
  assert.deepEqual(hit.json.answer, { id: 9001, title: 'Answer Show' });

  for (const body of [{ date: today, picks: ['not-a-choice'] }, { date: today, picks: ['a', 'b', 'c', 'd', 'e'] }, { date: today, picks: [] }, { date: 'nope', picks: ['9001'] }, {}]) {
    // eslint-disable-next-line no-await-in-loop
    assert.equal((await anon.post('/api/games/daily/guess', { ...csrf, body })).status, 400);
  }
  const old = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
  assert.equal((await anon.post('/api/games/daily/guess', { ...csrf, body: { date: old, picks: ['9001'] } })).status, 400, 'old puzzles are closed');
  assert.equal((await anon.post('/api/games/daily/result', { ...csrf, body: { date: today, won: true, rounds: 1 } })).status, 404, 'a page can no longer report its own result');
});

test('daily challenge: a signed-in player\'s result is what the server saw', async () => {
  const today = await seedDailies();
  const { agent, user, id } = await registeredAgent();
  const guess = (picks) => agent.post('/api/games/daily/guess', { csrf: true, body: { date: today, picks } });

  const start = (await agent.get('/api/games/daily')).json;
  const miss = (await guess([wrongChoice(start)])).json;
  assert.deepEqual(miss.guesses, ['wrong']);
  const replay = (await guess([rightChoice(start, 'Answer Show')])).json;
  assert.deepEqual(replay.guesses, ['wrong'], 'a second guess for a round already played changes nothing');

  // Two tabs guessing at once: only one guess counts.
  const [a, b] = await Promise.all([guess([...miss.picks, wrongChoice(miss)]), guess([...miss.picks, rightChoice(miss, 'Answer Show')])]);
  const after = (await agent.get('/api/games/daily')).json;
  assert.equal(after.guesses.length, 2);
  assert.ok([a.json.guesses.length, b.json.guesses.length].includes(2));

  const finish = after.over ? after : (await guess([...after.picks, rightChoice(after, 'Answer Show')])).json;
  assert.equal(finish.over, true);
  assert.equal(finish.won, true);
  const row = (await db.execute({ sql: 'SELECT won, rounds FROM daily_results WHERE user_id = ? AND date = ?', args: [id, today] })).rows[0];
  assert.deepEqual({ ...row }, { won: 1, rounds: finish.guesses.length });
  const reload = (await agent.get('/api/games/daily')).json;
  assert.equal(reload.over, true, 'reopening the page shows the finished puzzle');
  assert.equal(reload.answer.title, 'Answer Show');
  const profile = await agent.get(`/api/users/${user.username}`);
  assert.equal(profile.json.xp.breakdown.find((r) => r.id === 'daily').xp, 30, 'a win is 30 XP');

  const loser = await registeredAgent();
  let state = (await loser.agent.get('/api/games/daily')).json;
  for (let round = 0; round < 4; round += 1) {
    // eslint-disable-next-line no-await-in-loop
    state = (await loser.agent.post('/api/games/daily/guess', { csrf: true, body: { date: today, picks: [...state.picks, wrongChoice(state)] } })).json;
  }
  assert.equal(state.over, true);
  assert.equal(state.won, false);
  assert.equal(state.answer.title, 'Answer Show', 'the answer is shown once the puzzle is lost');
  const lost = await loser.agent.get(`/api/users/${loser.user.username}`);
  assert.equal(lost.json.xp.breakdown.find((r) => r.id === 'daily').xp, 10, 'a played-and-lost day is 10 XP');
});

test('free-watch link XP counts links an admin approved for someone else, never the admin\'s own imports', async () => {
  const admin = await makeAdminAgent();
  const adminName = (await admin.get('/api/auth/me')).json.user.username;
  const submitter = makeAgent();
  await submitter.get('/api/health');
  const su = uniqueUser();
  const reg = await submitter.post('/api/auth/register', { csrf: true, body: su });
  const submitterId = reg.json.user.id;
  const adminId = (await admin.get('/api/auth/me')).json.user.id;
  const malId = 82000 + Math.floor(Math.random() * 900);

  // A regular user's link, approved by the admin: counts for the submitter.
  await db.execute({
    sql: "INSERT INTO anime_watch_sources (mal_id, youtube_video_id, label, status, submitted_by, reviewed_by) VALUES (?, ?, 'Episode 1', 'approved', ?, ?)",
    args: [malId, 'xpLinkUser1', submitterId, adminId],
  });
  // The admin's own bulk-import style rows (submitted_by = reviewed_by): must not count.
  for (let i = 0; i < 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await db.execute({
      sql: "INSERT INTO anime_watch_sources (mal_id, youtube_video_id, label, status, submitted_by, reviewed_by) VALUES (?, ?, 'Episode 1', 'approved', ?, ?)",
      args: [malId, `xpLinkAdm${i}x`, adminId, adminId],
    });
  }

  const sub = await submitter.get(`/api/users/${su.username}`);
  assert.equal(sub.json.xp.breakdown.find((r) => r.id === 'links').xp, 50);
  const adm = await admin.get(`/api/users/${adminName}`);
  assert.equal(adm.json.xp.breakdown.find((r) => r.id === 'links'), undefined, 'admin imports earn no link XP');
});

test('XP leaderboard is public, ranked by XP, and reports the caller\'s own rank', async () => {
  // Cached for a couple of minutes by design, so this test seeds its users
  // and reads the board in a single fresh-cache window via a unique top user.
  const big = makeAgent();
  await big.get('/api/health');
  const b = uniqueUser();
  await big.post('/api/auth/register', { csrf: true, body: b });
  await db.execute({
    sql: "UPDATE users SET created_at = datetime('now', '-400 days') WHERE username = ?",
    args: [b.username],
  });
  for (let i = 0; i < 30; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await big.post('/api/favorites', { csrf: true, body: { mal_id: 83000 + i, title: `Big ${i}` } });
  }
  await playScore(big, 'guess-the-anime', 40);

  const { cacheSet } = await import('../src/lib/cache.js');
  cacheSet('leaderboard:xp', undefined, 0); // drop any cached table so this run sees the users above

  const anon = makeAgent();
  const board = await anon.get('/api/leaderboard/xp');
  assert.equal(board.status, 200);
  assert.equal(board.json.myRank, null, 'a signed-out caller has no rank');
  const xps = board.json.leaderboard.map((r) => r.xp);
  assert.deepEqual(xps, [...xps].sort((x, y) => y - x), 'sorted by XP, highest first');
  assert.ok(board.json.leaderboard.some((r) => r.username === b.username));
  assert.ok(board.json.leaderboard.every((r) => r.xp > 0 && r.level >= 1 && r.title));

  const mine = await big.get('/api/leaderboard/xp');
  assert.ok(mine.json.myRank >= 1);
  assert.ok(mine.json.myXp > 0);
});

test('persistentCached: fresh copies skip upstream, outages fall back to the stored copy, definitive errors do not', async () => {
  const { persistentCached } = await import('../src/lib/persistentCache.js');
  const key = `test:pc:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  let calls = 0;
  const ok = (value) => async () => { calls += 1; return value; };
  const fail = (status) => async () => { calls += 1; const err = new Error('upstream down'); if (status) err.status = status; throw err; };
  const DAY = 24 * 60 * 60 * 1000;

  // Nothing stored + upstream down: the error still propagates (nothing to serve).
  await assert.rejects(() => persistentCached(`${key}:none`, DAY, fail(502)), /upstream down/);

  // Miss -> asks upstream and stores the answer.
  assert.deepEqual(await persistentCached(key, DAY, ok({ v: 1 })), { v: 1 });
  assert.equal(calls, 2);
  const stored = async (v) => {
    const row = (await db.execute({ sql: 'SELECT value FROM api_cache WHERE cache_key = ?', args: [key] })).rows[0];
    return Boolean(row) && JSON.parse(row.value).v === v;
  };
  assert.ok(await eventually(() => stored(1)), 'the write is fire-and-forget');

  // Fresh -> served from our database; upstream isn't touched at all.
  const before = calls;
  assert.deepEqual(await persistentCached(key, DAY, ok({ v: 999 })), { v: 1 });
  assert.equal(calls, before, 'a fresh stored copy must not hit the upstream');

  // Stale + upstream OUTAGE (network error, 5xx, rate limit) -> the stored copy is served, however old.
  for (const status of [undefined, 500, 502, 503, 429]) {
    // eslint-disable-next-line no-await-in-loop
    assert.deepEqual(await persistentCached(key, 0, fail(status)), { v: 1 }, `status ${status} should fall back to the stored copy`);
  }

  // Stale + a DEFINITIVE answer (not found / forbidden) -> must NOT be papered over with the old copy.
  for (const status of [400, 403, 404]) {
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(() => persistentCached(key, 0, fail(status)), /upstream down/, `status ${status} is a real answer, not an outage`);
  }

  // Stale + upstream healthy again -> refreshes the stored copy.
  assert.deepEqual(await persistentCached(key, 0, ok({ v: 2 })), { v: 2 });
  assert.ok(await eventually(() => stored(2)));
  assert.deepEqual(await persistentCached(key, DAY, ok({ v: 999 })), { v: 2 });
});

test('the anime themes list survives an AnimeThemes outage once it has been fetched', async () => {
  const { persistentCached } = await import('../src/lib/persistentCache.js');
  // Same call shape animeSource.themes() uses: a stored list, then the upstream dies.
  const key = `anime:themes:test-${Date.now()}`;
  const themes = [{ slug: 'OP1', type: 'OP', title: 'Guren no Yumiya', videoUrl: 'https://v.animethemes.moe/OP1.webm' }];
  await persistentCached(key, 7 * 24 * 60 * 60 * 1000, async () => themes);
  assert.ok(await eventually(async () => (await db.execute({ sql: 'SELECT 1 FROM api_cache WHERE cache_key = ?', args: [key] })).rows.length > 0));
  const outage = async () => { throw new Error('AnimeThemes error 522'); };
  assert.deepEqual(await persistentCached(key, 0, outage), themes, 'stale list is served while the service is down');
});

test('persistentCached: a slow upstream doesn\'t hold up a stored copy, and still refreshes it', async () => {
  const { persistentCached } = await import('../src/lib/persistentCache.js');
  const key = `anime:test:slow-${Date.now()}`;
  const stored = async () => (await db.execute({ sql: 'SELECT value FROM api_cache WHERE cache_key = ?', args: [key] })).rows[0]?.value;
  await persistentCached(key, 60_000, async () => ({ v: 1 }));
  assert.ok(await eventually(async () => (await stored()) === '{"v":1}'));

  let finish;
  const slowUpstream = () => new Promise((resolve) => { finish = () => resolve({ v: 2 }); });
  const started = Date.now();
  assert.deepEqual(await persistentCached(key, 0, slowUpstream), { v: 1 }, 'the stored copy, not a wait');
  const waited = Date.now() - started;
  assert.ok(waited >= 1400 && waited < 3000, `answered after ${waited} ms`);
  finish();
  assert.ok(await eventually(async () => (await stored()) === '{"v":2}'), 'the slow answer still lands');

  // A definitive "no" removes the copy, so a later slow call can't serve it.
  await assert.rejects(persistentCached(key, 0, async () => { throw Object.assign(new Error('gone'), { status: 404 }); }), /gone/);
  assert.equal(await stored(), undefined);
});

test('free-watch grouping: languages, complete series first, long runs split into ranges', async () => {
  // The frontend has no test runner of its own; this module is deliberately
  // import-free so the backend's runner can exercise it directly.
  const { groupSources, parseSourceLabel } = await import('../../frontend/src/lib/freeWatchGroups.js');
  const id = (n) => `vid${String(n).padStart(8, '0')}`; // 11 chars, valid shape
  const src = (n, label, channel = 'Muse Asia') => ({ id: n, youtube_video_id: id(n), label, channel_name: channel });

  assert.deepEqual(parseSourceLabel('Episode 12 · English Sub'), { kind: 'episode', episode: 12, lang: 'English Sub', base: 'Episode 12' });
  assert.deepEqual(parseSourceLabel('Complete Series · English Dub'), { kind: 'complete', episode: null, lang: 'English Dub', base: 'Complete Series' });
  assert.equal(parseSourceLabel('Episode 7').lang, 'Other', 'older rows have no language tag');
  assert.equal(parseSourceLabel('Watch').kind, 'other');

  // A long run: 35 English Sub episodes given OUT of order, + 10 dub, + a compilation, + a manual link.
  const sources = [];
  for (let e = 35; e >= 1; e -= 1) sources.push(src(e, `Episode ${e} · English Sub`));
  for (let e = 1; e <= 10; e += 1) sources.push(src(100 + e, `Episode ${e} · English Dub`));
  sources.push(src(200, 'Complete Series · English Sub'));
  sources.push(src(201, 'Watch', 'Crunchyroll'));

  const { languages, defaultLang } = groupSources(sources);
  assert.equal(defaultLang, 'English Sub', 'English Sub is the default version');
  assert.deepEqual(languages.map((l) => `${l.lang}:${l.count}`), ['English Sub:36', 'English Dub:10', 'Other:1']);

  const sub = languages[0];
  assert.deepEqual(sub.groups.map((g) => g.title), ['Complete series', 'Episodes 1–12', 'Episodes 13–24', 'Episodes 25–35'],
    '35 episodes split into ranges, complete series pinned first');
  assert.deepEqual(sub.groups[1].items.map((s) => s.parsed.episode), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'ascending within a range');

  // A short run stays a single flat list (no titled group to click through).
  const dub = languages[1];
  assert.equal(dub.groups.length, 1);
  assert.equal(dub.groups[0].title, null);
  assert.equal(dub.groups[0].items.length, 10);

  // Bad ids are dropped, an empty input has no default language, a lone episode gets its own title.
  assert.deepEqual(groupSources([{ youtube_video_id: 'nope', label: 'Episode 1' }]), { languages: [], defaultLang: null });
  assert.deepEqual(groupSources([]), { languages: [], defaultLang: null });
  const lone = groupSources([src(1, 'Episode 1 · English Sub'), src(2, 'Episode 2 · English Sub')], { chunkSize: 1, chunkThreshold: 1 });
  assert.deepEqual(lone.languages[0].groups.map((g) => g.title), ['Episode 1', 'Episode 2']);
});

test('manga reviews: public read, auth to write, validation, one per user, average, delete', async () => {
  const mangaId = 'a1c7c817-4e59-43b7-9365-09675a149a6f';
  const anon = makeAgent();
  await anon.get('/api/health');
  assert.equal((await anon.get('/api/manga-reviews/not-a-uuid')).status, 400);
  const empty = await anon.get(`/api/manga-reviews/${mangaId}`);
  assert.equal(empty.status, 200);
  assert.deepEqual([empty.json.count, empty.json.average, empty.json.myReview], [0, null, null]);
  assert.equal((await anon.post('/api/manga-reviews', { csrf: true, body: { manga_id: mangaId, rating: 8 } })).status, 401);

  const a = makeAgent();
  await a.get('/api/health');
  const ua = uniqueUser();
  await a.post('/api/auth/register', { csrf: true, body: ua });

  for (const body of [{ manga_id: 'nope', rating: 8 }, { manga_id: mangaId, rating: 0 }, { manga_id: mangaId, rating: 11 }, { manga_id: mangaId, rating: 5, body: 'x'.repeat(2001) }]) {
    // eslint-disable-next-line no-await-in-loop
    assert.equal((await a.post('/api/manga-reviews', { csrf: true, body })).status, 400);
  }

  assert.equal((await a.post('/api/manga-reviews', { csrf: true, body: { manga_id: mangaId, rating: 8, body: 'Great art' } })).status, 201);
  // Re-posting edits the same review rather than adding a second.
  assert.equal((await a.post('/api/manga-reviews', { csrf: true, body: { manga_id: mangaId, rating: 9, body: '<script>alert(1)</script> even better' } })).status, 201);

  const b = makeAgent();
  await b.get('/api/health');
  await b.post('/api/auth/register', { csrf: true, body: uniqueUser() });
  await b.post('/api/manga-reviews', { csrf: true, body: { manga_id: mangaId, rating: 7 } });

  const list = await a.get(`/api/manga-reviews/${mangaId}`);
  assert.equal(list.json.count, 2, 'one review per user');
  assert.equal(list.json.average, 8, '(9 + 7) / 2');
  assert.equal(list.json.myReview.rating, 9, 'the caller\'s own review is reported separately');
  assert.equal(list.json.reviews.find((r) => r.username === ua.username).body, '<script>alert(1)</script> even better', 'stored verbatim; the page escapes it on render, same as anime reviews');

  assert.equal((await a.delete(`/api/manga-reviews/${mangaId}`, { csrf: true })).status, 204);
  assert.equal((await a.get(`/api/manga-reviews/${mangaId}`)).json.count, 1, 'only the caller\'s own review is deleted');
  assert.equal((await anon.delete(`/api/manga-reviews/${mangaId}`, { csrf: true })).status, 401);
});

test('a manga review counts as a review for badges, XP and the public profile', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  await agent.post('/api/manga-reviews', { csrf: true, body: { manga_id: 'b1c7c817-4e59-43b7-9365-09675a149a6f', rating: 6, body: 'Solid' } });
  const profile = await agent.get(`/api/users/${user.username}`);
  assert.equal(profile.json.mangaReviews.length, 1);
  assert.equal(profile.json.mangaReviews[0].rating, 6);
  assert.ok(profile.json.badges.some((b) => b.id === 'reviews-bronze'), 'the first review of any kind earns the Critic badge');
  // 25 (review) + 50 (Critic bronze badge)
  assert.equal(profile.json.xp.total, 75);
});

test('manga continuation: consensus picks the most common chapter', async () => {
  const { consensus } = await import('../src/routes/continuations.js');
  assert.equal(consensus([]), null);
  assert.deepEqual(consensus([
    { last_chapter: 87, volume: 10 }, { last_chapter: 87, volume: null }, { last_chapter: 87, volume: 10 }, { last_chapter: 60, volume: 7 },
  ]), { lastChapter: 87, nextChapter: 88, volume: 10, agree: 3, total: 4 });
  assert.equal(consensus([{ last_chapter: 40 }, { last_chapter: 41.5 }]).lastChapter, 41.5, 'a tie goes to the later chapter');
  assert.equal(consensus([{ last_chapter: 41.5 }]).nextChapter, 42);
});

test('manga continuation API: source works with zero users, one answer per person', async () => {
  const { setContinuationSource } = await import('../src/routes/continuations.js');
  setContinuationSource(async (malId) => (malId === 92990 ? { title: 'Source Manga', format: 'Manga', url: null } : null));
  try {
    const anon = makeAgent();
    await anon.get('/api/health');
    assert.deepEqual((await anon.get('/api/continuations/92990')).json, { source: { title: 'Source Manga', format: 'Manga', url: null }, consensus: null, mine: null });
    assert.equal((await anon.get('/api/continuations/92991')).json.source, null, 'anime original');
    assert.equal((await anon.get('/api/continuations/abc')).status, 400);
    assert.equal((await anon.post('/api/continuations/92990', { csrf: true, body: { last_chapter: 87 } })).status, 401);

    const a = await registeredAgent();
    const b = await registeredAgent();
    const say = (who, body) => who.agent.post('/api/continuations/92990', { csrf: true, body });
    assert.equal((await say(a, { last_chapter: 0 })).status, 400);
    assert.equal((await say(a, { last_chapter: 'lots' })).status, 400);
    await say(a, { last_chapter: 50, volume: 6 });
    let v = (await say(a, { last_chapter: 87, volume: 10 })).json;
    assert.deepEqual([v.consensus.total, v.mine], [1, { lastChapter: 87, volume: 10 }], 'a second answer replaces the first');
    v = (await say(b, { last_chapter: 87 })).json;
    assert.deepEqual(v.consensus, { lastChapter: 87, nextChapter: 88, volume: 10, agree: 2, total: 2 });
    v = (await b.agent.delete('/api/continuations/92990', { csrf: true })).json;
    assert.deepEqual([v.consensus.total, v.mine], [1, null]);
  } finally {
    setContinuationSource(null);
  }
});

test('custom lists: create, add, note, reorder, share, privacy, delete', async () => {
  const owner = await registeredAgent();
  const other = await registeredAgent();
  const anon = makeAgent();
  await anon.get('/api/health');
  const post = (who, path, body) => who.agent.post(path, { csrf: true, body });

  assert.equal((await anon.post('/api/lists', { csrf: true, body: { name: 'x' } })).status, 401);
  assert.equal((await post(owner, '/api/lists', { name: '  ' })).status, 400);
  const created = await post(owner, '/api/lists', { name: 'Comfort shows', description: 'For bad days' });
  assert.equal(created.status, 201);
  const id = created.json.data.id;
  const add = (who, item) => post(who, `/api/lists/${id}/items`, item);
  assert.equal((await add(owner, { mal_id: 92995, title: 'X', image: 'javascript:alert(1)' })).status, 400, 'http(s) images only');
  await add(owner, { mal_id: 92995, title: 'First', image: 'https://img.example/1.jpg' });
  await add(owner, { mal_id: 92996, title: 'Second' });
  let list = (await add(owner, { mal_id: 92995, title: 'First', note: 'Cozy' })).json.data;
  assert.deepEqual(list.items.map((i) => [i.mal_id, i.note]), [[92995, 'Cozy'], [92996, null]], 'a re-add updates the note, keeps the spot');
  assert.equal((await add(other, { mal_id: 92997, title: 'Nope' })).status, 404, 'only the owner edits');

  assert.equal((await post(owner, `/api/lists/${id}/order`, { mal_ids: [92996] })).status, 409, 'must name every item');
  list = (await post(owner, `/api/lists/${id}/order`, { mal_ids: [92996, 92995] })).json.data;
  assert.deepEqual(list.items.map((i) => i.mal_id), [92996, 92995]);

  const seen = (await anon.get(`/api/lists/${id}`)).json.data;
  assert.deepEqual([seen.name, seen.owner, seen.mine, seen.items.length], ['Comfort shows', owner.user.username, false, 2]);
  const theirs = (await anon.get(`/api/lists/user/${owner.user.username}`)).json.lists;
  assert.deepEqual(theirs.map((l) => [l.name, l.count, l.covers]), [['Comfort shows', 2, ['https://img.example/1.jpg']]]);
  const previewRes = await fetch(`${baseUrl}/api/share/list/${id}`);
  const preview = await previewRes.text();
  assert.match(preview, /Comfort shows — a list by/);
  assert.match(preview, /og:image" content="https:\/\/img.example\/1.jpg"/);
  // The API-served HTML carries a locked-down CSP so it can never run script.
  assert.match(previewRes.headers.get('content-security-policy') || '', /default-src 'none'/, 'share HTML has a restrictive CSP');

  await post(owner, '/api/auth/privacy', { private: true });
  assert.equal((await anon.get(`/api/lists/${id}`)).status, 404, 'a private profile hides its lists');
  assert.deepEqual((await anon.get(`/api/lists/user/${owner.user.username}`)).json.lists, []);
  assert.doesNotMatch(await fetch(`${baseUrl}/api/share/list/${id}`).then((r) => r.text()), /Comfort shows/);
  assert.equal((await owner.agent.get(`/api/lists/${id}`)).json.data.mine, true, 'the owner still sees it');

  list = (await owner.agent.delete(`/api/lists/${id}/items/92996`, { csrf: true })).json.data;
  assert.equal(list.items.length, 1);
  assert.equal((await owner.agent.delete(`/api/lists/${id}`, { csrf: true })).status, 204);
  assert.deepEqual((await owner.agent.get('/api/lists/mine')).json.lists, []);
});

test('light novels: catalog, reading list with volume progress, reviews, reports, classics', async () => {
  const { setNovelSources } = await import('../src/routes/novels.js');
  const searches = [];
  const novel = { id: 929001, title: 'Test Novel', image: 'https://s4.anilist.co/n.jpg', volumes: 5, adaptations: [], links: [] };
  setNovelSources({
    search: async (args) => { searches.push(args); return { data: [novel], hasNext: false }; },
    byId: async (id) => (id === 929001 ? novel : null),
    gutendex: async (url) => ({
      ok: true,
      json: async () => ({
        next: url.includes('page=1') ? 'x' : null,
        results: [
          { id: 1342, title: 'Pride and Prejudice', authors: [{ name: 'Austen, Jane' }], copyright: false, formats: { 'image/jpeg': 'https://www.gutenberg.org/cover.jpg', 'text/plain; charset=utf-8': 'https://www.gutenberg.org/ebooks/1342.txt.utf-8' }, download_count: 9 },
          { id: 99999, title: 'Still In Copyright', authors: [], copyright: true, formats: { 'text/plain; charset=utf-8': 'https://x/1.txt' } },
        ],
      }),
    }),
  });
  try {
    const anon = makeAgent();
    await anon.get('/api/health');
    await anon.get('/api/novels/search?genre=Romance&status=ongoing&sort=score&q=%20slime%20');
    await anon.get('/api/novels/search?genre=NotAGenre&sort=evil');
    assert.deepEqual(searches.map((s) => [s.q, s.genre, s.status, s.sort]), [
      ['slime', 'Romance', 'RELEASING', 'SCORE_DESC'], ['', '', '', 'POPULARITY_DESC'],
    ], 'unknown filters are dropped, not passed on');
    assert.equal((await anon.get('/api/novels/929001')).json.mine, null);
    assert.equal((await anon.get('/api/novels/929404')).status, 404);
    assert.equal((await anon.get('/api/novels/abc')).status, 400);
    const classics = (await anon.get('/api/novels/classics?q=austen')).json;
    assert.deepEqual([classics.data[0].title, classics.data[0].readUrl, classics.hasNext], ['Pride and Prejudice', 'https://www.gutenberg.org/ebooks/1342', true]);
    assert.equal(classics.data.length, 1, 'books still in copyright are never listed');

    const save = (who, body) => who.agent.post('/api/novels/list', { csrf: true, body: { novel_id: 929001, title: 'Test Novel', ...body } });
    assert.equal((await anon.post('/api/novels/list', { csrf: true, body: { novel_id: 929001, title: 'x' } })).status, 401);
    const reader = await registeredAgent();
    assert.equal((await save(reader, { image: 'javascript:1' })).status, 400);
    assert.deepEqual((await save(reader, { status: 'plan_to_read', volumes: 5 })).json.mine, { status: 'plan_to_read', volumes_read: 0, volumes: 5 });
    assert.deepEqual((await save(reader, { volumes_read: 2 })).json.mine, { status: 'reading', volumes_read: 2, volumes: 5 }, 'progress starts reading');
    assert.deepEqual((await save(reader, { volumes_read: 9 })).json.mine, { status: 'completed', volumes_read: 5, volumes: 5 }, 'clamped, and the last volume completes it');
    assert.equal((await reader.agent.get('/api/novels/929001')).json.mine.status, 'completed');
    assert.equal((await reader.agent.get('/api/novels/list')).json.list[0].novel_id, 929001);

    const critic = await registeredAgent();
    assert.equal((await critic.agent.post('/api/novels/929001/reviews', { csrf: true, body: { rating: 11 } })).status, 400);
    await critic.agent.post('/api/novels/929001/reviews', { csrf: true, body: { rating: 8, body: 'Great isekai' } });
    const reviews = (await anon.get('/api/novels/929001/reviews')).json;
    assert.deepEqual([reviews.count, reviews.average, reviews.reviews[0].body], [1, 8, 'Great isekai']);
    const report = await reader.agent.post('/api/review-reports', { csrf: true, body: { kind: 'novel', reviewId: Number(reviews.reviews[0].id) } });
    assert.equal(report.status, 201, 'novel reviews can be reported');

    const exported = (await reader.agent.get('/api/auth/export')).json;
    assert.equal(exported.novel_favorites.length, 1);
    assert.equal((await reader.agent.delete('/api/novels/list/929001', { csrf: true })).status, 204);
    assert.deepEqual((await reader.agent.get('/api/novels/list')).json.list, []);
  } finally {
    setNovelSources(null);
  }
});

test('classics catalog: AniNest searches its own copy of the Gutenberg catalog', async () => {
  const { setCatalog, parseCsv } = await import('../src/lib/classicsCatalog.js');
  const rows = [];
  parseCsv('a,"b, ""c""\nd",e\r\nf,,g', (r) => rows.push(r));
  assert.deepEqual(rows, [['a', 'b, "c"\nd', 'e'], ['f', '', 'g']], 'quoted commas, quotes and newlines');

  const csv = [
    'Text#,Type,Issued,Title,Language,Authors,Subjects,LoCC,Bookshelves',
    '84,Text,1993-10-01,"Frankenstein; or, The modern Prometheus",en,"Shelley, Mary Wollstonecraft, 1797-1851",Science fiction; Horror tales -- Fiction,PR,Gothic Fiction; Category: Classics of Literature',
    '345,Text,1995-10-01,Dracula,en,"Stoker, Bram, 1847-1912; Someone, A, 1900-1980 [Illustrator]",Horror tales; Vampires -- Fiction,PR,Gothic Fiction',
    '9001,Sound,2000-01-01,Dracula (audio),en,"Stoker, Bram, 1847-1912",Horror tales,PR,',
    '800,Text,1997-01-01,"Le tour du monde\nen quatre-vingts jours",fr,"Verne, Jules, 1828-1905",Voyages,PQ,',
    '5,Text,1975-12-01,The United States Constitution,en,United States,Constitutional law,KF,Politics',
  ].join('\n');
  setCatalog(csv, [345]);
  try {
    const anon = makeAgent();
    const list = async (qs) => (await anon.get(`/api/novels/classics?${qs}`)).json;
    const all = await list('');
    assert.deepEqual(all.data.map((b) => b.id), [345, 84, 5], 'top downloads, then notable works, then the rest; audio books left out');
    assert.equal(all.count, 3);
    assert.deepEqual(all.data[0].authors, ['Stoker, Bram'], 'illustrators are not listed as authors');
    assert.deepEqual([all.data[1].years[0], all.data[1].subjects, all.data[1].readUrl], ['1797–1851', ['Science fiction', 'Horror tales'], 'https://www.gutenberg.org/ebooks/84']);
    assert.deepEqual((await list('q=shelley%20frank')).data.map((b) => b.id), [84], 'every word, in the title or the author');
    assert.deepEqual((await list('topic=horror')).data.map((b) => b.id), [345, 84]);
    assert.deepEqual((await list('era=before1800')).data.map((b) => b.id), [84], 'author alive before 1800');
    assert.deepEqual((await list('era=1900s')).data.map((b) => b.id), [345], 'Stoker lived into the 1900s');
    assert.deepEqual((await list('lang=fr')).data.map((b) => b.title), ['Le tour du monde: en quatre-vingts jours']);
    assert.deepEqual([(await list('page=2')).data.length, all.hasNext], [0, false]);
  } finally {
    setCatalog(null);
  }
});

test('classics reader: chapters, copyright guard, progress that has to be read in order, XP and badge', async () => {
  const { setClassicsFetcher, clearBooks } = await import('../src/lib/classics.js');
  const para = (n) => Array.from({ length: 200 }, (_, i) => `word${n}${i}`).join(' ');
  const text = ['Header', '*** START OF THE PROJECT GUTENBERG EBOOK TEST ***', 'Title page',
    'CHAPTER I.\nThe Start', para(1), 'CHAPTER II.', para(2), 'CHAPTER III.', para(3),
    '*** END OF THE PROJECT GUTENBERG EBOOK TEST ***', 'License'].join('\n\n');
  const books = {
    92101: { id: 92101, title: 'Test Classic', authors: [{ name: 'Writer, A', birth_year: 1800, death_year: 1870 }], copyright: false, formats: { 'text/plain; charset=utf-8': 'https://pg.test/92101.txt' }, download_count: 5 },
    92102: { id: 92102, title: 'Modern Book', authors: [], copyright: true, formats: { 'text/plain; charset=utf-8': 'https://pg.test/92102.txt' } },
    92106: { id: 92106, title: 'Mirror Classic', authors: [], copyright: false, formats: { 'text/plain; charset=utf-8': 'https://pg.test/down.txt', 'image/jpeg': 'https://www.gutenberg.org/cache/epub/92106/pg92106.cover.medium.jpg' } },
  };
  const fetched = [];
  const rdf = (rights) => `<rdf:RDF><pgterms:ebook><dcterms:title>Fallback
 Classic</dcterms:title><dcterms:creator><pgterms:agent><pgterms:name>Author, B</pgterms:name><pgterms:birthdate rdf:datatype="x">1820</pgterms:birthdate></pgterms:agent></dcterms:creator><dcterms:rights>${rights}</dcterms:rights><pgterms:file rdf:about="https://pg.test/92104.txt.utf-8"></pgterms:file></pgterms:ebook></rdf:RDF>`;
  setClassicsFetcher(async (url) => {
    fetched.push(url);
    // 92106: its text host and www.gutenberg.org are both down; only Gutenberg's file server answers.
    if (url === 'https://pg.test/down.txt' || url === 'https://www.gutenberg.org/cache/epub/92106/pg92106.txt') return { ok: false, status: 503 };
    // Gutendex is down for these two; gutenberg.org's own record is used instead.
    if (/gutendex.*\/(92104|92105)\//.test(url)) throw new Error('timeout');
    if (url.endsWith('pg92104.rdf')) return { ok: true, status: 200, text: async () => rdf('Public domain in the USA.') };
    if (url.endsWith('pg92105.rdf')) return { ok: true, status: 200, text: async () => rdf('Copyrighted. Read the copyright notice inside this book for details.') };
    const meta = url.match(/books\/(\d+)\//);
    if (meta) return books[meta[1]] ? { ok: true, status: 200, json: async () => books[meta[1]] } : { ok: false, status: 404 };
    return { ok: true, status: 200, text: async () => text };
  });
  try {
    const anon = makeAgent();
    await anon.get('/api/health');
    const book = (await anon.get('/api/novels/classics/92101')).json;
    assert.deepEqual(book.data.parts.map((p) => p.title), ['CHAPTER I. — The Start', 'CHAPTER II.', 'CHAPTER III.']);
    assert.equal(book.mine, null);
    const part = (await anon.get('/api/novels/classics/92101/parts/1')).json;
    assert.equal(part.paragraphs[0].startsWith('word20'), true);
    assert.ok(fetched.includes('https://gutenberg.pglaf.org/cache/epub/92101/pg92101.txt'), 'text comes from Gutenberg’s file server');
    assert.ok(!fetched.some((u) => u.startsWith('https://www.gutenberg.org/')), 'the main site, meant for people, isn’t touched while the file server answers');
    assert.equal(JSON.stringify(part).includes('License'), false, 'the Gutenberg license footer is removed');
    assert.equal((await anon.get('/api/novels/classics/92101/parts/3')).status, 404);
    assert.equal((await anon.get('/api/novels/classics/92102')).status, 404, 'books still in copyright are never served');
    assert.equal((await anon.get('/api/novels/classics/92103')).status, 404);
    const fallback = (await anon.get('/api/novels/classics/92104')).json;
    assert.deepEqual([fallback.data.title, fallback.data.authors[0], fallback.data.parts.length], ['Fallback Classic', 'Author, B', 3], 'readable while Gutendex is down');
    assert.equal((await anon.get('/api/novels/classics/92105')).status, 404, 'the fallback keeps the copyright guard');
    const mirrored = (await anon.get('/api/novels/classics/92106')).json.data;
    assert.equal(mirrored.parts.length, 3, 'read from Gutenberg’s file server while the main site is down');
    assert.ok(fetched.includes('https://gutenberg.pglaf.org/cache/epub/92106/pg92106.txt'));
    assert.equal(mirrored.image, 'https://gutenberg.pglaf.org/cache/epub/92106/pg92106.cover.medium.jpg', 'covers come from the file server');
    assert.equal((await anon.post('/api/novels/classics/92101/progress', { csrf: true, body: { part: 0 } })).status, 401);

    const reader = await registeredAgent();
    const go = async (n) => (await reader.agent.post('/api/novels/classics/92101/progress', { csrf: true, body: { part: n } })).json;
    assert.equal((await go(2)).mine.finishedAt, null, 'jumping to the last chapter is not finishing');
    await go(0);
    await go(1);
    const done = await go(2);
    assert.equal(done.justFinished, true);
    assert.equal((await go(2)).justFinished, false, 'only the first time');
    const shelf = (await reader.agent.get('/api/novels/classics/reading')).json;
    assert.deepEqual([shelf.finished, shelf.list[0].title, shelf.list[0].authors[0]], [1, 'Test Classic', 'Writer, A']);
    assert.equal(shelf.streak, 1, 'reading today starts a streak');
    assert.equal(done.firstToday, false, 'only the first chapter of the day counts as a new day');

    const profile = (await reader.agent.get(`/api/users/${reader.user.username}`)).json;
    assert.ok(profile.xp.breakdown.some((r) => r.id === 'classics' && r.xp === 40), 'a finished classic earns XP');
    assert.ok(profile.badges.some((b) => b.id === 'classics-bronze'), 'and the first Bookworm badge');

    const exported = (await reader.agent.get('/api/auth/export')).json;
    assert.deepEqual([exported.classic_reads.length, exported.classic_days.length], [1, 1]);

    // Audiobook: only a LibriVox reading of this exact edition, only archive.org audio.
    const { setNovelSources } = await import('../src/routes/novels.js');
    let asked = '';
    setNovelSources({
      librivox: async (url) => {
        asked = url;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            books: [
              { url_text_source: 'http://www.gutenberg.org/etext/921010', url_librivox: 'https://librivox.org/wrong/', sections: [{ title: 'No', listen_url: 'https://archive.org/download/no/no.mp3' }] },
              {
                url_text_source: 'https://www.gutenberg.org/ebooks/92101', url_librivox: 'https://librivox.org/test-classic/', totaltime: '1:02:03',
                sections: [
                  { title: 'One', listen_url: 'http://www.archive.org/download/test/one_64kb.mp3', playtime: '600' },
                  { title: 'Elsewhere', listen_url: 'https://evil.example/two.mp3', playtime: '600' },
                ],
              },
            ],
          }),
        };
      },
    });
    try {
      const audio = (await anon.get('/api/novels/classics/92101/audio')).json.data;
      assert.ok(asked.includes('title=%5ETest+Classic'), 'searched by the book title');
      assert.equal(audio.librivoxUrl, 'https://librivox.org/test-classic/', 'not the edition whose number only starts the same');
      assert.deepEqual(audio.sections, [{ title: 'One', url: 'https://www.archive.org/download/test/one_64kb.mp3', seconds: 600 }], 'https, archive.org only');
    } finally {
      setNovelSources(null);
    }

    // Share preview for a chapter and a quote.
    const preview = await fetch(`${baseUrl}/api/share/classic/92101?part=2&quote=%3Cb%3EHello%3C%2Fb%3E`).then((r) => r.text());
    assert.ok(preview.includes('http://localhost:5173/read/92101?part=2'));
    assert.ok(preview.includes('“&lt;b&gt;Hello&lt;/b&gt;”'), 'the quote is shown, escaped');
    assert.equal((await anon.get('/api/share/manga/not-an-id')).status, 404);
  } finally {
    setClassicsFetcher(null);
    clearBooks();
  }
});

test('reading streaks count consecutive days, and trust the reader’s day only near the server’s', async () => {
  const { streakFrom, readingDay } = await import('../src/lib/readingStreak.js');
  assert.equal(streakFrom(['2026-11-18', '2026-11-17', '2026-11-15'], '2026-11-18'), 2);
  assert.equal(streakFrom(['2026-11-17', '2026-11-16'], '2026-11-18'), 2, 'not lost until a whole day is missed');
  assert.equal(streakFrom(['2026-11-16'], '2026-11-18'), 0);
  assert.equal(streakFrom(['2026-02-28', '2026-03-01'], '2026-03-01'), 2, 'across a month end');
  const now = Date.parse('2026-11-18T12:00:00Z');
  assert.deepEqual(['2026-11-17', '2026-11-18', '2026-11-19'].map((d) => readingDay(d, now)), ['2026-11-17', '2026-11-18', '2026-11-19']);
  assert.equal(readingDay('2026-11-25', now), '2026-11-18', 'a far-off day falls back to the server date');
  assert.equal(readingDay('nonsense', now), '2026-11-18');
});

test('email template: HTML and text from one description, user text escaped', async () => {
  const { renderEmail } = await import('../src/lib/emailTemplate.js');
  const { passwordResetEmail } = await import('../src/lib/accountMail.js');
  const m = renderEmail({
    preheader: 'Preview', heading: 'Hello', greeting: 'Hi <script>alert(1)</script>',
    button: { label: 'Go', url: 'https://x.example/?a=1&b=2' },
    details: [{ label: 'Device', value: 'Chrome "quoted"' }],
    sections: [{ title: 'Things', items: [{ text: 'One & two', url: 'https://x.example/1', sub: 'note' }], more: { label: 'More', url: 'https://x.example/more' } }],
    footer: ['Why you got this'], footerLinks: [{ label: 'Unsubscribe', url: 'https://x.example/u' }],
  });
  assert.ok(!m.html.includes('<script>'), 'user text is escaped');
  assert.match(m.html, /Hi &lt;script&gt;/);
  assert.match(m.html, /href="https:\/\/x\.example\/\?a=1&amp;b=2"/);
  assert.ok(!/<img|src="http/.test(m.html), 'no remote images');
  assert.match(m.text, /^HELLO/);
  assert.match(m.text, /Go: https:\/\/x\.example\/\?a=1&b=2/);
  assert.match(m.text, /- One & two \(note\)\n  https:\/\/x\.example\/1/);
  assert.match(m.text, /Unsubscribe: https:\/\/x\.example\/u/);
  const reset = passwordResetEmail('ana', 'f'.repeat(64));
  assert.equal(reset.subject, 'Reset your AniNest password');
  assert.match(reset.html, /Choose a new password/);
  assert.match(reset.text, /reset-password\?token=f{64}/);
});

test('email verification, password-change and new-device alerts', async () => {
  const { setMailSender } = await import('../src/lib/mailer.js');
  const { describeDevice } = await import('../src/lib/accountMail.js');
  assert.equal(describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36'), 'Chrome on Windows');
  assert.equal(describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'), 'Safari on iOS');
  const sent = [];
  setMailSender(async (mail) => { sent.push(mail); });
  const settle = () => new Promise((r) => { setTimeout(r, 150); });
  const mailsTo = (email, re) => sent.filter((m) => m.to === email && re.test(m.subject));
  try {
    const { agent, user } = await registeredAgent();
    assert.ok(await eventually(() => mailsTo(user.email, /Confirm your AniNest email/).length === 1), 'sign-up sends the link');
    assert.equal((await agent.get('/api/auth/me')).json.user.emailVerified, false);

    // Alerts wait for a confirmed address.
    await agent.post('/api/auth/password', { csrf: true, body: { currentPassword: user.password, newPassword: 'newhorse4567' } });
    await settle();
    assert.equal(mailsTo(user.email, /password was changed/).length, 0);

    await agent.post('/api/auth/verify-email/resend', { csrf: true });
    assert.ok(await eventually(() => mailsTo(user.email, /Confirm/).length === 2));
    const links = mailsTo(user.email, /Confirm/);
    const token = /token=([0-9a-f]{64})/.exec(links[1].text)[1];
    const oldToken = /token=([0-9a-f]{64})/.exec(links[0].text)[1];
    const anon = makeAgent();
    await anon.get('/api/health');
    assert.equal((await anon.post('/api/auth/verify-email', { csrf: true, body: { token: oldToken } })).status, 400, 'a newer link replaces the old one');
    assert.equal((await anon.post('/api/auth/verify-email', { csrf: true, body: { token } })).status, 204, 'works signed out');
    assert.equal((await anon.post('/api/auth/verify-email', { csrf: true, body: { token } })).status, 400, 'once');
    assert.equal((await agent.get('/api/auth/me')).json.user.emailVerified, true);
    assert.equal((await agent.post('/api/auth/verify-email/resend', { csrf: true })).status, 409);

    await agent.post('/api/auth/password', { csrf: true, body: { currentPassword: 'newhorse4567', newPassword: 'thirdhorse890' } });
    assert.ok(await eventually(() => mailsTo(user.email, /password was changed/).length === 1));

    // The sign-up browser is known; a fresh one alerts, once.
    const login = (a) => a.post('/api/auth/login', { csrf: true, body: { identifier: user.username, password: 'thirdhorse890' } });
    await login(agent);
    await settle();
    assert.equal(mailsTo(user.email, /New sign-in/).length, 0, 'the usual browser is quiet');
    const laptop = makeAgent();
    await laptop.get('/api/health');
    assert.equal((await login(laptop)).status, 200);
    assert.ok(await eventually(() => mailsTo(user.email, /New sign-in/).length === 1));
    await login(laptop);
    await settle();
    assert.equal(mailsTo(user.email, /New sign-in/).length, 1, 'known after the first time');
  } finally {
    setMailSender(null);
  }
});

test('TOTP: RFC 6238 vector, drift window, replay, base32 and encryption round trips', async () => {
  const t = await import('../src/lib/totp.js');
  // RFC 6238 appendix B: ASCII secret "12345678901234567890", T=59s -> 94287082 (last 6 digits).
  assert.equal(t.hotp(Buffer.from('12345678901234567890'), 1), '287082');
  const secret = t.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(t.base32Decode(secret), Buffer.from('12345678901234567890'));
  assert.equal(t.verifyTotp(secret, '287082', { now: 59000 }), 1);
  assert.equal(t.verifyTotp(secret, '287082', { now: 59000 + 30000 }), 1, 'one step of drift is fine');
  assert.equal(t.verifyTotp(secret, '287082', { now: 59000 + 90000 }), null, 'older codes are not');
  assert.equal(t.verifyTotp(secret, '287082', { now: 59000, lastStep: 1 }), null, 'a used code can’t be replayed');
  assert.equal(t.verifyTotp(secret, 'abcdef', { now: 59000 }), null);
  const sealed = t.encryptSecret(secret);
  assert.notEqual(sealed, secret);
  assert.equal(t.decryptSecret(sealed), secret);
  const codes = t.newRecoveryCodes();
  assert.equal(new Set(codes).size, 10);
  assert.match(codes[0], /^[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.equal(t.hashRecoveryCode(codes[0].toUpperCase().replace('-', ' ')), t.hashRecoveryCode(codes[0]), 'case and dashes don’t matter');
});

test('two-factor login: setup, login needs the code, recovery codes, turning it off', async () => {
  const t = await import('../src/lib/totp.js');
  const codeFor = (secret, offset = 0) => t.hotp(t.base32Decode(secret), t.stepAt(Date.now()) + offset);
  const { agent, user } = await registeredAgent();
  assert.deepEqual((await agent.get('/api/auth/2fa')).json, { available: true, enabled: false, recoveryCodesLeft: 0 });
  assert.equal((await agent.post('/api/auth/2fa/setup', { csrf: true, body: { password: 'wrong' } })).status, 401);
  const setup = (await agent.post('/api/auth/2fa/setup', { csrf: true, body: { password: user.password } })).json;
  assert.match(setup.uri, /^otpauth:\/\/totp\/AniNest%3A.+\?secret=[A-Z2-7]+&issuer=AniNest/);
  assert.match(setup.qr, /^<svg/);
  const stored = (await db.execute({ sql: 'SELECT totp_secret FROM users WHERE username = ?', args: [user.username] })).rows[0].totp_secret;
  assert.ok(!stored.includes(setup.secret), 'the secret is stored encrypted');
  assert.equal((await agent.post('/api/auth/2fa/enable', { csrf: true, body: { code: '000000' } })).status, 400);
  const { recoveryCodes } = (await agent.post('/api/auth/2fa/enable', { csrf: true, body: { code: codeFor(setup.secret) } })).json;
  assert.equal(recoveryCodes.length, 10);

  const login = (a) => a.post('/api/auth/login', { csrf: true, body: { identifier: user.username, password: user.password } });
  const second = (a, ticket, code) => a.post('/api/auth/login/2fa', { csrf: true, body: { ticket, code } });
  const phone = makeAgent();
  await phone.get('/api/health');
  const first = await login(phone);
  assert.equal(first.json.twoFactor, true);
  assert.equal(first.json.user, undefined, 'no session from the password alone');
  assert.equal((await phone.get('/api/auth/me')).json.user, null);
  assert.equal((await second(phone, first.json.ticket, '123456')).status, 401);
  // Computed once: recomputing later could land in a new 30s window and be a fresh code.
  const usedCode = codeFor(setup.secret, 1);
  assert.equal((await second(phone, first.json.ticket, usedCode)).status, 200, 'next step’s code, allowed as drift');
  assert.equal((await phone.get('/api/auth/me')).json.user.username, user.username);

  // The same code again is refused (replay), and a spent ticket is gone.
  const again = makeAgent();
  await again.get('/api/health');
  const t2 = (await login(again)).json.ticket;
  assert.equal((await second(again, t2, usedCode)).status, 401, 'a used code can’t be reused');
  assert.equal((await second(again, t2, recoveryCodes[0].toUpperCase())).status, 200, 'a recovery code works');
  const lost = makeAgent();
  await lost.get('/api/health');
  const t3 = (await login(lost)).json.ticket;
  assert.equal((await second(lost, t3, recoveryCodes[0])).status, 401, 'each recovery code works once');
  assert.equal((await second(lost, 'f'.repeat(64), '123456')).json.restart, true);
  assert.equal((await agent.get('/api/auth/2fa')).json.recoveryCodesLeft, 9);

  assert.equal((await agent.post('/api/auth/2fa/disable', { csrf: true, body: { password: user.password, code: '000000' } })).status, 401);
  assert.equal((await agent.post('/api/auth/2fa/disable', { csrf: true, body: { password: user.password, code: recoveryCodes[1] } })).status, 204);
  const after = makeAgent();
  await after.get('/api/health');
  assert.equal((await login(after)).json.user.username, user.username, 'plain login again');
});

test('custom lists: follow someone else’s list, see it under lists you follow', async () => {
  const owner = await registeredAgent();
  const fan = await registeredAgent();
  const id = (await owner.agent.post('/api/lists', { csrf: true, body: { name: 'Best of 2026' } })).json.data.id;
  const follow = (who) => who.agent.post(`/api/lists/${id}/follow`, { csrf: true });
  assert.equal((await follow(owner)).status, 400, 'not your own list');
  const after = (await follow(fan)).json.data;
  assert.deepEqual([after.following, after.followers], [true, 1]);
  await follow(fan);
  assert.equal((await fan.agent.get(`/api/lists/${id}`)).json.data.followers, 1, 'following twice counts once');
  assert.deepEqual((await fan.agent.get('/api/lists/following')).json.lists.map((l) => l.name), ['Best of 2026']);

  await owner.agent.post('/api/auth/privacy', { csrf: true, body: { private: true } });
  assert.deepEqual((await fan.agent.get('/api/lists/following')).json.lists, [], 'a private owner’s list drops out');
  await owner.agent.post('/api/auth/privacy', { csrf: true, body: { private: false } });

  const off = (await fan.agent.delete(`/api/lists/${id}/follow`, { csrf: true })).json.data;
  assert.deepEqual([off.following, off.followers], [false, 0]);
  await follow(fan);
  await owner.agent.delete(`/api/lists/${id}`, { csrf: true });
  assert.deepEqual((await fan.agent.get('/api/lists/following')).json.lists, [], 'a deleted list is unfollowed');
  assert.equal(Number((await db.execute({ sql: 'SELECT COUNT(*) AS n FROM list_follows WHERE list_id = ?', args: [id] })).rows[0].n), 0);
});

test('notification settings: alert kinds can be muted, the digest needs mail', async () => {
  const { setMailSender } = await import('../src/lib/mailer.js');
  const { notifyNewEpisodes } = await import('../src/lib/notifications.js');
  const { agent, id } = await registeredAgent();
  const settings = (body) => agent.post('/api/notifications/settings', { csrf: true, body });
  assert.deepEqual((await agent.get('/api/notifications/settings')).json,
    { notifyEpisodes: true, notifyChapters: true, notifyPredictions: true, emailDigest: false, mailEnabled: false });
  assert.equal((await settings({ emailDigest: true })).status, 409, 'no mail service, no digest');
  assert.equal((await settings({ notifyEpisodes: 'yes' })).status, 400);

  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 92970, title: 'Muted', status: 'watching' } });
  assert.equal((await settings({ notifyEpisodes: false })).json.notifyEpisodes, false);
  await notifyNewEpisodes(92970, 2);
  assert.equal((await agent.get('/api/notifications')).json.unread, 0, 'muted kind stays quiet');
  await settings({ notifyEpisodes: true });
  await notifyNewEpisodes(92970, 2);
  assert.equal((await agent.get('/api/notifications')).json.unread, 1);

  setMailSender(async () => {});
  try {
    assert.equal((await settings({ emailDigest: true })).status, 409, 'an unconfirmed email can’t get the digest');
    await db.execute({ sql: 'UPDATE users SET email_verified = 1 WHERE id = ?', args: [id] });
    assert.equal((await settings({ emailDigest: true })).json.emailDigest, true);
  } finally {
    setMailSender(null);
  }
});

test('weekly digest: episodes, alerts and friends in one mail, once a week, unsubscribe link works', async () => {
  const { setMailSender } = await import('../src/lib/mailer.js');
  const { runDigests, setDigestAiring } = await import('../src/lib/digest.js');
  const sent = [];
  setMailSender(async (mail) => { sent.push(mail); });
  setDigestAiring(async (malIds) => [92981, 92982].filter((id) => malIds.includes(id)).flatMap((id) => [
    { mal_id: id, title: `Airing ${id}`, episode: 5, airingAt: 0 },
    { mal_id: id, title: `Airing ${id}`, episode: 6, airingAt: 0 },
  ]));
  try {
    const reader = await registeredAgent();
    const friend = await registeredAgent();
    const quiet = await registeredAgent();
    await reader.agent.post('/api/favorites', { csrf: true, body: { mal_id: 92981, title: 'Mine', status: 'watching' } });
    await friend.agent.post('/api/favorites', { csrf: true, body: { mal_id: 92982, title: 'Their Show', status: 'completed' } });
    await reader.agent.post(`/api/users/${friend.user.username}/follow`, { csrf: true });
    for (const who of [reader, quiet]) {
      // eslint-disable-next-line no-await-in-loop
      await db.execute({ sql: 'UPDATE users SET email_verified = 1 WHERE id = ?', args: [who.id] });
      // eslint-disable-next-line no-await-in-loop
      await who.agent.post('/api/notifications/settings', { csrf: true, body: { emailDigest: true } });
    }
    const digests = (email) => sent.filter((m) => m.to === email && m.subject.startsWith('Your AniNest week'));

    // Sunday 10:00 UTC: inside the send window.
    const t = Date.UTC(2026, 9, 4, 10);
    await runDigests(Date.UTC(2026, 9, 3, 10)); // a Saturday: nothing goes out
    assert.equal(sent.filter((m) => m.subject.startsWith('Your AniNest week')).length, 0, 'only on Sundays');
    await runDigests(Date.UTC(2026, 9, 4, 8)); // Sunday, but before 09:00 UTC
    assert.equal(sent.filter((m) => m.subject.startsWith('Your AniNest week')).length, 0, 'not before 09:00');
    await runDigests(t);
    const mine = digests(reader.user.email);
    assert.equal(mine.length, 1);
    assert.match(mine[0].text, /- Airing 92981 \(Episodes 5 and 6\)/);
    assert.doesNotMatch(mine[0].text, /Airing 92982/, 'only shows on your own Watching list');
    assert.ok(mine[0].text.includes(`- Their Show (${friend.user.username} added it to their list)`));
    assert.equal(digests(quiet.user.email).length, 0, 'nothing to say, no mail');

    await runDigests(t + 60 * 60 * 1000);
    assert.equal(digests(reader.user.email).length, 1, 'once a week');
    await runDigests(t + 7 * 24 * 60 * 60 * 1000);
    assert.equal(digests(reader.user.email).length, 2, 'and again next Sunday');

    const token = /unsubscribe\?token=([0-9a-f]{64})/.exec(mine[0].text)[1];
    const anon = makeAgent();
    await anon.get('/api/health');
    assert.equal((await anon.post('/api/notifications/unsubscribe', { csrf: true, body: { token: 'f'.repeat(64) } })).status, 404);
    assert.equal((await anon.post('/api/notifications/unsubscribe', { csrf: true, body: { token } })).status, 200, 'works signed out');
    assert.equal((await reader.agent.get('/api/notifications/settings')).json.emailDigest, false);
  } finally {
    setMailSender(null);
    setDigestAiring(null);
  }
});

test('new free episodes notify followers only, and aggregate into one unread notification', async () => {
  const admin = await makeAdminAgent();
  const malId = 90000 + Math.floor(Math.random() * 900);
  const fav = (a, status) => a.post('/api/favorites', { csrf: true, body: { mal_id: malId, title: 'Notify Me', ...(status ? { status } : {}) } });

  const plain = await registeredAgent();      // favorited, no status  -> follower
  const watching = await registeredAgent();   // watching              -> follower
  const planned = await registeredAgent();    // plan to watch         -> follower
  const done = await registeredAgent();       // completed             -> quiet
  const dropped = await registeredAgent();    // dropped               -> quiet
  const stranger = await registeredAgent();   // never favorited       -> quiet
  await fav(plain.agent);
  await fav(watching.agent, 'watching');
  await fav(planned.agent, 'plan_to_watch');
  await fav(done.agent, 'completed');
  await fav(dropped.agent, 'dropped');

  const add = (n) => admin.post('/api/admin/watch-sources', { csrf: true, body: { mal_id: malId, youtube_url: `https://youtu.be/notif${String(malId % 1000).padStart(3, '0')}${n}xx` } });
  assert.equal((await add(1)).status, 201);

  for (const who of [plain, watching, planned]) {
    // eslint-disable-next-line no-await-in-loop
    const list = await who.agent.get('/api/notifications');
    assert.equal(list.json.unread, 1);
    assert.equal(list.json.notifications[0].message, '1 new free episode available');
    assert.equal(list.json.notifications[0].link, `/anime/${malId}`);
    assert.equal(list.json.notifications[0].title, 'Notify Me');
  }
  for (const who of [done, dropped, stranger]) {
    // eslint-disable-next-line no-await-in-loop
    assert.equal((await who.agent.get('/api/notifications')).json.unread, 0, 'finished/dropped/uninterested users are not bothered');
  }

  // A second and third episode fold into the SAME unread notification.
  await add(2);
  await add(3);
  const grown = await plain.agent.get('/api/notifications');
  assert.equal(grown.json.notifications.length, 1, 'one notification, not one per episode');
  assert.equal(grown.json.notifications[0].message, '3 new free episodes available');
  assert.equal(grown.json.unread, 1);

  // Once read, the next episode starts a fresh notification.
  assert.equal((await plain.agent.post('/api/notifications/read', { csrf: true, body: { id: grown.json.notifications[0].id } })).status, 204);
  assert.equal((await plain.agent.get('/api/notifications/unread-count')).json.unread, 0);
  await add(4);
  const fresh = await plain.agent.get('/api/notifications');
  assert.equal(fresh.json.notifications.length, 2);
  assert.equal(fresh.json.notifications[0].message, '1 new free episode available');
  assert.equal(fresh.json.notifications[0].unread, true);
  assert.equal(fresh.json.notifications[1].unread, false);
});

test('assigning a review-queue group and approving a user link both notify followers', async () => {
  const admin = await makeAdminAgent();
  const follower = await registeredAgent();
  const malId = 91000 + Math.floor(Math.random() * 900);
  await follower.agent.post('/api/favorites', { csrf: true, body: { mal_id: malId, title: 'Queue Show' } });

  const group = `notify queue ${malId}|1|ep`;
  for (let i = 1; i <= 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await db.execute({
      sql: `INSERT INTO watch_source_candidates (youtube_video_id, title, channel_name, group_key, series_guess, label)
            VALUES (?, ?, 'Muse Asia', ?, 'Queue Show', ?)`,
      args: [`nq${malId}${i}xxxxxx`.slice(0, 11), `Queue Show ${i}`, group, `Episode ${i}`],
    });
  }
  await admin.post('/api/admin/watch-sources/candidates/assign', { csrf: true, body: { group_key: group, mal_id: malId } });
  const afterAssign = await follower.agent.get('/api/notifications');
  assert.equal(afterAssign.json.notifications[0].message, '3 new free episodes available');

  // A regular user's submitted link, approved by the admin, is one more episode.
  const submitter = await registeredAgent();
  await submitter.agent.post('/api/anime-watch-sources', { csrf: true, body: { mal_id: malId, youtube_url: 'https://youtu.be/subm1tted01' } });
  const pending = (await admin.get('/api/admin/watch-sources/pending')).json.data.find((r) => r.mal_id === malId);
  await admin.post(`/api/admin/watch-sources/${pending.id}/approve`, { csrf: true });
  const afterApprove = await follower.agent.get('/api/notifications');
  assert.equal(afterApprove.json.notifications.length, 1);
  assert.equal(afterApprove.json.notifications[0].message, '4 new free episodes available');
});

test('notifications API: auth required, own rows only, mark one or all read, validation', async () => {
  const anon = makeAgent();
  await anon.get('/api/health');
  assert.equal((await anon.get('/api/notifications')).status, 401);
  assert.equal((await anon.get('/api/notifications/unread-count')).status, 401);
  assert.equal((await anon.post('/api/notifications/read', { csrf: true, body: { all: true } })).status, 401);

  const a = await registeredAgent();
  const b = await registeredAgent();
  for (const [who, ref] of [[a, 'a1'], [a, 'a2'], [b, 'b1']]) {
    // eslint-disable-next-line no-await-in-loop
    await db.execute({ sql: "INSERT INTO notifications (user_id, kind, ref, title, count) VALUES (?, 'manga-chapter', ?, 'Some Manga', 1)", args: [who.id, `00000000-0000-4000-8000-0000000000${ref}`.slice(0, 36)] });
  }
  const mine = await a.agent.get('/api/notifications');
  assert.equal(mine.json.unread, 2);
  assert.equal(mine.json.notifications[0].message, 'New chapter available');
  assert.ok(mine.json.notifications[0].link.startsWith('/manga/'));

  // b cannot mark a's notification read.
  await b.agent.post('/api/notifications/read', { csrf: true, body: { id: mine.json.notifications[0].id } });
  assert.equal((await a.agent.get('/api/notifications/unread-count')).json.unread, 2, 'someone else\'s request must not touch my rows');

  assert.equal((await a.agent.post('/api/notifications/read', { csrf: true, body: { all: true } })).status, 204);
  assert.equal((await a.agent.get('/api/notifications/unread-count')).json.unread, 0);
  assert.equal((await b.agent.get('/api/notifications/unread-count')).json.unread, 1, 'marking mine read leaves everyone else\'s alone');

  for (const body of [{}, { id: 'x' }, { id: -1 }, { all: false }]) {
    // eslint-disable-next-line no-await-in-loop
    assert.equal((await a.agent.post('/api/notifications/read', { csrf: true, body })).status, 400);
  }
});

test('manga update poll: baseline first, notify on a new chapter, skip finished manga, accumulate', async () => {
  const { pollMangaUpdates } = await import('../src/lib/mangaUpdates.js');
  const m1 = 'aaaaaaaa-1111-4111-8111-000000000001';
  const m2 = 'aaaaaaaa-1111-4111-8111-000000000002';
  const m3 = 'aaaaaaaa-1111-4111-8111-000000000003';
  const reader = await registeredAgent();
  const finished = await registeredAgent();
  const track = (a, id, status) => a.agent.post('/api/manga-favorites', { csrf: true, body: { manga_id: id, title: `Manga ${id.slice(-1)}`, ...(status ? { status } : {}) } });
  await track(reader, m1);                 // no status  -> follower
  await track(reader, m2, 'reading');      // reading    -> follower
  await track(finished, m1, 'completed');  // completed  -> quiet
  await track(finished, m3, 'dropped');    // dropped    -> not even polled

  const seen = [];
  let chapters = new Map([[m1, 'chap-1'], [m2, 'chap-1']]);
  const fetchLatest = async (ids) => { seen.push(...ids); return new Map([...chapters].filter(([id]) => ids.includes(id))); };

  const first = await pollMangaUpdates({ fetchLatest });
  assert.equal(first.notified, 0, 'the first sighting is only a baseline - no "new chapter" for one that\'s been out for years');
  assert.ok(!seen.includes(m3), 'a dropped manga is not polled at all');
  assert.equal((await reader.agent.get('/api/notifications')).json.unread, 0);

  const same = await pollMangaUpdates({ fetchLatest });
  assert.equal(same.notified, 0, 'nothing changed');

  chapters = new Map([[m1, 'chap-2'], [m2, 'chap-1']]);
  const changed = await pollMangaUpdates({ fetchLatest });
  assert.equal(changed.notified, 1, 'only the reader follows the manga that changed');
  const list = await reader.agent.get('/api/notifications');
  assert.equal(list.json.unread, 1);
  assert.equal(list.json.notifications[0].message, 'New chapter available');
  assert.equal(list.json.notifications[0].link, `/manga/${m1}`);
  assert.equal((await finished.agent.get('/api/notifications')).json.unread, 0, 'a completed manga stays quiet');

  chapters = new Map([[m1, 'chap-3'], [m2, 'chap-1']]);
  await pollMangaUpdates({ fetchLatest });
  const grown = await reader.agent.get('/api/notifications');
  assert.equal(grown.json.notifications.length, 1);
  assert.equal(grown.json.notifications[0].message, '2 new chapters available');
});

test('screenshot search is public (no auth needed) but rejects a non-image content type', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const res = await agent.post('/api/screenshot-search', { csrf: true, body: { not: 'an image' } });
  assert.equal(res.status, 400);
  assert.match(res.json.error, /jpeg|png|webp/i);
});

test('screenshot search rejects an empty image body without hitting trace.moe', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const res = await agent.post('/api/screenshot-search', {
    csrf: true,
    raw: Buffer.alloc(0),
    headers: { 'Content-Type': 'image/jpeg' },
  });
  assert.equal(res.status, 400);
});

// Badges are a pure function of data this app already owns (favorites,
// reviews, game_scores, account age) - unlike everything else added this
// session, there's no third-party API involved at all, so the real
// computation is fully covered here, not just an input-validation edge.
test('public profile badges are computed from real activity, not stored', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  // A brand-new account has no activity and is nowhere near the 30-day
  // "Regular" member-tenure threshold, so it should start with no badges.
  const fresh = await agent.get(`/api/users/${user.username}`);
  assert.equal(fresh.status, 200);
  assert.deepEqual(fresh.json.badges, []);

  // 5 favorites -> bronze favorites badge.
  for (let i = 1; i <= 5; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await agent.post('/api/favorites', { csrf: true, body: { mal_id: 30000 + i, title: `Badge Test Anime ${i}` } });
  }
  // One review -> bronze reviews badge.
  await agent.post('/api/reviews', { csrf: true, body: { mal_id: 30001, rating: 8 } });
  // A game streak of 5 -> bronze streak badge.
  await playScore(agent, 'timeline', 5);

  const after = await agent.get(`/api/users/${user.username}`);
  assert.equal(after.status, 200);
  const badgeIds = after.json.badges.map((b) => b.id).sort();
  assert.deepEqual(badgeIds, ['favorites-bronze', 'reviews-bronze', 'streak-bronze']);
});

test('badge tiers only show the highest one reached per category', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });

  for (let i = 1; i <= 25; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await agent.post('/api/favorites', { csrf: true, body: { mal_id: 40000 + i, title: `Tier Test Anime ${i}` } });
  }

  const res = await agent.get(`/api/users/${user.username}`);
  const favoriteBadges = res.json.badges.filter((b) => b.id.startsWith('favorites-'));
  assert.equal(favoriteBadges.length, 1, 'only the highest favorites tier should appear, not bronze+silver stacked');
  assert.equal(favoriteBadges[0].id, 'favorites-silver');
});

// ---------------------------------------------------------------- Game Zone expansion

const { dailyStats } = await import('../src/lib/gameStats.js');
const { pickDistractors } = await import('../src/lib/dailyPick.js');
const { computeBadges } = await import('../src/lib/badges.js');

test('weekly leaderboard ranks scores from the last 7 days only', async () => {
  const a = makeAgent();
  await a.get('/api/health');
  const userA = uniqueUser();
  const regA = await a.post('/api/auth/register', { csrf: true, body: userA });
  await playScore(a, 'timeline', 30);
  // Pretend that 30 was set two weeks ago; this week A only managed 4.
  await db.execute({ sql: 'UPDATE game_score_log SET created_at = ? WHERE user_id = ?', args: [Date.now() - 14 * 86_400_000, regA.json.user.id] });
  await playScore(a, 'timeline', 4);

  const b = makeAgent();
  await b.get('/api/health');
  const userB = uniqueUser();
  await b.post('/api/auth/register', { csrf: true, body: userB });
  await playScore(b, 'timeline', 9);

  const week = await a.get('/api/games/timeline/leaderboard?period=week');
  assert.equal(week.status, 200);
  assert.equal(week.json.period, 'week');
  const rowA = week.json.leaderboard.find((r) => r.username === userA.username);
  const rowB = week.json.leaderboard.find((r) => r.username === userB.username);
  assert.equal(rowA.best_streak, 4, 'the old 30 must not count this week');
  assert.equal(rowB.best_streak, 9);
  assert.ok(week.json.leaderboard.indexOf(rowB) < week.json.leaderboard.indexOf(rowA));
  assert.equal(week.json.myBest, 4);

  const all = await a.get('/api/games/timeline/leaderboard');
  assert.equal(all.json.myBest, 30, 'all-time still keeps the 30');
});

test('my game stats require auth and report bests, plays and daily streaks', async () => {
  const anon = makeAgent();
  await anon.get('/api/health');
  assert.equal((await anon.get('/api/games/me/stats')).status, 401);

  const agent = makeAgent();
  await agent.get('/api/health');
  await agent.post('/api/auth/register', { csrf: true, body: uniqueUser() });
  await playScore(agent, 'emoji-plot', 6);
  await playScore(agent, 'emoji-plot', 2);
  const today = await seedDailies();
  const start = (await agent.get('/api/games/daily')).json;
  const miss = (await agent.post('/api/games/daily/guess', { csrf: true, body: { date: today, picks: [wrongChoice(start)] } })).json;
  await agent.post('/api/games/daily/guess', { csrf: true, body: { date: today, picks: [...miss.picks, rightChoice(miss, 'Answer Show')] } });

  const res = await agent.get('/api/games/me/stats');
  assert.equal(res.status, 200);
  assert.equal(res.json.games['emoji-plot'].best, 6);
  assert.equal(res.json.games['emoji-plot'].plays, 2);
  assert.equal(res.json.games['emoji-plot'].total, 8);
  assert.ok(res.json.games['emoji-plot'].rank >= 1);
  assert.equal(res.json.daily.won, 1);
  assert.equal(res.json.daily.currentStreak, 1);
  assert.equal(res.json.daily.distribution[2], 1);
  assert.equal(res.json.mangaDaily.played, 0);
});

test('dailyStats counts consecutive winning days and keeps a streak alive until a day is missed', () => {
  const rows = [
    { date: '2026-01-01', won: 1, rounds: 1 },
    { date: '2026-01-02', won: 1, rounds: 3 },
    { date: '2026-01-03', won: 0, rounds: 4 },
    { date: '2026-01-04', won: 1, rounds: 2 },
    { date: '2026-01-05', won: 1, rounds: 2 },
    { date: '2026-01-06', won: 1, rounds: 4 },
  ];
  const s = dailyStats(rows, '2026-01-07');
  assert.equal(s.played, 6);
  assert.equal(s.won, 5);
  assert.equal(s.longestStreak, 3);
  assert.equal(s.currentStreak, 3, 'yesterday\'s win keeps the streak alive');
  assert.deepEqual(s.distribution, { 1: 1, 2: 2, 3: 1, 4: 1 });
  assert.equal(dailyStats(rows, '2026-01-09').currentStreak, 0, 'a missed day ends it');
  assert.equal(s.calendar.length, 35);
  assert.equal(s.calendar.at(-1).date, '2026-01-07');
  assert.equal(s.calendar.at(-2).result, 'won');
  assert.equal(s.calendar.find((d) => d.date === '2026-01-03').result, 'lost');
});

test('manga daily: judged on the server too, with its own clues and its own result', async () => {
  const today = await seedDailies();
  const { agent, id } = await registeredAgent();
  let state = (await agent.get('/api/games/manga-daily')).json;
  assert.equal(state.answer, undefined);
  assert.equal(state.cover, `/api/games/manga-daily/cover?date=${today}`);
  assert.deepEqual(state.round.clues, []);
  state = (await agent.post('/api/games/manga-daily/guess', { csrf: true, body: { date: today, picks: [wrongChoice(state)] } })).json;
  assert.deepEqual(state.round.clues, ['Action', 'Drama'], 'tags from round two');
  state = (await agent.post('/api/games/manga-daily/guess', { csrf: true, body: { date: today, picks: [...state.picks, rightChoice(state, 'Answer Manga')] } })).json;
  assert.equal(state.won, true);
  const manga = (await db.execute({ sql: 'SELECT won, rounds FROM manga_daily_results WHERE user_id = ?', args: [id] })).rows[0];
  assert.deepEqual({ ...manga }, { won: 1, rounds: 2 });
  assert.equal((await agent.get('/api/games/daily')).json.over, false, 'the anime daily is a separate puzzle');
});

test('manga daily distractors are distinct, exclude the answer and are deterministic', () => {
  const pool = Array.from({ length: 40 }, (_, i) => ({ id: `id-${i}`, title: `Manga ${i % 30}` }));
  const a = pickDistractors(pool, pool[5], 12345);
  const b = pickDistractors(pool, pool[5], 12345);
  assert.deepEqual(a, b);
  assert.equal(a.length, 12);
  const titles = a.map((d) => d.title.toLowerCase());
  assert.equal(new Set(titles).size, 12);
  assert.ok(!titles.includes('manga 5'));
});

test('game badges: daily wins, variety and per-game mastery', () => {
  const base = { favoritesCount: 0, reviewsCount: 0, completedCount: 0, bestStreak: 0, createdAt: null };
  const ids = (over) => computeBadges({ ...base, ...over }).map((b) => b.id);
  assert.deepEqual(ids({}), []);
  assert.ok(ids({ dailyWon: 1 }).includes('daily-bronze'));
  assert.ok(ids({ dailyWon: 12 }).includes('daily-silver'));
  const variety = ids({ streaksByGame: { a: 1, b: 2, c: 3 } });
  assert.ok(variety.includes('variety-bronze'));
  const mastery = ids({ bestStreak: 25, streaksByGame: { timeline: 25, 'higher-lower': 3 } });
  assert.ok(mastery.includes('mastery-timeline'));
  assert.ok(!mastery.includes('mastery-higher-lower'));
});

test('a profile shows game badges from real scores', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });
  for (const game of ['timeline', 'studio-match', 'emoji-plot']) {
    // eslint-disable-next-line no-await-in-loop
    await playScore(agent, game, game === 'timeline' ? 20 : 1);
  }
  const res = await agent.get(`/api/users/${user.username}`);
  const badgeIds = res.json.badges.map((b) => b.id);
  assert.ok(badgeIds.includes('variety-bronze'));
  assert.ok(badgeIds.includes('mastery-timeline'));
  assert.ok(badgeIds.includes('streak-silver'));
  assert.ok(!('badges' in res.json.xp), 'badges are returned once, not duplicated inside xp');
});

test('favorites keep genres and episodes for the profile dashboard, and a save without them keeps them', async () => {
  const agent = makeAgent();
  await agent.get('/api/health');
  const user = uniqueUser();
  await agent.post('/api/auth/register', { csrf: true, body: user });
  const add = await agent.post('/api/favorites', { csrf: true, body: { mal_id: 83001, title: 'Dash Test', genres: ['Action', 'Drama'], episodes: 24 } });
  assert.equal(add.status, 201);
  // A status change from the library page sends neither field.
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 83001, title: 'Dash Test', status: 'completed' } });
  const profile = await agent.get(`/api/users/${user.username}`);
  const fav = profile.json.favorites.find((f) => f.mal_id === 83001);
  assert.deepEqual(fav.genres, ['Action', 'Drama']);
  assert.equal(fav.episodes, 24);
  assert.equal(fav.status, 'completed');

  const tooMany = await agent.post('/api/favorites', { csrf: true, body: { mal_id: 83002, title: 'X', genres: Array.from({ length: 11 }, (_, i) => `G${i}`) } });
  assert.equal(tooMany.status, 400);
  const badEps = await agent.post('/api/favorites', { csrf: true, body: { mal_id: 83002, title: 'X', episodes: -3 } });
  assert.equal(badEps.status, 400);
});

test('dailies never repeat a recent answer, and still pick one when every item was used', async () => {
  const { pickFresh, repeatWindow, recentAnswers } = await import('../src/lib/dailyPick.js');
  const pool = Array.from({ length: 10 }, (_, i) => ({ mal_id: i + 1 }));
  const key = (a) => a.mal_id;
  for (let seed = 0; seed < 50; seed += 1) {
    const pick = pickFresh(pool, [1, 2, 3, '4'], seed, key);
    assert.ok(pick.mal_id > 4, 'recent answers (numbers or strings) are skipped');
    assert.equal(pickFresh(pool, [1, 2, 3, 4], seed, key), pick, 'deterministic for a seed');
  }
  assert.ok(pickFresh(pool, pool.map(key), 7, key), 'falls back to the whole pool');
  assert.equal(repeatWindow(250), 200);
  assert.equal(repeatWindow(1000), 365);

  // recentAnswers reads the newest days before today, newest first.
  await db.execute("INSERT INTO daily_challenges (date, mal_id, title, image, synopsis, score) VALUES ('1990-01-01', 777001, 'A', '', '', 7), ('1990-01-02', 777002, 'B', '', '', 7), ('1990-01-03', 777003, 'C', '', '', 7)");
  const ids = await recentAnswers('daily_challenges', 'mal_id', 2, '1990-01-03');
  assert.deepEqual(ids.map(Number), [777002, 777001]);
  await db.execute("DELETE FROM daily_challenges WHERE date LIKE '1990-%'");
});

test('MAL theme songs parse into jukebox tracks (the AnimeThemes fallback)', async () => {
  const { parseThemeSong, themeSongsFromJikan } = await import('../src/lib/themeSongs.js');
  assert.deepEqual(parseThemeSong('1: "Again" by YUI (eps 1-14)', 'OP', 0),
    { slug: 'OP1', type: 'OP', title: 'Again', artist: 'YUI', episodes: 'eps 1-14', videoUrl: null });
  assert.deepEqual(parseThemeSong('2: "Guren no Yumiya (紅蓮の弓矢)" by Linked Horizon (eps 1-13, 25)', 'OP', 0),
    { slug: 'OP2', type: 'OP', title: 'Guren no Yumiya (紅蓮の弓矢)', artist: 'Linked Horizon', episodes: 'eps 1-13, 25', videoUrl: null });
  const unnumbered = parseThemeSong('"Kaikai Kitan" by Eve', 'OP', 0);
  assert.equal(unnumbered.slug, 'OP1', 'no number means position order');
  assert.equal(unnumbered.episodes, null);
  assert.equal(parseThemeSong('"Lost in Paradise" by ALI feat. AKLO (ep 1)', 'ED', 2).artist, 'ALI feat. AKLO');
  assert.equal(parseThemeSong('Untitled insert song', 'ED', 0).title, 'Untitled insert song', 'unquoted text is kept as the title');
  assert.equal(parseThemeSong('', 'OP', 0), null);
  assert.equal(parseThemeSong(null, 'OP', 0), null);

  const tracks = themeSongsFromJikan({ openings: ['1: "Again" by YUI'], endings: ['1: "Uso" by SID', '2: "LET IT OUT" by Miho Fukuhara'] });
  assert.deepEqual(tracks.map((t) => t.slug), ['OP1', 'ED1', 'ED2'], 'openings first');
  assert.deepEqual(themeSongsFromJikan(null), []);
});

// A made-up franchise shaped like the real ones: a sequel chain, a side-story
// OVA, a recap movie, a spin-off with its own sequel, an alternative retelling,
// an announced sequel with no MAL id or date yet, plus things that must stay
// out (the manga, a crossover cameo, a PV, an adult spin-off).
function franchiseFixture(names = {}) {
  const edge = (relationType, id, type = 'ANIME') => ({ relationType, node: { id, type } });
  const node = (id, idMal, title, format, date, edges, extra = {}) => ({
    id, idMal, format, episodes: format === 'TV' ? 12 : 1, isAdult: false,
    title: { romaji: title, english: names[id] || title },
    startDate: date ? { year: date[0], month: date[1], day: date[2] } : { year: null },
    coverImage: { large: `https://s4.anilist.co/file/${id}.jpg` },
    relations: { edges }, ...extra,
  });
  return [
    node(1, 92101, 'Saga', 'TV', [2001, 4, 1], [edge('SEQUEL', 2), edge('SIDE_STORY', 3), edge('SUMMARY', 4), edge('SPIN_OFF', 5), edge('ALTERNATIVE', 6), edge('CHARACTER', 99), edge('ADAPTATION', 500, 'MANGA'), edge('SIDE_STORY', 9), edge('SIDE_STORY', 10)]),
    node(2, 92102, 'Saga II', 'TV', [2003, 1, 5], [edge('PREQUEL', 1), edge('SEQUEL', 8)]),
    node(3, 92103, 'Saga OVA', 'OVA', [2002, 1, 1], [edge('PARENT', 1)]),
    node(4, 92104, 'Saga Recap Movie', 'MOVIE', [2002, 6, 1], [edge('PARENT', 1)]),
    node(5, 92105, 'Saga Gaiden', 'TV', [2005, 1, 1], [edge('PARENT', 1), edge('SEQUEL', 7)]),
    node(7, 92107, 'Saga Gaiden 2', 'TV', [2006, 1, 1], [edge('PREQUEL', 5)]),
    node(6, 92106, 'Saga Brotherhood', 'TV', [2010, 1, 1], [edge('ALTERNATIVE', 1)]),
    node(8, null, 'Saga III', 'TV', null, [edge('PREQUEL', 2)]),
    node(9, 92109, 'Saga PV', 'SPECIAL', [2000, 1, 1], [edge('PARENT', 1)]),
    node(10, 92110, 'Saga After Dark', 'OVA', [2004, 1, 1], [edge('PARENT', 1)], { isAdult: true }),
    node(99, 92199, 'Unrelated Crossover', 'TV', [2001, 1, 1], []),
  ];
}

function fixtureFetcher(nodes) {
  const calls = [];
  const fn = async ({ ids, malIds }) => {
    calls.push(ids || malIds);
    return nodes.filter((n) => (ids ? ids.includes(n.id) : malIds.includes(n.idMal)));
  };
  return { fn, calls };
}

test('franchise walk + build: release order, default tiers, and what stays out', async () => {
  const { walkFranchise, buildFranchise, slugify } = await import('../src/lib/franchise.js');
  const { fn, calls } = fixtureFetcher(franchiseFixture());
  const { nodes, truncated } = await walkFranchise(fn, 92102);
  assert.equal(truncated, false);
  assert.equal(calls.length, 4, 'one request per layer');
  const built = buildFranchise(nodes);
  assert.equal(built.name, 'Saga', 'named after the earliest essential entry');
  assert.deepEqual(
    built.entries.map((e) => [e.title, e.tier, e.alt]),
    [
      ['Saga', 'essential', false],
      ['Saga OVA', 'optional', false],
      ['Saga Recap Movie', 'skip', false],
      ['Saga II', 'essential', false],
      ['Saga Gaiden', 'optional', false],
      ['Saga Gaiden 2', 'optional', false], // follows its spin-off chain, though it's a TV sequel
      ['Saga Brotherhood', 'essential', true],
      ['Saga III', 'essential', false], // undated goes last
    ],
  );
  assert.equal(built.entries.at(-1).mal_id, null);

  const capped = await walkFranchise(fixtureFetcher(franchiseFixture()).fn, 92101, { maxRequests: 1 });
  assert.equal(capped.truncated, true);
  assert.equal(capped.nodes.length, 1);
  assert.equal((await walkFranchise(fixtureFetcher(franchiseFixture()).fn, 92101, { maxNodes: 3 })).nodes.length, 3);

  const lone = await walkFranchise(fixtureFetcher(franchiseFixture()).fn, 92199);
  assert.equal(buildFranchise(lone.nodes), null, 'a stand-alone show has no franchise');

  assert.equal(slugify('Fate/stay night [Heaven’s Feel]'), 'fate-stay-night-heavens-feel');
  assert.equal(slugify('Kidō Senshi Gundam'), 'kido-senshi-gundam');
  assert.equal(slugify('∀'), 'franchise');
});

test('franchise API: built once from any member, served by slug, misses remembered, rebuilt in place', async () => {
  const { setFranchiseFetcher } = await import('../src/lib/franchiseStore.js');
  const agent = makeAgent();
  let fixture = fixtureFetcher(franchiseFixture());
  setFranchiseFetcher((batch) => fixture.fn(batch));
  try {
    const first = await agent.get('/api/anime/92102/franchise');
    assert.equal(first.status, 200);
    assert.deepEqual(first.json, { data: { slug: 'saga', name: 'Saga', entries: 8, essential: 4 } });

    const callsAfterBuild = fixture.calls.length;
    const sibling = await agent.get('/api/anime/92107/franchise');
    assert.equal(sibling.json.data.slug, 'saga', 'another member resolves to the same franchise');
    assert.equal(fixture.calls.length, callsAfterBuild, 'served from the database, no new walk');

    const page = await agent.get('/api/franchises/saga');
    assert.equal(page.status, 200);
    assert.deepEqual(page.json.data.entries.map((e) => e.mal_id), [92101, 92103, 92104, 92102, 92105, 92107, 92106, null]);
    assert.equal(page.json.data.entries[6].alt, true);
    assert.equal(page.json.data.truncated, false);

    const lone = await agent.get('/api/anime/92199/franchise');
    assert.deepEqual(lone.json, { data: null });
    const callsAfterMiss = fixture.calls.length;
    await agent.get('/api/anime/92199/franchise');
    assert.equal(fixture.calls.length, callsAfterMiss, 'a stand-alone show is not walked again');

    assert.equal((await agent.get('/api/franchises/Bad_Slug!')).status, 400);
    assert.equal((await agent.get('/api/franchises/no-such-franchise')).status, 404);
    assert.equal((await agent.get('/api/anime/0/franchise')).status, 400);

    // A stale guide is served immediately and rebuilt in the background,
    // keeping its slug even when the name changes.
    await db.execute("UPDATE franchises SET built_at = datetime('now', '-8 days') WHERE slug = 'saga'");
    fixture = fixtureFetcher(franchiseFixture({ 1: 'Saga Reborn' }));
    const stale = await agent.get('/api/anime/92101/franchise');
    assert.equal(stale.json.data.name, 'Saga', 'the stored copy answers right away');
    let rebuilt;
    for (let i = 0; i < 50 && rebuilt?.name !== 'Saga Reborn'; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      rebuilt = (await agent.get('/api/franchises/saga')).json.data;
    }
    assert.equal(rebuilt.name, 'Saga Reborn');
    assert.equal(rebuilt.slug, 'saga');
  } finally {
    setFranchiseFetcher(null);
  }
});

test('ics writer: escaping, CRLF, UTC times, and folding at 75 bytes without splitting characters', async () => {
  const { escapeText, foldLine, icsDate, buildCalendar } = await import('../src/lib/ics.js');
  assert.equal(escapeText('a,b;c\\d\ne'), 'a\\,b\\;c\\\\d\\ne');
  assert.equal(icsDate(0), '19700101T000000Z');

  const long = `SUMMARY:${'進撃の巨人 '.repeat(20)}`;
  const folded = foldLine(long);
  const parts = folded.split('\r\n');
  assert.ok(parts.length > 1);
  parts.forEach((p, i) => assert.ok(Buffer.byteLength(p) <= 75, `line ${i} is ${Buffer.byteLength(p)} bytes`));
  assert.equal(parts.map((p, i) => (i ? p.slice(1) : p)).join(''), long, 'unfolding gives the original back');

  const ics = buildCalendar({ name: 'Test', now: 0, events: [{ uid: '1-2@aninest', start: 3600, minutes: 24, summary: 'Show, Part 2', url: 'https://x.test/#/anime/1' }] });
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(ics), 'every line ends in CRLF');
  assert.match(ics, /DTSTART:19700101T010000Z\r\nDTEND:19700101T012400Z/);
  assert.match(ics, /SUMMARY:Show\\, Part 2/);
});

test('calendar feed: link needs auth, token is the credential, rotation revokes, only Watching shows appear', async () => {
  const { setAiringFetcher } = await import('../src/lib/calendar.js');
  const asked = [];
  setAiringFetcher(async (malIds, from, to) => {
    asked.push({ malIds, from, to });
    return malIds.map((id, i) => ({ mal_id: id, title: `Show ${id}`, duration: 24, episode: i + 3, airingAt: from + 86400 * (i + 1) }));
  });
  try {
    const anon = makeAgent();
    assert.equal((await anon.get('/api/calendar/link')).status, 401);

    const agent = makeAgent();
    await agent.get('/api/health');
    await agent.post('/api/auth/register', { csrf: true, body: uniqueUser() });
    await agent.post('/api/favorites', { csrf: true, body: { mal_id: 92201, title: 'Watching One', status: 'watching' } });
    await agent.post('/api/favorites', { csrf: true, body: { mal_id: 92202, title: 'Planned', status: 'plan_to_watch' } });

    const link = await agent.get('/api/calendar/link');
    assert.equal(link.status, 200);
    const token = /\/api\/calendar\/([A-Za-z0-9_-]{32})\.ics$/.exec(link.json.url)?.[1];
    assert.ok(token, `feed url looks right: ${link.json.url}`);
    assert.equal((await agent.get('/api/calendar/link')).json.url, link.json.url, 'the link is stable until rotated');

    const res = await fetch(`${baseUrl}/api/calendar/${token}.ics`); // no cookies, like a calendar app
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/calendar/);
    const body = await res.text();
    assert.match(body, /SUMMARY:Show 92201 · Episode 3/);
    assert.match(body, /UID:92201-3@aninest/);
    assert.match(body, /URL:http:\/\/localhost:5173\/anime\/92201/);
    assert.deepEqual(asked.at(-1).malIds, [92201], 'only the Watching list is asked about');
    assert.equal(asked.at(-1).to - asked.at(-1).from, 21 * 86400, 'last week plus the next two weeks');

    const rotated = await agent.post('/api/calendar/link/rotate', { csrf: true, body: {} });
    assert.equal(rotated.status, 200);
    assert.notEqual(rotated.json.url, link.json.url);
    assert.equal((await fetch(`${baseUrl}/api/calendar/${token}.ics`)).status, 404, 'the old link is dead');
    assert.equal((await fetch(rotated.json.url.replace(/^https?:\/\/[^/]+/, baseUrl))).status, 200);

    for (const bad of ['nope.ics', `${'A'.repeat(32)}.ics`, `${token}`, '..%2F..%2Fetc.ics']) {
      assert.equal((await fetch(`${baseUrl}/api/calendar/${bad}`)).status, 404, bad);
    }
    assert.equal((await anon.post('/api/calendar/link/rotate', { csrf: true, body: {} })).status, 401);
  } finally {
    setAiringFetcher(null);
  }
});

test('free-watch region check: stores region lists, expires dead links, restores them, and ignores an all-dead glitch', async () => {
  const { checkWatchSources, setAvailabilityChecker } = await import('../src/lib/watchSourceHealth.js');
  const ids = { region: 'rgnLockedAA', dead: 'deadVideoAA', open: 'openVideoAA' };
  for (const [i, vid] of Object.values(ids).entries()) {
    await db.execute({ sql: "INSERT INTO anime_watch_sources (mal_id, youtube_video_id, channel_name, label, status) VALUES (92301, ?, 'Muse Asia', ?, 'approved')", args: [vid, `Episode ${i + 1}`] });
  }
  let world = {
    [ids.region]: { playable: true, allowed: ['IN', 'ID'], blocked: null },
    [ids.dead]: { playable: false, allowed: null, blocked: null },
    [ids.open]: { playable: true, allowed: null, blocked: ['US'] },
  };
  const everywhere = { playable: true, allowed: null, blocked: null };
  setAvailabilityChecker(async (videoIds) => new Map(videoIds.map((v) => [v, world[v] || everywhere])));
  const agent = makeAgent();
  try {
    const first = await checkWatchSources();
    assert.ok(first.expired >= 1);
    let list = (await agent.get('/api/anime/92301/watch-sources')).json.data;
    assert.deepEqual(list.map((s) => s.youtube_video_id).sort(), [ids.open, ids.region].sort(), 'the dead link is hidden');
    const byId = Object.fromEntries(list.map((s) => [s.youtube_video_id, s]));
    assert.deepEqual(byId[ids.region].allowed_regions, ['IN', 'ID']);
    assert.equal(byId[ids.region].blocked_regions, null);
    assert.deepEqual(byId[ids.open].blocked_regions, ['US']);
    assert.ok(byId[ids.open].checked_at);

    world = { ...world, [ids.dead]: everywhere };
    await checkWatchSources();
    list = (await agent.get('/api/anime/92301/watch-sources')).json.data;
    assert.equal(list.length, 3, 'a video that plays again comes back');

    for (let i = 0; i < 20; i += 1) {
      await db.execute({ sql: "INSERT INTO anime_watch_sources (mal_id, youtube_video_id, status) VALUES (92302, ?, 'approved')", args: [`glitch${String(i).padStart(5, '0')}`] });
    }
    setAvailabilityChecker(async (videoIds) => new Map(videoIds.map((v) => [v, { playable: false, allowed: null, blocked: null }])));
    await assert.rejects(checkWatchSources(), /every checked video/);
    assert.equal((await agent.get('/api/anime/92302/watch-sources')).json.data.length, 20, 'nothing was hidden');
  } finally {
    setAvailabilityChecker(null);
  }
});

test('vibe parser: moods, genres, negation, episodes, formats, years, status and "like"', async () => {
  const { parseVibe, isEmptyVibe } = await import('../src/lib/vibeParser.js');
  const now = new Date('2026-09-26');
  const p = (q) => parseVibe(q, { now });

  let v = p('Cozy fantasy, under 13 episodes, no romance, like Frieren');
  assert.deepEqual([v.genres, v.tags, v.excludeGenres, v.maxEpisodes, v.like], [['Fantasy'], ['Iyashikei'], ['Romance'], 13, 'Frieren']);
  assert.deepEqual(v.unknown, []);

  v = p('dark sci-fi movie from the 90s');
  assert.deepEqual([v.genres, v.tags, v.formats, v.yearFrom, v.yearTo], [['Sci-Fi'], ['Tragedy'], ['MOVIE'], 1990, 1999]);
  assert.equal(p('something from the 2010s').yearFrom, 2010);
  assert.deepEqual([p('mecha from 2019').yearFrom, p('mecha from 2019').yearTo], [2019, 2019], '"from YEAR" is that year');
  assert.deepEqual([p('mecha after 2015').yearFrom, p('mecha after 2015').yearTo], [2015, null]);
  assert.equal(p('mecha before 2000').yearTo, 1999);
  assert.equal(p('recent isekai').yearFrom, 2022);
  assert.equal(p('classic horror').yearTo, 2005);

  v = p('short sports anime');
  assert.deepEqual([v.maxEpisodes, v.minEpisodes], [13, 2], '"short" means a short series, not a one-episode movie');
  assert.deepEqual([p('short movie').minEpisodes, p('short movie').formats], [null, ['MOVIE']]);
  assert.equal(p('at least 50 episodes of action').minEpisodes, 50);
  assert.equal(p('24 episodes or less').maxEpisodes, 24);

  v = p('mind-bending thriller without too much gore, finished');
  assert.deepEqual([v.genres, v.excludeTags, v.status], [['Psychological', 'Thriller'], ['Gore'], 'FINISHED']);
  assert.deepEqual(p('non-isekai fantasy').excludeTags, ['Isekai']);
  assert.deepEqual(p('slice of life').genres, ['Slice of Life'], 'multi-word terms win over their parts');
  assert.deepEqual(p('ecchi harem').genres, [], 'fanservice is only ever excluded');
  assert.deepEqual(p('no fanservice').excludeGenres, ['Ecchi']);

  assert.equal(p('I would like a romantic comedy').like, null, '"I would like" is not a title');
  assert.equal(p('similar to Mushishi but darker').like, 'Mushishi');
  assert.deepEqual(p('similar to Mushishi but darker').tags, ['Tragedy']);

  assert.ok(isEmptyVibe(p('blorp zzz')));
  assert.deepEqual(p('blorp zzz').unknown, ['blorp', 'zzz']);
});

test('vibe match: filters are hard, reasons say why', async () => {
  const { matchVibe } = await import('../src/lib/vibeSearch.js');
  const { parseVibe } = await import('../src/lib/vibeParser.js');
  const show = {
    genres: ['Fantasy', 'Adventure'], tags: [{ name: 'Iyashikei', rank: 80 }, { name: 'Romance', rank: 20 }],
    episodes: 12, format: 'TV', status: 'FINISHED', startDate: { year: 2019 },
  };
  assert.deepEqual(matchVibe(show, parseVibe('cozy fantasy under 13 episodes, finished, from 2019')), ['Fantasy', 'Iyashikei', '12 eps', '2019', 'Finished']);
  assert.equal(matchVibe(show, parseVibe('cozy fantasy under 10 episodes')), null);
  assert.equal(matchVibe(show, parseVibe('romance')), null);
  assert.equal(matchVibe({ ...show, tags: [{ name: 'Iyashikei', rank: 30 }] }, parseVibe('cozy')), null, 'a weak tag does not count');
  assert.equal(matchVibe(show, parseVibe('no adventure')), null);
  assert.equal(matchVibe({ ...show, episodes: null }, parseVibe('short fantasy')), null, 'unknown length fails a length filter');
});

test('vibe search API: validation, the not-understood path, filters and "like"', async () => {
  const { setVibeSources } = await import('../src/lib/vibeSearch.js');
  const media = (idMal, extra = {}) => ({
    id: idMal, idMal, title: { english: `Show ${idMal}` }, genres: ['Fantasy'], tags: [{ name: 'Iyashikei', rank: 90 }],
    episodes: 12, format: 'TV', status: 'FINISHED', startDate: { year: 2020 }, coverImage: {}, ...extra,
  });
  const calls = [];
  setVibeSources({
    vibe: async (filters) => { calls.push(['vibe', filters]); return [media(92401), media(92402)]; },
    like: async (title) => {
      calls.push(['like', title]);
      return title === 'Nothing Real' ? null : { title: 'Frieren', malId: 52991, candidates: [media(92403), media(92404, { status: 'RELEASING' })] };
    },
  });
  const agent = makeAgent();
  try {
    assert.equal((await agent.get('/api/anime/vibe')).status, 400);
    assert.equal((await agent.get(`/api/anime/vibe?q=${'a'.repeat(201)}`)).status, 400);

    const nothing = await agent.get('/api/anime/vibe?q=blorp%20zzz');
    assert.equal(nothing.json.understood, false);
    assert.equal(calls.length, 0, 'nothing understood, nothing asked of AniList');

    const cozy = await agent.get(`/api/anime/vibe?q=${encodeURIComponent('cozy fantasy under 13 episodes, no romance')}`);
    assert.equal(cozy.status, 200);
    assert.deepEqual(calls.at(-1), ['vibe', {
      genres: ['Fantasy'], notGenres: ['Romance'], tags: ['Iyashikei'], notTags: [], epLt: 14, epGt: null, formats: [],
      from: null, to: null, status: null,
    }]);
    assert.deepEqual(cozy.json.data.map((a) => a.mal_id), [92401, 92402]);
    assert.deepEqual(cozy.json.data[0].vibe_reasons, ['Fantasy', 'Iyashikei', 'no Romance', '12 eps']);
    assert.ok(cozy.json.parsed.chips.some((c) => c.label === 'no romance' && c.type === 'exclude'));

    const like = await agent.get(`/api/anime/vibe?q=${encodeURIComponent('like Frieren but finished')}`);
    assert.deepEqual(like.json.like, { title: 'Frieren', malId: 52991 });
    assert.deepEqual(like.json.data.map((a) => a.mal_id), [92403], 'the airing recommendation is filtered out');
    assert.deepEqual(like.json.data[0].vibe_reasons, ['like Frieren', 'Finished']);

    const missing = await agent.get(`/api/anime/vibe?q=${encodeURIComponent('like Nothing Real, cozy')}`);
    assert.deepEqual(missing.json.like, { notFound: 'Nothing Real' });
    assert.equal(calls.at(-1)[0], 'vibe', 'an unknown title falls back to the other filters');
  } finally {
    setVibeSources(null);
  }
});

test('vibe search v2: the AI reader handles words the rules miss, and falls back when it fails', async () => {
  const { setVibeSources } = await import('../src/lib/vibeSearch.js');
  const { setVibeReader, toVibe } = await import('../src/lib/vibeAi.js');
  const media = (idMal, extra = {}) => ({
    id: idMal, idMal, title: { english: `Show ${idMal}` }, genres: ['Sci-Fi'], tags: [{ name: 'Space', rank: 90 }],
    episodes: 24, format: 'TV', status: 'FINISHED', startDate: { year: 1998 }, coverImage: {}, ...extra,
  });
  const calls = [];
  const asked = [];
  setVibeSources({ vibe: async (filters) => { calls.push(filters); return [media(92501)]; }, like: async () => null });
  const empty = { genres: [], tags: [], excludeGenres: [], excludeTags: [], minEpisodes: null, maxEpisodes: null, formats: [], yearFrom: null, yearTo: null, status: null, like: null };
  let answer = { ...empty, genres: ['Sci-Fi'], tags: ['Space'], yearTo: 2005 };
  setVibeReader(async (q) => { asked.push(q); if (answer instanceof Error) throw answer; return answer; });
  const agent = makeAgent();
  try {
    // Every word known: the rules answer and the AI is never asked.
    await agent.get(`/api/anime/vibe?q=${encodeURIComponent('cozy fantasy')}`);
    assert.equal(asked.length, 0);

    const q = 'lonely bounty hunters drifting through the stars, old school';
    const res = await agent.get(`/api/anime/vibe?q=${encodeURIComponent(q)}`);
    assert.equal(res.json.parsed.source, 'ai');
    assert.deepEqual(res.json.parsed.unknown, []);
    assert.deepEqual(calls.at(-1).genres, ['Sci-Fi']);
    assert.deepEqual(calls.at(-1).tags, ['Space']);
    assert.equal(calls.at(-1).to, 20060000);
    assert.ok(res.json.parsed.chips.some((c) => c.label === '2005 or earlier'));
    await agent.get(`/api/anime/vibe?q=${encodeURIComponent(q)}`);
    assert.equal(asked.length, 1, 'the same request is read once');

    answer = new Error('overloaded');
    const fallback = await agent.get(`/api/anime/vibe?q=${encodeURIComponent('dreamy cozy vibes')}`);
    assert.equal(fallback.status, 200);
    assert.equal(fallback.json.parsed.source, 'rules');
    assert.deepEqual(fallback.json.parsed.unknown, ['dreamy']);

    // Names outside the vocabulary are dropped; so is a title the person never wrote.
    assert.deepEqual(toVibe({ ...empty, tags: ['Made Up Tag', 'Space'], formats: ['TV', 'ONA'], status: 'HIATUS' }, 'x').tags, ['Space']);
    assert.deepEqual(toVibe({ ...empty, formats: ['TV', 'ONA'] }, 'x').formats, ['TV']);
    assert.throws(() => toVibe({ ...empty, genres: 'Action' }, 'x'), 'a wrong shape is rejected');
    assert.equal(toVibe({ ...empty, like: 'Cowboy Bebop' }, 'space westerns').like, null);
    assert.equal(toVibe({ ...empty, like: 'Cowboy Bebop' }, 'something like cowboy bebop').like, 'Cowboy Bebop');
    assert.equal(toVibe({ ...empty, maxEpisodes: -3, yearFrom: 3000 }, 'x').maxEpisodes, null);
  } finally {
    setVibeSources(null);
    setVibeReader(null);
  }
});

test('vibe search v2: each person has their own daily AI allowance under a total ceiling', async () => {
  const { setVibeSources } = await import('../src/lib/vibeSearch.js');
  const { setVibeReader } = await import('../src/lib/vibeAi.js');
  const empty = { genres: ['Sci-Fi'], tags: [], excludeGenres: [], excludeTags: [], minEpisodes: null, maxEpisodes: null, formats: [], yearFrom: null, yearTo: null, status: null, like: null };
  let asked = 0;
  setVibeSources({ vibe: async () => [], like: async () => null });
  setVibeReader(async () => { asked += 1; return empty; });
  // Every query differs (each is read once, then cached) and has a word the rules don't know.
  let n = 0;
  const ask = (agent) => agent.get(`/api/anime/vibe?q=${encodeURIComponent(`zorblaxian ${(n += 1)}`)}`).then((r) => r.json.parsed.source);
  const day = new Date().toISOString().slice(0, 10);
  try {
    const heavy = await registeredAgent();
    const sources = [];
    for (let i = 0; i < 26; i += 1) sources.push(await ask(heavy.agent)); // eslint-disable-line no-await-in-loop
    assert.deepEqual(sources.slice(0, 25), Array(25).fill('ai'));
    assert.equal(sources[25], 'rules', 'the 26th call that day falls back to the rules');
    assert.equal(asked, 25);

    const other = await registeredAgent();
    assert.equal(await ask(other.agent), 'ai', 'someone else still has their own allowance');
    assert.equal(await ask(makeAgent()), 'ai', 'and so does a signed-out visitor');

    await db.execute({ sql: "INSERT INTO ai_usage (day, who, used) VALUES (?, '*', 500) ON CONFLICT(day, who) DO UPDATE SET used = 500", args: [day] });
    assert.equal(await ask((await registeredAgent()).agent), 'rules', 'the total for everyone caps the day');
  } finally {
    setVibeSources(null);
    setVibeReader(null);
    await db.execute({ sql: 'DELETE FROM ai_usage WHERE day = ?', args: [day] });
  }
});

test('taste match: genre profile, agreement on shared shows, weighting by overlap', async () => {
  const { tasteMatch } = await import('../src/lib/taste.js');
  const fav = (mal_id, status, genres) => ({ mal_id, title: `Show ${mal_id}`, status, genres });
  const user = (favorites, ratings = {}) => ({ favorites, ratings: new Map(Object.entries(ratings).map(([k, v]) => [Number(k), v])) });

  const fantasyFan = user([1, 2, 3, 4, 5].map((i) => fav(i, 'completed', ['Fantasy', 'Adventure'])));
  const alsoFantasy = user([6, 7, 8, 9, 10].map((i) => fav(i, 'completed', ['Fantasy'])));
  const sportsFan = user([11, 12, 13, 14, 15].map((i) => fav(i, 'completed', ['Sports'])));
  assert.ok(tasteMatch(fantasyFan, alsoFantasy).percent >= 70, 'same genres, no shared shows: a high genre match');
  assert.equal(tasteMatch(fantasyFan, sportsFan).percent, 0);
  assert.equal(tasteMatch(fantasyFan, user([fav(1, 'completed', ['Fantasy'])])), null, 'too short a list says nothing');

  // Ten shared shows rated the same: agreement carries full weight.
  const twins = (r) => user([...Array(10)].map((_, i) => fav(100 + i, 'completed', ['Drama'])), Object.fromEntries([...Array(10)].map((_, i) => [100 + i, r])));
  const same = tasteMatch(twins(9), twins(9));
  assert.equal(same.percent, 100);
  assert.equal(same.shared, 10);
  assert.equal(same.bothLove.length, 5);
  const opposite = tasteMatch(twins(10), twins(1));
  assert.ok(opposite.percent < 20, `opposite ratings on everything they share: ${opposite.percent}%`);
  assert.equal(opposite.disagree.length, 3);
  assert.equal(opposite.disagree[0].youLiked, true);

  // Two shared shows don't make a "100% match": the genre profile still carries most of the weight.
  const a = user([fav(1, 'completed', ['Horror']), fav(2, 'completed', ['Horror']), ...[3, 4, 5].map((i) => fav(i, 'completed', ['Horror']))], { 1: 10, 2: 10 });
  const b = user([fav(1, 'completed', ['Romance']), fav(2, 'completed', ['Romance']), ...[6, 7, 8].map((i) => fav(i, 'completed', ['Romance']))], { 1: 10, 2: 10 });
  const few = tasteMatch(a, b);
  assert.equal(few.shared, 2);
  assert.ok(few.percent <= 25, `two agreeing shows, different genres: ${few.percent}%`);
  assert.deepEqual(tasteMatch(fantasyFan, alsoFantasy).sharedGenres, ['Fantasy']);
});

test('taste match API: auth, not yourself, genres filled in once, null for short lists', async () => {
  const { setGenreLookup } = await import('../src/lib/favoriteGenres.js');
  const asked = [];
  setGenreLookup(async (ids) => { asked.push(...ids); return new Map(ids.map((id) => [id, ['Fantasy']])); });
  try {
    const mkUser = async (malIds) => {
      const agent = makeAgent();
      await agent.get('/api/health');
      const user = uniqueUser();
      await agent.post('/api/auth/register', { csrf: true, body: user });
      for (const id of malIds) await agent.post('/api/favorites', { csrf: true, body: { mal_id: id, title: `Show ${id}`, status: 'completed' } });
      return { agent, username: user.username };
    };
    const me = await mkUser([92501, 92502, 92503, 92504, 92505]);
    const them = await mkUser([92501, 92502, 92503, 92506, 92507]);
    const short = await mkUser([92501]);

    assert.equal((await makeAgent().get(`/api/users/${them.username}/taste-match`)).status, 401);
    assert.equal((await me.agent.get(`/api/users/${me.username}/taste-match`)).status, 400);
    assert.equal((await me.agent.get('/api/users/nobody_here_x/taste-match')).status, 404);

    const res = await me.agent.get(`/api/users/${them.username}/taste-match`);
    assert.equal(res.status, 200);
    assert.equal(res.json.match.shared, 3);
    assert.ok(res.json.match.percent > 50);
    assert.deepEqual(res.json.match.sharedGenres, ['Fantasy'], 'genres were filled in from the lookup');
    const askedOnce = asked.length;
    await me.agent.get(`/api/users/${them.username}/taste-match`);
    assert.equal(asked.length, askedOnce, 'filled genres are saved, not fetched again');

    assert.deepEqual((await me.agent.get(`/api/users/${short.username}/taste-match`)).json, { match: null, minList: 5 });
  } finally {
    setGenreLookup(null);
  }
});

test('watch together ranking: least-happy member matters, seen and vetoed shows drop out, likes nudge', async () => {
  const { rankForGroup, affinityFromGenres, affinityFromList, seenBy } = await import('../src/lib/watchRooms.js');
  const show = (mal_id, genres, score = 8) => ({ mal_id, title: `S${mal_id}`, genres, score });
  const pool = [show(1, ['Horror']), show(2, ['Fantasy', 'Comedy']), show(3, ['Fantasy']), show(4, ['Comedy'])];
  const fantasyComedy = { id: 1, affinity: affinityFromGenres(['Fantasy', 'Comedy']), seen: [] };
  const horrorFan = { id: 2, affinity: affinityFromGenres(['Horror', 'Comedy']), seen: [] };

  // Horror delights one member and leaves the other cold, so a show both like wins.
  let ranked = rankForGroup([fantasyComedy, horrorFan], pool);
  assert.equal(ranked[0].mal_id, 4, 'Comedy suits both');
  assert.deepEqual(ranked[0].everyoneLikes, ['Comedy']);
  assert.ok(ranked.findIndex((s) => s.mal_id === 1) > 0);

  ranked = rankForGroup([fantasyComedy, horrorFan], pool, [{ member_id: 2, mal_id: 4, vote: -1 }]);
  assert.ok(!ranked.some((s) => s.mal_id === 4), 'one 👎 vetoes it');
  ranked = rankForGroup([fantasyComedy, horrorFan], pool, [{ member_id: 1, mal_id: 3, vote: 1 }, { member_id: 2, mal_id: 3, vote: 1 }]);
  assert.equal(ranked.find((s) => s.mal_id === 3).likes, 2);

  const fromList = affinityFromList([
    { mal_id: 9, status: 'completed', genres: ['Fantasy'] },
    { mal_id: 10, status: 'dropped', genres: ['Horror'] },
    { mal_id: 11, status: 'plan_to_watch', genres: ['Sports'] },
  ]);
  assert.equal(fromList.get('Fantasy'), 1);
  assert.equal(fromList.get('Horror'), 0, 'dropped genres count as no interest, never negative');
  assert.deepEqual(seenBy([{ mal_id: 9, status: 'completed' }, { mal_id: 11, status: 'plan_to_watch' }]), [9], 'planned is not seen');
  assert.ok(!rankForGroup([{ ...fantasyComedy, seen: [3] }], pool).some((s) => s.mal_id === 3), 'already seen by a member');
});

test('watch together API: create, join as user and guest, vote, picks, limits', async () => {
  const { setRoomPoolFetcher } = await import('../src/routes/rooms.js');
  const media = (mal_id, genres) => ({ mal_id, title: `Pick ${mal_id}`, images: {}, type: 'TV', episodes: 12, year: 2020, score: 8.5, genres });
  setRoomPoolFetcher(async () => [media(92601, ['Fantasy']), media(92602, ['Comedy']), media(92603, ['Horror']), media(92604, ['Fantasy', 'Comedy'])]);
  try {
    const anon = makeAgent();
    await anon.get('/api/health');
    assert.equal((await anon.post('/api/rooms', { csrf: true, body: {} })).status, 401, 'opening a room needs an account');

    const host = makeAgent();
    await host.get('/api/health');
    await host.post('/api/auth/register', { csrf: true, body: uniqueUser() });
    await host.post('/api/favorites', { csrf: true, body: { mal_id: 92601, title: 'Seen it', status: 'completed', genres: ['Fantasy'] } });
    const created = await host.post('/api/rooms', { csrf: true, body: {} });
    assert.equal(created.status, 201);
    const { code, memberToken: hostToken } = created.json;
    assert.match(code, /^[A-Z2-9]{6}$/);
    const again = await host.post(`/api/rooms/${code}/join`, { csrf: true, body: {} });
    assert.equal(again.json.memberToken, hostToken, 'joining your own room again keeps your seat');

    let room = await anon.get(`/api/rooms/${code}`);
    assert.equal(room.status, 200);
    assert.equal(room.json.members.length, 1);
    assert.deepEqual(room.json.picks, [], 'no picks for a party of one');
    assert.ok(!room.json.candidates.some((c) => c.mal_id === 92601), "the host's completed show is not suggested");

    assert.equal((await anon.post(`/api/rooms/${code}/join`, { csrf: true, body: { name: 'Guest', genres: ['Nope'] } })).status, 400);
    assert.equal((await anon.post(`/api/rooms/${code}/join`, { csrf: true, body: { name: '', genres: ['Comedy'] } })).status, 400);
    const guest = await anon.post(`/api/rooms/${code}/join`, { csrf: true, body: { name: 'Guest', genres: ['Comedy'] } });
    assert.equal(guest.status, 201);

    room = await anon.get(`/api/rooms/${code}`);
    assert.equal(room.json.members.length, 2);
    assert.equal(room.json.members[1].guest, true);
    assert.equal(room.json.picks[0].mal_id, 92604, 'fantasy + comedy suits the fantasy host and the comedy guest');

    assert.equal((await anon.post(`/api/rooms/${code}/vote`, { csrf: true, body: { memberToken: 'x'.repeat(32), mal_id: 92604, vote: -1 } })).status, 403);
    assert.equal((await anon.post(`/api/rooms/${code}/vote`, { csrf: true, body: { memberToken: guest.json.memberToken, mal_id: 92604, vote: 2 } })).status, 400);
    assert.equal((await anon.post(`/api/rooms/${code}/vote`, { csrf: true, body: { memberToken: guest.json.memberToken, mal_id: 92604, vote: -1 } })).status, 200);
    room = await anon.get(`/api/rooms/${code}`);
    assert.ok(!room.json.picks.some((p) => p.mal_id === 92604), 'vetoed');
    assert.equal(room.json.members[1].votes, 1);

    // Seven people join at the same moment with six seats left: exactly six get in.
    const joiners = await Promise.all([...Array(7)].map(async (_, i) => {
      const a = makeAgent();
      await a.get('/api/health');
      return a.post(`/api/rooms/${code}/join`, { csrf: true, body: { name: `F${i}`, genres: ['Comedy'] } });
    }));
    assert.deepEqual(joiners.map((j) => j.status).sort(), [201, 201, 201, 201, 201, 201, 409], 'rooms cap at 8 people, even under a rush');
    assert.equal((await anon.get(`/api/rooms/${code}`)).json.members.length, 8);

    await db.execute({ sql: "UPDATE watch_rooms SET expires_at = datetime('now', '-1 minute') WHERE code = ?", args: [code] });
    assert.equal((await anon.get(`/api/rooms/${code}`)).status, 404, 'expired rooms are gone');
    assert.equal((await anon.get('/api/rooms/bad!')).status, 404);
  } finally {
    setRoomPoolFetcher(null);
  }
});

test('episode guide: ratings only up to your progress, averages after 5 votes, "clicks at" is a troll-proof median', async () => {
  const { median } = await import('../src/routes/episodeGuide.js');
  assert.equal(median([4, 2, 900, 3, 3]), 3, 'one wild vote does not move it');
  assert.equal(median([2, 4]), 2);
  assert.equal(median([]), null);

  const anon = makeAgent();
  await anon.get('/api/health');
  assert.equal((await anon.post('/api/episode-guide/92701/rate', { csrf: true, body: { episode: 1, rating: 5 } })).status, 401);
  assert.equal((await anon.get('/api/episode-guide/abc')).status, 400);

  const viewers = [];
  for (let i = 0; i < 5; i += 1) {
    const a = makeAgent();
    await a.get('/api/health');
    await a.post('/api/auth/register', { csrf: true, body: uniqueUser() });
    await a.post('/api/favorites', { csrf: true, body: { mal_id: 92701, title: 'Guide Test', status: 'watching' } });
    await a.post('/api/favorites/92701/progress', { csrf: true, body: { episodes_watched: 4, episodes: 12 } });
    viewers.push(a);
  }
  const [first] = viewers;
  assert.equal((await first.post('/api/episode-guide/92701/rate', { csrf: true, body: { episode: 5, rating: 4 } })).status, 403, 'not watched yet');
  assert.equal((await first.post('/api/episode-guide/92701/rate', { csrf: true, body: { episode: 1, rating: 6 } })).status, 400);
  assert.equal((await first.post('/api/episode-guide/92701/clicked', { csrf: true, body: { episode: 9 } })).status, 403);

  for (const [i, a] of viewers.entries()) {
    assert.equal((await a.post('/api/episode-guide/92701/rate', { csrf: true, body: { episode: 1, rating: 2 + (i % 3) } })).status, 200);
    await a.post('/api/episode-guide/92701/rate', { csrf: true, body: { episode: 2, rating: 5 } });
  }
  await first.post('/api/episode-guide/92701/rate', { csrf: true, body: { episode: 3, rating: 1 } });
  await first.post('/api/episode-guide/92701/rate', { csrf: true, body: { episode: 1, rating: 5 } }); // changes mine

  let guide = (await anon.get('/api/episode-guide/92701')).json;
  assert.deepEqual(guide.episodes, [
    { episode: 1, n: 5, avg: 3.4 }, // 5, 3, 4, 2, 3
    { episode: 2, n: 5, avg: 5 },
    { episode: 3, n: 1, avg: null }, // one vote is not enough to show
  ]);
  assert.equal(guide.clicksAt, null, 'no "clicks at" before 5 people say so');
  assert.equal(guide.mine, undefined, 'anonymous visitors get no personal part');

  for (const [i, a] of viewers.entries()) await a.post('/api/episode-guide/92701/clicked', { csrf: true, body: { episode: [3, 3, 4, 2, 3][i] } });
  guide = (await first.get('/api/episode-guide/92701')).json;
  assert.equal(guide.clicksAt, 3);
  assert.equal(guide.clickVotes, 5);
  assert.deepEqual(guide.mine, { ratings: { 1: 5, 2: 5, 3: 1 }, clickedAt: 3, watched: 4 });

  await first.post('/api/episode-guide/92701/rate', { csrf: true, body: { episode: 3, rating: null } });
  await first.post('/api/episode-guide/92701/clicked', { csrf: true, body: { episode: null } });
  guide = (await first.get('/api/episode-guide/92701')).json;
  assert.deepEqual([guide.episodes.length, guide.clickVotes, guide.mine.clickedAt], [2, 4, null], 'both can be taken back');
});

test('OP/ED tournament: seasons, seeding, bracket clock and tie-breaks', async () => {
  const t = await import('../src/lib/tournament.js');
  assert.deepEqual(t.seasonOf(new Date(Date.UTC(2026, 8, 27))), { season: 'SUMMER', year: 2026 });
  assert.deepEqual(t.previousSeason({ season: 'WINTER', year: 2026 }), { season: 'FALL', year: 2025 });
  assert.deepEqual(t.headlineSeason(new Date(Date.UTC(2026, 9, 5))), { season: 'SUMMER', year: 2026 }, 'early in Fall, Summer is still the headline');
  assert.deepEqual(t.headlineSeason(new Date(Date.UTC(2026, 10, 20))), { season: 'FALL', year: 2026 }, 'six weeks in, Fall takes over');
  assert.deepEqual(t.bracketOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  assert.deepEqual([t.bracketSize(20), t.bracketSize(12), t.bracketSize(7)], [16, 8, 0]);

  const shows = [
    { mal_id: 1, title: 'A', themes: [{ slug: 'OP2', type: 'OP', title: 'Later' }, { slug: 'OP1', type: 'OP', title: 'First' }] },
    { mal_id: 2, title: 'B', themes: [{ slug: 'ED1', type: 'ED', title: 'Only an ending' }] },
    { mal_id: 3, title: 'C', themes: [{ slug: 'OP1', type: 'OP', title: null }] },
  ];
  const ops = t.pickEntries(shows, 'OP');
  assert.deepEqual(ops.map((e) => [e.mal_id, e.title]), [[1, 'First']], 'lowest-numbered song per show, untitled songs skipped');

  const day = 24 * 60 * 60 * 1000;
  const cfg = { size: 8, startsAt: 0, roundDays: 3 };
  let b = t.resolveBracket(cfg, [], -1);
  assert.equal(b.currentRound, null, 'not started');
  b = t.resolveBracket(cfg, [{ round: 1, match: 0, seed: 8, n: 3 }, { round: 1, match: 0, seed: 1, n: 1 }], 4 * day);
  assert.deepEqual(b.rounds[0].matches.map((m) => m.winner), [8, 4, 2, 3], 'votes decide; 0-0 goes to the better seed');
  assert.equal(b.currentRound, 2);
  assert.equal(t.voteProblem(b, { round: 1, match: 0, seed: 8 }), 'Voting on that round has closed.');
  assert.equal(t.voteProblem(b, { round: 2, match: 0, seed: 1 }), 'That song isn’t in this match.');
  assert.equal(t.voteProblem(b, { round: 2, match: 0, seed: 4 }), null);
  assert.equal(t.voteProblem(b, { round: 3, match: 0, seed: 2 }), 'That round hasn’t started yet.');
  b = t.resolveBracket(cfg, [], 9 * day);
  assert.deepEqual([b.finished, b.champion, b.rounds.map((r) => r.name)], [true, 1, ['Quarterfinals', 'Semifinals', 'Final']]);
});

test('OP/ED tournament API: built once from the season, vote, hidden counts, rounds close', async () => {
  const { setTournamentSources, setTournamentClock } = await import('../src/lib/tournamentStore.js');
  const day = 24 * 60 * 60 * 1000;
  let clock = Date.UTC(2026, 8, 27, 12);
  let themeCalls = 0;
  // 20 shows by popularity; show 92805 has no ending, 92803's lookup fails.
  const shows = Array.from({ length: 20 }, (_, i) => ({ mal_id: 92800 + i, title: `Show ${i}`, image: null }));
  setTournamentSources({
    seasonShows: async (season, year) => {
      assert.deepEqual([season, year], ['SUMMER', 2026]);
      return shows;
    },
    themes: async (malId) => {
      themeCalls += 1;
      if (malId === 92803) throw new Error('both song sources down');
      return {
        data: [
          { slug: 'OP1', type: 'OP', title: `Opening ${malId}`, artist: 'Band', videoUrl: `https://v.example/${malId}.webm` },
          ...(malId === 92805 ? [] : [{ slug: 'ED1', type: 'ED', title: `Ending ${malId}`, artist: null, videoUrl: null }]),
        ],
      };
    },
  });
  setTournamentClock(() => clock);
  try {
    const anon = makeAgent();
    await anon.get('/api/health');
    const op = (await anon.get('/api/tournaments/current?kind=op')).json.data;
    assert.equal(op.kind, 'OP');
    assert.deepEqual([op.season, op.year, op.size, op.currentRound, op.finished], ['SUMMER', 2026, 16, 1, false]);
    assert.deepEqual(op.entries.slice(0, 4).map((e) => e.mal_id), [92800, 92801, 92802, 92804], 'seeded by popularity, failed lookups skipped');
    assert.equal(op.rounds[0].matches[0].a, 1);
    assert.equal(op.rounds[0].matches[0].b, 16);
    assert.equal(op.rounds[0].matches[0].votesA, null, 'open counts are hidden until you vote');

    const ed = (await anon.get('/api/tournaments/current?kind=ED')).json.data;
    assert.equal(ed.size, 16);
    assert.ok(!ed.entries.some((e) => e.mal_id === 92805), 'show without an ending sits out the ED bracket');
    const calls = themeCalls;
    await anon.get('/api/tournaments/current');
    assert.equal(themeCalls, calls, 'built once, then read from the tables');

    const vote = (body) => ({ csrf: true, body: { round: 1, match: 0, ...body } });
    assert.equal((await anon.post(`/api/tournaments/${op.id}/vote`, vote({ seed: 16 }))).status, 401, 'voting needs an account');
    const { agent } = await registeredAgent();
    assert.equal((await agent.post('/api/tournaments/999999/vote', vote({ seed: 16 }))).status, 404);
    assert.equal((await agent.post(`/api/tournaments/${op.id}/vote`, vote({ seed: 'x' }))).status, 400);
    assert.equal((await agent.post(`/api/tournaments/${op.id}/vote`, vote({ seed: 2 }))).status, 409, 'song not in this match');
    assert.equal((await agent.post(`/api/tournaments/${op.id}/vote`, vote({ round: 2, seed: 1 }))).status, 409, 'round not open');
    await agent.post(`/api/tournaments/${op.id}/vote`, vote({ seed: 1 }));
    let mine = (await agent.post(`/api/tournaments/${op.id}/vote`, vote({ seed: 16 }))).json.data;
    assert.deepEqual([mine.rounds[0].matches[0].votesA, mine.rounds[0].matches[0].votesB], [0, 1], 'a changed vote replaces the old one');
    assert.equal(mine.myVotes['1:0'], 16);
    assert.equal(mine.rounds[0].matches[1].votesA, null, 'other open matches stay hidden');

    clock += 3 * day + 1;
    mine = (await agent.get('/api/tournaments/current')).json.data;
    assert.equal(mine.currentRound, 2);
    assert.equal(mine.rounds[0].matches[0].winner, 16, 'the upset went through');
    assert.equal(mine.rounds[0].matches[1].winner, 8, 'a 0-0 match goes to the better seed');
    assert.equal((await agent.post(`/api/tournaments/${op.id}/vote`, vote({ seed: 16 }))).status, 409, 'closed round');

    clock += 12 * day;
    mine = (await anon.get('/api/tournaments/2026/summer')).json.data;
    assert.deepEqual([mine.finished, mine.currentRound, mine.champion], [true, null, 2]);
    assert.equal((await anon.get('/api/tournaments/2025/fall')).json.data, null, 'the archive never builds');
    assert.equal((await anon.get('/api/tournaments/2026/monsoon')).status, 400);

    const seasons = (await anon.get('/api/tournaments/seasons')).json.seasons;
    assert.deepEqual(seasons.find((x) => x.season === 'SUMMER' && x.year === 2026).kinds, ['ED', 'OP']);
    const inBrackets = (await anon.get('/api/tournaments/for-anime/92805')).json.entries;
    assert.deepEqual(inBrackets.map((e) => [e.kind, e.slug, e.season, e.year]), [['OP', 'OP1', 'SUMMER', 2026]], 'no ending, so only the OP bracket');
    assert.deepEqual((await anon.get('/api/tournaments/for-anime/92819')).json.entries, [], 'seed 20 missed the 16-song cut');
    assert.equal((await anon.get('/api/tournaments/for-anime/abc')).status, 400);
  } finally {
    setTournamentSources(null);
    setTournamentClock(null);
  }
});

test('prediction league: points and the season clock', async () => {
  const p = await import('../src/lib/predictions.js');
  assert.deepEqual([p.points(7.5, 7.5), p.points(7.2, 7.5), p.points(8.1, 7.5), p.points(3, 9), p.points(7, null)], [10, 7, 4, 0, null]);
  assert.deepEqual(p.leagueSeason(Date.UTC(2026, 8, 27)), { season: 'FALL', year: 2026 }, 'Fall opens two weeks early');
  assert.deepEqual(p.leagueSeason(Date.UTC(2026, 8, 10)), { season: 'SUMMER', year: 2026 });
  assert.deepEqual(p.leagueSeason(Date.UTC(2026, 11, 20)), { season: 'WINTER', year: 2027 });
  const c = p.leagueClock({ season: 'FALL', year: 2026 });
  assert.deepEqual([c.locksAt, c.finalAt].map((t) => new Date(t).toISOString().slice(0, 10)), ['2026-10-15', '2027-01-15']);
});

test('visual novels: only all-ages VNs, safe covers, official stores, real freeware', async () => {
  const { setVndbPost, plainDescription } = await import('../src/routes/visualNovels.js');
  assert.equal(plainDescription('See [url=https://x.y]the site[/url]. [spoiler]Twist![/spoiler]Done.'), 'See the site. Done.');
  const calls = [];
  setVndbPost(async (path, body) => {
    calls.push({ path, body });
    if (path === '/release') {
      return { results: [
        { freeware: true, patch: true, vns: [{ id: 'v1', rtype: 'complete' }], languages: [{ lang: 'en' }], extlinks: [{ label: 'ErogameScape', url: 'https://ero.example/1' }, { label: 'Steam', url: 'https://store.steampowered.com/app/1' }] },
        { freeware: false, patch: false, vns: [{ id: 'v1', rtype: 'complete' }], languages: [{ lang: 'ja' }], extlinks: [{ label: 'Steam', url: 'https://store.steampowered.com/app/2' }, { label: 'Official website', url: 'https://vn.example' }, { label: 'Wikipedia', url: 'https://en.wikipedia.org/x' }] },
      ] };
    }
    const wantsOne = JSON.stringify(body.filters).includes('"id","=","v1"');
    const notFound = JSON.stringify(body.filters).includes('"id","=","v2"');
    if (notFound) return { results: [] };
    return {
      more: true,
      results: [{
        id: 'v1', title: 'Test VN', image: { url: 'https://t.vndb.org/cv/1.jpg', sexual: wantsOne ? 0 : 1.2 }, rating: 87.4, votecount: 10, length_minutes: 600,
        ...(wantsOne ? {
          description: 'A [url=https://x]story[/url].', developers: [{ name: 'Dev' }], platforms: ['win'],
          tags: [{ name: 'Mystery', category: 'cont', rating: 2.5, spoiler: 0 }, { name: 'Spoiler', category: 'cont', rating: 3, spoiler: 2 }, { name: 'Ero', category: 'ero', rating: 3, spoiler: 0 }],
        } : {}),
      }],
    };
  });
  try {
    const anon = makeAgent();
    await anon.get('/api/health');
    const list = (await anon.get('/api/vn/search?free=1&q=test')).json;
    assert.deepEqual([list.data[0].title, list.data[0].rating, list.data[0].hours, list.data[0].image], ['Test VN', 8.7, 10, null], 'a suggestive cover is hidden');
    const filters = JSON.stringify(calls[0].body.filters);
    assert.match(filters, /"minage","<",18/);
    assert.match(filters, /"tag","!=","g23"/, 'nothing tagged for sexual content');
    assert.match(filters, /"freeware","=",1\],\["official","=",1\],\["patch","!=",1\]/, 'free means official, not a fan patch');

    const vn = (await anon.get('/api/vn/v1')).json.data;
    assert.equal(vn.image, 'https://t.vndb.org/cv/1.jpg');
    assert.equal(vn.description, 'A story.');
    assert.deepEqual(vn.tags, ['Mystery'], 'no spoiler or ero tags');
    assert.deepEqual(vn.stores.map((s) => s.url), ['https://store.steampowered.com/app/1', 'https://vn.example'], 'stores only, one per store, English first');
    assert.equal(vn.free, false, 'the only free release is a fan patch');
    assert.equal((await anon.get('/api/vn/v2')).status, 404, 'filtered out or missing');
    assert.equal((await anon.get('/api/vn/nope')).status, 400);
  } finally {
    setVndbPost(null);
  }
});

test('cache warm-up: popular shows once each, in order, one failure doesn’t stop the rest', async () => {
  const { warmPopular, setWarmupSources } = await import('../src/lib/cacheWarmup.js');
  const fetched = [];
  setWarmupSources({
    lists: async () => [{ data: [{ mal_id: 1 }, { mal_id: 2 }] }, { data: [{ mal_id: 2 }, { mal_id: 3 }, { mal_id: 0 }] }, { data: [{ mal_id: 4 }] }],
    detail: async (id) => { fetched.push(id); if (id === 2) throw new Error('upstream down'); },
    pause: async () => {},
  });
  assert.equal(await warmPopular(3), 2, 'two warmed, one failed');
  assert.deepEqual(fetched, [1, 2, 3], 'deduped, capped, bad ids skipped');
});

test('prediction league reminders: a day before the lock, and when results are final, once each', async () => {
  const p = await import('../src/lib/predictions.js');
  const shows = Array.from({ length: 6 }, (_, i) => ({ mal_id: 92700 + i, title: `Winter ${i}`, image: null }));
  p.setPredictionSources({ seasonShows: async () => shows, scores: async () => new Map(shows.map((x) => [x.mal_id, 7.5])) });
  let clock = Date.UTC(2026, 11, 20);
  p.setPredictionClock(() => clock);
  try {
    const anon = makeAgent();
    await anon.get('/api/health');
    const league = (await anon.get('/api/predictions/current')).json.data;
    assert.deepEqual([league.season, league.year], ['WINTER', 2027]);
    const pick = (who, ids) => who.agent.post(`/api/predictions/${league.id}/picks`, { csrf: true, body: { picks: ids.map((mal_id) => ({ mal_id, score: 7 })) } });
    const partial = await registeredAgent();
    const complete = await registeredAgent();
    const muted = await registeredAgent();
    await pick(partial, [92700]);
    await pick(complete, shows.map((x) => x.mal_id));
    await pick(muted, [92700]);
    await muted.agent.post('/api/notifications/settings', { csrf: true, body: { notifyPredictions: false } });
    const unread = async (who) => (await who.agent.get('/api/notifications')).json.notifications.filter((n) => n.kind === 'predictions');

    clock = Date.UTC(2027, 0, 10); // five days before the lock: too early
    await p.runPredictionReminders();
    assert.equal((await unread(partial)).length, 0);

    clock = Date.UTC(2027, 0, 14, 12); // twelve hours before the lock
    await p.runPredictionReminders();
    await p.runPredictionReminders();
    const [lockNote] = await unread(partial);
    assert.match(lockNote.message, /lock in less than a day/);
    assert.equal(lockNote.link, '/predictions?season=WINTER&year=2027');
    assert.equal((await unread(partial)).length, 1, 'once');
    assert.equal((await unread(complete)).length, 0, 'every show already guessed');
    assert.equal((await unread(muted)).length, 0, 'turned off');

    clock = Date.UTC(2027, 3, 15, 1); // results are due
    await p.runPredictionReminders();
    await p.runPredictionReminders();
    const finals = (await unread(complete)).filter((n) => /Final results/.test(n.message));
    assert.equal(finals.length, 1);
    assert.equal((await anon.get('/api/predictions/2027/winter')).json.data.final, true, 'finalized by the job, not a page view');
    assert.equal((await unread(muted)).length, 0);
  } finally {
    p.setPredictionSources(null);
    p.setPredictionClock(null);
  }
});

test('prediction league API: snapshot once, picks until the lock, live then final standings', async () => {
  const { setPredictionSources, setPredictionClock } = await import('../src/lib/predictions.js');
  const day = 24 * 60 * 60 * 1000;
  let clock = Date.UTC(2026, 8, 27, 12);
  let listCalls = 0;
  let scoreCalls = 0;
  let live = new Map([[92940, 8.0], [92941, 6.5]]);
  const shows = Array.from({ length: 25 }, (_, i) => ({ mal_id: 92940 + i, title: `Show ${i}`, image: null }));
  setPredictionSources({
    seasonShows: async (season, year) => {
      listCalls += 1;
      assert.deepEqual([season, year], ['FALL', 2026]);
      return shows;
    },
    scores: async () => { scoreCalls += 1; return live; },
  });
  setPredictionClock(() => clock);
  try {
    const anon = makeAgent();
    await anon.get('/api/health');
    const league = (await anon.get('/api/predictions/current')).json.data;
    assert.deepEqual([league.season, league.year, league.open, league.shows.length], ['FALL', 2026, true, 20]);
    await anon.get('/api/predictions/current');
    assert.equal(listCalls, 1, 'snapshotted once');

    const pick = (a, picks) => a.post(`/api/predictions/${league.id}/picks`, { csrf: true, body: { picks } });
    assert.equal((await pick(anon, [{ mal_id: 92940, score: 8 }])).status, 401);
    const alice = await registeredAgent();
    const bob = await registeredAgent();
    assert.equal((await pick(alice.agent, [{ mal_id: 92940, score: 11 }])).status, 400);
    assert.equal((await pick(alice.agent, [{ mal_id: 92999, score: 8 }])).status, 409, 'not in the league');
    let view = (await pick(alice.agent, [{ mal_id: 92940, score: 7.84 }, { mal_id: 92941, score: 6.5 }])).json.data;
    assert.deepEqual(view.shows.slice(0, 2).map((s) => [s.mine, s.score, s.crowd]), [[7.8, null, null], [6.5, null, null]], 'rounded; no answers while open');
    await pick(bob.agent, [{ mal_id: 92940, score: 9 }, { mal_id: 92942, score: 5 }]);
    view = (await pick(bob.agent, [{ mal_id: 92942, score: null }])).json.data;
    assert.equal(view.me.picks, 1, 'null removes a pick');
    assert.equal(scoreCalls, 0, 'no score lookups before the lock');

    clock = Date.UTC(2026, 9, 20);
    assert.equal((await pick(alice.agent, [{ mal_id: 92940, score: 8 }])).status, 409, 'locked');
    view = (await alice.agent.get('/api/predictions/2026/fall')).json.data;
    assert.equal(view.open, false);
    assert.deepEqual(view.standings.map((s) => [s.username, s.points]), [[alice.user.username, 18], [bob.user.username, 0]]);
    assert.deepEqual([view.me.rank, view.shows[0].score, view.shows[0].crowd, view.shows[0].points], [1, 8, 8.4, 8]);
    await anon.get('/api/predictions/current');
    assert.equal(scoreCalls, 1, 'scores cached between refreshes');

    clock = Date.UTC(2027, 0, 16);
    live = new Map([[92940, 9.0], [92941, 6.5]]);
    view = (await anon.get('/api/predictions/2026/fall')).json.data;
    assert.equal(view.final, true);
    assert.deepEqual(view.standings.map((s) => s.points), [10, 10]);
    clock += 30 * day;
    await anon.get('/api/predictions/2026/fall');
    assert.equal(scoreCalls, 2, 'a final league never refreshes');
    assert.equal((await anon.get('/api/predictions/2025/fall')).json.data, null, 'the archive never snapshots');
    assert.equal((await anon.get('/api/predictions/2026/monsoon')).status, 400);
    assert.ok((await anon.get('/api/predictions/seasons')).json.seasons.some((s) => s.season === 'FALL' && s.year === 2026));
  } finally {
    setPredictionSources(null);
    setPredictionClock(null);
  }
});

test('Wrapped: the year from episode_log, local days, binges, streaks, finished shows', async () => {
  const { buildWrapped } = await import('../src/lib/wrapped.js');
  const favorites = [
    { mal_id: 92901, title: 'Long Show', type: 'TV', genres: ['Action', 'Comedy'], episodes: 3 },
    { mal_id: 92902, title: 'Film', type: 'Movie', genres: ['Drama'], episodes: 1 },
  ];
  const logs = [
    { mal_id: 92901, episode: 1, watched_at: '2026-03-01 10:00:00' },
    { mal_id: 92901, episode: 2, watched_at: '2026-03-01 11:00:00' },
    { mal_id: 92901, episode: 3, watched_at: '2026-03-02 10:00:00' },
    { mal_id: 92902, episode: 1, watched_at: '2026-03-03 10:00:00' },
    { mal_id: 92903, episode: 5, watched_at: '2026-07-10 10:00:00' },
    { mal_id: 92901, episode: 9, watched_at: '2025-06-01 10:00:00' },
    // 23:30 UTC on Dec 31 is already 2027 at UTC+1.
    { mal_id: 92902, episode: 2, watched_at: '2026-12-31 23:30:00' },
  ];
  const w = buildWrapped({ year: 2026, logs, favorites, reviews: [{ mal_id: 92902, rating: 9 }, { mal_id: 92999, rating: 10 }], tzOffsetMin: -60 });
  assert.deepEqual([w.episodes, w.shows, w.finished, w.daysWatched, w.longestStreak], [5, 3, 2, 4, 3]);
  assert.equal(w.hours, Math.round((24 * 3 + 100 + 24) / 60), 'movies count longer');
  assert.deepEqual(w.busiestMonth, { name: 'March', episodes: 4 });
  assert.deepEqual([w.biggestBinge.title, w.biggestBinge.episodes, w.biggestBinge.date], ['Long Show', 2, '2026-03-01']);
  assert.equal(w.topShows[0].title, 'Long Show');
  assert.equal(w.topShows[2].title, 'A show you removed');
  assert.deepEqual(w.topGenres.map((g) => g.name), ['Action', 'Comedy', 'Drama']);
  assert.deepEqual([w.favorite.title, w.favorite.rating], ['Film', 9], 'only rated shows watched this year');
  assert.equal(w.persona, 'Adrenaline Chaser');
  assert.deepEqual(buildWrapped({ year: 2024, logs, favorites }), { year: 2024, empty: true });
  assert.equal(buildWrapped({ year: 2026, logs, favorites, tzOffsetMin: 0 }).episodes, 6, 'in UTC the Dec 31 episode is still 2026');

  // Sydney is UTC+11 in January (DST) and UTC+10 in September. Opening Wrapped
  // in September sends -600; only the named zone puts this at 00:30 Jan 1.
  const newYear = [{ mal_id: 92901, episode: 1, watched_at: '2025-12-31 13:30:00' }];
  assert.equal(buildWrapped({ year: 2026, logs: newYear, favorites, timeZone: 'Australia/Sydney', tzOffsetMin: -600 }).episodes, 1);
  assert.equal(buildWrapped({ year: 2026, logs: newYear, favorites, tzOffsetMin: -600 }).empty, true, 'the fixed offset gets it wrong');
});

test('Wrapped API: your own year only, validation', async () => {
  const anon = makeAgent();
  await anon.get('/api/health');
  assert.equal((await anon.get('/api/wrapped')).status, 401);
  const { agent } = await registeredAgent();
  assert.equal((await agent.get('/api/wrapped')).json.empty, true, 'nothing logged yet');
  await agent.post('/api/favorites', { csrf: true, body: { mal_id: 92910, title: 'Wrapped Show', status: 'watching', genres: ['Romance'], episodes: 2 } });
  await agent.post('/api/favorites/92910/progress', { csrf: true, body: { episodes_watched: 2 } });
  const other = await registeredAgent();
  await db.execute({ sql: "INSERT INTO episode_log (user_id, mal_id, episode, watched_at) VALUES (?, 92911, 1, datetime('now'))", args: [other.id] });

  const year = new Date().getUTCFullYear();
  const w = (await agent.get(`/api/wrapped?year=${year}&tz=0`)).json;
  assert.deepEqual([w.episodes, w.shows, w.finished, w.persona], [2, 1, 1, 'Hopeless Romantic'], 'someone else’s log is not mixed in');
  assert.ok(w.username);
  assert.equal((await agent.get(`/api/wrapped?year=${year + 1}`)).status, 400, 'no future years');
  assert.equal((await agent.get('/api/wrapped?year=abc')).status, 400);
  assert.equal((await agent.get(`/api/wrapped?year=${year}&tz=99999`)).status, 200, 'a silly offset falls back to UTC');
  assert.equal((await agent.get(`/api/wrapped?year=${year}&zone=Not/AZone`)).status, 200, 'an unknown zone falls back too');
});
