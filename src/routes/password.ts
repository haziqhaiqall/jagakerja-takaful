// Forgot password (single-use, expiring links) and change password.
// No email provider is connected, so the site never claims an email was sent. With JK_MAIL_PREVIEW=1 (local only)
// the message is shown on /dev/mail, clearly labelled as a preview.
import { Router, type Request } from 'express';
import { flash, hashPassword, requireMemberUser, verifyPassword } from '../auth.ts';
import { config } from '../config.ts';
import { all, get, run, tx } from '../db.ts';
import { fmtDateTimeMY } from '../dates.ts';
import { html } from '../html.ts';
import { sha256, token } from '../ids.ts';
import { page } from '../views/layout.ts';
import { csrfField, errorSummary, input, type Errors } from '../views/ui.ts';

export const passwordRouter = Router();
const RESET_MINUTES = 30;

function validNew(req: Request, b: Record<string, string>): Errors {
  const { t } = req.ctx;
  const e: Errors = {};
  if (String(b.password ?? '').length < 8) e.password = t('v.password_short');
  else if (b.password !== b.password2) e.password2 = t('v.password_match');
  return e;
}

const newFields = (req: Request, e: Errors) => html`
  ${input({ name: 'password', label: req.ctx.t('pw.new'), type: 'password', autocomplete: 'new-password', hint: req.ctx.t('auth.password_hint'), error: e.password, required: true })}
  ${input({ name: 'password2', label: req.ctx.t('auth.password_confirm'), type: 'password', autocomplete: 'new-password', error: e.password2, required: true })}`;

/** Issues a reset link; returns the link (for the preview), or null when the email has no account. */
export function issueReset(email: string, base: string): string | null {
  const u = get<{ id: number; email: string; is_demo: number }>('SELECT id, email, is_demo FROM users WHERE email = ?', email.trim().toLowerCase());
  if (!u || u.is_demo) return null; // shared demo accounts have a published password and reset daily
  const tok = token();
  const now = new Date();
  tx(() => {
    run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', now.toISOString(), u.id); // only the newest link works
    run('INSERT INTO password_resets (user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)',
      u.id, sha256(tok), now.toISOString(), new Date(now.getTime() + RESET_MINUTES * 60_000).toISOString());
  });
  return `${base}/reset-password/${tok}`;
}

const liveReset = (tok: string) => get<{ id: number; user_id: number }>(
  'SELECT id, user_id FROM password_resets WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?', sha256(tok), new Date().toISOString());

passwordRouter.get('/forgot-password', (req, res) => {
  const { t } = req.ctx;
  const body = html`<div class="wrap narrow form-page"><h1>${t('pw.forgot.title')}</h1>
    ${config.mailPreview ? html`<p class="lead">${t('pw.forgot.intro')}</p>
      <form method="post" action="/forgot-password" novalidate>${csrfField(req)}
        ${input({ name: 'email', label: t('auth.email'), type: 'email', autocomplete: 'username', required: true })}
        <div class="actions"><button class="btn btn-primary">${t('pw.forgot.btn')}</button></div></form>`
    : html`<div class="notice notice-warn"><strong>${t('pw.nomail.title')}</strong>${t('pw.nomail.body')}</div>
      <ul><li>${t('pw.nomail.demo')}</li><li>${t('pw.nomail.signed_in')}</li></ul>`}
    <p><a href="/sign-in">${t('pw.back_signin')}</a></p></div>`;
  res.send(page(req, { title: t('pw.forgot.title'), body }));
});

passwordRouter.post('/forgot-password', (req, res) => {
  const { t } = req.ctx;
  if (!config.mailPreview) { res.redirect('/forgot-password'); return; }
  const email = String(req.body.email ?? '');
  const link = issueReset(email, `${req.protocol}://${req.get('host')}`);
  if (link) run('INSERT INTO mail_preview (to_email, subject, body, created_at) VALUES (?, ?, ?, ?)', email.trim().toLowerCase(),
    'Reset your JagaKerja password', `Open this link within ${RESET_MINUTES} minutes to choose a new password. It works once.\n\n${link}\n\nIf you did not ask for this, ignore this message.`, new Date().toISOString());
  // Same answer whether or not the account exists, so the form cannot be used to find accounts.
  const body = html`<div class="wrap narrow form-page"><h1>${t('pw.forgot.title')}</h1>
    <p class="notice notice-sim"><strong>${t('pw.preview.title')}</strong>${t('pw.preview.body')} <a href="/dev/mail">/dev/mail</a></p></div>`;
  res.send(page(req, { title: t('pw.forgot.title'), body }));
});

passwordRouter.get('/dev/mail', (req, res) => {
  if (!config.mailPreview) throw Object.assign(new Error('nf'), { status: 404 });
  const rows = all<{ to_email: string; subject: string; body: string; created_at: string }>('SELECT * FROM mail_preview ORDER BY id DESC LIMIT 20');
  const body = html`<div class="wrap narrow"><h1>Local-only mail preview</h1>
    <p class="notice notice-sim"><strong>Not sent.</strong> No email provider is connected. These messages exist only on this computer for testing.</p>
    ${rows.length ? rows.map((m) => html`<section class="panel"><p class="small muted">To ${m.to_email} · ${fmtDateTimeMY(m.created_at, 'en')}</p><h2>${m.subject}</h2><pre style="white-space:pre-wrap">${m.body}</pre></section>`) : html`<p>No messages.</p>`}</div>`;
  res.send(page(req, { title: 'Mail preview', body }));
});

function resetForm(req: Request, tok: string, e: Errors): string {
  const { t } = req.ctx;
  const body = html`<div class="wrap narrow form-page"><h1>${t('pw.reset.title')}</h1>${errorSummary(t, e)}
    <form method="post" action="/reset-password/${tok}" novalidate>${csrfField(req)}${newFields(req, e)}
      <div class="actions"><button class="btn btn-primary">${t('pw.reset.btn')}</button></div></form></div>`;
  return page(req, { title: t('pw.reset.title'), body });
}

passwordRouter.get('/reset-password/:tok', (req, res) => {
  const tok = String(req.params.tok);
  if (!liveReset(tok)) {
    const { t } = req.ctx;
    res.status(410).send(page(req, { title: t('pw.expired.title'), body: html`<div class="wrap narrow form-page"><h1>${t('pw.expired.title')}</h1><p>${t('pw.expired.body')}</p><p><a class="btn btn-secondary" href="/forgot-password">${t('pw.forgot.title')}</a></p></div>` }));
    return;
  }
  res.send(resetForm(req, tok, {}));
});

passwordRouter.post('/reset-password/:tok', async (req, res) => {
  const tok = String(req.params.tok);
  const e = validNew(req, req.body);
  if (Object.keys(e).length) { res.status(400).send(resetForm(req, tok, e)); return; }
  const hash = await hashPassword(String(req.body.password));
  const ok = tx(() => {
    const r = liveReset(tok);
    if (!r) return false;
    // Marking the link used inside the same transaction makes it single-use even if submitted twice.
    if (!run('UPDATE password_resets SET used_at = ? WHERE id = ? AND used_at IS NULL', new Date().toISOString(), r.id).changes) return false;
    run('UPDATE users SET password_hash = ? WHERE id = ?', hash, r.user_id);
    run('DELETE FROM sessions WHERE user_id = ?', r.user_id); // sign out everywhere
    return true;
  });
  if (!ok) { res.redirect(`/reset-password/${tok}`); return; }
  flash(req, 'success', req.ctx.t('pw.reset.done'));
  res.redirect('/sign-in');
});

// ---------- Change password while signed in ----------

function changeForm(req: Request, e: Errors): string {
  const { t, user } = req.ctx;
  const body = html`<div class="wrap narrow form-page"><h1>${t('pw.change.title')}</h1>
    ${user?.is_demo ? html`<p class="notice">${t('pw.change.demo')}</p>` : html`${errorSummary(t, e)}
    <form method="post" action="/account/password" novalidate>${csrfField(req)}
      ${input({ name: 'current', label: t('pw.current'), type: 'password', autocomplete: 'current-password', error: e.current, required: true })}
      ${newFields(req, e)}
      <div class="actions"><a class="btn btn-secondary" href="/account/profile">${t('px.cancel')}</a><button class="btn btn-primary">${t('pw.change.btn')}</button></div></form>`}</div>`;
  return page(req, { title: t('pw.change.title'), body, area: 'member' });
}

passwordRouter.get('/account/password', requireMemberUser, (req, res) => { res.send(changeForm(req, {})); });

passwordRouter.post('/account/password', requireMemberUser, async (req, res) => {
  const u = get<{ id: number; password_hash: string; is_demo: number }>('SELECT id, password_hash, is_demo FROM users WHERE id = ?', req.ctx.user!.id)!;
  if (u.is_demo) { res.redirect('/account/password'); return; }
  const e = validNew(req, req.body);
  if (!(await verifyPassword(String(req.body.current ?? ''), u.password_hash))) e.current = req.ctx.t('pw.current_wrong');
  if (Object.keys(e).length) { res.status(400).send(changeForm(req, e)); return; }
  run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(String(req.body.password)), u.id);
  run('DELETE FROM sessions WHERE user_id = ? AND id != ?', u.id, req.ctx.sid); // sign out other devices
  flash(req, 'success', req.ctx.t('pw.change.done'));
  res.redirect('/account/profile');
});
