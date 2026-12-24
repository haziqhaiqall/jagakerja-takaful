// Private practice workspaces.
// Every Operator account and every "Try lecturer demo" visitor gets one SQLite file of fictional records,
// seeded with the demo families. Requests in Operator or demo-family view run against that file only
// (see withDb in db.ts), so they cannot reach real members, the real staff workspace or anyone else's workspace.

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { all, get, onMain, openDb, run, withDb } from '../db.ts';
import { code, sha256, token } from '../ids.ts';
import { deleteWorkspaceCopy, loadWorkspaceCopy, trackWorkspace, untrackWorkspace, WORKSPACE_DIR } from '../persist.ts';
import { resetDemo } from '../seed.ts';

export type PracticeRole = 'officer' | 'support' | 'finance' | 'manager';
export const PRACTICE_ROLES: PracticeRole[] = ['officer', 'support', 'finance', 'manager'];
export const GUEST_DAYS = 7;

/** The fictional account each view acts as, inside the workspace. */
export const PERSONA_EMAIL: Record<PracticeRole | 'demo', string> = {
  demo: 'siti@jagakerja.demo',
  officer: 'officer@jagakerja.demo',
  support: 'support@jagakerja.demo',
  finance: 'finance@jagakerja.demo',
  manager: 'manager@jagakerja.demo',
};

/** Where each practice role starts. */
export const ROLE_HOME: Record<PracticeRole, string> = {
  officer: '/staff', support: '/staff/support', finance: '/staff/finance', manager: '/staff/manager',
};

/** Which reports each practice role may download. Real staff may download all of them. */
export const ROLE_REPORTS: Record<PracticeRole, string[]> = {
  officer: ['reasons', 'processing'],
  support: ['support'],
  finance: ['contributions', 'payouts', 'qard', 'fees'],
  manager: ['contributions', 'payouts', 'reasons', 'processing', 'qard', 'fees', 'support', 'audit'],
};

/** What each practice role may open or do in the staff workspace (method + path). */
export function roleAllows(role: PracticeRole, method: string, p: string): boolean {
  const get = method === 'GET' || method === 'HEAD';
  const claimPage = /^\/staff\/claims\/[^/]+$/.test(p);
  if (get && p === '/staff/simulator') return true; // illustrative only, open to every practice role
  if (get && p === '/staff/reports') return true;
  const rep = /^\/staff\/reports\/([a-z]+)\.(csv|pdf)$/.exec(p);
  if (rep) return get && ROLE_REPORTS[role].includes(rep[1]);
  switch (role) {
    case 'officer': return p === '/staff' || claimPage || (/^\/staff\/claims\/[^/]+\/[a-z-]+$/.test(p) && !p.endsWith('/payout'));
    case 'support': return /^\/staff\/(support|assistance|slots)(\/|$)/.test(p);
    case 'finance': return (get && (p === '/staff' || p === '/staff/finance' || p === '/staff/fund' || claimPage)) || /^\/staff\/claims\/[^/]+\/payout$/.test(p)
      || p === '/staff/fund/qard' || /^\/staff\/fund\/qard\/[^/]+\/(disburse|repay)$/.test(p);
    case 'manager': return (get && (p === '/staff' || p === '/staff/manager' || p === '/staff/finance' || p === '/staff/fund' || /^\/staff\/support(\/|$)/.test(p) || p === '/staff/assistance'))
      || /^\/staff\/fund\/qard\/[^/]+\/(approve|decline)$/.test(p);
  }
}

/** Roles that may open medical evidence files. */
export const SEES_EVIDENCE: PracticeRole[] = ['officer', 'finance'];

export type WorkspaceRow = { id: string; owner_user_id: number | null; guest_hash: string | null; created_at: string; expires_at: string | null };

const open = new Map<string, DatabaseSync>();
const opening = new Map<string, Promise<DatabaseSync>>();
const MAX_OPEN = 40;

const fileFor = (id: string) => path.join(WORKSPACE_DIR, `${id}.db`);

/** Opens (creating and seeding if new) the workspace's database. */
export function workspaceDb(id: string): Promise<DatabaseSync> {
  const d = open.get(id);
  if (d) { open.delete(id); open.set(id, d); return Promise.resolve(d); }
  let p = opening.get(id);
  if (!p) {
    p = (async () => {
      const file = fileFor(id);
      if (!fs.existsSync(file)) {
        const saved = await loadWorkspaceCopy(id);
        if (saved) { fs.mkdirSync(WORKSPACE_DIR, { recursive: true }); fs.writeFileSync(file, saved); }
      }
      const fresh = !fs.existsSync(file);
      const db = openDb(file);
      if (fresh) await withDb(db, () => resetDemo());
      open.set(id, db);
      trackWorkspace(id, db);
      await evict();
      return db;
    })().finally(() => opening.delete(id));
    opening.set(id, p);
  }
  return p;
}

async function evict(): Promise<void> {
  while (open.size > MAX_OPEN) {
    const [oldest, db] = open.entries().next().value as [string, DatabaseSync];
    open.delete(oldest);
    await untrackWorkspace(oldest);
    db.close();
  }
}

/** Closes every open workspace file (tests and shutdown). */
export function closeWorkspaces(): void {
  for (const db of open.values()) db.close();
  open.clear();
}

/** Replaces the fictional records in a workspace with a fresh copy. Nothing outside the workspace changes. */
export async function resetWorkspace(id: string): Promise<void> {
  const db = await workspaceDb(id);
  await withDb(db, () => resetDemo());
}

// ---------- Rows in the main database ----------

export const ownWorkspace = (userId: number): WorkspaceRow | undefined =>
  onMain(() => get<WorkspaceRow>('SELECT * FROM workspaces WHERE owner_user_id = ?', userId));

export function ensureOwnWorkspace(userId: number): WorkspaceRow {
  return ownWorkspace(userId) ?? onMain(() => {
    const now = new Date().toISOString();
    const id = `w${code(16).toLowerCase()}`;
    run('INSERT INTO workspaces (id, owner_user_id, created_at, last_used_at) VALUES (?, ?, ?, ?)', id, userId, now, now);
    return get<WorkspaceRow>('SELECT * FROM workspaces WHERE id = ?', id)!;
  });
}

/** A new guest workspace. Returns the secret token kept only in the visitor's session. */
export function createGuestWorkspace(): { id: string; secret: string; expiresAt: string } {
  return onMain(() => {
    const now = new Date();
    const id = `g${code(16).toLowerCase()}`;
    const secret = token();
    const expiresAt = new Date(now.getTime() + GUEST_DAYS * 86400000).toISOString();
    run('INSERT INTO workspaces (id, guest_hash, created_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?)', id, sha256(secret), now.toISOString(), expiresAt, now.toISOString());
    return { id, secret, expiresAt };
  });
}

export const guestWorkspace = (secret: string): WorkspaceRow | undefined =>
  onMain(() => get<WorkspaceRow>('SELECT * FROM workspaces WHERE guest_hash = ? AND expires_at > ?', sha256(secret), new Date().toISOString()));

/**
 * Gives a guest workspace to a newly created account. Refuses if the account already has a workspace:
 * two workspaces are never merged.
 */
export function adoptGuestWorkspace(secret: string, userId: number): boolean {
  return onMain(() => {
    if (ownWorkspace(userId)) return false;
    return run('UPDATE workspaces SET owner_user_id = ?, guest_hash = NULL, expires_at = NULL WHERE guest_hash = ? AND expires_at > ?',
      userId, sha256(secret), new Date().toISOString()).changes === 1;
  });
}

/** Removes expired guest workspaces (rows, local files and saved copies). */
export async function deleteExpiredGuests(): Promise<number> {
  const gone = onMain(() => all<{ id: string }>('SELECT id FROM workspaces WHERE guest_hash IS NOT NULL AND expires_at <= ?', new Date().toISOString()));
  for (const { id } of gone) {
    open.get(id)?.close();
    open.delete(id);
    for (const s of ['', '-wal', '-shm']) fs.rmSync(fileFor(id) + s, { force: true });
    await deleteWorkspaceCopy(id);
    onMain(() => run('DELETE FROM workspaces WHERE id = ?', id));
  }
  return gone.length;
}
