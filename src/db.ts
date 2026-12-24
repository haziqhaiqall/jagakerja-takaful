import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { MIGRATIONS } from './migrations.ts';

let db: DatabaseSync | null = null;

/**
 * A practice workspace is a separate SQLite file holding only fictional records.
 * While a request runs inside withDb(), every get/all/run/tx goes to that file, so the
 * existing screens work unchanged and can never read or write the real database.
 */
const current = new AsyncLocalStorage<DatabaseSync>();
export const withDb = <T>(d: DatabaseSync, fn: () => T): T => current.run(d, fn);
/** Runs fn against the real (main) database, even inside a practice workspace. */
export const onMain = <T>(fn: () => T): T => current.exit(fn);

export function openDb(file: string): DatabaseSync {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(d);
  return d;
}

export function mainDb(): DatabaseSync {
  return (db ??= openDb(config.dbPath));
}

export function getDb(): DatabaseSync {
  return current.getStore() ?? mainDb();
}

export function closeDb(): void {
  db?.close();
  db = null;
}

export const inWorkspace = (): boolean => current.getStore() !== undefined;

function migrate(d: DatabaseSync): void {
  d.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const done = new Set((d.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]).map((r) => r.version));
  for (const m of MIGRATIONS) {
    if (done.has(m.version)) continue;
    d.exec('BEGIN IMMEDIATE');
    try {
      d.exec(m.sql);
      d.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(m.version, new Date().toISOString());
      d.exec('COMMIT');
    } catch (e) {
      d.exec('ROLLBACK');
      throw e;
    }
  }
}

type P = SQLInputValue | boolean | undefined;
const norm = (params: P[]): SQLInputValue[] => params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : p));

export function get<T>(sql: string, ...params: P[]): T | undefined {
  return getDb().prepare(sql).get(...norm(params)) as T | undefined;
}

export function all<T>(sql: string, ...params: P[]): T[] {
  return getDb().prepare(sql).all(...norm(params)) as T[];
}

export function run(sql: string, ...params: P[]): { changes: number; lastInsertRowid: number } {
  const r = getDb().prepare(sql).run(...norm(params));
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
}

let depth = 0;
/**
 * Run fn inside one write transaction (BEGIN IMMEDIATE takes the write lock up front,
 * so two requests or two processes can never interleave a read-check-write sequence).
 * Nested calls use savepoints.
 */
export function tx<T>(fn: () => T): T {
  const d = getDb();
  if (depth > 0) {
    const sp = `sp${depth}`;
    d.exec(`SAVEPOINT ${sp}`);
    depth++;
    try { const r = fn(); d.exec(`RELEASE ${sp}`); return r; }
    catch (e) { d.exec(`ROLLBACK TO ${sp}`); d.exec(`RELEASE ${sp}`); throw e; }
    finally { depth--; }
  }
  d.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const r = fn();
    d.exec('COMMIT');
    return r;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  } finally {
    depth--;
  }
}
