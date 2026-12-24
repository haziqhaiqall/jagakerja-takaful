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
import type { DatabaseSync } from 'node:sqlite';
import { mainDb } from './db.ts';

const SAVE_EVERY_MS = 5000;
let pool: pg.Pool | null = null;
let savedAtChanges = -1;
let saving: Promise<void> | null = null;
/** Open practice workspaces and the change count at their last upload. */
const workspaces = new Map<string, { db: DatabaseSync; saved: number }>();

export const persistenceEnabled = () => !!process.env.DATABASE_URL?.trim();

/**
 * Accepts the plain address and also what is easy to paste by mistake: quotes, spaces,
 * or the whole psql command (psql 'postgresql://...'). Never prints the value, which contains a password.
 */
export function connectionString(raw = process.env.DATABASE_URL ?? ''): string {
  const m = raw.match(/postgres(?:ql)?:\/\/[^\s'"]+/);
  if (!m) throw new Error('DATABASE_URL is set but does not contain a connection string starting with postgresql://. Copy the connection string from Neon and paste it again.');
  // Supabase shows the address with a [YOUR-DATABASE-PASSWORD] placeholder: the password can then live in its own
  // setting (DATABASE_PASSWORD), so nobody has to edit a long line by hand.
  const pw = process.env.DATABASE_PASSWORD ?? '';
  const cs = m[0].replace(/\[YOUR(?:-DATABASE)?-PASSWORD\]/, () => encodeURIComponent(pw));
  // Describe the address without the password, so a wrong paste can be spotted in the logs.
  let host = '', db = '', user = '', pwLen = 0, params: string[] = [];
  try {
    const u = new URL(cs);
    host = u.hostname; db = u.pathname.replace(/^\//, ''); user = u.username; pwLen = decodeURIComponent(u.password).length;
    params = [...u.searchParams.keys()];
  } catch { /* reported below */ }
  const text = raw.trim();
  console.log(`DATABASE_URL check: ${text.length} characters, ${text.split(/\r?\n/).length} line(s), address starts at character ${raw.indexOf(cs)}; user "${user}", password ${pwLen} characters, server "${host}", database "${db}", options [${params.join(', ')}]`);
  if (!host || /^\.+$/.test(host) || /[…*]/.test(host)) {
    throw new Error('DATABASE_URL does not contain a complete server name . Copy the whole connection string with its Copy button and paste it again.');
  }
  return cs;
}

export const WORKSPACE_DIR = path.join(path.dirname(config.dbPath), 'workspaces');

function removeLocalFiles(): void {
  fs.rmSync(WORKSPACE_DIR, { recursive: true, force: true });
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
  await pool.query('CREATE TABLE IF NOT EXISTS jagakerja_workspace (id TEXT PRIMARY KEY, data BYTEA NOT NULL, saved_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const r = await pool.query<{ data: Buffer }>('SELECT data FROM jagakerja_snapshot WHERE id = 1');
  fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  removeLocalFiles();
  if (!r.rows[0]) {
    // Moving to a new online database (e.g. Supabase): copy the data across once from the old one.
    const old = process.env.OLD_DATABASE_URL?.trim();
    if (!old) return 'none';
    const from = new pg.Pool({ connectionString: connectionString(old), max: 1, connectionTimeoutMillis: 20000 });
    try {
      const o = await from.query<{ data: Buffer }>('SELECT data FROM jagakerja_snapshot WHERE id = 1');
      if (!o.rows[0]) return 'none';
      await pool.query('INSERT INTO jagakerja_snapshot (id, data) VALUES (1, $1) ON CONFLICT (id) DO NOTHING', [o.rows[0].data]);
      const ws = await from.query<{ id: string; data: Buffer }>("SELECT id, data FROM jagakerja_workspace").catch(() => ({ rows: [] as { id: string; data: Buffer }[] }));
      for (const w of ws.rows) await pool.query('INSERT INTO jagakerja_workspace (id, data) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING', [w.id, w.data]);
      fs.writeFileSync(config.dbPath, o.rows[0].data);
      console.log('Copied the saved data from OLD_DATABASE_URL into the new online database.');
      return 'restored';
    } finally { await from.end().catch(() => {}); }
  }
  fs.writeFileSync(config.dbPath, r.rows[0].data);
  return 'restored';
}

/** Uploads a copy if anything changed since the last upload. Safe to call often. */
export function saveNow(): Promise<void> {
  if (!pool) return Promise.resolve();
  if (saving) return saving;
  saving = (async () => {
    const main = mainDb();
    const changes = changeCount(main);
    if (changes !== savedAtChanges) {
      await pool!.query(
        'INSERT INTO jagakerja_snapshot (id, data, saved_at) VALUES (1, $1, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, saved_at = now()',
        [copyOf(main)],
      );
      savedAtChanges = changes;
    }
    for (const [id, w] of workspaces) {
      const c = changeCount(w.db);
      if (c === w.saved) continue;
      await pool!.query(
        'INSERT INTO jagakerja_workspace (id, data, saved_at) VALUES ($1, $2, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, saved_at = now()',
        [id, copyOf(w.db)],
      );
      w.saved = c;
    }
  })()
    .catch((e) => { console.error('Could not save the database online; will try again.', e); })
    .finally(() => { saving = null; });
  return saving;
}

const changeCount = (d: DatabaseSync) => Number((d.prepare('SELECT total_changes() AS c').get() as { c: number }).c);

/** A consistent copy of a database file, taken while it stays in use. */
function copyOf(d: DatabaseSync): Buffer {
  const tmp = path.join(path.dirname(config.dbPath), `copy-${process.pid}-${Date.now()}.db`);
  d.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  try { return fs.readFileSync(tmp); } finally { fs.rmSync(tmp, { force: true }); }
}

/** Practice workspaces: track an open one for saving; fetch or delete its saved copy. */
export function trackWorkspace(id: string, db: DatabaseSync): void {
  workspaces.set(id, { db, saved: -1 });
}
export async function untrackWorkspace(id: string): Promise<void> {
  await saveNow();
  workspaces.delete(id);
}
export async function loadWorkspaceCopy(id: string): Promise<Buffer | null> {
  if (!pool) return null;
  const r = await pool.query<{ data: Buffer }>('SELECT data FROM jagakerja_workspace WHERE id = $1', [id]);
  return r.rows[0]?.data ?? null;
}
export async function deleteWorkspaceCopy(id: string): Promise<void> {
  workspaces.delete(id);
  if (pool) await pool.query('DELETE FROM jagakerja_workspace WHERE id = $1', [id]);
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
