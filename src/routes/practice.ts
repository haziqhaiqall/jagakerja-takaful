// Member | Operator switch, "View as" practice roles, "Try lecturer demo" guests and practice resets.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { audit, flash, saveSession, type User } from '../auth.ts';
import { get, onMain, run, withDb } from '../db.ts';
import { html } from '../html.ts';
import type { Key } from '../i18n.ts';
import { GUIDE_SHORTCUTS, GUIDE_STEPS, ensureGuideClaim, guideClaimStatus } from '../services/guide.ts';
import { page } from '../views/layout.ts';
import { csrfField } from '../views/ui.ts';
import {
  PERSONA_EMAIL, PRACTICE_ROLES, ROLE_HOME, createGuestWorkspace, ensureOwnWorkspace, guestWorkspace, resetWorkspace, roleAllows, workspaceDb,
  type PracticeRole,
} from '../services/workspaces.ts';

export const practiceRouter = Router();

const isRole = (r: unknown): r is PracticeRole => PRACTICE_ROLES.includes(r as PracticeRole);
const realMember = (req: Request) => (!req.ctx.ws && req.ctx.user?.role === 'member' ? req.ctx.user : req.ctx.ws?.owner ?? null);

function rememberView(req: Request, view: 'member' | 'operator' | 'demo'): void {
  req.ctx.data.view = view;
  saveSession(req);
  const u = realMember(req);
  if (u) onMain(() => run('UPDATE users SET last_view = ? WHERE id = ?', view, u.id));
}

/** Where a view starts. */
const homeFor = (view: 'member' | 'operator' | 'demo', role: PracticeRole) => (view === 'operator' ? ROLE_HOME[role] : '/account');

practiceRouter.get('/try-demo', async (req, res) => {
  const u = realMember(req);
  if (!u) {
    if (req.ctx.user) { res.redirect('/'); return; } // real staff keep their own workspace
    if (!req.ctx.data.guest || !guestWorkspace(req.ctx.data.guest)) req.ctx.data.guest = createGuestWorkspace().secret;
  }
  if (req.query.guide === '1') { await startGuide(req, res); return; }
  rememberView(req, 'demo');
  res.redirect('/account');
});

// ---------- "Guide me" walkthrough ----------

function goTo(req: Request, res: Response, view: 'demo' | 'operator', role: PracticeRole | undefined, url: string): void {
  if (role) req.ctx.data.practiceRole = role;
  rememberView(req, view);
  res.redirect(url);
}

async function startGuide(req: Request, res: Response, step = 0): Promise<void> {
  const ws = await currentWorkspaceId(req);
  if (!ws) { res.redirect('/try-demo?guide=1'); return; }
  const ref = await withDb(await workspaceDb(ws), () => ensureGuideClaim());
  req.ctx.data.guide = { step, ref };
  const s = GUIDE_STEPS[step];
  goTo(req, res, s.view, s.role, s.url(ref));
}

practiceRouter.post('/practice/guide/start', (req, res) => startGuide(req, res));

practiceRouter.post('/practice/guide/step', async (req, res) => {
  const step = Math.min(GUIDE_STEPS.length - 1, Math.max(0, Number(req.body.to) || 0));
  const g = req.ctx.data.guide;
  const ws = await currentWorkspaceId(req);
  // After a reset the walkthrough claim may be gone: make (or find) Siti's claim again instead of a dead end.
  const exists = g && ws && withDb(await workspaceDb(ws), () => guideClaimStatus(g.ref) !== null);
  if (!g || !exists) { await startGuide(req, res, step); return; }
  g.step = step;
  const s = GUIDE_STEPS[step];
  goTo(req, res, s.view, s.role, s.url(g.ref));
});

practiceRouter.post('/practice/guide/shortcut', async (req, res) => {
  const sc = GUIDE_SHORTCUTS.find((s) => s.key === req.body.key);
  if (!sc || !(await currentWorkspaceId(req))) { res.redirect('/'); return; }
  goTo(req, res, sc.view, sc.role, sc.url);
});

practiceRouter.post('/practice/guide/stop', (req, res) => {
  delete req.ctx.data.guide;
  saveSession(req);
  const back = String(req.body.back ?? '');
  res.redirect(back.startsWith('/') && !back.startsWith('//') ? back : '/account');
});

practiceRouter.post('/practice/view', (req, res) => {
  const b = req.body as Record<string, string>;
  const u = realMember(req);
  if (!u && !req.ctx.data.guest) { res.redirect('/'); return; }
  let view = (['member', 'operator', 'demo'] as const).find((v) => v === b.view) ?? 'member';
  if (!u && view === 'member') view = 'demo'; // a guest's Member view is the demo family
  if (isRole(b.role)) req.ctx.data.practiceRole = b.role;
  rememberView(req, view);
  res.redirect(homeFor(view, req.ctx.data.practiceRole ?? 'officer'));
});

practiceRouter.get('/practice/reset', async (req, res) => {
  const ws = await currentWorkspaceId(req);
  if (!ws) { res.redirect('/'); return; }
  const { t } = req.ctx;
  const db = await workspaceDb(ws);
  const n = withDb(db, () => ({
    members: get<{ n: number }>("SELECT COUNT(*) AS n FROM members")!.n,
    claims: get<{ n: number }>("SELECT COUNT(*) AS n FROM claims")!.n,
    contributions: get<{ n: number }>("SELECT COUNT(*) AS n FROM contributions")!.n,
    tickets: get<{ n: number }>("SELECT COUNT(*) AS n FROM tickets")!.n,
  }));
  const body = html`<div class="wrap narrow form-page">
    <h1>${t('px.reset.title')}</h1>
    <p class="lead">${t('px.reset.body')}</p>
    <p>${t('px.reset.list')}</p>
    <ul>${(['members', 'claims', 'contributions', 'tickets'] as const).map((k) => html`<li>${t('px.reset.item', { n: n[k], what: t(`px.reset.${k}` as Key) })}</li>`)}</ul>
    <form method="post" action="/practice/reset">${csrfField(req)}
      <div class="actions"><a class="btn btn-secondary" href="${req.get('referer') && new URL(req.get('referer')!, 'http://x').pathname.startsWith('/') ? new URL(req.get('referer')!, 'http://x').pathname : '/'}">${t('px.cancel')}</a>
      <button class="btn btn-primary">${t('px.reset.confirm')}</button></div></form>
  </div>`;
  res.send(page(req, { title: t('px.reset.title'), body }));
});

practiceRouter.post('/practice/reset', async (req, res) => {
  const ws = await currentWorkspaceId(req);
  if (!ws) { res.redirect('/'); return; }
  await resetWorkspace(ws);
  onMain(() => audit(realMember(req)?.id ?? null, 'practice_reset', 'workspace', ws));
  flash(req, 'success', req.ctx.t('px.reset.done'));
  res.redirect(homeFor(req.ctx.data.view === 'operator' ? 'operator' : 'demo', req.ctx.data.practiceRole ?? 'officer'));
});

async function currentWorkspaceId(req: Request): Promise<string | null> {
  const u = realMember(req);
  if (u) return ensureOwnWorkspace(u.id).id;
  if (req.ctx.data.guest) return guestWorkspace(req.ctx.data.guest)?.id ?? null;
  return null;
}

// ---------- Running a request inside the practice workspace ----------

/** Pages that must always use the real database: signing in, creating an account, switching views. */
const MAIN_ONLY = /^\/(sign-in|sign-out|staff\/sign-in|join\/account|practice\/|try-demo|lang\/|prefs\/|forgot-password|reset-password|account\/password|dev\/mail)/;

export async function practiceMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (MAIN_ONLY.test(req.path)) return next();
  const real = req.ctx.user;
  let wsId: string, guest = false, expiresAt: string | null = null, view: 'operator' | 'demo';
  if (real) {
    if (real.role !== 'member') return next();
    const v = req.ctx.data.view ?? real.last_view ?? 'member';
    if (v === 'member') return next();
    view = v;
    wsId = ensureOwnWorkspace(real.id).id;
  } else if (req.ctx.data.guest) {
    const row = guestWorkspace(req.ctx.data.guest);
    if (!row) {
      delete req.ctx.data.guest; delete req.ctx.data.view;
      flash(req, 'info', req.ctx.t('px.expired'));
      return next();
    }
    wsId = row.id; guest = true; expiresAt = row.expires_at;
    view = req.ctx.data.view === 'operator' ? 'operator' : 'demo';
  } else return next();

  const role = req.ctx.data.practiceRole ?? 'officer';
  const db = await workspaceDb(wsId);
  withDb(db, () => {
    const persona = get<User>('SELECT id, email, role, display_name, staff_title, lang, low_data, easy_read, is_demo FROM users WHERE email = ?', PERSONA_EMAIL[view === 'demo' ? 'demo' : role]);
    if (!persona) { next(new Error(`Practice workspace ${wsId} has no ${view} persona`)); return; }
    req.ctx.ws = { id: wsId, guest, expiresAt, view, role, owner: real };
    req.ctx.user = persona;
    req.ctx.member = persona.role === 'member' ? get('SELECT * FROM members WHERE user_id = ?', persona.id) ?? null : null;
    req.ctx.unread = get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', persona.id)?.n ?? 0;

    if (view === 'operator') {
      if (req.path === '/account' || req.path.startsWith('/account/')) { res.redirect(ROLE_HOME[role]); return; }
      if (req.path.startsWith('/staff') && !roleAllows(role, req.method, req.path)) {
        const { t } = req.ctx;
        const r = t(`px.role.${role}` as Key);
        res.status(403).send(page(req, { title: r, area: 'staff', body: html`<div class="wrap narrow form-page">
          <h1>${t('px.not_allowed', { role: r })}</h1><p class="lead">${t(`px.role.${role}.d` as Key)}</p>
          <div class="actions"><a class="btn btn-primary" href="${ROLE_HOME[role]}">${t('px.go_role_home', { role: r })}</a></div></div>` }));
        return;
      }
    } else if (req.path.startsWith('/staff')) { res.redirect('/account'); return; }
    next();
  });
}

