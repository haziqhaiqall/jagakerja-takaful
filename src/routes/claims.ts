import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { checkCsrf, flash, requireEnrolled } from '../auth.ts';
import { isDemo } from '../config.ts';
import { get } from '../db.ts';
import { addDays, fmtDate, fmtDateTimeMY, todayMY } from '../dates.ts';
import { html, raw, type SafeHtml } from '../html.ts';
import { code } from '../ids.ts';
import type { Key } from '../i18n.ts';
import { PLAN, benefitAvailableAgain, isReady, rm } from '../plan.ts';
import {
  ClaimError, addDocument, claimForMember, claimsForMember, deleteDraft, documentsFor, draftFor, events, nightsOf, openClaimFor,
  readinessFor, removeDocument, requestReview, respondToInfoRequest, reviewFor, startDraft, submitClaim, updateDraft, payoutFor,
  type Claim, type ClaimDoc, type DraftInput,
} from '../services/claims.ts';
import { coverSummary } from '../services/coverage.ts';
import { page } from '../views/layout.ts';
import { HOSPITAL_ICON, csrfField, input, nightsBox, radios, readinessPanel, statusPill, textarea } from '../views/ui.ts';

export const claimsRouter = Router();
claimsRouter.use('/account/claims', requireEnrolled);
claimsRouter.use('/account/hospital', requireEnrolled);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PLAN.maxUploadBytes, files: 1 } });

type Child = { id: number; full_name: string; birth_date: string };
const childOf = (memberId: number) => get<Child>('SELECT id, full_name, birth_date FROM children WHERE member_id = ?', memberId)!;
const firstName = (n: string) => n.split(' ')[0];

function loadClaim(req: Request): Claim {
  const c = claimForMember(req.ctx.member!.id, String(req.params.ref));
  if (!c) throw Object.assign(new Error('nf'), { status: 404 }); // also covers another member's claim reference
  return c;
}

const MB = PLAN.maxUploadBytes / 1024 / 1024;

// ---------- Hospital support journey ----------

claimsRouter.get('/account/hospital', (req, res) => {
  const { t, member, lang } = req.ctx;
  const child = childOf(member!.id);
  const today = todayMY();
  const s = coverSummary(member!.id, today);
  const draft = draftFor(member!.id);
  const open = openClaimFor(member!.id);
  const name = firstName(child.full_name);
  const adm = draft?.admission_date ?? '', dis = draft?.discharge_date ?? '';
  const n = draft ? nightsOf(draft) : null;
  const body = html`<div class="wrap narrow form-page">
    <h1 class="reveal" tabindex="-1">${t('hosp.title')}</h1>
    <p class="lead">${t.ez('hosp.intro', { child: name })}</p>
    ${open ? html`<div class="notice notice-warn">${t('claims.has_open', { ref: open.ref })} <a href="/account/claims/${open.ref}">${t('dash.track')}</a></div>` : ''}

    <section class="form-section"><h2>1. ${t('hosp.s1')}</h2>
      <p class="${s.coveredToday ? '' : 'notice notice-warn'}"><strong>${s.coveredToday ? '✓ ' : '✕ '}</strong>${s.coveredToday ? t('hosp.cover_ok', { child: name, date: fmtDate(s.paidUntil, lang) }) : t('hosp.cover_no')}</p>
      <dl class="details-grid"><div><dt>${t('dash.child')}</dt><dd>${child.full_name}</dd></div><div><dt>${t('dash.cover_dates')}</dt><dd>${s.current ? `${fmtDate(s.current.period_start, lang)} – ${fmtDate(s.paidUntil, lang)}` : '—'}</dd></div></dl>
    </section>

    <section class="form-section"><h2>2. ${t('hosp.s2', { child: name })}</h2>
      ${isDemo() && req.ctx.user?.email === 'siti@jagakerja.demo' ? html`<p class="notice">${t('demo.sample_dates', { adm: fmtDate(addDays(today, -6), lang), dis: fmtDate(addDays(today, -3), lang) })} <a href="/demo/sample-discharge-note.pdf" download>${t('up.sample_link')}</a></p>` : ''}
      <form method="post" action="/account/hospital" novalidate id="hospital-form">${csrfField(req)}
        ${input({ name: 'admission_date', label: t('cf.admission'), type: 'date', value: adm, max: today })}
        ${input({ name: 'discharge_date', label: t('cf.discharge'), hint: t('hosp.discharge_unknown'), optionalLabel: t('common.optional'), type: 'date', value: dis, max: today })}
        ${n !== null ? nightsBox(t, n) : adm ? html`<p class="nights">${t('cf.nights_wait')}</p>` : ''}
      </form>
    </section>

    <section class="form-section"><h2>3. ${t('hosp.s3')}</h2><p>${t.ez('hosp.rule', { child: name, n: PLAN.minNights })}</p></section>
    <section class="form-section"><h2>4. ${t('hosp.s4')}</h2><p>${t('hosp.docs')}</p>
      <ul class="ticks"><li>${t('howto.docs.1')}</li><li>${t('howto.docs.3')}</li></ul></section>

    <p class="notice"><strong>${t('ready.title')}</strong>${t('hosp.not_approval')}</p>
    <div class="actions">
      ${open ? '' : html`<button class="btn btn-primary" form="hospital-form">${draft ? t('cd.continue') : t('hosp.save')}</button>`}
      <a class="btn btn-secondary" href="/help/assistance?topic=claim">${t('hosp.help')}</a>
    </div>
  </div>`;
  res.send(page(req, { title: t('hosp.title'), body, area: 'member', assist: true }));
});

claimsRouter.post('/account/hospital', (req, res) => {
  const b = req.body as Record<string, string>;
  try {
    const c = startDraft(req.ctx.member!.id, req.ctx.user!);
    const { errors } = updateDraft(c, { admission_date: b.admission_date ?? '', discharge_date: b.discharge_date ?? '' }, req.ctx.user!);
    const firstError = Object.values(errors)[0];
    flash(req, firstError ? 'error' : 'success', firstError ? req.ctx.t(firstError as Key) : req.ctx.t('cf.draft_saved'));
    res.redirect(`/account/claims/${c.ref}/edit?from=step`);
  } catch (e) {
    if (e instanceof ClaimError && e.code === 'has_open') { flash(req, 'info', req.ctx.t('claims.has_open', { ref: String(e.params.ref) })); res.redirect('/account/claims'); return; }
    throw e;
  }
});

// ---------- Claims list and start ----------

claimsRouter.get('/account/claims', (req, res) => {
  const { t, member, lang } = req.ctx;
  const list = claimsForMember(member!.id);
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${t('claims.title')}</h1></div>
    <a class="hospital-cta" href="/account/hospital">${HOSPITAL_ICON}<span><strong>${t('dash.hospital_btn')}</strong>${t('dash.hospital_sub')}</span><span class="arrow" aria-hidden="true">→</span></a>
    ${list.length ? html`<ul class="stack-table">${list.map((c) => html`<li>
        <span><a href="${c.status === 'draft' ? `/account/claims/${c.ref}/edit` : `/account/claims/${c.ref}`}"><strong>${c.ref}</strong></a></span>
        <span>${statusPill(t, c.status)}</span>
        <span class="meta">${c.hospital_name ?? '—'} · ${t('cf.admission')}: ${fmtDate(c.admission_date, lang)} · ${t(`stx.${c.status}` as Key, { benefit: rm(PLAN.benefitSen) })}</span>
      </li>`)}</ul>` : html`<p class="lead">${t('claims.empty')}</p>`}
    <div class="actions"><a class="btn btn-secondary" href="/account/claims/new">${t('claims.start')}</a><a class="btn btn-quiet" href="/how-to-claim">${t('nav.claim')}</a></div>
  </div>`;
  res.send(page(req, { title: t('claims.title'), body, area: 'member' }));
});

claimsRouter.get('/account/claims/new', (req, res) => {
  const { t, member } = req.ctx;
  const draft = draftFor(member!.id);
  if (draft) { flash(req, 'info', t('claims.has_draft')); res.redirect(`/account/claims/${draft.ref}/edit`); return; }
  const open = openClaimFor(member!.id);
  const s = coverSummary(member!.id);
  const body = html`<div class="wrap narrow form-page">
    <h1 class="reveal" tabindex="-1">${t('cf.checklist_title')}</h1>
    <p class="lead">${t('cf.checklist_intro')}</p>
    <ul class="ticks"><li>${t('howto.docs.1')}</li><li>${t('howto.docs.2')}</li><li>${t('howto.docs.3')}</li></ul>
    <p class="muted">${t('howto.docs.files', { mb: MB })}</p>
    <div class="notice">${t('howto.nights_example')}</div>
    ${open ? html`<div class="notice notice-warn">${t('claims.has_open', { ref: open.ref })} <a href="/account/claims/${open.ref}">${t('dash.track')}</a></div>`
      : !s.hasPaid ? html`<div class="notice notice-warn">${t('claims.not_covered_start')} <a href="/account/pay">${t('dash.a.pay')}</a></div>`
      : html`<form method="post" action="/account/claims/new">${csrfField(req)}<div class="actions"><a class="btn btn-secondary" href="/account/claims">${t('common.back')}</a><button class="btn btn-primary">${t('cf.begin')}</button></div></form>`}
  </div>`;
  res.send(page(req, { title: t('cf.checklist_title'), body, area: 'member', assist: true }));
});

claimsRouter.post('/account/claims/new', (req, res) => {
  try {
    const c = startDraft(req.ctx.member!.id, req.ctx.user!);
    res.redirect(`/account/claims/${c.ref}/edit?from=step`);
  } catch (e) {
    if (e instanceof ClaimError && e.code === 'has_open') { flash(req, 'info', req.ctx.t('claims.has_open', { ref: String(e.params.ref) })); res.redirect('/account/claims'); return; }
    throw e;
  }
});

// ---------- Upload widget ----------

function uploader(req: Request, c: Claim, docs: ClaimDoc[], opts: { returnTo: string; removable: (d: ClaimDoc) => boolean }): SafeHtml {
  const { t } = req.ctx;
  const id = `up-${c.ref}`;
  return html`<div class="uploader" data-uploader data-url="/account/claims/${c.ref}/documents" data-max="${PLAN.maxUploadBytes}">
    <form method="post" action="/account/claims/${c.ref}/documents" enctype="multipart/form-data" data-upload-form>
      ${csrfField(req)}<input type="hidden" name="upload_key" value="${code(12)}"><input type="hidden" name="return" value="${opts.returnTo}">
      <div class="pick">
        <input id="${id}-file" class="file-input" type="file" name="file" accept="image/jpeg,image/png,application/pdf,.pdf,.jpg,.jpeg,.png" data-file-input>
        <label class="btn btn-secondary" for="${id}-file">${t('up.choose')}</label>
        <input id="${id}-cam" class="file-input" type="file" name="camera" accept="image/*" capture="environment" data-file-input data-camera>
        <label class="btn btn-secondary" for="${id}-cam">📷 ${t('up.camera')}</label>
      </div>
      <p class="hint" style="margin-top:8px">${t('up.hint', { mb: MB })}</p>
      <p class="hint">${t('up.camera_fallback')}</p>
      <p class="hint"><strong>${t('up.no_real')}</strong>${isDemo() ? (c.ref === 'JK-CL-KUMAR1'
        ? html` <a href="/demo/sample-discharge-note-kavin-full.pdf" download>${t('up.sample_link_kavin')}</a>`
        : html` <a href="/demo/sample-discharge-note.pdf" download>${t('up.sample_link')}</a>`) : ''}</p>
      <div class="preview" data-preview hidden></div>
      <div class="tools" data-tools hidden>
        <button type="button" class="btn btn-small btn-secondary" data-rotate>↻ ${t('up.rotate')}</button>
        <button type="button" class="btn btn-small btn-secondary" data-replace>${t('up.replace')}</button>
        <button type="button" class="btn btn-small btn-danger" data-clear>${t('up.remove')}</button>
      </div>
      <progress max="100" value="0" data-progress hidden></progress>
      <p class="up-status" data-status role="status" aria-live="polite"></p>
      <div class="actions" style="margin-top:10px"><button class="btn btn-primary" data-upload-btn>${t('up.upload')}</button></div>
    </form>
    <h3 style="margin-top:16px;font-size:1rem">${t('up.your_docs')}</h3>
    <ul class="doc-list" data-doc-list>${docs.length ? docs.map((d) => html`<li><span class="name">${d.original_name}</span>
      <a href="/files/${d.public_id}" target="_blank" rel="noopener">${t('up.open')}</a>
      ${opts.removable(d) ? html`<form method="post" action="/account/claims/${c.ref}/documents/${d.id}/remove" class="inline-form">${csrfField(req)}<input type="hidden" name="return" value="${opts.returnTo}"><button class="btn btn-small btn-quiet">${t('up.remove')}<span class="visually-hidden"> ${d.original_name}</span></button></form>` : ''}
    </li>`) : html`<li class="muted" data-empty style="list-style:none">${t('cd.no_docs')}</li>`}</ul>
  </div>`;
}

function uploadErrorText(req: Request, code: string): string {
  const t = req.ctx.t;
  if (code === 'too_big') return t('up.too_big', { size: '>' + MB, mb: MB });
  if (code === 'bad_type') return t('up.bad_type');
  if (code === 'empty') return t('up.none');
  return t('err.500');
}

function multerSingle(req: Request, res: Response, next: NextFunction): void {
  upload.fields([{ name: 'file', maxCount: 1 }, { name: 'camera', maxCount: 1 }])(req, res, (err: unknown) => {
    if (err) { (req as Request & { uploadError?: string }).uploadError = (err as { code?: string }).code === 'LIMIT_FILE_SIZE' ? 'too_big' : 'bad_type'; }
    next();
  });
}

claimsRouter.post('/account/claims/:ref/documents', multerSingle, (req, res) => {
  const wantsJson = (req.get('accept') || '').includes('application/json');
  if (!checkCsrf(req)) { res.status(403); if (wantsJson) { res.json({ ok: false, error: 'csrf', message: req.ctx.t('err.csrf') }); return; } throw Object.assign(new Error('csrf'), { status: 403, csrf: true }); }
  const c = loadClaim(req);
  const b = req.body as Record<string, string>;
  const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
  const f = files.file?.[0] ?? files.camera?.[0];
  const preErr = (req as Request & { uploadError?: string }).uploadError;
  const result = preErr ? { ok: false as const, error: preErr } : addDocument(c, f?.buffer, f?.originalname ?? 'document', String(b.upload_key ?? ''), req.ctx.user!);
  const back = b.return === 'detail' ? `/account/claims/${c.ref}` : `/account/claims/${c.ref}/edit#f-documents`;
  if (!result.ok) {
    const message = result.error === 'not_allowed' ? req.ctx.t('cf.readonly') : uploadErrorText(req, result.error);
    if (wantsJson) { res.status(result.error === 'too_big' ? 413 : 400).json({ ok: false, error: result.error, message }); return; }
    flash(req, 'error', message);
    res.redirect(back);
    return;
  }
  if (wantsJson) {
    const fresh = claimForMember(req.ctx.member!.id, c.ref)!;
    res.json({
      ok: true, duplicate: result.duplicate,
      doc: { id: result.doc.id, name: result.doc.original_name, url: `/files/${result.doc.public_id}`, removeUrl: `/account/claims/${c.ref}/documents/${result.doc.id}/remove` },
      readinessHtml: fresh.status === 'draft' ? readinessPanel(req.ctx.t, readinessFor(fresh), { lang: req.ctx.lang }).value : null,
    });
    return;
  }
  flash(req, 'success', req.ctx.t('up.saved', { name: result.doc.original_name }));
  res.redirect(back);
});

claimsRouter.post('/account/claims/:ref/documents/:id/remove', (req, res) => {
  const c = loadClaim(req);
  if (removeDocument(c, Number(req.params.id))) flash(req, 'success', req.ctx.t('up.removed'));
  res.redirect((req.body as Record<string, string>).return === 'detail' ? `/account/claims/${c.ref}` : `/account/claims/${c.ref}/edit#f-documents`);
});

// ---------- Claim form (draft) ----------

function claimFormPage(req: Request, c: Claim, errors: Record<string, string>): string {
  const { t, lang } = req.ctx;
  const child = childOf(c.member_id);
  const docs = documentsFor(c.id);
  const items = readinessFor(c);
  const today = todayMY();
  const err = (k: string) => (errors[k] ? t(errors[k] as Key, { n: 1000 }) : undefined);
  const body = html`<div class="wrap form-page">
    <p class="muted" style="margin:0">${t('cf.title', { ref: c.ref })}</p>
    <h1 class="reveal" tabindex="-1">${t('hosp.title')}</h1>
    <p class="lead">${t.ez('hosp.intro', { child: firstName(child.full_name) })}</p>
    <div class="claim-layout">
      <div>
        <form method="post" action="/account/claims/${c.ref}/edit" id="claim-form" novalidate data-autosave="/account/claims/${c.ref}/draft" data-version="${c.draft_version}">
          ${csrfField(req)}
          <section class="form-section"><h2>${t('cf.sec.child')}</h2>
            ${radios({ name: 'child_id', label: t('cf.child_label'), value: c.child_id ? String(c.child_id) : '', options: [{ value: String(child.id), label: `${child.full_name} (${fmtDate(child.birth_date, lang)})` }] })}
          </section>
          <section class="form-section"><h2>${t('cf.sec.hospital')}</h2>
            ${input({ name: 'hospital_name', label: t('cf.hospital_name'), hint: t('cf.hospital_name_hint'), value: c.hospital_name, error: err('hospital_name'), maxlength: 120 })}
            ${radios({ name: 'hospital_type', label: t('cf.hospital_type'), value: c.hospital_type, options: [{ value: 'government', label: t('cf.ht.government') }, { value: 'private', label: t('cf.ht.private') }] })}
          </section>
          <section class="form-section"><h2>${t('cf.sec.dates')}</h2>
            <p>${t.ez('hosp.rule', { child: firstName(child.full_name), n: PLAN.minNights })}</p>
            <div class="date-row">
              ${input({ name: 'admission_date', label: t('cf.admission'), type: 'date', value: c.admission_date, max: today, error: err('admission_date') })}
              ${input({ name: 'discharge_date', label: t('cf.discharge'), hint: t('cf.discharge_hint'), type: 'date', value: c.discharge_date, max: today, error: err('discharge_date') })}
            </div>
            ${nightsBox(t, nightsOf(c))}
          </section>
          <section class="form-section"><h2>${t('cf.sec.what')}</h2>
            ${radios({ name: 'admission_kind', label: t('cf.kind'), value: c.admission_kind, options: [{ value: 'emergency', label: t('cf.kind.emergency') }, { value: 'planned', label: t('cf.kind.planned') }] })}
            ${textarea({ name: 'circumstances', label: t('cf.circumstances'), hint: t('cf.circumstances_hint'), value: c.circumstances, maxlength: 1000, rows: 3, error: err('circumstances') })}
          </section>
        </form>
        <section class="form-section" id="f-documents" tabindex="-1"><h2>${t('cf.sec.docs')}</h2>
          <p>${t('hosp.docs')}</p>
          ${uploader(req, c, docs, { returnTo: 'edit', removable: () => true })}
        </section>
        <section class="form-section"><h2>${t('cf.sec.decl')}</h2>
          <div class="field" data-field="work_impact">
            <label for="f-work_impact">${t('cf.work_impact')}</label><span class="hint">${t('cf.work_impact_hint')}</span>
            <textarea id="f-work_impact" name="work_impact" form="claim-form" rows="3" maxlength="1000">${c.work_impact ?? ''}</textarea>
          </div>
          <div class="field" data-field="declaration" id="f-declaration" tabindex="-1">
            <label class="check"><input type="checkbox" name="declaration" value="on" form="claim-form" ${c.declaration_accepted_at ? raw('checked') : ''}><span>${t('cf.declaration')}</span></label>
            <p class="hint">${t('cf.decl_only_you')}</p>
          </div>
        </section>
        <div class="sticky-actions">
          <p class="save-status" data-save-status data-state="saved" role="status" aria-live="polite">${t('cf.saved')}</p>
          <div class="save-failed" data-save-failed hidden><span data-unsaved></span> <button type="button" class="btn btn-small btn-secondary" data-retry>${t('common.try_again')}</button></div>
          <div class="actions">
            <button class="btn btn-secondary" name="action" value="save" form="claim-form">${t('cf.save_draft')}</button>
            <button class="btn btn-primary" name="action" value="review" form="claim-form">${t('cf.to_review')}</button>
          </div>
        </div>
        <form method="post" action="/account/claims/${c.ref}/delete" style="margin-top:20px">${csrfField(req)}<button class="btn btn-quiet">${t('cd.delete_draft')}</button></form>
      </div>
      <aside>
        ${readinessPanel(t, items, { lang })}
        <p class="small muted" style="margin-top:12px">${t('hosp.not_approval')}</p>
      </aside>
    </div>
  </div>`;
  return page(req, { title: t('cf.title', { ref: c.ref }), body, area: 'member', assist: true, focusHeading: req.query.from === 'step' });
}

claimsRouter.get('/account/claims/:ref/edit', (req, res) => {
  const c = loadClaim(req);
  if (c.status !== 'draft') { res.redirect(`/account/claims/${c.ref}`); return; }
  res.send(claimFormPage(req, c, {}));
});

const DRAFT_KEYS = ['child_id', 'hospital_name', 'hospital_type', 'admission_date', 'discharge_date', 'admission_kind', 'circumstances', 'work_impact'] as const;

function draftInputFrom(b: Record<string, unknown>, full: boolean): DraftInput {
  const out: DraftInput = {};
  for (const k of DRAFT_KEYS) if (full || k in b) out[k] = b[k] ?? '';
  if (full || 'declaration' in b) out.declaration = b.declaration ?? false;
  return out;
}

// Plain form post (works without JavaScript)
claimsRouter.post('/account/claims/:ref/edit', (req, res) => {
  const c = loadClaim(req);
  if (c.status !== 'draft') { flash(req, 'info', req.ctx.t('cf.readonly')); res.redirect(`/account/claims/${c.ref}`); return; }
  const b = req.body as Record<string, unknown>;
  const { claim, errors } = updateDraft(c, draftInputFrom(b, true), req.ctx.user!);
  if (Object.keys(errors).length) { res.status(400).send(claimFormPage(req, claim, errors)); return; }
  if (b.action === 'review') { res.redirect(`/account/claims/${c.ref}/review?from=step`); return; }
  flash(req, 'success', req.ctx.t('cf.draft_saved'));
  res.redirect(`/account/claims/${c.ref}/edit`);
});

// Autosave (JSON). Only the fields sent are changed.
claimsRouter.put('/account/claims/:ref/draft', (req, res) => {
  const c = claimForMember(req.ctx.member!.id, String(req.params.ref));
  if (!c) { res.status(404).json({ ok: false }); return; }
  if (c.status !== 'draft') { res.status(409).json({ ok: false, error: 'not_draft', message: req.ctx.t('cf.readonly') }); return; }
  const { claim, errors } = updateDraft(c, draftInputFrom((req.body ?? {}) as Record<string, unknown>, false), req.ctx.user!);
  const msgs: Record<string, string> = {};
  for (const [k, v] of Object.entries(errors)) msgs[k] = req.ctx.t(v as Key, { n: 1000 });
  res.json({
    ok: true, version: claim.draft_version, errors: msgs, savedAt: fmtDateTimeMY(claim.updated_at, req.ctx.lang),
    readinessHtml: readinessPanel(req.ctx.t, readinessFor(claim), { lang: req.ctx.lang }).value,
    nightsHtml: nightsBox(req.ctx.t, nightsOf(claim)).value,
  });
});

claimsRouter.post('/account/claims/:ref/delete', (req, res) => {
  const c = loadClaim(req);
  if (c.status === 'draft') { deleteDraft(c); flash(req, 'success', req.ctx.t('cd.deleted')); }
  res.redirect('/account/claims');
});

// ---------- Review and submit ----------

function summaryRows(req: Request, c: Claim): SafeHtml {
  const { t, lang } = req.ctx;
  const child = childOf(c.member_id);
  const n = nightsOf(c);
  const editable = c.status === 'draft';
  const row = (label: string, value: string | SafeHtml, field: string) => html`<div><dt>${label}</dt><dd>${value}</dd><dd>${editable ? html`<a href="/account/claims/${c.ref}/edit#f-${field}">${t('common.edit')}<span class="visually-hidden"> ${label}</span></a>` : ''}</dd></div>`;
  return html`<dl class="summary-list">
    ${row(t('cf.child_label'), c.child_id === child.id ? child.full_name : '—', 'child_id')}
    ${row(t('cf.hospital_name'), c.hospital_name ?? '—', 'hospital_name')}
    ${row(t('cf.hospital_type'), c.hospital_type ? t(`cf.ht.${c.hospital_type}` as Key) : '—', 'hospital_type')}
    ${row(t('cf.admission'), fmtDate(c.admission_date, lang), 'admission_date')}
    ${row(t('cf.discharge'), fmtDate(c.discharge_date, lang), 'discharge_date')}
    ${row(t('cf.nights_calc', { n: n ?? '—' }).split(':')[0], n === null ? '—' : t('common.nights', { n }), 'discharge_date')}
    ${row(t('cf.kind'), c.admission_kind ? t(`cf.kind.${c.admission_kind}` as Key) : '—', 'admission_kind')}
    ${row(t('cf.circumstances'), c.circumstances ?? '—', 'circumstances')}
    ${row(t('cf.work_impact'), c.work_impact ?? '—', 'work_impact')}
    ${row(t('cf.sec.decl'), c.declaration_accepted_at ? `✓ ${fmtDateTimeMY(c.declaration_accepted_at, lang)}` : '—', 'declaration')}
  </dl>`;
}

claimsRouter.get('/account/claims/:ref/review', (req, res) => {
  const { t, lang } = req.ctx;
  const c = loadClaim(req);
  if (c.status !== 'draft') { res.redirect(`/account/claims/${c.ref}`); return; }
  const items = readinessFor(c);
  const ready = isReady(items);
  const docs = documentsFor(c.id);
  const body = html`<div class="wrap form-page">
    <p class="muted" style="margin:0">${t('cf.title', { ref: c.ref })}</p>
    <h1 class="reveal" tabindex="-1">${t('rv.title')}</h1>
    <p class="lead">${t('rv.intro')}</p>
    <div class="claim-layout">
      <div>
        ${summaryRows(req, c)}
        <h2>${t('cd.documents')}</h2>
        <ul class="doc-list">${docs.length ? docs.map((d) => html`<li><span class="name">${d.original_name}</span><a href="/files/${d.public_id}" target="_blank" rel="noopener">${t('up.open')}</a></li>`) : html`<li style="list-style:none" class="muted">${t('cd.no_docs')}</li>`}</ul>
        <p class="notice">${t('rv.officer_note')}</p>
        <form method="post" action="/account/claims/${c.ref}/submit">${csrfField(req)}
          ${ready ? '' : html`<p class="error-msg">${t('rv.not_ready')}</p>`}
          <div class="actions"><a class="btn btn-secondary" href="/account/claims/${c.ref}/edit">${t('rv.edit')}</a>
            <button class="btn btn-primary" ${ready ? '' : raw('disabled aria-disabled="true"')}>${t('rv.submit')}</button></div>
        </form>
      </div>
      <aside>${readinessPanel(t, items, { lang, linkPrefix: `/account/claims/${c.ref}/edit` })}<p class="small muted" style="margin-top:12px">${t('hosp.not_approval')}</p></aside>
    </div>
  </div>`;
  res.send(page(req, { title: t('rv.title'), body, area: 'member', assist: true, focusHeading: req.query.from === 'step' }));
});

claimsRouter.post('/account/claims/:ref/submit', (req, res) => {
  const c = loadClaim(req);
  try {
    submitClaim(c, req.ctx.user!);
    res.redirect(`/account/claims/${c.ref}/submitted`);
  } catch (e) {
    if (e instanceof ClaimError && e.code === 'not_ready') { flash(req, 'error', req.ctx.t('rv.not_ready')); res.redirect(`/account/claims/${c.ref}/review`); return; }
    if (e instanceof ClaimError) { res.redirect(`/account/claims/${c.ref}`); return; }
    throw e;
  }
});

claimsRouter.get('/account/claims/:ref/submitted', (req, res) => {
  const { t } = req.ctx;
  const c = loadClaim(req);
  if (c.status === 'draft') { res.redirect(`/account/claims/${c.ref}/review`); return; }
  const body = html`<div class="wrap narrow form-page">
    <h1 class="reveal" tabindex="-1">✓ ${t('ack.title')}</h1>
    <p class="lead">${t('ack.body', { ref: c.ref })}</p>
    <p style="font-size:1.6rem;font-weight:800;letter-spacing:0.04em">${c.ref}</p>
    <h2>${t('ack.next')}</h2>
    <ol class="numbered"><li>${t('ack.next1')}</li><li>${t('ack.next2')}</li><li>${t('ack.next3', { benefit: rm(PLAN.benefitSen) })}</li></ol>
    <p class="notice">${t('howto.review_note')}</p>
    <div class="actions"><a class="btn btn-primary" href="/account/claims/${c.ref}">${t('ack.track')}</a><a class="btn btn-secondary" href="/account">${t('pay.to_dashboard')}</a></div>
  </div>`;
  res.send(page(req, { title: t('ack.title'), body, area: 'member', focusHeading: true }));
});

// ---------- Claim detail and timeline ----------

const EVENT_SYMBOL: Record<string, { sym: string; cls: string }> = {
  created: { sym: '✎', cls: '' }, submit: { sym: '↑', cls: '' }, start_review: { sym: '◔', cls: '' }, request_info: { sym: '!', cls: 'warn' },
  respond_info: { sym: '↩', cls: '' }, approve: { sym: '✓', cls: 'ok' }, decline: { sym: '✕', cls: 'bad' }, record_payout: { sym: '✓', cls: 'ok' },
  payout_failed: { sym: '!', cls: 'warn' }, request_review: { sym: '↻', cls: 'warn' }, review_upheld: { sym: '✕', cls: 'bad' }, review_overturned: { sym: '✓', cls: 'ok' },
  document_added: { sym: '+', cls: '' },
};

export function memberTimeline(req: Request, c: Claim): SafeHtml {
  const { t, lang } = req.ctx;
  const evs = events(c.id).filter((e) => e.action !== 'note');
  const last = evs[evs.length - 1];
  return html`<ol class="timeline" data-timeline="${c.ref}" data-last-event="${last?.id ?? 0}">${evs.map((e) => {
    const s = EVENT_SYMBOL[e.action] ?? { sym: '•', cls: '' };
    const key = `ev.${e.action}`;
    const label = t.has(key) ? t(key as Key, { amount: rm(PLAN.benefitSen) }) : e.action;
    const who = e.actor_type === 'staff' ? t('help.staff_label') : e.actor_type === 'member' ? t('help.you') : '';
    return html`<li data-event-id="${e.id}"><span class="dot ${s.cls}" aria-hidden="true">${s.sym}</span>
      <span class="what">${label}</span><span class="when">${fmtDateTimeMY(e.created_at, lang, true)}${who ? ` · ${who}` : ''}</span>
      ${e.public_message ? html`<div class="msg">${e.public_message}</div>` : ''}</li>`;
  })}</ol>`;
}

claimsRouter.get('/account/claims/:ref', (req, res) => {
  const { t, lang } = req.ctx;
  const c = loadClaim(req);
  if (c.status === 'draft') { res.redirect(`/account/claims/${c.ref}/edit`); return; }
  const docs = documentsFor(c.id);
  const review = reviewFor(c.id);
  const payout = payoutFor(c.id);
  const lastRequest = c.status === 'info_requested' ? events(c.id).filter((e) => e.action === 'request_info').pop() : undefined;
  const benefit = rm(PLAN.benefitSen);

  let actionBlock: SafeHtml | '' = '';
  if (c.status === 'info_requested') {
    actionBlock = html`<section class="panel" style="border:2px solid var(--ink)" id="respond">
      <h2>${t('cd.message_from')}</h2>
      <div class="msg notice notice-warn" style="white-space:pre-wrap">${lastRequest?.public_message ?? ''}</div>
      <h3>${t('cd.respond_file')}</h3>
      ${uploader(req, c, docs.filter((d) => d.purpose === 'info_response'), { returnTo: 'detail', removable: (d) => d.purpose === 'info_response' })}
      <form method="post" action="/account/claims/${c.ref}/respond" style="margin-top:18px">${csrfField(req)}
        ${textarea({ name: 'message', label: t('cd.respond_msg'), rows: 3, maxlength: 2000 })}
        <div class="actions"><button class="btn btn-primary">${t('cd.respond_btn')}</button></div>
      </form>
    </section>`;
  } else if (c.status === 'declined') {
    actionBlock = html`<section class="panel" style="border:2px solid var(--ink)">
      <h2>${t('cd.decline_reason')}</h2>
      <p class="lead">${c.decline_reason ? t(`dr.${c.decline_reason}` as Key, { n: PLAN.minNights }) : ''}</p>
      ${c.decline_message ? html`<div class="notice" style="white-space:pre-wrap">${c.decline_message}</div>` : ''}
      ${review ? html`<p><strong>${t('cd.review_once')}</strong></p>` : html`
        <h3>${t('cd.review_title')}</h3><p>${t('cd.review_intro')}</p>
        ${uploader(req, c, docs.filter((d) => d.purpose === 'review'), { returnTo: 'detail', removable: (d) => d.purpose === 'review' })}
        <form method="post" action="/account/claims/${c.ref}/review-request" style="margin-top:18px">${csrfField(req)}
          ${textarea({ name: 'reason', label: t('cd.review_reason'), rows: 3, maxlength: 2000 })}
          <div class="actions"><button class="btn btn-primary">${t('cd.review_btn')}</button></div>
        </form>`}
    </section>`;
  }

  const body = html`<div class="wrap">
    <div class="page-head">
      <p class="muted" style="margin:0">${t('cf.title', { ref: c.ref })}</p>
      <h1 style="display:flex;flex-wrap:wrap;gap:12px;align-items:center">${t('cd.timeline')} ${statusPill(t, c.status)}</h1>
      <p class="lead">${t(`stx.${c.status}` as Key, { benefit })}</p>
    </div>
    <div class="claim-layout">
      <div>
        ${actionBlock}
        ${review ? html`<section class="panel"><h2>${t('cd.review_status')}</h2>
          <p>${review.status === 'open' ? t('cd.review_open') : review.status === 'upheld' ? t('cd.review_upheld') : t('cd.review_overturned')}</p>
          ${review.outcome_explanation ? html`<div class="notice" style="white-space:pre-wrap">${review.outcome_explanation}</div>` : ''}
        </section>` : ''}
        ${payout?.status === 'succeeded' ? html`<section class="panel"><h2>${t('cd.payout')}</h2><p>${t('cd.payout_done', { amount: rm(payout.amount_sen), date: fmtDateTimeMY(payout.completed_at, lang), ref: payout.ref })}</p><p class="notice notice-sim">${t('pay.sim_note')}</p>
          ${c.admission_date ? html`<p><strong>${t('cal.again')}:</strong> ${fmtDate(benefitAvailableAgain(c.admission_date), lang)}</p>` : ''}</section>` : ''}
        <h2>${t('cd.timeline')}</h2>
        ${memberTimeline(req, c)}
      </div>
      <aside>
        <section class="panel"><h2>${t('cd.details')}</h2>${summaryRows(req, c)}</section>
        <section class="panel"><h2>${t('cd.documents')}</h2>
          <ul class="doc-list">${docs.length ? docs.map((d) => html`<li><span class="name">${d.original_name}</span><a href="/files/${d.public_id}" target="_blank" rel="noopener">${t('up.open')}</a></li>`) : html`<li class="muted" style="list-style:none">${t('cd.no_docs')}</li>`}</ul>
        </section>
      </aside>
    </div>
  </div>`;
  res.send(page(req, { title: t('cf.title', { ref: c.ref }), body, area: 'member' }));
});

claimsRouter.post('/account/claims/:ref/respond', (req, res) => {
  const c = loadClaim(req);
  try {
    respondToInfoRequest(c, req.ctx.user!, String((req.body as Record<string, string>).message ?? ''));
    flash(req, 'success', req.ctx.t('ev.respond_info'));
  } catch (e) {
    if (!(e instanceof ClaimError)) throw e;
    flash(req, 'error', e.code === 'respond_empty' ? req.ctx.t('cd.respond_need') : req.ctx.t('v.stale'));
  }
  res.redirect(`/account/claims/${c.ref}`);
});

claimsRouter.post('/account/claims/:ref/review-request', (req, res) => {
  const c = loadClaim(req);
  try {
    requestReview(c, req.ctx.user!, String((req.body as Record<string, string>).reason ?? ''));
    flash(req, 'success', req.ctx.t('ev.request_review'));
  } catch (e) {
    if (!(e instanceof ClaimError)) throw e;
    flash(req, 'error', e.code === 'review_empty' ? req.ctx.t('v.message') : e.code === 'review_once' ? req.ctx.t('cd.review_once') : req.ctx.t('v.stale'));
  }
  res.redirect(`/account/claims/${c.ref}`);
});
