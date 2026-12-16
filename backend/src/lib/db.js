import { createClient } from '@libsql/client';
import { track } from './tidewatch-metrics.js';
import { logger } from './logger.js';
import { migrate } from './migrate.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Two modes, same client library and same SQL everywhere else in the app:
//  - Local file (dev, tests, or any host with real persistent disk): set
//    DB_PATH, or let it default to backend/data/aninest.db.
//  - Remote Turso (recommended for hosts with no persistent disk, e.g. a
//    free-tier Render web service, which can't attach one at all): set
//    TURSO_DATABASE_URL + TURSO_AUTH_TOKEN and this ignores DB_PATH entirely.
// Turso is only used with NODE_ENV=production, so a local .env that carries
// the production keys can't point dev servers or the test suite at real data.
const isRemote = Boolean(process.env.TURSO_DATABASE_URL) && process.env.NODE_ENV === 'production';
if (process.env.TURSO_DATABASE_URL && !isRemote) {
  logger.warn('TURSO_DATABASE_URL is set but NODE_ENV is not production: using the local database file instead');
}
const localPath = process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'aninest.db');
// A fresh clone has no data folder (it's git-ignored), and SQLite won't create one.
if (!isRemote) fs.mkdirSync(path.dirname(localPath), { recursive: true });
// Windows paths (C:\...) need forward slashes in a file: URL — backslashes
// and the drive-letter colon otherwise confuse the URL parser.
const localFileUrl = `file:${localPath.replace(/\\/g, '/')}`;

export const db = createClient(
  isRemote
    ? { url: process.env.TURSO_DATABASE_URL, authToken: process.env.TURSO_AUTH_TOKEN }
    : { url: localFileUrl },
);

// Tidewatch: time every query for the dashboard's "db" island (durations only, never SQL).
for (const method of ['execute', 'batch', 'executeMultiple']) {
  const original = db[method].bind(db);
  db[method] = (...args) => track('db', 'database', () => original(...args));
}

await db.execute('PRAGMA foreign_keys = ON');

// The schema: numbered files in src/migrations, applied in order (lib/migrate.js).
const applied = await migrate(db);
if (applied.length) logger.info({ applied }, 'database migrations applied');

// Usernames are unique regardless of case, so "Rin" and "rin"
// can't be two different people. Registration checks this too (routes/auth.js);
// the index is the backstop. If older look-alike accounts already exist the
// index can't be built, so boot carries on with the route check alone (which
// is why it isn't a migration: a failing migration stops boot).
try {
  await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON users(username COLLATE NOCASE)');
} catch (err) {
  logger.warn({ err }, 'case-insensitive username index not created: look-alike usernames already exist');
}

// Bootstraps the site owner (or any trusted moderator) into is_admin - there's
// no signup flow for this, on purpose, so it's driven by an env var rather
// than a DB row anyone could flip. Comma-separated usernames, re-applied on
// every boot (idempotent) so promoting/demoting someone is just an env var
// edit + redeploy, not a manual SQL statement against production. Optional:
// an empty/unset ADMIN_USERNAMES simply means nobody is an admin yet, which
// is fine - the YouTube-search-assist and moderation-queue routes just 404
// behind requireAdmin until someone is.
//
// ADMIN_USER_IDS is the safer form: an id can't be claimed by whoever
// registers a name first. With ADMIN_USERNAMES, a listed name that isn't
// registered yet would make its eventual registrant an admin on the next
// boot, so boot logs a warning naming it.
const splitList = (raw) => (raw || '').split(',').map((s) => s.trim()).filter(Boolean);
const adminUsernames = splitList(process.env.ADMIN_USERNAMES);
const adminIds = splitList(process.env.ADMIN_USER_IDS).map(Number).filter((n) => Number.isInteger(n) && n > 0);
// The env lists are the single source of truth for who is an admin, and they
// are reconciled on every boot: listed accounts are granted is_admin, and any
// account that still has it but is no longer listed has it revoked. Without
// that revoke step, removing someone from the list left them an admin forever.
// Usernames match case-insensitively, the same way login resolves them, so a
// capitalisation slip can't silently drop (or, via a look-alike, widen) admin.
// When neither list is set, nothing is touched — an empty config is "no change",
// never "demote every admin", so a misconfigured deploy can't wipe admin access.
if (adminUsernames.length || adminIds.length) {
  const clauses = [];
  const args = [];
  if (adminUsernames.length) {
    clauses.push(`username COLLATE NOCASE IN (${adminUsernames.map(() => '?').join(',')})`);
    args.push(...adminUsernames);
  }
  if (adminIds.length) {
    clauses.push(`id IN (${adminIds.map(() => '?').join(',')})`);
    args.push(...adminIds);
  }
  const isAdmin = clauses.join(' OR ');
  await db.batch([
    { sql: `UPDATE users SET is_admin = 1 WHERE (${isAdmin}) AND is_admin = 0`, args },
    { sql: `UPDATE users SET is_admin = 0 WHERE is_admin = 1 AND NOT (${isAdmin})`, args },
  ], 'write');
  if (adminUsernames.length) {
    const ph = adminUsernames.map(() => '?').join(',');
    const found = await db.execute({ sql: `SELECT username FROM users WHERE username COLLATE NOCASE IN (${ph})`, args: adminUsernames });
    const existing = new Set(found.rows.map((r) => r.username.toLowerCase()));
    const missing = adminUsernames.filter((u) => !existing.has(u.toLowerCase()));
    if (missing.length) {
      logger.warn({ missing }, 'ADMIN_USERNAMES lists names nobody has registered; whoever registers them becomes admin on the next boot. Remove them or use ADMIN_USER_IDS.');
    }
  }
}

export default db;
