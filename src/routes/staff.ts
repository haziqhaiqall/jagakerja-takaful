import { Router, type Request } from 'express';
import { audit, clearFailures, flash, isLocked, recordFailure, requireStaff, signIn, verifyPassword } from '../auth.ts';
import { all, get, run } from '../db.ts';
import { addDays, fmtDate, fmtDateTimeMY, isValidDate, malaysiaLocalToUTC, todayMY } from '../dates.ts';
import { html, raw, type SafeHtml } from '../html.ts';
import type { Key } from '../i18n.ts';
import { DECLINE_REASONS, PLAN, benefitAvailableAgain, coveredOn, rm } from '../plan.ts';
import { cancelSlot, createSlot, staffSlots } from '../services/appointments.ts';
import {
  ClaimError, claimByRef, documentsFor, events, nightsOf, payoutFor, reviewFor, ruleChecks, staffAddNote, staffApprove, staffDecline,
  staffQueue, staffRecordPayout, staffRequestInfo, staffStartReview, type Claim,
} from '../services/claims.ts';
import { approvedBenefits, contributionsFor } from '../services/coverage.ts';
import { financeTotals } from '../services/finance.ts';
import { fundHealth } from '../services/fund.ts';
import { riskFlags } from '../services/risk.ts';
import { messagesFor, staffReply, staffTickets, ticketByRef } from '../services/support.ts';
import { page } from '../views/layout.ts';
import { signInPage } from '../views/public.ts';
import { csrfField, statusPill, textarea } from '../views/ui.ts';
import { bi } from '../i18n.ts';
import { roleAllows } from '../services/workspaces.ts';

export const staffRouter = Router();

// ---------- Sign-in ----------

staffRouter.get('/staff/sign-in', (req, res) => {
  if (req.ctx.user?.role === 'staff') { res.redirect('/staff'); return; }
  res.send(signInPage(req, { staff: true }));
});

staffRouter.post('/staff/sign-in', async (req, res) => {
  const b = req.body as Record<string, string>;
  const email = String(b.email ?? '').trim().toLowerCase();
  const bad = () => res.status(400).send(signInPage(req, { staff: true, email, errors: { _form: req.ctx.t('auth.signin.bad') } }));
  if (isLocked(email)) { res.status(429).send(signInPage(req, { staff: true, email, errors: { _form: req.ctx.t('auth.signin.locked') } })); return; }
  const u = get<{ id: number; password_hash: string; role: string }>('SELECT id, password_hash, role FROM users WHERE email = ?', email);
  if (!u || u.role !== 'staff' || !(await verifyPassword(String(b.password ?? ''), u.password_hash))) { recordFailure(email); bad(); return; }
  clearFailures(email);
  signIn(req, res, u.id);
  audit(u.id, 'staff_sign_in', 'user', u.id);
  res.redirect('/staff');
});

staffRouter.use('/staff', (req, res, next) => {
  if (req.path === '/sign-in') return next();
  requireStaff(req, res, next);
});

// ---------- Claims queue ----------

/** Structured assessment an officer completes before approving. All four are required. */
const ASSESSMENT = [
  ['child', 'The document names the child on this certificate.', 'Dokumen menamakan anak pada sijil ini.'],
  ['hospital', 'The hospital matches the claim.', 'Hospital sepadan dengan tuntutan.'],
  ['dates', 'The admission and discharge dates match the claim.', 'Tarikh kemasukan dan discaj sepadan dengan tuntutan.'],
  ['unplanned', 'The stay was unplanned and medically necessary.', 'Penginapan itu tidak dirancang dan perlu dari segi perubatan.'],
] as const;
const assessed = (b: Record<string, string>) => ASSESSMENT.every(([k]) => b[`check_${k}`] === 'yes');
const OPEN_STATUSES = ['submitted', 'under_review', 'info_requested', 'review_requested'];

const STATUS_FILTERS = ['queue', 'all', 'submitted', 'under_review', 'info_requested', 'review_requested', 'approved', 'declined', 'paid'];

staffRouter.get('/staff', (req, res) => {
  const { t, lang } = req.ctx;
  const L = bi(lang);
  const status = STATUS_FILTERS.includes(String(req.query.status)) ? String(req.query.status) : 'queue';
  const q = String(req.query.q ?? '').slice(0, 30);
  const rows = staffQueue({ status, q });
  const label = (s: string) => (s === 'queue' ? L("Waiting for review", "Menunggu semakan") : s === 'all' ? L("All claims", "Semua tuntutan") : t(`st.${s}` as Key));
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${L("Claims queue", "Senarai tuntutan")}</h1><p class="muted">${L("Claims waiting for a decision come first. Drafts are private to members and are not shown.", "Tuntutan yang menunggu keputusan disenaraikan dahulu. Draf adalah peribadi kepada ahli dan tidak dipaparkan.")}</p></div>
    <form method="get" action="/staff" class="filters" role="search">
      <div class="field"><label for="f-status">Status</label><select id="f-status" name="status">${STATUS_FILTERS.map((s) => html`<option value="${s}" ${s === status ? raw('selected') : ''}>${label(s)}</option>`)}</select></div>
      <div class="field"><label for="f-q">${L("Claim reference", "Rujukan tuntutan")}</label><input id="f-q" type="search" name="q" value="${q}" placeholder="JK-CL-"></div>
      <button class="btn btn-secondary">${L("Filter", "Tapis")}</button>
    </form>
    ${rows.length ? html`<div class="table-wrap"><table class="data">
      <thead><tr><th>${L("Reference", "Rujukan")}</th><th>Status</th><th>${L("Member", "Ahli")}</th><th>${L("Child", "Anak")}</th><th>Hospital</th><th>${L("Admission", "Kemasukan")}</th><th class="num">${L("Nights", "Malam")}</th><th>${L("Submitted", "Dihantar")}</th></tr></thead>
      <tbody>${rows.map((c) => html`<tr>
        <td class="nowrap"><a href="/staff/claims/${c.ref}"><strong>${c.ref}</strong></a></td><td>${statusPill(t, c.status)}</td><td>${c.member_name}</td><td>${c.child_name}</td>
        <td>${c.hospital_name ?? '—'}<br><span class="muted small">${c.hospital_type ?? ''}</span></td><td>${fmtDate(c.admission_date, lang)}</td>
        <td class="num">${nightsOf(c) ?? '—'}</td><td>${fmtDateTimeMY(c.submitted_at, lang)}</td></tr>`)}</tbody></table></div>`
      : html`<p class="lead">${L("No claims match this filter.", "Tiada tuntutan sepadan dengan tapisan ini.")}</p>`}
  </div>`;
  res.send(page(req, { title: L("Claims queue", "Senarai tuntutan"), body, area: 'staff' }));
});

// ---------- Claim detail ----------

function staffTimeline(req: Request, c: Claim): SafeHtml {
  const { t, lang } = req.ctx;
  const L = bi(lang);
  return html`<ol class="timeline" data-timeline="staff-${c.ref}" data-last-event="${events(c.id).slice(-1)[0]?.id ?? 0}">${events(c.id).map((e) => {
    const key = `ev.${e.action}`;
    return html`<li data-event-id="${e.id}"><span class="dot" aria-hidden="true">${e.actor_type === 'staff' ? 'S' : e.actor_type === 'member' ? 'M' : '•'}</span>
      <span class="what">${t.has(key) ? t(key as Key, { amount: rm(PLAN.benefitSen) }) : e.action}${e.to_status && e.from_status !== e.to_status ? html` <span class="tag">${e.from_status ?? '—'} → ${e.to_status}</span>` : ''}</span>
      <span class="when">${fmtDateTimeMY(e.created_at, lang, true)} · ${e.actor_type === 'staff' ? L("Staff", "Kakitangan") : e.actor_type === 'member' ? L("Member", "Ahli") : L("System", "Sistem")}: ${e.actor_name ?? '—'}</span>
      ${e.public_message ? html`<div class="msg"><strong>${L("Visible to member:", "Dilihat oleh ahli:")}</strong> ${e.public_message}</div>` : ''}
      ${e.private_note ? html`<div class="msg private" data-label="${L("Private staff note", "Nota peribadi kakitangan")}">${e.private_note}</div>` : ''}</li>`;
  })}</ol>`;
}

staffRouter.get('/staff/claims/:ref', (req, res) => {
  const { t, lang } = req.ctx;
  const L = bi(lang);
  const c = claimByRef(String(req.params.ref));
  if (!c || c.status === 'draft') throw Object.assign(new Error('nf'), { status: 404 });
  const member = get<{ id: number; full_name: string; certificate_no: string | null; phone: string | null; state: string; work_type: string; relationship: string; email: string }>(
    'SELECT m.*, u.email FROM members m JOIN users u ON u.id = m.user_id WHERE m.id = ?', c.member_id)!;
  const child = get<{ id: number; full_name: string; birth_date: string }>('SELECT * FROM children WHERE member_id = ?', c.member_id)!;
  const docs = documentsFor(c.id, true);
  const checks = ruleChecks(c);
  const paid = contributionsFor(c.member_id);
  const cover = c.admission_date && isValidDate(c.admission_date) ? coveredOn(paid, c.admission_date) : undefined;
  const benefits = approvedBenefits(c.member_id).filter((b) => b.claim_id !== c.id);
  const others = all<{ ref: string; status: string; admission_date: string | null }>("SELECT ref, status, admission_date FROM claims WHERE member_id = ? AND id != ? AND status != 'draft' ORDER BY id DESC", c.member_id, c.id);
  const review = reviewFor(c.id);
  const payout = payoutFor(c.id);
  const fundCash = fundHealth(todayMY()).closingSen;
  const risks = riskFlags(c, todayMY(), lang);
  const n = nightsOf(c);
  const exp = html`<input type="hidden" name="expected_status" value="${c.status}">`;

  const label = (id: string) => t(`ready.i.${id}` as Key, { min: PLAN.minNights });
  let actions: SafeHtml;
  if (c.status === 'submitted' || c.status === 'review_requested') {
    actions = html`<form method="post" action="/staff/claims/${c.ref}/start-review">${csrfField(req)}${exp}
      <p>${c.status === 'review_requested' ? L("The member asked for another review. Starting review lets you approve or decline again.", "Ahli meminta semakan semula. Mulakan semakan untuk meluluskan atau menolak sekali lagi.") : L("Take this claim to start checking the evidence.", "Ambil tuntutan ini untuk mula menyemak bukti.")}</p>
      <button class="btn btn-primary">${L("Start review", "Mulakan semakan")}</button></form>`;
  } else if (c.status === 'under_review') {
    actions = html`
      <form method="post" action="/staff/claims/${c.ref}/approve">${csrfField(req)}${exp}
        <h3>${L('Approve', 'Luluskan')} ${rm(PLAN.benefitSen)} ${L('benefit', 'manfaat')}</h3>
        ${checks.every((i) => i.ok) ? '' : html`<p class="error-msg">${L("Automated checks are failing. Approval will be refused until they pass.", "Semakan automatik gagal. Kelulusan akan ditolak sehingga semuanya lulus.")}</p>`}
        <fieldset class="assess"><legend>${L('Assessment: tick each one you have checked in the evidence', 'Penilaian: tanda setiap perkara yang telah anda semak dalam bukti')}</legend>
          ${ASSESSMENT.map(([k, en, ms]) => html`<label class="check"><input type="checkbox" name="check_${k}" value="yes"><span>${L(en, ms)}</span></label>`)}</fieldset>
        ${textarea({ name: 'note', label: L("Private note (optional)", "Nota peribadi (pilihan)"), rows: 2 })}
        <button class="btn btn-primary">${L("Approve claim", "Luluskan tuntutan")}</button></form>
      <form method="post" action="/staff/claims/${c.ref}/request-info">${csrfField(req)}${exp}
        <h3>${L("Request more information", "Minta maklumat lanjut")}</h3>
        ${textarea({ name: 'message', label: L("Message to the member (they will see this)", "Mesej kepada ahli (ahli akan melihatnya)"), rows: 3, hint: L("Say exactly what is missing, for example a clearer photo showing the discharge date.", "Nyatakan dengan tepat apa yang kurang, contohnya gambar lebih jelas yang menunjukkan tarikh discaj.") })}
        ${textarea({ name: 'note', label: L("Private note (optional)", "Nota peribadi (pilihan)"), rows: 2 })}
        <button class="btn btn-secondary">${L("Send request", "Hantar permintaan")}</button></form>
      <form method="post" action="/staff/claims/${c.ref}/decline">${csrfField(req)}${exp}
        <h3>${L("Decline", "Tolak")}</h3>
        <div class="field"><label for="f-reason">${L("Reason (shown to the member in plain language)", "Sebab (ditunjukkan kepada ahli dalam bahasa mudah)")}</label>
          <select id="f-reason" name="reason"><option value="">${L("Choose a reason", "Pilih sebab")}</option>${DECLINE_REASONS.map((r) => html`<option value="${r}">${t(`dr.${r}` as Key, { n: PLAN.minNights })}</option>`)}</select></div>
        ${textarea({ name: 'message', label: review?.status === 'open' ? L("Review outcome explanation for the member (required)", "Penjelasan keputusan semakan untuk ahli (wajib)") : L("Explanation for the member (required for \"Another reason\")", "Penjelasan untuk ahli (wajib bagi \"Sebab lain\")"), rows: 3 })}
        ${textarea({ name: 'note', label: L("Private note (optional)", "Nota peribadi (pilihan)"), rows: 2 })}
        <button class="btn btn-danger">${L("Decline claim", "Tolak tuntutan")}</button></form>`;
  } else if (c.status === 'approved') {
    actions = html`<form method="post" action="/staff/claims/${c.ref}/payout">${csrfField(req)}${exp}
      <h3>${L("Record payout", "Rekod bayaran")}</h3>
      ${fundCash < PLAN.benefitSen ? html`<p class="notice notice-warn"><strong>${L('Fund shortfall', 'Kekurangan dana')}</strong>${L(`The participants' fund holds ${rm(fundCash, true)}, less than this ${rm(PLAN.benefitSen)} benefit. See`, `Dana peserta memegang ${rm(fundCash, true)}, kurang daripada manfaat ${rm(PLAN.benefitSen)} ini. Lihat`)} <a href="/staff/fund">${L('Fund health & Qard', 'Kesihatan dana & Qard')}</a> ${L('before paying.', 'sebelum membayar.')}</p>` : ''}
      <p>${L('Sends', 'Menghantar')} ${rm(PLAN.benefitSen)} ${L('through the', 'melalui')} <strong>${L('sandbox payout provider', 'penyedia bayaran sandbox')}</strong>. ${L('No real money moves. The claim shows "Paid" only after the provider confirms success.', 'Tiada wang sebenar berpindah. Tuntutan menunjukkan "Dibayar" hanya selepas penyedia mengesahkan kejayaan.')}</p>
      ${payout?.status === 'failed' ? html`<p class="error-msg">${L(`Last attempt failed (${payout.attempts} attempt${payout.attempts === 1 ? '' : 's'}). You can retry.`, `Cubaan terakhir gagal (${payout.attempts} cubaan). Anda boleh cuba lagi.`)}</p>` : ''}
      <div class="field"><label for="f-sim">${L("Sandbox outcome", "Keputusan sandbox")}</label><select id="f-sim" name="simulate"><option value="success">${L("Payout succeeds", "Bayaran berjaya")}</option><option value="failure">${L("Simulate a failed payout", "Simulasi bayaran gagal")}</option></select></div>
      <button class="btn btn-primary">${L('Record simulated payout of', 'Rekod bayaran simulasi')} ${rm(PLAN.benefitSen)}</button></form>`;
  } else {
    actions = html`<p>${L('No decision actions for a claim that is', 'Tiada tindakan keputusan untuk tuntutan yang berstatus')} <strong>${t(`st.${c.status}` as Key)}</strong>.</p>`;
  }

  const body = html`<div class="wrap">
    <div class="page-head"><p style="margin:0"><a href="/staff">← ${L('Claims queue', 'Senarai tuntutan')}</a></p>
      <h1 style="display:flex;flex-wrap:wrap;gap:12px;align-items:center">${c.ref} ${statusPill(t, c.status)}</h1>
      <p class="muted">${L('Submitted', 'Dihantar')} ${fmtDateTimeMY(c.submitted_at, lang, true)}${c.decided_at ? ` · ${L('Last decision', 'Keputusan terakhir')} ${fmtDateTimeMY(c.decided_at, lang, true)}` : ''}</p></div>
    <div class="staff-grid">
      <div>
        <section class="panel"><h2>${L("Submitted information", "Maklumat yang dihantar")}</h2>
          <dl class="details-grid">
            <div><dt>${L("Member", "Ahli")}</dt><dd>${member.full_name}</dd></div><div><dt>${L("Certificate", "Sijil")}</dt><dd>${member.certificate_no ?? '—'}</dd></div>
            <div><dt>${L("Named child", "Anak yang dinamakan")}</dt><dd>${child.full_name} (${L('born', 'lahir')} ${fmtDate(child.birth_date, lang)})</dd></div><div><dt>${L("Child on claim", "Anak dalam tuntutan")}</dt><dd>${c.child_id === child.id ? L("✓ Named child", "✓ Anak yang dinamakan") : L("✕ Not the named child", "✕ Bukan anak yang dinamakan")}</dd></div>
            <div><dt>Hospital</dt><dd>${c.hospital_name ?? '—'}</dd></div><div><dt>${L("Hospital type", "Jenis hospital")}</dt><dd>${c.hospital_type ?? '—'}</dd></div>
            <div><dt>${L("Admission", "Kemasukan")}</dt><dd>${fmtDate(c.admission_date, lang)}</dd></div><div><dt>${L("Discharge", "Discaj")}</dt><dd>${fmtDate(c.discharge_date, lang)}</dd></div>
            <div><dt>${L("Calculated nights", "Bilangan malam dikira")}</dt><dd>${n ?? '—'} (minimum ${PLAN.minNights})</dd></div><div><dt>${L("Admission type", "Jenis kemasukan")}</dt><dd>${c.admission_kind ?? '—'}</dd></div>
            <div><dt>${L("Relationship", "Hubungan")}</dt><dd>${member.relationship}</dd></div><div><dt>${L("Work", "Pekerjaan")}</dt><dd>${t(`work.${member.work_type}` as Key)}</dd></div>
          </dl>
          <h3>${L("What happened", "Apa yang berlaku")}</h3><p style="white-space:pre-wrap">${c.circumstances ?? '—'}</p>
          <h3>${L("Work-interruption declaration", "Akuan gangguan kerja")}</h3><p style="white-space:pre-wrap">${c.work_impact ?? '—'}</p>
          <p class="muted">${L("Declaration accepted by the member:", "Akuan diterima oleh ahli:")} ${fmtDateTimeMY(c.declaration_accepted_at, lang, true)}</p>
        </section>
        <section class="panel"><h2>${L("Evidence", "Bukti")}</h2>
          <p class="muted">${L("Files are private and served only to the member and staff. A file upload alone does not prove eligibility: check it matches the child, hospital and dates.", "Fail adalah peribadi dan hanya dipaparkan kepada ahli dan kakitangan. Muat naik fail sahaja tidak membuktikan kelayakan: semak ia sepadan dengan anak, hospital dan tarikh.")}</p>
          ${docs.length ? docs.map((d) => html`<div class="evidence">
            <p style="margin:0 0 6px"><strong>${d.original_name}</strong> <span class="tag">${d.purpose.replace('_', ' ')}</span> <span class="muted small">${(d.size_bytes / 1024).toFixed(0)} KB · ${fmtDateTimeMY(d.created_at, lang)}</span>
              ${d.removed_at ? html` <span class="tag">${L("removed by member", "dibuang oleh ahli")}</span>` : ''} · <a href="/files/${d.public_id}" target="_blank" rel="noopener">${L("Open in new tab", "Buka di tab baharu")}</a></p>
            ${d.mime === 'application/pdf' ? html`<iframe src="/files/${d.public_id}" title="${d.original_name}"></iframe>` : html`<img src="/files/${d.public_id}" alt="Evidence: ${d.original_name}" loading="lazy">`}
          </div>`) : html`<p>${L("No documents uploaded.", "Tiada dokumen dimuat naik.")}</p>`}
        </section>
        <section class="panel"><h2>${L("History", "Sejarah")}</h2>${staffTimeline(req, c)}
          <form method="post" action="/staff/claims/${c.ref}/note">${csrfField(req)}${textarea({ name: 'note', label: L("Add a private staff note", "Tambah nota peribadi kakitangan"), rows: 2 })}<button class="btn btn-secondary btn-small">${L("Save note", "Simpan nota")}</button></form>
        </section>
      </div>
      <div>
        <section class="panel decision"><h2>${L("Decision", "Keputusan")}</h2>${actions}</section>
        ${c.escalated_at ? html`<section class="panel"><h2>${L('Escalated to manager', 'Dieskalasi kepada pengurus')}</h2>
          <p>${fmtDateTimeMY(c.escalated_at, lang, true)} · ${get<{ n: string }>('SELECT display_name AS n FROM users WHERE id = ?', c.escalated_by)?.n ?? '—'}</p><p style="white-space:pre-wrap">${c.escalation_note}</p></section>`
        : OPEN_STATUSES.includes(c.status) && (!req.ctx.ws || roleAllows(req.ctx.ws.role, 'POST', `/staff/claims/${c.ref}/escalate`)) ? html`<section class="panel"><h2>${L('Escalate to manager', 'Eskalasi kepada pengurus')}</h2>
          <form method="post" action="/staff/claims/${c.ref}/escalate">${csrfField(req)}
            ${textarea({ name: 'note', label: L('What the manager should look at (required)', 'Perkara yang perlu dilihat oleh pengurus (wajib)'), rows: 2 })}
            <button class="btn btn-secondary btn-small">${L('Escalate', 'Eskalasi')}</button></form>
          <p class="small muted">${L('Escalating does not change the claim status or tell the member. You can keep reviewing.', 'Eskalasi tidak mengubah status tuntutan atau memaklumkan ahli. Anda boleh terus menyemak.')}</p></section>` : ''}
        <section class="panel"><h2>${L("Risk flags", "Bendera risiko")}</h2>
          ${risks.length ? html`<ul class="risk-list">${risks.map((r) => html`<li><strong>⚑ ${r.title}</strong><br><span class="small">${r.reason}</span></li>`)}</ul>` : html`<p>${L("No risk flags.", "Tiada bendera risiko.")}</p>`}
          <p class="small muted">${L("Flags point to something to check by hand. They never decide the claim. Note your reasoning if you decide against them.", "Bendera menunjukkan perkara untuk disemak secara manual. Ia tidak pernah memutuskan tuntutan. Catat alasan anda jika anda membuat keputusan berbeza.")}</p></section>
        <section class="panel"><h2>${L("Automated checks", "Semakan automatik")}</h2>
          <p class="muted small">${L("Calculated from the claim and stored records. Medical necessity and evidence quality are your judgement.", "Dikira daripada tuntutan dan rekod tersimpan. Keperluan perubatan dan kualiti bukti adalah pertimbangan anda.")}</p>
          <ul class="check-list">${checks.map((i) => html`<li><span class="${i.ok ? 'ok' : 'bad'}" aria-hidden="true">${i.ok ? '✓' : '✕'}</span><span>${label(i.id)} <span class="visually-hidden">${i.ok ? L("passes", "lulus") : L("fails", "gagal")}</span>${!i.ok && i.problem ? html`<br><span class="muted small">${t(i.problem as Key, { ...(i.params ?? {}) })}</span>` : ''}</span></li>`)}</ul>
        </section>
        <section class="panel"><h2>${L("Cover on admission date", "Perlindungan pada tarikh kemasukan")}</h2>
          ${cover ? html`<p>✓ ${L('Covered by receipt', 'Dilindungi oleh resit')} <strong>${(cover as { receipt_no?: string }).receipt_no}</strong>: ${fmtDate(cover.period_start, lang)} – ${fmtDate(cover.period_end, lang)}</p>` : html`<p>✕ ${L('No paid period covers', 'Tiada tempoh berbayar meliputi')} ${fmtDate(c.admission_date, lang)}.</p>`}
          <p class="muted small">${paid.length} ${L('successful contribution(s) on record. First cover', 'sumbangan berjaya dalam rekod. Perlindungan pertama')} ${fmtDate(paid[0]?.period_start, lang)}, ${L('latest paid until', 'dibayar terkini sehingga')} ${fmtDate(paid[paid.length - 1]?.period_end, lang)}.</p>
        </section>
        <section class="panel"><h2>${L("Benefit limit and claim history", "Had manfaat dan sejarah tuntutan")}</h2>
          ${benefits.length ? html`<ul>${benefits.map((b) => html`<li>${b.ref}: ${L('approved benefit for admission', 'manfaat diluluskan untuk kemasukan')} ${fmtDate(b.admission_date, lang)}; ${L('available again', 'tersedia semula')} ${fmtDate(benefitAvailableAgain(b.admission_date), lang)}</li>`)}</ul>` : html`<p>${L("No other approved benefits for this household.", "Tiada manfaat lain yang diluluskan untuk isi rumah ini.")}</p>`}
          ${others.length ? html`<p class="small">${L('Other claims:', 'Tuntutan lain:')} ${others.map((o, i) => html`${i ? ', ' : ''}<a href="/staff/claims/${o.ref}">${o.ref}</a> (${t(`st.${o.status}` as Key)})`)}</p>` : ''}
        </section>
        ${review ? html`<section class="panel"><h2>${L("Review request", "Permintaan semakan")}</h2>
          <p><strong>Status:</strong> ${review.status}</p><p><strong>${L("Member's reason:", 'Sebab ahli:')}</strong></p><p style="white-space:pre-wrap">${review.reason}</p>
          <p><strong>${L('Original decision:', 'Keputusan asal:')}</strong> ${review.original_decline_reason ? t(`dr.${review.original_decline_reason}` as Key, { n: PLAN.minNights }) : '—'}${review.original_decline_message ? ` — ${review.original_decline_message}` : ''}</p>
          ${review.outcome_explanation ? html`<p><strong>${L('Outcome explanation:', 'Penjelasan keputusan:')}</strong> ${review.outcome_explanation}</p>` : ''}</section>` : ''}
        ${payout ? html`<section class="panel"><h2>${L("Payout", "Bayaran")}</h2><p>${payout.ref} · ${payout.status} · ${payout.attempts} ${L('attempt(s)', 'cubaan')}${payout.provider_ref ? ` · ${L('provider ref', 'rujukan penyedia')} ${payout.provider_ref}` : ''}</p></section>` : ''}
      </div>
    </div>
  </div>`;
  res.send(page(req, { title: `${c.ref} · Staff`, body, area: 'staff' }));
});

function claimErrorMessage(req: Request, e: ClaimError): string {
  const t = req.ctx.t;
  const L = bi(req.ctx.lang);
  switch (e.code) {
    case 'stale': return L(`This claim changed in another tab or by another officer (now "${t(`st.${String(e.params.status)}` as Key)}"). Nothing was changed. Review the latest information below.`, `Tuntutan ini telah berubah di tab lain atau oleh pegawai lain (kini "${t(`st.${String(e.params.status)}` as Key)}"). Tiada apa yang diubah. Semak maklumat terkini di bawah.`);
    case 'rules': return `${L('Approval refused. Failing checks:', 'Kelulusan ditolak. Semakan yang gagal:')} ${(e.params.failing as string[]).map((id) => t(`ready.i.${id}` as Key, { min: PLAN.minNights })).join('; ')}.`;
    case 'confirm_required': return L('Tick all four assessment checks before approving.', 'Tandakan keempat-empat semakan penilaian sebelum meluluskan.');
    case 'message_required': return L("Write a message for the member.", "Tulis mesej untuk ahli.");
    case 'reason_required': return L("Choose a decline reason.", "Pilih sebab penolakan.");
    case 'not_allowed': return L("That action is not allowed for this claim's status.", "Tindakan itu tidak dibenarkan untuk status tuntutan ini.");
    case 'payout_failed': return L("The sandbox payout provider reported a failure. Nothing was paid and the claim stays Approved. You can retry.", "Penyedia bayaran sandbox melaporkan kegagalan. Tiada apa yang dibayar dan tuntutan kekal Diluluskan. Anda boleh cuba lagi.");
    default: return L("The action could not be completed.", "Tindakan tidak dapat diselesaikan.");
  }
}

function staffAction(path: string, fn: (req: Request, ref: string, expected: string, b: Record<string, string>) => string) {
  staffRouter.post(`/staff/claims/:ref/${path}`, (req, res) => {
    const ref = String(req.params.ref);
    const b = req.body as Record<string, string>;
    try {
      const msg = fn(req, ref, String(b.expected_status ?? ''), b);
      audit(req.ctx.user!.id, `claim_${path}`, 'claim', ref);
      flash(req, 'success', msg);
    } catch (e) {
      if (!(e instanceof ClaimError)) throw e;
      flash(req, 'error', claimErrorMessage(req, e));
    }
    res.redirect(`/staff/claims/${ref}`);
  });
}

staffAction('start-review', (req, ref, exp) => { staffStartReview(ref, req.ctx.user!, exp); return bi(req.ctx.lang)("Review started.", "Semakan dimulakan."); });
staffAction('request-info', (req, ref, exp, b) => { staffRequestInfo(ref, req.ctx.user!, exp, String(b.message ?? ''), String(b.note ?? '')); return bi(req.ctx.lang)("Information requested. The member has been notified.", "Maklumat diminta. Ahli telah dimaklumkan."); });
staffAction('approve', (req, ref, exp, b) => { staffApprove(ref, req.ctx.user!, exp, String(b.note ?? ''), assessed(b)); return bi(req.ctx.lang)("Claim approved. Record the payout when ready.", "Tuntutan diluluskan. Rekod bayaran apabila sedia."); });
staffAction('decline', (req, ref, exp, b) => { staffDecline(ref, req.ctx.user!, exp, String(b.reason ?? ''), String(b.message ?? ''), String(b.note ?? '')); return bi(req.ctx.lang)("Claim declined. The member can read the reason.", "Tuntutan ditolak. Ahli boleh membaca sebabnya."); });
staffAction('payout', (req, ref, exp, b) => {
  const r = staffRecordPayout(ref, req.ctx.user!, exp, b.simulate === 'failure');
  if (r === 'already_paid') return bi(req.ctx.lang)("This benefit has already been paid. No second payout was made.", "Manfaat ini telah dibayar. Tiada bayaran kedua dibuat.");
  if (r === 'failed') throw new ClaimError('payout_failed');
  return bi(req.ctx.lang)(`Simulated payout of ${rm(PLAN.benefitSen)} recorded. The claim is now Paid.`, `Bayaran simulasi ${rm(PLAN.benefitSen)} direkodkan. Tuntutan kini Dibayar.`);
});
staffAction('escalate', (req, ref, _exp, b) => {
  const L = bi(req.ctx.lang);
  const note = String(b.note ?? '').trim().slice(0, 1000);
  if (!note) throw new ClaimError('message_required');
  const done = run(`UPDATE claims SET escalated_at = ?, escalated_by = ?, escalation_note = ? WHERE ref = ? AND escalated_at IS NULL AND status IN (${OPEN_STATUSES.map(() => '?').join(',')})`,
    new Date().toISOString(), req.ctx.user!.id, note, ref, ...OPEN_STATUSES).changes;
  if (!done) throw new ClaimError('not_allowed');
  return L('Escalated. It now shows on the Manager overview.', 'Dieskalasi. Ia kini dipaparkan pada gambaran keseluruhan pengurus.');
});
staffAction('note', (req, ref, _exp, b) => { staffAddNote(ref, req.ctx.user!, String(b.note ?? '')); return bi(req.ctx.lang)("Private note saved.", "Nota peribadi disimpan."); });

// ---------- Finance ----------

staffRouter.get('/staff/finance', (req, res) => {
  const { lang } = req.ctx;
  const L = bi(lang);
  const today = todayMY();
  const f = financeTotals(today);
  const kpi = (k: string, v: string, basis: string) => html`<div><span class="k">${k}</span><span class="v">${v}</span><span class="basis">${basis}</span></div>`;
  const recent = all<{ receipt_no: string; amount_sen: number; tabarru_sen: number; wakalah_sen: number; paid_at: string; full_name: string }>(
    'SELECT c.receipt_no, c.amount_sen, c.tabarru_sen, c.wakalah_sen, c.paid_at, m.full_name FROM contributions c JOIN members m ON m.id = c.member_id ORDER BY c.paid_at DESC LIMIT 15');
  const unpaid = all<{ ref: string; full_name: string; approved_at: string }>(`SELECT c.ref, m.full_name, b.approved_at FROM benefits b JOIN claims c ON c.id = b.claim_id JOIN members m ON m.id = b.member_id
     LEFT JOIN payouts p ON p.benefit_id = b.id AND p.status = 'succeeded' WHERE p.id IS NULL ORDER BY b.approved_at`);
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${L("Finance", "Kewangan")}</h1><p class="muted">${L("Every figure is calculated from stored transactions at the moment this page loads. All transactions are simulated (sandbox).", "Setiap angka dikira daripada transaksi tersimpan semasa halaman ini dimuatkan. Semua transaksi adalah simulasi (sandbox).")}</p></div>
    <div class="kpis">
      ${kpi(L('Contributions received', 'Sumbangan diterima'), rm(f.contributionsSen, true), L(`${f.contributionCount} successful contribution(s) × ${rm(PLAN.contributionSen, true)}, summed from the contributions table.`, `${f.contributionCount} sumbangan berjaya × ${rm(PLAN.contributionSen, true)}, dijumlahkan daripada jadual sumbangan.`))}
      ${kpi(L('Allocated to shared fund (tabarruʿ)', 'Diperuntukkan kepada dana bersama (tabarruʿ)'), rm(f.tabarruCreditsSen, true), L(`${f.contributionCount} × ${rm(PLAN.tabarruSen, true)}: sum of tabarru_fund credits in the fund ledger.`, `${f.contributionCount} × ${rm(PLAN.tabarruSen, true)}: jumlah kredit tabarru_fund dalam lejar dana.`))}
      ${kpi(L('Operator fees (wakalah)', 'Fi pengendali (wakalah)'), rm(f.wakalahSen, true), L(`${f.contributionCount} × ${rm(PLAN.wakalahSen, true)}: sum of operator_wakalah credits in the fund ledger.`, `${f.contributionCount} × ${rm(PLAN.wakalahSen, true)}: jumlah kredit operator_wakalah dalam lejar dana.`))}
      ${kpi(L('Simulated payouts', 'Bayaran simulasi'), rm(f.payoutsSen, true), L(`${f.payoutsCount} payout(s) with provider status "succeeded".`, `${f.payoutsCount} bayaran dengan status penyedia "berjaya".`))}
      ${kpi(L('Approved, not yet paid', 'Diluluskan, belum dibayar'), rm(f.approvedUnpaidSen, true), L(`${f.approvedUnpaidCount} approved benefit(s) without a successful payout.`, `${f.approvedUnpaidCount} manfaat diluluskan tanpa bayaran berjaya.`))}
      ${kpi(L('Shared fund balance', 'Baki dana bersama'), rm(f.fundBalanceSen, true), L('Tabarruʿ credits minus benefit payouts debited from the fund.', 'Kredit tabarruʿ tolak bayaran manfaat yang didebitkan daripada dana.'))}
      ${kpi(L('Members covered today', 'Ahli dilindungi hari ini'), String(f.activeMembers), L(`Members with a paid period that includes ${fmtDate(today, lang)}.`, `Ahli dengan tempoh berbayar yang merangkumi ${fmtDate(today, lang)}.`))}
      ${kpi(L('Failed contribution attempts', 'Cubaan sumbangan gagal'), String(f.failedPayments), L('Payment intents the sandbox provider reported as failed. These create no cover and no ledger entries.', 'Niat bayaran yang dilaporkan gagal oleh penyedia sandbox. Ia tidak mewujudkan perlindungan atau catatan lejar.'))}
    </div>
    <div class="two-col" style="margin-top:32px">
      <section><h2>${L("Latest contributions", "Sumbangan terkini")}</h2>
        ${recent.length ? html`<div class="table-wrap"><table class="data"><thead><tr><th>${L("Receipt", "Resit")}</th><th>${L("Member", "Ahli")}</th><th class="num">${L("Fund", "Dana")}</th><th class="num">${L("Fee", "Fi")}</th><th>${L("Paid", "Dibayar")}</th></tr></thead>
        <tbody>${recent.map((r) => html`<tr><td>${r.receipt_no}</td><td>${r.full_name}</td><td class="num">${rm(r.tabarru_sen, true)}</td><td class="num">${rm(r.wakalah_sen, true)}</td><td>${fmtDateTimeMY(r.paid_at, lang)}</td></tr>`)}</tbody></table></div>` : html`<p>${L("No contributions yet.", "Belum ada sumbangan.")}</p>`}
      </section>
      <section><h2>${L("Approved benefits awaiting payout", "Manfaat diluluskan menunggu bayaran")}</h2>
        ${unpaid.length ? html`<ul class="stack-table">${unpaid.map((u) => html`<li><a href="/staff/claims/${u.ref}"><strong>${u.ref}</strong></a><span>${rm(PLAN.benefitSen)}</span><span class="meta">${u.full_name} · ${L('approved', 'diluluskan')} ${fmtDateTimeMY(u.approved_at, lang)}</span></li>`)}</ul>` : html`<p>${L("None.", "Tiada.")}</p>`}
      </section>
    </div>
  </div>`;
  res.send(page(req, { title: L("Finance", "Kewangan"), body, area: 'staff' }));
});

// ---------- Support inbox and community assistance ----------

function ticketList(rows: ReturnType<typeof staffTickets>, lang: 'en' | 'ms'): SafeHtml {
  const L = bi(lang);
  if (!rows.length) return html`<p>${L("No messages.", "Tiada mesej.")}</p>`;
  return html`<div class="table-wrap"><table class="data"><thead><tr><th>${L("Ticket", "Tiket")}</th><th>Status</th><th>${L("From", "Daripada")}</th><th>${L("Subject", "Subjek")}</th><th>${L("Contact", "Hubungan")}</th><th>${L("Updated", "Dikemas kini")}</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr><td><a href="/staff/support/${r.ref}"><strong>${r.ref}</strong></a></td>
      <td><span class="status ${r.status === 'open' ? 'st-info_requested' : r.status === 'answered' ? 'st-ok' : 'st-wait'}">${r.status === 'open' ? L("Needs reply", "Perlu dibalas") : r.status === 'answered' ? L("answered", "dijawab") : L("closed", "ditutup")}</span></td>
      <td>${r.user_name}${r.assigned_name ? html`<br><span class="muted small">${L('Assigned:', 'Ditugaskan:')} ${r.assigned_name}</span>` : ''}</td><td>${r.subject}<br><span class="muted small">${r.last_message.slice(0, 90)}</span></td>
      <td>${r.contact_preference === 'call' ? `${L('Call back:', 'Panggil semula:')} ${r.contact_phone}` : L('In-app', 'Dalam aplikasi')}${r.preferred_lang ? html`<br><span class="muted small">${r.preferred_lang === 'ms' ? 'Bahasa Melayu' : 'English'}</span>` : ''}</td>
      <td>${fmtDateTimeMY(r.updated_at, lang)}</td></tr>`)}</tbody></table></div>`;
}

staffRouter.get('/staff/support', (req, res) => {
  const { lang } = req.ctx;
  const L = bi(lang);
  const status = ['open', 'answered', 'closed', 'all'].includes(String(req.query.status)) ? String(req.query.status) : 'all';
  const body = html`<div class="wrap"><div class="page-head"><h1>${L("Support inbox", "Peti sokongan")}</h1><p class="muted">${L("Replies appear in the member's own account and notifications.", "Balasan dipaparkan dalam akaun dan pemberitahuan ahli sendiri.")}</p></div>
    <form method="get" class="filters"><div class="field"><label for="f-st">Status</label><select id="f-st" name="status">${['all', 'open', 'answered', 'closed'].map((s) => html`<option value="${s}" ${s === status ? raw('selected') : ''}>${({ all: L('all', 'semua'), open: L('needs reply', 'perlu dibalas'), answered: L('answered', 'dijawab'), closed: L('closed', 'ditutup') } as Record<string, string>)[s]}</option>`)}</select></div><button class="btn btn-secondary">${L("Filter", "Tapis")}</button></form>
    ${ticketList(staffTickets(false, status), lang)}</div>`;
  res.send(page(req, { title: L("Support inbox", "Peti sokongan"), body, area: 'staff' }));
});

staffRouter.get('/staff/support/:ref', (req, res) => {
  const tk = ticketByRef(String(req.params.ref));
  if (!tk) throw Object.assign(new Error('nf'), { status: 404 });
  const u = get<{ display_name: string; email: string }>('SELECT display_name, email FROM users WHERE id = ?', tk.user_id)!;
  const msgs = messagesFor(tk.id);
  const { lang } = req.ctx;
  const L = bi(lang);
  const body = html`<div class="wrap narrow form-page">
    <p style="margin:0"><a href="${tk.is_assistance ? '/staff/assistance' : '/staff/support'}">← ${L('Back', 'Kembali')}</a></p>
    <h1>${tk.subject}</h1>
    <p class="muted">${tk.ref} · ${tk.category} · ${L('from', 'daripada')} ${u.display_name} (${u.email})${tk.contact_preference === 'call' ? ` · ${L('Call back requested:', 'Minta panggilan semula:')} ${tk.contact_phone}` : ''}${tk.preferred_lang ? ` · ${L('Prefers', 'Memilih')} ${tk.preferred_lang === 'ms' ? 'Bahasa Melayu' : 'English'}` : ''}</p>
    ${tk.is_assistance ? html`<p class="notice">${L("Community assistance: explain the process and answer questions. Do not sign in as the member, and do not accept declarations or submit forms on their behalf.", "Bantuan komuniti: terangkan proses dan jawab soalan. Jangan log masuk sebagai ahli, dan jangan terima akuan atau hantar borang bagi pihak mereka.")}</p>` : ''}
    <form method="post" action="/staff/support/${tk.ref}/assign" class="inline-form assign-row">${csrfField(req)}
      <span>${L('Assigned to:', 'Ditugaskan kepada:')} <strong>${tk.assigned_to ? get<{ n: string }>('SELECT display_name AS n FROM users WHERE id = ?', tk.assigned_to)?.n ?? '—' : L('nobody yet', 'belum ada')}</strong></span>
      ${tk.assigned_to === req.ctx.user!.id || (req.ctx.ws && !roleAllows(req.ctx.ws.role, 'POST', `/staff/support/${tk.ref}/assign`)) ? '' : html`<button class="btn btn-small btn-secondary">${L('Assign to me', 'Tugaskan kepada saya')}</button>`}</form>
    <ul class="thread">${msgs.map((m) => html`<li class="${m.author_type === 'staff' ? 'staff-msg' : ''}"><span class="who">${m.author_name} (${m.author_type})</span><span class="muted small">${fmtDateTimeMY(m.created_at, lang, true)}</span><div class="body">${m.body}</div></li>`)}</ul>
    <form method="post" action="/staff/support/${tk.ref}/reply">${csrfField(req)}
      <div class="field"><label for="f-tpl">${L('Start from a template (optional)', 'Mula daripada templat (pilihan)')}</label>
        <select id="f-tpl" data-template-for="f-body" data-replace-msg="${L('Replace what you have written?', 'Gantikan apa yang telah anda tulis?')}"><option value="">${L('No template', 'Tiada templat')}</option>
        ${(['en', 'ms'] as const).map((tl) => html`<optgroup label="${tl === 'ms' ? 'Bahasa Melayu' : 'English'}">${REPLY_TEMPLATES.map((tp) => html`<option value="${tp[tl].text}">${tp[tl].name}</option>`)}</optgroup>`)}</select>
        <span class="hint">${L('Picking one fills the box below. Edit it before sending.', 'Memilih satu akan mengisi kotak di bawah. Sunting sebelum menghantar.')}${tk.preferred_lang ? ` ${L('The member prefers', 'Ahli memilih')} ${tk.preferred_lang === 'ms' ? 'Bahasa Melayu' : 'English'}.` : ''}</span></div>
      ${textarea({ name: 'body', label: L("Reply to member", "Balas kepada ahli"), rows: 6 })}
      <label class="check"><input type="checkbox" name="close"><span>${L("Close the ticket after replying", "Tutup tiket selepas membalas")}</span></label>
      <button class="btn btn-primary">${L("Send reply", "Hantar balasan")}</button></form>
  </div>`;
  res.send(page(req, { title: tk.ref, body, area: 'staff' }));
});

staffRouter.post('/staff/support/:ref/assign', (req, res) => {
  const tk = ticketByRef(String(req.params.ref));
  if (!tk) throw Object.assign(new Error('nf'), { status: 404 });
  run('UPDATE tickets SET assigned_to = ? WHERE id = ?', req.ctx.user!.id, tk.id);
  audit(req.ctx.user!.id, 'ticket_assigned', 'ticket', tk.ref);
  flash(req, 'success', bi(req.ctx.lang)('Assigned to you.', 'Ditugaskan kepada anda.'));
  res.redirect(`/staff/support/${tk.ref}`);
});

/** Plain, honest reply starters. They promise nothing the demo cannot do (no calls, no email). */
const REPLY_TEMPLATES = [
  { en: { name: 'We have your message', text: 'Thank you for your message. We have read it and will reply here in your JagaKerja account.' },
    ms: { name: 'Mesej anda diterima', text: 'Terima kasih atas mesej anda. Kami telah membacanya dan akan membalas di sini dalam akaun JagaKerja anda.' } },
  { en: { name: 'Discharge document needed', text: "To check your claim we need a clear photo or PDF of the hospital discharge note showing your child's name, the hospital, and the admission and discharge dates. You can add it from your claim page." },
    ms: { name: 'Dokumen discaj diperlukan', text: 'Untuk menyemak tuntutan anda, kami memerlukan gambar jelas atau PDF nota discaj hospital yang menunjukkan nama anak anda, hospital, serta tarikh kemasukan dan discaj. Anda boleh menambahnya dari halaman tuntutan anda.' } },
  { en: { name: 'Contribution question', text: 'You can see every contribution and receipt in your account. If a payment failed, no money was taken and no cover was created, so you can safely try again.' },
    ms: { name: 'Soalan sumbangan', text: 'Anda boleh melihat setiap sumbangan dan resit dalam akaun anda. Jika bayaran gagal, tiada wang diambil dan tiada perlindungan diwujudkan, jadi anda boleh cuba lagi dengan selamat.' } },
  { en: { name: 'Closing the message', text: 'We are marking this message as answered. If you need anything else, reply here and it will reopen.' },
    ms: { name: 'Menutup mesej', text: 'Kami menandakan mesej ini sebagai dijawab. Jika anda memerlukan apa-apa lagi, balas di sini dan ia akan dibuka semula.' } },
];

staffRouter.post('/staff/support/:ref/reply', (req, res) => {
  const tk = ticketByRef(String(req.params.ref));
  if (!tk) throw Object.assign(new Error('nf'), { status: 404 });
  const b = req.body as Record<string, string>;
  const text = String(b.body ?? '').trim();
  const L = bi(req.ctx.lang);
  if (!text) flash(req, 'error', L('Write a reply first.', 'Tulis balasan dahulu.'));
  else { staffReply(tk, req.ctx.user!, text, b.close === 'on'); audit(req.ctx.user!.id, 'ticket_reply', 'ticket', tk.ref); flash(req, 'success', L('Reply sent. The member will see it in their account.', 'Balasan dihantar. Ahli akan melihatnya dalam akaun mereka.')); }
  res.redirect(`/staff/support/${tk.ref}`);
});

staffRouter.get('/staff/assistance', (req, res) => {
  const slots = staffSlots();
  const { lang } = req.ctx;
  const L = bi(lang);
  const tomorrow = addDays(todayMY(), 1);
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${L("Community assistance", "Bantuan komuniti")}</h1><p class="muted">${L("Requests for help with joining or claiming, and helper appointment slots. Times are Malaysia time.", "Permintaan bantuan untuk menyertai atau menuntut, dan slot temu janji pembantu. Masa ialah waktu Malaysia.")}</p></div>
    <h2>${L("Assistance requests", "Permintaan bantuan")}</h2>
    ${ticketList(staffTickets(true, 'all'), lang)}
    <div class="two-col" style="margin-top:32px">
      <section><h2>${L("Upcoming helper slots", "Slot pembantu akan datang")}</h2>
        ${slots.length ? html`<ul class="slot-list">${slots.map((s) => html`<li><strong>${fmtDateTimeMY(s.starts_at, lang, true)}</strong> · ${s.duration_min} min · ${s.helper_name} (${s.languages})
          ${s.cancelled_at ? html` <span class="tag">${L("cancelled", "dibatalkan")}</span>` : s.booking_id ? html`<br>${L('Booked by', 'Ditempah oleh')} <strong>${s.booked_by}</strong> · ${s.topic} · ${L('call', 'hubungi')} ${s.contact_phone}${s.note ? html`<br><span class="muted">${s.note}</span>` : ''}` : html` <span class="tag">${L("available", "tersedia")}</span>`}
          ${s.cancelled_at ? '' : html`<form method="post" action="/staff/slots/${s.id}/cancel" style="margin-top:6px">${csrfField(req)}<button class="btn btn-small btn-danger">${s.booking_id ? L('Cancel slot and notify member', 'Batalkan slot dan maklumkan ahli') : L('Cancel slot', 'Batalkan slot')}</button></form>`}</li>`)}</ul>` : html`<p>${L("No upcoming slots.", "Tiada slot akan datang.")}</p>`}
      </section>
      <section><h2>${L("Create a slot", "Cipta slot")}</h2>
        <form method="post" action="/staff/slots">${csrfField(req)}
          <div class="field"><label for="f-date">${L("Date", "Tarikh")}</label><input id="f-date" type="date" name="date" value="${tomorrow}" min="${todayMY()}"></div>
          <div class="field"><label for="f-time">${L("Start time (Malaysia time)", "Masa mula (waktu Malaysia)")}</label><input id="f-time" type="time" name="time" value="10:00"></div>
          <div class="field"><label for="f-dur">${L("Length", "Tempoh")}</label><select id="f-dur" name="duration"><option value="20">20 ${L('minutes', 'minit')}</option><option value="30" selected>30 ${L('minutes', 'minit')}</option><option value="45">45 ${L('minutes', 'minit')}</option></select></div>
          <div class="field"><label for="f-helper">${L("Helper name", "Nama pembantu")}</label><input id="f-helper" type="text" name="helper" value="${req.ctx.user!.display_name}" maxlength="80"></div>
          <div class="field"><label for="f-langs">${L("Languages", "Bahasa")}</label><input id="f-langs" type="text" name="languages" value="Bahasa Melayu, English" maxlength="80"></div>
          <button class="btn btn-primary">${L("Create slot", "Cipta slot")}</button></form>
      </section>
    </div>
  </div>`;
  res.send(page(req, { title: L("Community assistance", "Bantuan komuniti"), body, area: 'staff' }));
});

staffRouter.post('/staff/slots', (req, res) => {
  const b = req.body as Record<string, string>;
  const date = String(b.date ?? ''), time = String(b.time ?? '');
  const L = bi(req.ctx.lang);
  if (!isValidDate(date) || !/^\d{2}:\d{2}$/.test(time) || !String(b.helper ?? '').trim()) { flash(req, 'error', L("Enter a valid date, time and helper name.", "Masukkan tarikh, masa dan nama pembantu yang sah.")); res.redirect('/staff/assistance'); return; }
  const starts = malaysiaLocalToUTC(date, time);
  if (starts <= new Date().toISOString()) { flash(req, 'error', L("Choose a time in the future.", "Pilih masa pada masa hadapan.")); res.redirect('/staff/assistance'); return; }
  createSlot(req.ctx.user!, starts, Math.min(90, Math.max(10, Number(b.duration) || 30)), String(b.helper).trim().slice(0, 80), String(b.languages ?? '').trim().slice(0, 80) || 'Bahasa Melayu');
  flash(req, 'success', L("Slot created. Members can book it now.", "Slot dicipta. Ahli boleh menempahnya sekarang."));
  res.redirect('/staff/assistance');
});

staffRouter.post('/staff/slots/:id/cancel', (req, res) => {
  cancelSlot(Number(req.params.id));
  audit(req.ctx.user!.id, 'slot_cancelled', 'helper_slot', String(req.params.id));
  flash(req, 'success', bi(req.ctx.lang)('Slot cancelled.', 'Slot dibatalkan.'));
  res.redirect('/staff/assistance');
});
