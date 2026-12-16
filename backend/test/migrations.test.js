// Numbered migrations (lib/migrate.js): a fresh database, a database set up
// by the last release before migrations, and a failing migration.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { migrate } from '../src/lib/migrate.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aninest-migrations-'));
const clients = [];
after(() => {
  clients.forEach((c) => c.close());
  fs.rmSync(tmp, { recursive: true, force: true });
});

function freshDb(name) {
  const db = createClient({ url: `file:${path.join(tmp, `${name}.db`)}` });
  clients.push(db);
  return db;
}

// Every table's columns (in order), foreign keys and indexes, so two
// databases can be compared whatever order their objects were created in.
async function schemaOf(db) {
  const tables = (await db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name")).rows;
  const out = {};
  for (const { name } of tables) {
    const q = (sql) => db.execute({ sql, args: [name] }).then((r) => r.rows.map((row) => JSON.stringify(row)));
    /* eslint-disable no-await-in-loop */
    out[name] = {
      columns: await q('SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?) ORDER BY cid'),
      foreignKeys: await q('SELECT "table", "from", "to", on_delete FROM pragma_foreign_key_list(?) ORDER BY "from"'),
      // idx_users_username_nocase is made by db.js after the migrations, best-effort.
      indexes: await q(`SELECT l."unique", l.origin, l.partial, (SELECT group_concat(name, ',') FROM pragma_index_info(l.name)) AS cols
                        FROM pragma_index_list(?) l WHERE l.name != 'idx_users_username_nocase' ORDER BY cols, l.origin`),
    };
    /* eslint-enable no-await-in-loop */
  }
  return out;
}

const versionsOf = async (db) => (await db.execute('SELECT version FROM schema_migrations ORDER BY version')).rows.map((r) => Number(r.version));
const migrationCount = fs.readdirSync(new URL('../src/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).length;

test('a fresh database gets every migration once, and a second run changes nothing', async () => {
  const db = freshDb('fresh');
  const applied = await migrate(db);
  assert.equal(applied.length, migrationCount);
  assert.equal(applied[0], '001_baseline.sql');
  assert.deepEqual(await migrate(db), []);
  assert.equal((await versionsOf(db)).length, migrationCount);
});

test('a database set up by the release before migrations is adopted without changes or data loss', async () => {
  const legacy = freshDb('legacy');
  await legacy.executeMultiple(fs.readFileSync(new URL('./fixtures/schema-before-migrations.sql', import.meta.url), 'utf8'));
  await legacy.execute("INSERT INTO users (username, email, password_hash, is_admin) VALUES ('rin', 'rin@example.com', 'x', 1)");
  await legacy.execute("INSERT INTO favorites (user_id, mal_id, title, status) VALUES (1, 5114, 'Fullmetal Alchemist: Brotherhood', 'completed')");

  await migrate(legacy);
  const fresh = freshDb('fresh-compare');
  await migrate(fresh);

  assert.deepEqual(await versionsOf(legacy), await versionsOf(fresh));
  assert.deepEqual(await schemaOf(legacy), await schemaOf(fresh));
  const kept = (await legacy.execute('SELECT u.username, u.is_admin, f.status FROM users u JOIN favorites f ON f.user_id = u.id')).rows[0];
  assert.deepEqual({ ...kept }, { username: 'rin', is_admin: 1, status: 'completed' });
});

test('a failing migration leaves nothing behind and stops boot', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'bad-'));
  fs.writeFileSync(path.join(dir, '001_first.sql'), 'CREATE TABLE a (id INTEGER PRIMARY KEY);');
  fs.writeFileSync(path.join(dir, '002_broken.sql'), 'CREATE TABLE b (id INTEGER PRIMARY KEY);\nINSERT INTO missing_table VALUES (1);');
  const db = freshDb('broken');
  await assert.rejects(migrate(db, dir), /missing_table/);
  assert.deepEqual(await versionsOf(db), [1]);
  const tables = (await db.execute("SELECT name FROM sqlite_master WHERE name IN ('a', 'b')")).rows.map((r) => r.name);
  assert.deepEqual(tables, ['a'], 'the half-run migration was rolled back');
});

test('two migrations with the same number are refused', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'dup-'));
  fs.writeFileSync(path.join(dir, '001_one.sql'), 'SELECT 1;');
  fs.writeFileSync(path.join(dir, '001_two.sql'), 'SELECT 2;');
  await assert.rejects(migrate(freshDb('dup'), dir), /share a number/);
});
