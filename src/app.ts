import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { ROOT, isDemo } from './config.ts';
import { clearFailures, csrfMiddleware, flash, isLocked, recordFailure, saveSession, sessionMiddleware, setCookie, signIn, signOut, verifyPassword } from './auth.ts';
import { get, getDb, run } from './db.ts';
import { fileByPublicId, readStoredFile } from './services/files.ts';
import { errorPage, homePage, howToClaimPage, planPage, signInPage } from './views/public.ts';
import { enrolRouter } from './routes/enrol.ts';
import { memberRouter } from './routes/member.ts';
import { claimsRouter } from './routes/claims.ts';
import { helpRouter } from './routes/help.ts';
import { staffRouter } from './routes/staff.ts';
import { fundRouter } from './routes/fund.ts';
import { passwordRouter } from './routes/password.ts';
import { practiceMiddleware, practiceRouter } from './routes/practice.ts';
import { ROLE_HOME, SEES_EVIDENCE } from './services/workspaces.ts';

/** A same-site path such as /account. Rejects //host and /\host, which browsers treat as other sites. */
const isLocalPath = (p: string) => /^\/(?![\/\\])/.test(p);

export function createApp(): express.Express {
  getDb();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.JK_TRUST_PROXY ? Number(process.env.JK_TRUST_PROXY) : 'loopback');

  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'SAMEORIGIN',
      'Permissions-Policy': 'geolocation=(), microphone=()',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'",
    });
    next();
  });

  app.use(express.static(path.join(ROOT, 'public'), { maxAge: '1h', index: false }));
  app.get('/healthz', (_req, res) => { res.json({ ok: true }); });

  app.use(express.urlencoded({ extended: false, limit: '200kb' }));
  app.use(express.json({ limit: '200kb' }));
  app.use(sessionMiddleware);
  app.use((req, res, next) => {
    // Pages with personal data must not be stored by shared browsers or proxies.
    if (req.ctx.user) res.set('Cache-Control', 'private, no-store');
    next();
  });
  app.use(csrfMiddleware);

  // ---------- Public pages ----------
  app.get('/', (req, res) => { res.send(homePage(req)); });
  app.get('/plan', (req, res) => { res.send(planPage(req)); });
  app.get('/how-to-claim', (req, res) => { res.send(howToClaimPage(req)); });

  app.get('/lang/:code', (req, res) => {
    const code = req.params.code === 'ms' ? 'ms' : 'en';
    setCookie(res, 'jk_lang', code, { httpOnly: false });
    if (req.ctx.user) run('UPDATE users SET lang = ? WHERE id = ?', code, req.ctx.user.id);
    const next = String(req.query.next ?? '/');
    res.redirect(isLocalPath(next) ? next : '/');
  });

  const pref = (name: 'easy' | 'low-data') => (req: Request, res: Response) => {
    const b = req.body as Record<string, string>;
    const on = b.value === '1';
    if (name === 'easy') setCookie(res, 'jk_easy', on ? '1' : '0');
    else setCookie(res, 'jk_lowdata', on ? '1' : '0');
    if (req.ctx.user) run(`UPDATE users SET ${name === 'easy' ? 'easy_read' : 'low_data'} = ? WHERE id = ?`, on ? 1 : 0, req.ctx.user.id);
    const next = String(b.next ?? '/');
    res.redirect(/^\/(?![\/\\])/.test(next) ? next : '/');
  };
  app.post('/prefs/easy', pref('easy'));
  app.post('/prefs/low-data', pref('low-data'));

  // ---------- Member sign-in ----------
  app.get('/sign-in', (req, res) => {
    if (typeof req.query.next === 'string' && isLocalPath(req.query.next)) { req.ctx.data.returnTo = req.query.next; saveSession(req); }
    if (req.ctx.user?.role === 'member') { res.redirect('/account'); return; }
    res.send(signInPage(req));
  });

  app.post('/sign-in', async (req, res) => {
    const { t } = req.ctx;
    const b = req.body as Record<string, string>;
    const email = String(b.email ?? '').trim().toLowerCase();
    if (isLocked(email)) { res.status(429).send(signInPage(req, { email, errors: { _form: t('auth.signin.locked') } })); return; }
    const u = get<{ id: number; password_hash: string; role: string; last_view: string | null }>('SELECT id, password_hash, role, last_view FROM users WHERE email = ?', email);
    if (!u || u.role !== 'member' || !(await verifyPassword(String(b.password ?? ''), u.password_hash))) {
      recordFailure(email);
      res.status(400).send(signInPage(req, { email, errors: { _form: t('auth.signin.bad') } }));
      return;
    }
    clearFailures(email);
    const returnTo = (req.body as Record<string, string>).demo === '1' ? undefined : req.ctx.data.returnTo;
    signIn(req, res, u.id);
    // Return to the view this account used last (Member, Operator or demo family).
    if (u.last_view === 'operator') { res.redirect(ROLE_HOME.officer); return; }
    res.redirect(returnTo && isLocalPath(returnTo) && !returnTo.startsWith('/staff') ? returnTo : '/account');
  });

  app.post('/sign-out', (req, res) => {
    const wasStaff = req.ctx.user?.role === 'staff';
    signOut(req, res);
    res.redirect(wasStaff ? '/staff/sign-in' : '/');
  });

  app.use(practiceRouter);
  app.use(practiceMiddleware);

  // ---------- Private files (evidence) ----------
  // Demo only: the fictional sample discharge notes created by the demo reset, so a phone can download and upload them.
  const SAMPLE_FILES = new Set(['sample-discharge-note.pdf', 'sample-discharge-note-kavin-full.pdf']);
  app.get('/demo/:name', (req, res, next) => {
    const name = String(req.params.name);
    const file = path.join(ROOT, 'sample-documents', name);
    if (!isDemo() || !SAMPLE_FILES.has(name) || !fs.existsSync(file)) { next(); return; }
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
    res.sendFile(file);
  });

  app.get('/files/:pid', (req, res, next) => {
    const u = req.ctx.user;
    const f = fileByPublicId(String(req.params.pid));
    const staffMaySee = u?.role === 'staff' && (!req.ctx.ws || SEES_EVIDENCE.includes(req.ctx.ws.role));
    const allowed = !!u && !!f && (staffMaySee || (req.ctx.member && req.ctx.member.id === f.member_id));
    if (!allowed) { res.status(404); next(Object.assign(new Error('nf'), { status: 404 })); return; }
    res.set({
      'Content-Type': f!.mime,
      'Content-Disposition': `inline; filename="${f!.original_name.replace(/"/g, '')}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; plugin-types application/pdf; frame-ancestors 'self'",
    });
    res.send(readStoredFile(f!));
  });

  app.use(passwordRouter);
  app.use(enrolRouter);
  app.use(memberRouter);
  app.use(claimsRouter);
  app.use(helpRouter);
  app.use(staffRouter);
  app.use(fundRouter);

  app.use((req, res) => { res.status(404).send(errorPage(req, 404)); });

  app.use((err: Error & { status?: number; csrf?: boolean }, req: Request, res: Response, _next: NextFunction) => {
    void _next;
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    if (!req.ctx) { res.status(status).send('Error'); return; }
    if ((req.get('accept') || '').includes('application/json')) {
      res.status(status).json({ ok: false, error: err.csrf ? 'csrf' : 'error', message: err.csrf ? req.ctx.t('err.csrf') : req.ctx.t('err.500') });
      return;
    }
    if (err.csrf) {
      flash(req, 'error', req.ctx.t('err.csrf'));
      const back = req.get('referer');
      res.redirect(back && new URL(back, 'http://x').pathname.startsWith('/') ? new URL(back, 'http://x').pathname : '/');
      return;
    }
    res.status(status).send(errorPage(req, status));
  });

  return app;
}
