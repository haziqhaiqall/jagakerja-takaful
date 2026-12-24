import { Router, type Request, type Response } from 'express';
import { audit, flash, hashPassword, requireMemberUser, saveSession, signIn } from '../auth.ts';
import { get, run, tx } from '../db.ts';
import { fmtDate, isValidDate, nowISO, todayMY } from '../dates.ts';
import { html } from '../html.ts';
import type { Key } from '../i18n.ts';
import { MALAYSIAN_STATES, PLAN, WORK_TYPES, checkEligibility, childAge, rm, type EligibilityAnswers } from '../plan.ts';
import { page } from '../views/layout.ts';
import { signUpPage } from '../views/public.ts';
import { checkbox, csrfField, errorSummary, input, radios, select, stepper, type Errors } from '../views/ui.ts';
import { config } from '../config.ts';
import { adoptGuestWorkspace } from '../services/workspaces.ts';

export const enrolRouter = Router();
const TOTAL = 6;

type Draft = { eligibility?: EligibilityAnswers; parent?: Record<string, string>; child?: Record<string, string> };

function loadDraft(req: Request): Draft {
  const u = req.ctx.user;
  let d: Draft = {};
  if (u?.role === 'member') {
    const row = get<{ data: string }>('SELECT data FROM enrolment_drafts WHERE user_id = ?', u.id);
    if (row) { try { d = JSON.parse(row.data); } catch { d = {}; } }
  }
  if (!d.eligibility && req.ctx.data.eligibility) d.eligibility = req.ctx.data.eligibility as EligibilityAnswers;
  return d;
}

function saveDraft(req: Request, d: Draft): void {
  const u = req.ctx.user;
  if (u?.role === 'member') {
    run(`INSERT INTO enrolment_drafts (user_id, data, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`, u.id, JSON.stringify(d), nowISO());
  }
  // Eligibility answers are not personal records; before sign-in they stay only in the server-side session.
  req.ctx.data.eligibility = d.eligibility as Record<string, string>;
  saveSession(req);
}

const yesNo = (req: Request) => [{ value: 'yes', label: req.ctx.t('common.yes') }, { value: 'no', label: req.ctx.t('common.no') }];

function alreadyMember(req: Request, res: Response): boolean {
  if (req.ctx.member) {
    flash(req, 'info', req.ctx.t('enrol.done_already'));
    res.redirect('/account');
    return true;
  }
  return false;
}

// ---------- Eligibility ----------

enrolRouter.get('/join', (req, res) => { if (!alreadyMember(req, res)) res.redirect('/join/eligibility'); });

function eligibilityStep1(req: Request, a: EligibilityAnswers, errors: Errors, focus: boolean): string {
  const { t } = req.ctx;
  const body = html`<div class="wrap narrow form-page">
    ${stepper(t, 1, TOTAL)}
    <h1 class="reveal" tabindex="-1">${t('elig.step1')}</h1>
    <p class="lead">${t.ez('elig.intro')}</p>
    ${errorSummary(t, errors, { livesInMalaysia: t('elig.q.malaysia'), selfEmployed: t('elig.q.self'), relationship: t('elig.q.rel'), b40: t('elig.q.b40') })}
    <form method="post" action="/join/eligibility?step=1" novalidate>
      ${csrfField(req)}
      ${radios({ name: 'livesInMalaysia', label: t('elig.q.malaysia'), value: a.livesInMalaysia, options: yesNo(req), error: errors.livesInMalaysia })}
      ${radios({ name: 'selfEmployed', label: t('elig.q.self'), hint: t('elig.q.self_hint'), value: a.selfEmployed, options: yesNo(req), error: errors.selfEmployed })}
      ${radios({ name: 'relationship', label: t('elig.q.rel'), value: a.relationship, error: errors.relationship, options: [
        { value: 'parent', label: t('elig.rel.parent') }, { value: 'guardian', label: t('elig.rel.guardian') }, { value: 'neither', label: t('elig.rel.neither') }] })}
      ${radios({ name: 'b40', label: t('elig.q.b40'), hint: t('elig.q.b40_hint'), value: a.b40, error: errors.b40, options: [...yesNo(req), { value: 'unsure', label: t('elig.b40.unsure') }] })}
      <div class="actions"><a class="btn btn-secondary" href="/">${t('common.back')}</a><button class="btn btn-primary">${t('common.continue')}</button></div>
    </form></div>`;
  return page(req, { title: t('elig.title'), body, area: 'flow', assist: true, focusHeading: focus });
}

function eligibilityStep2(req: Request, a: EligibilityAnswers, errors: Errors, focus: boolean): string {
  const { t } = req.ctx;
  const body = html`<div class="wrap narrow form-page">
    ${stepper(t, 2, TOTAL)}
    <h1 class="reveal" tabindex="-1">${t('elig.step2')}</h1>
    ${errorSummary(t, errors)}
    <form method="post" action="/join/eligibility?step=2" novalidate>
      ${csrfField(req)}
      ${input({ name: 'childBirthDate', label: t('elig.q.dob'), hint: t('elig.q.dob_hint', { age: PLAN.maxChildAgeYears }), type: 'date', value: a.childBirthDate, max: todayMY(), error: errors.childBirthDate })}
      <div class="actions"><a class="btn btn-secondary" href="/join/eligibility?step=1">${t('common.back')}</a><button class="btn btn-primary">${t('elig.check')}</button></div>
    </form></div>`;
  return page(req, { title: t('elig.title'), body, area: 'flow', assist: true, focusHeading: focus });
}

enrolRouter.get('/join/eligibility', (req, res) => {
  if (alreadyMember(req, res)) return;
  const a = loadDraft(req).eligibility ?? {};
  const focus = req.query.from === 'step';
  res.send(req.query.step === '2' ? eligibilityStep2(req, a, {}, focus) : eligibilityStep1(req, a, {}, focus));
});

enrolRouter.post('/join/eligibility', (req, res) => {
  const { t } = req.ctx;
  const d = loadDraft(req);
  const a: EligibilityAnswers = { ...(d.eligibility ?? {}) };
  const b = req.body as Record<string, string>;
  const errors: Errors = {};
  if (req.query.step === '2') {
    const dob = String(b.childBirthDate ?? '').trim();
    if (!isValidDate(dob)) errors.childBirthDate = t('v.date');
    else if (dob > todayMY()) errors.childBirthDate = t('v.date_future');
    a.childBirthDate = dob;
    if (Object.keys(errors).length) { res.status(400).send(eligibilityStep2(req, a, errors, false)); return; }
    d.eligibility = a; saveDraft(req, d);
    res.redirect('/join/result');
    return;
  }
  const pick = <T extends string>(k: keyof EligibilityAnswers, allowed: T[]): T | undefined => {
    const v = b[k];
    if (!allowed.includes(v as T)) { errors[k] = t('v.choose'); return undefined; }
    return v as T;
  };
  a.livesInMalaysia = pick('livesInMalaysia', ['yes', 'no']);
  a.selfEmployed = pick('selfEmployed', ['yes', 'no']);
  a.relationship = pick('relationship', ['parent', 'guardian', 'neither']);
  a.b40 = pick('b40', ['yes', 'no', 'unsure']);
  if (Object.keys(errors).length) { res.status(400).send(eligibilityStep1(req, a, errors, false)); return; }
  d.eligibility = a; saveDraft(req, d);
  res.redirect('/join/eligibility?step=2&from=step');
});

const PROBLEM_STEP: Record<string, string> = {
  not_in_malaysia: 'step=1#f-livesInMalaysia', not_self_employed: 'step=1#f-selfEmployed', not_parent: 'step=1#f-relationship',
  not_b40: 'step=1#f-b40', b40_unsure: 'step=1#f-b40', child_too_old: 'step=2#f-childBirthDate', child_not_born: 'step=2#f-childBirthDate', birth_date_invalid: 'step=2#f-childBirthDate',
};

enrolRouter.get('/join/result', (req, res) => {
  if (alreadyMember(req, res)) return;
  const { t, user } = req.ctx;
  const a = loadDraft(req).eligibility;
  if (!a) { flash(req, 'info', t('enrol.need_elig')); res.redirect('/join/eligibility'); return; }
  const r = checkEligibility(a, todayMY());
  const signedIn = user?.role === 'member';
  const body = r.eligible ? html`<div class="wrap narrow form-page">
      <h1 class="reveal" tabindex="-1">✓ ${t('elig.yes.title')}</h1>
      <p class="lead">${t('elig.yes.body', { age: r.childAge ?? 0, amount: rm(PLAN.contributionSen) })}</p>
      <p>${signedIn ? '' : t('elig.yes.next')}</p>
      <div class="actions"><a class="btn btn-secondary" href="/join/eligibility?step=2">${t('common.back')}</a>
        <a class="btn btn-primary" href="${signedIn ? '/join/parent' : '/join/account'}">${signedIn ? t('elig.yes.cta_signed') : t('elig.yes.cta')}</a></div>
    </div>` : html`<div class="wrap narrow form-page">
      <h1 class="reveal" tabindex="-1">${t('elig.no.title')}</h1>
      <p class="lead">${t('elig.no.body')}</p>
      <ul class="ticks crosses">${r.problems.map((p) => html`<li>${t(`elig.p.${p}` as Key, { age: r.childAge ?? 0, max: PLAN.maxChildAgeYears })} <a href="/join/eligibility?${PROBLEM_STEP[p]}">${t('common.edit')}</a></li>`)}</ul>
      <p>${t('elig.no.fix')}</p>
      <div class="actions"><a class="btn btn-primary" href="/join/eligibility?step=1">${t('elig.no.change')}</a><a class="btn btn-secondary" href="/help/assistance">${t('elig.no.help')}</a></div>
    </div>`;
  res.send(page(req, { title: t('elig.title'), body, area: 'flow', assist: true, focusHeading: true }));
});

// ---------- Account ----------

enrolRouter.get('/join/account', (req, res) => {
  if (req.ctx.user?.role === 'member') { res.redirect('/join/parent'); return; }
  res.send(signUpPage(req));
});

enrolRouter.post('/join/account', async (req, res) => {
  const { t } = req.ctx;
  const b = req.body as Record<string, string>;
  const v = { name: String(b.name ?? '').trim(), email: String(b.email ?? '').trim().toLowerCase(), password: String(b.password ?? ''), password2: String(b.password2 ?? '') };
  const errors: Errors = {};
  if (!v.name) errors.name = t('v.required', { field: t('auth.name').toLowerCase() });
  else if (v.name.length > 100) errors.name = t('v.too_long', { n: 100 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) errors.email = t('v.email');
  else if (get('SELECT id FROM users WHERE email = ?', v.email)) errors.email = t('v.email_taken');
  if (v.password.length < 8) errors.password = t('v.password_short');
  else if (v.password !== v.password2) errors.password2 = t('v.password_match');
  const startView = b.start_view === 'operator' ? 'operator' : 'member';
  const saveDemo = b.save_demo === '1' && !!req.ctx.data.guest;
  if (Object.keys(errors).length) { res.status(400).send(signUpPage(req, { values: { name: v.name, email: v.email, start_view: startView, save_demo: saveDemo ? '1' : '' }, errors })); return; }
  const hash = await hashPassword(v.password);
  const isDemo = v.email.endsWith(`@${config.demoEmailDomain}`) ? 1 : 0;
  // A new login never starts cover: members still check eligibility and pay; operators get a private practice workspace.
  const r = run("INSERT INTO users (email, password_hash, role, display_name, lang, is_demo, start_view, last_view, created_at) VALUES (?, ?, 'member', ?, ?, ?, ?, ?, ?)",
    v.email, hash, v.name, req.ctx.lang, isDemo, startView, startView === 'operator' ? 'operator' : saveDemo ? 'demo' : 'member', nowISO());
  const eligibility = req.ctx.data.eligibility;
  const guest = req.ctx.data.guest;
  signIn(req, res, r.lastInsertRowid);
  delete req.ctx.data.guest;
  run('INSERT INTO enrolment_drafts (user_id, data, updated_at) VALUES (?, ?, ?)', r.lastInsertRowid, JSON.stringify({ eligibility, parent: { full_name: v.name } }), nowISO());
  audit(r.lastInsertRowid, 'account_created', 'user', r.lastInsertRowid, { start_view: startView });
  if (saveDemo && guest) {
    const kept = adoptGuestWorkspace(guest, r.lastInsertRowid);
    flash(req, kept ? 'success' : 'info', t(kept ? 'px.save.done' : 'px.save.refused'));
    req.ctx.data.view = 'demo';
    saveSession(req);
    res.redirect('/account');
    return;
  }
  req.ctx.data.view = startView;
  saveSession(req);
  res.redirect(startView === 'operator' ? '/staff' : '/join/parent?from=step');
});

// ---------- Parent details ----------

enrolRouter.use(['/join/parent', '/join/child', '/join/review'], requireMemberUser, (req, res, next) => {
  if (alreadyMember(req, res)) return;
  next();
});

function parentPage(req: Request, v: Record<string, string>, errors: Errors, focus: boolean): string {
  const { t } = req.ctx;
  const body = html`<div class="wrap narrow form-page">
    ${stepper(t, 3, TOTAL)}
    <h1 class="reveal" tabindex="-1">${t('enrol.parent.title')}</h1>
    <p class="lead">${t.ez('enrol.parent.intro')}</p>
    ${errorSummary(t, errors, { work_type: t('enrol.work'), relationship: t('enrol.rel') })}
    <form method="post" action="/join/parent" novalidate>
      ${csrfField(req)}
      ${input({ name: 'full_name', label: t('enrol.full_name'), hint: t('enrol.full_name_hint'), value: v.full_name, autocomplete: 'name', error: errors.full_name, maxlength: 100 })}
      ${input({ name: 'phone', label: t('enrol.phone'), hint: t('enrol.phone_hint'), optionalLabel: t('common.optional'), type: 'tel', value: v.phone, autocomplete: 'tel', inputmode: 'tel', error: errors.phone })}
      ${select({ name: 'state', label: t('enrol.state'), value: v.state, placeholder: t('enrol.state_choose'), options: MALAYSIAN_STATES.map((s) => ({ value: s, label: s })), error: errors.state })}
      ${radios({ name: 'work_type', label: t('enrol.work'), value: v.work_type, error: errors.work_type, options: WORK_TYPES.map((w) => ({ value: w, label: t(`work.${w}` as Key) })) })}
      ${radios({ name: 'relationship', label: t('enrol.rel'), value: v.relationship, error: errors.relationship, options: [{ value: 'parent', label: t('elig.rel.parent') }, { value: 'guardian', label: t('elig.rel.guardian') }] })}
      <div class="actions"><a class="btn btn-secondary" href="/join/result">${t('common.back')}</a><button class="btn btn-primary">${t('common.continue')}</button></div>
    </form></div>`;
  return page(req, { title: t('enrol.parent.title'), body, area: 'flow', assist: true, focusHeading: focus });
}

enrolRouter.get('/join/parent', (req, res) => {
  const d = loadDraft(req);
  if (!d.eligibility || !checkEligibility(d.eligibility, todayMY()).eligible) { flash(req, 'info', req.ctx.t('enrol.need_elig')); res.redirect('/join/eligibility'); return; }
  const v = { relationship: d.eligibility.relationship === 'guardian' ? 'guardian' : 'parent', ...(d.parent ?? {}) };
  res.send(parentPage(req, v, {}, req.query.from === 'step'));
});

export function validPhone(p: string): boolean {
  const digits = p.replace(/[\s-]/g, '');
  return /^(\+?60|0)1\d{7,9}$/.test(digits) || /^(\+?60|0)[3-9]\d{7,8}$/.test(digits);
}

enrolRouter.post('/join/parent', (req, res) => {
  const { t } = req.ctx;
  const b = req.body as Record<string, string>;
  const v = { full_name: String(b.full_name ?? '').trim(), phone: String(b.phone ?? '').trim(), state: String(b.state ?? ''), work_type: String(b.work_type ?? ''), relationship: String(b.relationship ?? '') };
  const errors: Errors = {};
  if (v.full_name.length < 3) errors.full_name = t('v.name');
  else if (v.full_name.length > 100) errors.full_name = t('v.too_long', { n: 100 });
  if (v.phone && !validPhone(v.phone)) errors.phone = t('v.phone');
  if (!(MALAYSIAN_STATES as readonly string[]).includes(v.state)) errors.state = t('enrol.state_choose');
  if (!(WORK_TYPES as readonly string[]).includes(v.work_type)) errors.work_type = t('v.choose');
  if (v.relationship !== 'parent' && v.relationship !== 'guardian') errors.relationship = t('v.choose');
  const d = loadDraft(req);
  d.parent = v; saveDraft(req, d); // keep what was typed even if there are errors
  if (Object.keys(errors).length) { res.status(400).send(parentPage(req, v, errors, false)); return; }
  res.redirect('/join/child?from=step');
});

// ---------- Child details ----------

function childPage(req: Request, v: Record<string, string>, errors: Errors, focus: boolean): string {
  const { t } = req.ctx;
  const body = html`<div class="wrap narrow form-page">
    ${stepper(t, 4, TOTAL)}
    <h1 class="reveal" tabindex="-1">${t('enrol.child.title')}</h1>
    <p class="lead">${t.ez('enrol.child.intro')}</p>
    ${errorSummary(t, errors)}
    <form method="post" action="/join/child" novalidate>
      ${csrfField(req)}
      ${input({ name: 'child_name', label: t('enrol.child_name'), hint: t('enrol.child_name_hint'), value: v.child_name, error: errors.child_name, maxlength: 100 })}
      ${input({ name: 'child_dob', label: t('enrol.child_dob'), hint: t('elig.q.dob_hint', { age: PLAN.maxChildAgeYears }), type: 'date', value: v.child_dob, max: todayMY(), error: errors.child_dob })}
      <div class="actions"><a class="btn btn-secondary" href="/join/parent">${t('common.back')}</a><button class="btn btn-primary">${t('common.continue')}</button></div>
    </form></div>`;
  return page(req, { title: t('enrol.child.title'), body, area: 'flow', assist: true, focusHeading: focus });
}

enrolRouter.get('/join/child', (req, res) => {
  const d = loadDraft(req);
  if (!d.parent?.full_name || !d.parent.state) { res.redirect('/join/parent'); return; }
  res.send(childPage(req, { child_dob: d.eligibility?.childBirthDate ?? '', ...(d.child ?? {}) }, {}, req.query.from === 'step'));
});

enrolRouter.post('/join/child', (req, res) => {
  const { t } = req.ctx;
  const b = req.body as Record<string, string>;
  const v = { child_name: String(b.child_name ?? '').trim(), child_dob: String(b.child_dob ?? '').trim() };
  const errors: Errors = {};
  const today = todayMY();
  if (v.child_name.length < 2) errors.child_name = t('v.name');
  else if (v.child_name.length > 100) errors.child_name = t('v.too_long', { n: 100 });
  if (!isValidDate(v.child_dob)) errors.child_dob = t('v.date');
  else if (v.child_dob > today) errors.child_dob = t('v.date_future');
  else if (childAge(v.child_dob, today) > PLAN.maxChildAgeYears) errors.child_dob = t('elig.p.child_too_old', { age: childAge(v.child_dob, today), max: PLAN.maxChildAgeYears });
  const d = loadDraft(req);
  d.child = v;
  if (d.eligibility && isValidDate(v.child_dob)) d.eligibility.childBirthDate = v.child_dob;
  saveDraft(req, d);
  if (Object.keys(errors).length) { res.status(400).send(childPage(req, v, errors, false)); return; }
  res.redirect('/join/review?from=step');
});

// ---------- Review and consent ----------

const CONSENTS = ['c_true', 'c_b40', 'c_terms', 'c_data'] as const;

function reviewPage(req: Request, d: Draft, errors: Errors, checked: Record<string, boolean>, focus: boolean): string {
  const { t, lang } = req.ctx;
  const p = d.parent!, c = d.child!;
  const age = childAge(c.child_dob, todayMY());
  const row = (label: string, value: string, href: string) => html`<div><dt>${label}</dt><dd>${value}</dd><dd><a href="${href}">${t('common.edit')}<span class="visually-hidden"> ${label}</span></a></dd></div>`;
  const body = html`<div class="wrap narrow form-page">
    ${stepper(t, 5, TOTAL)}
    <h1 class="reveal" tabindex="-1">${t('enrol.review.title')}</h1>
    <p class="lead">${t.ez('enrol.review.intro')}</p>
    ${errorSummary(t, errors)}
    <h2>${t('enrol.review.you')}</h2>
    <dl class="summary-list">
      ${row(t('enrol.full_name'), p.full_name, '/join/parent#f-full_name')}
      ${row(t('enrol.phone'), p.phone || '—', '/join/parent#f-phone')}
      ${row(t('enrol.state'), p.state, '/join/parent#f-state')}
      ${row(t('enrol.work'), t(`work.${p.work_type}` as Key), '/join/parent#f-work_type')}
      ${row(t('enrol.rel'), p.relationship === 'guardian' ? t('elig.rel.guardian') : t('elig.rel.parent'), '/join/parent#f-relationship')}
    </dl>
    <h2>${t('enrol.review.child')}</h2>
    <dl class="summary-list">
      ${row(t('enrol.child_name'), c.child_name, '/join/child#f-child_name')}
      ${row(t('enrol.child_dob'), `${fmtDate(c.child_dob, lang)} · ${t('enrol.review.age_today', { age })}`, '/join/child#f-child_dob')}
    </dl>
    <h2>${t('enrol.review.plan')}</h2>
    <p>${t('home.fact1.big', { amount: rm(PLAN.contributionSen) })} · ${t('home.fact2.big', { amount: rm(PLAN.benefitSen) })} · ${t('home.fact3.big', { n: PLAN.minNights })}</p>
    <form method="post" action="/join/review" novalidate>
      ${csrfField(req)}
      <fieldset><legend>${t('enrol.consent.title')}</legend>
        ${checkbox({ name: 'c_true', label: t('enrol.consent.true'), checked: checked.c_true, error: errors.c_true })}
        ${checkbox({ name: 'c_b40', label: t('enrol.consent.b40'), checked: checked.c_b40, error: errors.c_b40 })}
        ${checkbox({ name: 'c_terms', label: t('enrol.consent.terms', { fund: rm(PLAN.tabarruSen), amount: rm(PLAN.contributionSen), fee: rm(PLAN.wakalahSen), benefit: rm(PLAN.benefitSen) }), checked: checked.c_terms, error: errors.c_terms })}
        ${checkbox({ name: 'c_data', label: t('enrol.consent.data'), checked: checked.c_data, error: errors.c_data })}
      </fieldset>
      <div class="actions"><a class="btn btn-secondary" href="/join/child">${t('common.back')}</a><button class="btn btn-primary">${t('enrol.review.btn')}</button></div>
    </form></div>`;
  return page(req, { title: t('enrol.review.title'), body, area: 'flow', assist: true, focusHeading: focus });
}

enrolRouter.get('/join/review', (req, res) => {
  const d = loadDraft(req);
  if (!d.parent?.state) { res.redirect('/join/parent'); return; }
  if (!d.child?.child_dob) { res.redirect('/join/child'); return; }
  res.send(reviewPage(req, d, {}, {}, req.query.from === 'step'));
});

enrolRouter.post('/join/review', (req, res) => {
  const { t, user } = req.ctx;
  const d = loadDraft(req);
  if (!d.parent?.state || !d.child?.child_dob || !d.eligibility) { res.redirect('/join/parent'); return; }
  const b = req.body as Record<string, string>;
  const checked: Record<string, boolean> = {};
  const errors: Errors = {};
  for (const c of CONSENTS) { checked[c] = b[c] === 'on'; if (!checked[c]) errors[c] = t('v.consent'); }
  const today = todayMY();
  const elig = checkEligibility({ ...d.eligibility, relationship: d.parent.relationship as 'parent' | 'guardian', childBirthDate: d.child.child_dob }, today);
  if (!elig.eligible) {
    const age = childAge(d.child.child_dob, today);
    flash(req, 'error', age > PLAN.maxChildAgeYears ? t('enrol.child_now_ineligible', { age, max: PLAN.maxChildAgeYears }) : t('elig.no.title'));
    res.redirect('/join/result');
    return;
  }
  if (Object.keys(errors).length) { res.status(400).send(reviewPage(req, d, errors, checked, false)); return; }
  tx(() => {
    if (get('SELECT id FROM members WHERE user_id = ?', user!.id)) return;
    const now = nowISO();
    const m = run(`INSERT INTO members (user_id, full_name, phone, state, work_type, relationship, b40_declared, consent_at, enrolled_on, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      user!.id, d.parent!.full_name, d.parent!.phone || null, d.parent!.state, d.parent!.work_type, d.parent!.relationship, now, today, now);
    run('INSERT INTO children (member_id, full_name, birth_date, age_at_enrolment) VALUES (?, ?, ?, ?)', m.lastInsertRowid, d.child!.child_name, d.child!.child_dob, childAge(d.child!.child_dob, today));
    run('UPDATE users SET display_name = ? WHERE id = ?', d.parent!.full_name, user!.id);
    run('DELETE FROM enrolment_drafts WHERE user_id = ?', user!.id);
    audit(user!.id, 'member_enrolled', 'member', m.lastInsertRowid, { consents: CONSENTS });
  });
  res.redirect('/account/pay?first=1');
});
