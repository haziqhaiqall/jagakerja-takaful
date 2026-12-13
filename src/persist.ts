// Keeps the SQLite database safe on hosts whose disk is wiped on every restart (such as Render's free plan).
//
// When DATABASE_URL points at a Postgres database (for example a free Neon database):
//   - on start-up, the last saved copy is downloaded and becomes the local database file;
//   - every few seconds, if anything changed, a consistent copy (VACUUM INTO) is uploaded;
//   - when the host stops the app (SIGTERM / SIGINT), one last copy is uploaded first.
// Uploaded documents live inside the database (table file_blobs), so they are saved too.
// Without DATABASE_URL nothing here runs and the local file is used as before.

import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { config } from './config.ts';
import { getDb } from './db.ts';

const SAVE_EVERY_MS = 5000;
let pool: pg.Pool | null = null;
let savedAtChanges = -1;
let saving: Promise<void> | null = null;

export const persistenceEnabled = () => !!process.env.DATABASE_URL?.trim();

/**
 * Accepts the plain address and also what is easy to paste by mistake: quotes, spaces,
 * or the whole psql command (psql 'postgresql://...'). Never prints the value, which contains a password.
 */
export function connectionString(raw = process.env.DATABASE_URL ?? ''): string {
  const m = raw.match(/postgres(?:ql)?:\/\/[^\s'"]+/);
  if (!m) throw new Error('DATABASE_URL is set but does not contain a connection string starting with postgresql://. Copy the connection string from Neon and paste it again.');
  return m[0];
}

function removeLocalFiles(): void {
  for (const suffix of ['', '-wal', '-shm', '.snapshot']) {
    try { fs.unlinkSync(config.dbPath + suffix); } catch { /* not there */ }
  }
}

/**
 * Downloads the saved copy before the app opens its database.
 * Throws if the online database cannot be reached, so the app never starts empty and then overwrites good data.
 */
export async function restoreSavedCopy(): Promise<'restored' | 'none' | 'disabled'> {
  if (!persistenceEnabled()) return 'disabled';
  pool = new pg.Pool({ connectionString: connectionString(), max: 2, connectionTimeoutMillis: 20000 });
  await pool.query('CREATE TABLE IF NOT EXISTS jagakerja_snapshot (id INTEGER PRIMARY KEY, data BYTEA NOT NULL, saved_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const r = await pool.query<{ data: Buffer }>('SELECT data FROM jagakerja_snapshot WHERE id = 1');
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  removeLocalFiles();
  if (!r.rows[0]) return 'none';
  fs.writeFileSync(config.dbPath, r.rows[0].data);
  return 'restored';
}

/** Uploads a copy if anything changed since the last upload. Safe to call often. */
export function saveNow(): Promise<void> {
  if (!pool) return Promise.resolve();
  if (saving) return saving;
  saving = (async () => {
    const db = getDb();
    const changes = Number((db.prepare('SELECT total_changes() AS c').get() as { c: number }).c);
    if (changes === savedAtChanges) return;
    const tmp = config.dbPath + '.snapshot';
    try { fs.unlinkSync(tmp); } catch { /* not there */ }
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const data = fs.readFileSync(tmp);
    await pool!.query(
      'INSERT INTO jagakerja_snapshot (id, data, saved_at) VALUES (1, $1, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, saved_at = now()',
      [data],
    );
    savedAtChanges = changes;
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
  })()
    .catch((e) => { console.error('Could not save the database online; will try again.', e); })
    .finally(() => { saving = null; });
  return saving;
}

/** Starts the regular saving and the final save on shutdown. */
export function startSaving(): void {
  if (!pool) return;
  setInterval(() => { void saveNow(); }, SAVE_EVERY_MS).unref();
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal}: saving the database before stopping…`);
    await saveNow();
    await pool?.end().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', () => { void stop('SIGTERM'); });
  process.on('SIGINT', () => { void stop('SIGINT'); });
}
