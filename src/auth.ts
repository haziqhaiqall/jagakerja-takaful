import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { Request, Response, NextFunction } from 'express';
import { all, get, onMain, run } from './db.ts';
import { config } from './config.ts';
import { sha256, token } from './ids.ts';
import { makeT, type Lang, type Translator } from './i18n.ts';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1 };

export async function hashPassword(pw: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(pw, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, saltB64, hashB64] = stored.split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(pw, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// ---------- Types ----------

export type User = {
  id: number; email: string; role: 'member' | 'staff'; display_name: string; staff_title: string | null;
  lang: Lang; low_data: number; easy_read: number; is_demo: number;
  start_view?: 'member' | 'operator'; last_view?: 'member' | 'operator' | 'demo' | null;
};

export type Member = {
  id: number; user_id: number; full_name: string; phone: string | null; state: string; work_type: string;
  relationship: 'parent' | 'guardian'; enrolled_on: string; certificate_no: string | null;
  remind_upcoming: number; remind_failed: number; remind_coverage_end: number; remind_claims: number; remind_support: number;
};

export type SessionData = {
  eligibility?: Record<string, string>;
  flash?: { kind: 'success' | 'info' | 'error'; text: string }[];
  returnTo?: string;
  /** Which view a signed-in person or guest is using. */
  view?: 'member' | 'operator' | 'demo';
  /** The practice role chosen under "View as" in Operator view. */
  practiceRole?: 'officer' | 'support' | 'finance' | 'manager';
  /** Secret for a "Try lecturer demo" guest workspace. */
  guest?: string;
  /** "Guide me" walkthrough: the current step and the claim it follows. */
  guide?: { step: number; ref: string };
};

/** Set while a request runs inside a private practice workspace. */
export type WorkspaceCtx = {
  id: string;
  guest: boolean;
  expiresAt: string | null;
  view: 'operator' | 'demo';
  role: 'officer' | 'support' | 'finance' | 'manager';
  /** The real person behind the session (null for a guest). */
  owner: User | null;
};

export type Ctx = {
  sid: string;
  csrf: string;
  data: SessionData;
  user: User | null;
  member: Member | null;
  lang: Lang;
  t: Translator;
  lowData: boolean;
  easy: boolean;
  path: string;
  unread: number;
  /** Present inside a practice workspace: user and member are then fictional personas. */
  ws?: WorkspaceCtx;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { ctx: Ctx }
  }
}

// ---------- Cookies ----------

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed cookie */ }
  }
  return out;
}

export function setCookie(res: Response, name: string, value: string, opts: { maxAgeDays?: number; httpOnly?: boolean } = {}): void {
  res.cookie(name, value, {
    httpOnly: opts.httpOnly ?? true,
    sameSite: 'lax',
    secure: config.secureCookies,
    path: '/',
    maxAge: (opts.maxAgeDays ?? 365) * 24 * 3600 * 1000,
  });
}

const SID = 'jk_sid';

// ---------- Sessions ----------

function createSession(res: Response, userId: number | null, data: SessionData = {}): { id: string; csrf: string } {
  return onMain(() => createSessionMain(res, userId, data));
}
function createSessionMain(res: Response, userId: number | null, data: SessionData): { id: string; csrf: string } {
  const tok = token();
  const id = sha256(tok);
  const csrf = token();
  const now = new Date();
  const expires = new Date(now.getTime() + config.sessionDays * 86400000);
  run('INSERT INTO sessions (id, user_id, data, csrf, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    id, userId, JSON.stringify(data), csrf, now.toISOString(), expires.toISOString());
  setCookie(res, SID, tok, { maxAgeDays: config.sessionDays });
  return { id, csrf };
}

export function sessionMiddleware(req: Request, res: Response, next: NextFunction): void {
  const cookies = parseCookies(req.headers.cookie);
  let row: { id: string; user_id: number | null; data: string; csrf: string } | undefined;
  if (cookies[SID]) {
    row = get('SELECT id, user_id, data, csrf FROM sessions WHERE id = ? AND expires_at > ?', sha256(cookies[SID]), new Date().toISOString());
  }
  if (!row) {
    const s = createSession(res, null);
    row = { id: s.id, user_id: null, data: '{}', csrf: s.csrf };
  }
  let data: SessionData = {};
  try { data = JSON.parse(row.data); } catch { data = {}; }

  const user = row.user_id ? get<User>('SELECT id, email, role, display_name, staff_title, lang, low_data, easy_read, is_demo, start_view, last_view FROM users WHERE id = ?', row.user_id) ?? null : null;
  const member = user?.role === 'member' ? get<Member>('SELECT * FROM members WHERE user_id = ?', user.id) ?? null : null;

  let lang: Lang = 'en';
  if (user) lang = user.lang;
  else if (cookies.jk_lang === 'ms' || cookies.jk_lang === 'en') lang = cookies.jk_lang;
  else if (/^ms|,\s*ms/i.test(req.headers['accept-language'] || '')) lang = 'ms';

  const lowData = user ? !!user.low_data : cookies.jk_lowdata === '1';
  const easy = user ? !!user.easy_read : cookies.jk_easy === '1';
  const unread = user ? (get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id)?.n ?? 0) : 0;

  req.ctx = { sid: row.id, csrf: row.csrf, data, user, member, lang, t: makeT(lang, easy), lowData, easy, path: req.path, unread };
  next();
}

export function saveSession(req: Request): void {
  onMain(() => run('UPDATE sessions SET data = ? WHERE id = ?', JSON.stringify(req.ctx.data), req.ctx.sid));
}

export function flash(req: Request, kind: 'success' | 'info' | 'error', text: string): void {
  req.ctx.data.flash = [...(req.ctx.data.flash || []), { kind, text }];
  saveSession(req);
}

export function takeFlash(req: Request): { kind: 'success' | 'info' | 'error'; text: string }[] {
  const f = req.ctx.data.flash || [];
  if (f.length) { delete req.ctx.data.flash; saveSession(req); }
  return f;
}

/** Start an authenticated session. The old session id is discarded (prevents session fixation); eligibility answers carry over. */
export function signIn(req: Request, res: Response, userId: number): void {
  const carry: SessionData = { eligibility: req.ctx.data.eligibility, guest: req.ctx.data.guest };
  onMain(() => run('DELETE FROM sessions WHERE id = ?', req.ctx.sid));
  const s = createSession(res, userId, carry);
  req.ctx.sid = s.id;
  req.ctx.csrf = s.csrf;
  req.ctx.data = carry;
}

export function signOut(req: Request, res: Response): void {
  onMain(() => run('DELETE FROM sessions WHERE id = ?', req.ctx.sid));
  createSession(res, null);
}

export function pruneSessions(): void {
  run('DELETE FROM sessions WHERE expires_at <= ?', new Date().toISOString());
}

// ---------- CSRF ----------

export function checkCsrf(req: Request): boolean {
  const sent = (req.body && typeof req.body === 'object' && (req.body as Record<string, unknown>)._csrf) || req.get('x-csrf-token');
  if (typeof sent !== 'string') return false;
  const a = Buffer.from(sent), b = Buffer.from(req.ctx.csrf);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Rejects state-changing requests without a valid CSRF token. Multipart routes call checkCsrf after parsing. */
export function csrfMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  if ((req.headers['content-type'] || '').startsWith('multipart/form-data')) return next();
  if (checkCsrf(req)) return next();
  res.status(403);
  next(Object.assign(new Error('csrf'), { status: 403, csrf: true }));
}

// ---------- Guards ----------

function wantsJson(req: Request): boolean {
  return (req.get('accept') || '').includes('application/json') || req.xhr;
}

export function requireMemberUser(req: Request, res: Response, next: NextFunction): void {
  const u = req.ctx.user;
  if (!u) {
    if (wantsJson(req)) { res.status(401).json({ error: 'signin' }); return; }
    req.ctx.data.returnTo = req.originalUrl;
    flash(req, 'info', req.ctx.t('auth.need_signin'));
    res.redirect('/sign-in');
    return;
  }
  if (u.role !== 'member') { res.status(403); next(Object.assign(new Error('forbidden'), { status: 403 })); return; }
  next();
}

export function requireEnrolled(req: Request, res: Response, next: NextFunction): void {
  requireMemberUser(req, res, () => {
    if (!req.ctx.member) { res.redirect('/join/parent'); return; }
    next();
  });
}

export function requireStaff(req: Request, res: Response, next: NextFunction): void {
  const u = req.ctx.user;
  if (!u) { res.redirect('/staff/sign-in'); return; }
  if (u.role !== 'staff') { res.status(403); next(Object.assign(new Error('forbidden'), { status: 403 })); return; }
  next();
}

// ---------- Sign-in throttling (per email, in memory) ----------

const attempts = new Map<string, { n: number; until: number }>();
export function isLocked(email: string): boolean {
  const a = attempts.get(email.toLowerCase());
  return !!a && a.n >= 8 && a.until > Date.now();
}
export function recordFailure(email: string): void {
  const k = email.toLowerCase();
  const a = attempts.get(k);
  const until = Date.now() + 15 * 60000;
  attempts.set(k, { n: (a && a.until > Date.now() ? a.n : 0) + 1, until });
}
export function clearFailures(email: string): void { attempts.delete(email.toLowerCase()); }

export function audit(actorUserId: number | null, action: string, entity: string, entityId: string | number, detail?: unknown): void {
  run('INSERT INTO audit_log (actor_user_id, action, entity, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    actorUserId, action, entity, String(entityId), detail === undefined ? null : JSON.stringify(detail), new Date().toISOString());
}

export function userById(id: number): User | undefined {
  return get<User>('SELECT id, email, role, display_name, staff_title, lang, low_data, easy_read, is_demo FROM users WHERE id = ?', id);
}

export function staffUsers(): User[] {
  return all<User>("SELECT id, email, role, display_name, staff_title, lang, low_data, easy_read, is_demo FROM users WHERE role = 'staff'");
}
