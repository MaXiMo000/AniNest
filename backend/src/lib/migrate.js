import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const FILE = /^(\d{3})_[a-z0-9_]+\.sql$/;

// Applies, in order, every migrations/NNN_name.sql not yet recorded in
// schema_migrations. Each file runs in one transaction together with its
// record, so a failing migration leaves nothing half-applied and boot stops.
// Returns the file names it applied.
export async function migrate(db, dir = MIGRATIONS_DIR) {
  await db.execute(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  const files = fs.readdirSync(dir).filter((f) => FILE.test(f)).sort();
  const versions = files.map((f) => Number(FILE.exec(f)[1]));
  if (new Set(versions).size !== versions.length) throw new Error(`Two migrations share a number in ${dir}`);

  const done = new Set((await db.execute('SELECT version FROM schema_migrations')).rows.map((r) => Number(r.version)));
  const applied = [];
  for (const [i, file] of files.entries()) {
    if (done.has(versions[i])) continue;
    // eslint-disable-next-line no-await-in-loop
    const tx = await db.transaction('write');
    try {
      // eslint-disable-next-line no-await-in-loop
      await tx.executeMultiple(fs.readFileSync(path.join(dir, file), 'utf8'));
      // eslint-disable-next-line no-await-in-loop
      await tx.execute({ sql: 'INSERT INTO schema_migrations (version, name) VALUES (?, ?)', args: [versions[i], file] });
      // eslint-disable-next-line no-await-in-loop
      await tx.commit();
    } finally {
      tx.close();
    }
    applied.push(file);
  }
  return applied;
}
