import { Router, type Request } from 'express';
import { audit, clearFailures, flash, isLocked, recordFailure, requireStaff, signIn, verifyPassword } from '../auth.ts';
import { all, get } from '../db.ts';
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

const STATUS_FILTERS = ['queue', 'all', 'submitted', 'under_review', 'info_requested', 'review_requested', 'approved', 'declined', 'paid'];

staffRouter.get('/staff', (req, res) => {
  const { t, lang } = req.ctx;
  const status = STATUS_FILTERS.includes(String(req.query.status)) ? String(req.query.status) : 'queue';
  const q = String(req.query.q ?? '').slice(0, 30);
  const rows = staffQueue({ status, q });
  const label = (s: string) => (s === 'queue' ? 'Waiting for review' : s === 'all' ? 'All claims' : t(`st.${s}` as Key));
  const body = html`<div class="wrap">
    <div class="page-head"><h1>Claims queue</h1><p class="muted">Claims waiting for a decision come first. Drafts are private to members and are not shown.</p></div>
    <form method="get" action="/staff" class="filters" role="search">
      <div class="field"><label for="f-status">Status</label><select id="f-status" name="status">${STATUS_FILTERS.map((s) => html`<option value="${s}" ${s === status ? raw('selected') : ''}>${label(s)}</option>`)}</select></div>
      <div class="field"><label for="f-q">Claim reference</label><input id="f-q" type="search" name="q" value="${q}" placeholder="JK-CL-"></div>
      <button class="btn btn-secondary">Filter</button>
    </form>
    ${rows.length ? html`<div class="table-wrap"><table class="data">
      <thead><tr><th>Reference</th><th>Status</th><th>Member</th><th>Child</th><th>Hospital</th><th>Admission</th><th class="num">Nights</th><th>Submitted</th></tr></thead>
      <tbody>${rows.map((c) => html`<tr>
        <td class="nowrap"><a href="/staff/claims/${c.ref}"><strong>${c.ref}</strong></a></td><td>${statusPill(t, c.status)}</td><td>${c.member_name}</td><td>${c.child_name}</td>
        <td>${c.hospital_name ?? '—'}<br><span class="muted small">${c.hospital_type ?? ''}</span></td><td>${fmtDate(c.admission_date, lang)}</td>
        <td class="num">${nightsOf(c) ?? '—'}</td><td>${fmtDateTimeMY(c.submitted_at, lang)}</td></tr>`)}</tbody></table></div>`
      : html`<p class="lead">No claims match this filter.</p>`}
  </div>`;
  res.send(page(req, { title: 'Claims queue', body, area: 'staff' }));
});

// ---------- Claim detail ----------

function staffTimeline(req: Request, c: Claim): SafeHtml {
  const { t, lang } = req.ctx;
  return html`<ol class="timeline" data-timeline="staff-${c.ref}" data-last-event="${events(c.id).slice(-1)[0]?.id ?? 0}">${events(c.id).map((e) => {
    const key = `ev.${e.action}`;
    return html`<li data-event-id="${e.id}"><span class="dot" aria-hidden="true">${e.actor_type === 'staff' ? 'S' : e.actor_type === 'member' ? 'M' : '•'}</span>
      <span class="what">${t.has(key) ? t(key as Key, { amount: rm(PLAN.benefitSen) }) : e.action}${e.to_status && e.from_status !== e.to_status ? html` <span class="tag">${e.from_status ?? '—'} → ${e.to_status}</span>` : ''}</span>
      <span class="when">${fmtDateTimeMY(e.created_at, lang, true)} · ${e.actor_type === 'staff' ? 'Staff' : e.actor_type === 'member' ? 'Member' : 'System'}: ${e.actor_name ?? '—'}</span>
      ${e.public_message ? html`<div class="msg"><strong>Visible to member:</strong> ${e.public_message}</div>` : ''}
      ${e.private_note ? html`<div class="msg private" data-label="Private staff note">${e.private_note}</div>` : ''}</li>`;
  })}</ol>`;
}

staffRouter.get('/staff/claims/:ref', (req, res) => {
  const { t, lang } = req.ctx;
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
  const risks = riskFlags(c);
  const n = nightsOf(c);
  const exp = html`<input type="hidden" name="expected_status" value="${c.status}">`;

  const label = (id: string) => t(`ready.i.${id}` as Key, { min: PLAN.minNights });
  let actions: SafeHtml;
  if (c.status === 'submitted' || c.status === 'review_requested') {
    actions = html`<form method="post" action="/staff/claims/${c.ref}/start-review">${csrfField(req)}${exp}
      <p>${c.status === 'review_requested' ? 'The member asked for another review. Starting review lets you approve or decline again.' : 'Take this claim to start checking the evidence.'}</p>
      <button class="btn btn-primary">Start review</button></form>`;
  } else if (c.status === 'under_review') {
    actions = html`
      <form method="post" action="/staff/claims/${c.ref}/approve">${csrfField(req)}${exp}
        <h3>Approve ${rm(PLAN.benefitSen)} benefit</h3>
        ${checks.every((i) => i.ok) ? '' : html`<p class="error-msg">Automated checks are failing. Approval will be refused until they pass.</p>`}
        <label class="check"><input type="checkbox" name="confirm" value="yes"><span>I have reviewed the evidence. The admission was unplanned and medically necessary, and the document matches the named child, hospital and dates.</span></label>
        ${textarea({ name: 'note', label: 'Private note (optional)', rows: 2 })}
        <button class="btn btn-primary">Approve claim</button></form>
      <form method="post" action="/staff/claims/${c.ref}/request-info">${csrfField(req)}${exp}
        <h3>Request more information</h3>
        ${textarea({ name: 'message', label: 'Message to the member (they will see this)', rows: 3, hint: 'Say exactly what is missing, for example a clearer photo showing the discharge date.' })}
        ${textarea({ name: 'note', label: 'Private note (optional)', rows: 2 })}
        <button class="btn btn-secondary">Send request</button></form>
      <form method="post" action="/staff/claims/${c.ref}/decline">${csrfField(req)}${exp}
        <h3>Decline</h3>
        <div class="field"><label for="f-reason">Reason (shown to the member in plain language)</label>
          <select id="f-reason" name="reason"><option value="">Choose a reason</option>${DECLINE_REASONS.map((r) => html`<option value="${r}">${t(`dr.${r}` as Key, { n: PLAN.minNights })}</option>`)}</select></div>
        ${textarea({ name: 'message', label: review?.status === 'open' ? 'Review outcome explanation for the member (required)' : 'Explanation for the member (required for "Another reason")', rows: 3 })}
        ${textarea({ name: 'note', label: 'Private note (optional)', rows: 2 })}
        <button class="btn btn-danger">Decline claim</button></form>`;
  } else if (c.status === 'approved') {
    actions = html`<form method="post" action="/staff/claims/${c.ref}/payout">${csrfField(req)}${exp}
      <h3>Record payout</h3>
      ${fundCash < PLAN.benefitSen ? html`<p class="notice notice-warn"><strong>Fund shortfall</strong>The participants' fund holds ${rm(fundCash, true)}, less than this ${rm(PLAN.benefitSen)} benefit. See <a href="/staff/fund">Fund health &amp; Qard</a> before paying.</p>` : ''}
      <p>Sends ${rm(PLAN.benefitSen)} through the <strong>sandbox payout provider</strong>. No real money moves. The claim shows "Paid" only after the provider confirms success.</p>
      ${payout?.status === 'failed' ? html`<p class="error-msg">Last attempt failed (${payout.attempts} attempt${payout.attempts === 1 ? '' : 's'}). You can retry.</p>` : ''}
      <div class="field"><label for="f-sim">Sandbox outcome</label><select id="f-sim" name="simulate"><option value="success">Payout succeeds</option><option value="failure">Simulate a failed payout</option></select></div>
      <button class="btn btn-primary">Record simulated payout of ${rm(PLAN.benefitSen)}</button></form>`;
  } else {
    actions = html`<p>No decision actions for a claim that is <strong>${t(`st.${c.status}` as Key)}</strong>.</p>`;
  }

  const body = html`<div class="wrap">
    <div class="page-head"><p style="margin:0"><a href="/staff">← Claims queue</a></p>
      <h1 style="display:flex;flex-wrap:wrap;gap:12px;align-items:center">${c.ref} ${statusPill(t, c.status)}</h1>
      <p class="muted">Submitted ${fmtDateTimeMY(c.submitted_at, lang, true)}${c.decided_at ? ` · Last decision ${fmtDateTimeMY(c.decided_at, lang, true)}` : ''}</p></div>
    <div class="staff-grid">
      <div>
        <section class="panel"><h2>Submitted information</h2>
          <dl class="details-grid">
            <div><dt>Member</dt><dd>${member.full_name}</dd></div><div><dt>Certificate</dt><dd>${member.certificate_no ?? '—'}</dd></div>
            <div><dt>Named child</dt><dd>${child.full_name} (born ${fmtDate(child.birth_date, lang)})</dd></div><div><dt>Child on claim</dt><dd>${c.child_id === child.id ? '✓ Named child' : '✕ Not the named child'}</dd></div>
            <div><dt>Hospital</dt><dd>${c.hospital_name ?? '—'}</dd></div><div><dt>Hospital type</dt><dd>${c.hospital_type ?? '—'}</dd></div>
            <div><dt>Admission</dt><dd>${fmtDate(c.admission_date, lang)}</dd></div><div><dt>Discharge</dt><dd>${fmtDate(c.discharge_date, lang)}</dd></div>
            <div><dt>Calculated nights</dt><dd>${n ?? '—'} (minimum ${PLAN.minNights})</dd></div><div><dt>Admission type</dt><dd>${c.admission_kind ?? '—'}</dd></div>
            <div><dt>Relationship</dt><dd>${member.relationship}</dd></div><div><dt>Work</dt><dd>${t(`work.${member.work_type}` as Key)}</dd></div>
          </dl>
          <h3>What happened</h3><p style="white-space:pre-wrap">${c.circumstances ?? '—'}</p>
          <h3>Work-interruption declaration</h3><p style="white-space:pre-wrap">${c.work_impact ?? '—'}</p>
          <p class="muted">Declaration accepted by the member: ${fmtDateTimeMY(c.declaration_accepted_at, lang, true)}</p>
        </section>
        <section class="panel"><h2>Evidence</h2>
          <p class="muted">Files are private and served only to the member and staff. A file upload alone does not prove eligibility: check it matches the child, hospital and dates.</p>
          ${docs.length ? docs.map((d) => html`<div class="evidence">
            <p style="margin:0 0 6px"><strong>${d.original_name}</strong> <span class="tag">${d.purpose.replace('_', ' ')}</span> <span class="muted small">${(d.size_bytes / 1024).toFixed(0)} KB · ${fmtDateTimeMY(d.created_at, lang)}</span>
              ${d.removed_at ? html` <span class="tag">removed by member</span>` : ''} · <a href="/files/${d.public_id}" target="_blank" rel="noopener">Open in new tab</a></p>
            ${d.mime === 'application/pdf' ? html`<iframe src="/files/${d.public_id}" title="${d.original_name}"></iframe>` : html`<img src="/files/${d.public_id}" alt="Evidence: ${d.original_name}" loading="lazy">`}
          </div>`) : html`<p>No documents uploaded.</p>`}
        </section>
        <section class="panel"><h2>History</h2>${staffTimeline(req, c)}
          <form method="post" action="/staff/claims/${c.ref}/note">${csrfField(req)}${textarea({ name: 'note', label: 'Add a private staff note', rows: 2 })}<button class="btn btn-secondary btn-small">Save note</button></form>
        </section>
      </div>
      <div>
        <section class="panel decision"><h2>Decision</h2>${actions}</section>
        <section class="panel"><h2>Risk flags</h2>
          ${risks.length ? html`<ul class="risk-list">${risks.map((r) => html`<li><strong>⚑ ${r.title}</strong><br><span class="small">${r.reason}</span></li>`)}</ul>` : html`<p>No risk flags.</p>`}
          <p class="small muted">Flags point to something to check by hand. They never decide the claim. Note your reasoning if you decide against them.</p></section>
        <section class="panel"><h2>Automated checks</h2>
          <p class="muted small">Calculated from the claim and stored records. Medical necessity and evidence quality are your judgement.</p>
          <ul class="check-list">${checks.map((i) => html`<li><span class="${i.ok ? 'ok' : 'bad'}" aria-hidden="true">${i.ok ? '✓' : '✕'}</span><span>${label(i.id)} <span class="visually-hidden">${i.ok ? 'passes' : 'fails'}</span>${!i.ok && i.problem ? html`<br><span class="muted small">${t(i.problem as Key, { ...(i.params ?? {}) })}</span>` : ''}</span></li>`)}</ul>
        </section>
        <section class="panel"><h2>Cover on admission date</h2>
          ${cover ? html`<p>✓ Covered by receipt <strong>${(cover as { receipt_no?: string }).receipt_no}</strong>: ${fmtDate(cover.period_start, lang)} – ${fmtDate(cover.period_end, lang)}</p>` : html`<p>✕ No paid period covers ${fmtDate(c.admission_date, lang)}.</p>`}
          <p class="muted small">${paid.length} successful contribution(s) on record. First cover ${fmtDate(paid[0]?.period_start, lang)}, latest paid until ${fmtDate(paid[paid.length - 1]?.period_end, lang)}.</p>
        </section>
        <section class="panel"><h2>Benefit limit and claim history</h2>
          ${benefits.length ? html`<ul>${benefits.map((b) => html`<li>${b.ref}: approved benefit for admission ${fmtDate(b.admission_date, lang)}; available again ${fmtDate(benefitAvailableAgain(b.admission_date), lang)}</li>`)}</ul>` : html`<p>No other approved benefits for this household.</p>`}
          ${others.length ? html`<p class="small">Other claims: ${others.map((o, i) => html`${i ? ', ' : ''}<a href="/staff/claims/${o.ref}">${o.ref}</a> (${t(`st.${o.status}` as Key)})`)}</p>` : ''}
        </section>
        ${review ? html`<section class="panel"><h2>Review request</h2>
          <p><strong>Status:</strong> ${review.status}</p><p><strong>Member's reason:</strong></p><p style="white-space:pre-wrap">${review.reason}</p>
          <p><strong>Original decision:</strong> ${review.original_decline_reason ? t(`dr.${review.original_decline_reason}` as Key, { n: PLAN.minNights }) : '—'}${review.original_decline_message ? ` — ${review.original_decline_message}` : ''}</p>
          ${review.outcome_explanation ? html`<p><strong>Outcome explanation:</strong> ${review.outcome_explanation}</p>` : ''}</section>` : ''}
        ${payout ? html`<section class="panel"><h2>Payout</h2><p>${payout.ref} · ${payout.status} · ${payout.attempts} attempt(s)${payout.provider_ref ? ` · provider ref ${payout.provider_ref}` : ''}</p></section>` : ''}
      </div>
    </div>
  </div>`;
  res.send(page(req, { title: `${c.ref} · Staff`, body, area: 'staff' }));
});

function claimErrorMessage(req: Request, e: ClaimError): string {
  const t = req.ctx.t;
  switch (e.code) {
    case 'stale': return `This claim changed in another tab or by another officer (now "${t(`st.${String(e.params.status)}` as Key)}"). Nothing was changed. Review the latest information below.`;
    case 'rules': return `Approval refused. Failing checks: ${(e.params.failing as string[]).map((id) => t(`ready.i.${id}` as Key, { min: PLAN.minNights })).join('; ')}.`;
    case 'confirm_required': return 'Tick the confirmation that you have reviewed the evidence before approving.';
    case 'message_required': return 'Write a message for the member.';
    case 'reason_required': return 'Choose a decline reason.';
    case 'not_allowed': return 'That action is not allowed for this claim\'s status.';
    case 'payout_failed': return 'The sandbox payout provider reported a failure. Nothing was paid and the claim stays Approved. You can retry.';
    default: return 'The action could not be completed.';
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

staffAction('start-review', (req, ref, exp) => { staffStartReview(ref, req.ctx.user!, exp); return 'Review started.'; });
staffAction('request-info', (req, ref, exp, b) => { staffRequestInfo(ref, req.ctx.user!, exp, String(b.message ?? ''), String(b.note ?? '')); return 'Information requested. The member has been notified.'; });
staffAction('approve', (req, ref, exp, b) => { staffApprove(ref, req.ctx.user!, exp, String(b.note ?? ''), b.confirm === 'yes'); return 'Claim approved. Record the payout when ready.'; });
staffAction('decline', (req, ref, exp, b) => { staffDecline(ref, req.ctx.user!, exp, String(b.reason ?? ''), String(b.message ?? ''), String(b.note ?? '')); return 'Claim declined. The member can read the reason.'; });
staffAction('payout', (req, ref, exp, b) => {
  const r = staffRecordPayout(ref, req.ctx.user!, exp, b.simulate === 'failure');
  if (r === 'already_paid') return 'This benefit has already been paid. No second payout was made.';
  if (r === 'failed') throw new ClaimError('payout_failed');
  return `Simulated payout of ${rm(PLAN.benefitSen)} recorded. The claim is now Paid.`;
});
staffAction('note', (req, ref, _exp, b) => { staffAddNote(ref, req.ctx.user!, String(b.note ?? '')); return 'Private note saved.'; });

// ---------- Finance ----------

staffRouter.get('/staff/finance', (req, res) => {
  const today = todayMY();
  const f = financeTotals(today);
  const kpi = (k: string, v: string, basis: string) => html`<div><span class="k">${k}</span><span class="v">${v}</span><span class="basis">${basis}</span></div>`;
  const recent = all<{ receipt_no: string; amount_sen: number; tabarru_sen: number; wakalah_sen: number; paid_at: string; full_name: string }>(
    'SELECT c.receipt_no, c.amount_sen, c.tabarru_sen, c.wakalah_sen, c.paid_at, m.full_name FROM contributions c JOIN members m ON m.id = c.member_id ORDER BY c.paid_at DESC LIMIT 15');
  const unpaid = all<{ ref: string; full_name: string; approved_at: string }>(`SELECT c.ref, m.full_name, b.approved_at FROM benefits b JOIN claims c ON c.id = b.claim_id JOIN members m ON m.id = b.member_id
     LEFT JOIN payouts p ON p.benefit_id = b.id AND p.status = 'succeeded' WHERE p.id IS NULL ORDER BY b.approved_at`);
  const body = html`<div class="wrap">
    <div class="page-head"><h1>Finance</h1><p class="muted">Every figure is calculated from stored transactions at the moment this page loads. All transactions are simulated (sandbox).</p></div>
    <div class="kpis">
      ${kpi('Contributions received', rm(f.contributionsSen, true), `${f.contributionCount} successful contribution(s) × ${rm(PLAN.contributionSen, true)}, summed from the contributions table.`)}
      ${kpi('Allocated to shared fund (tabarruʿ)', rm(f.tabarruCreditsSen, true), `${f.contributionCount} × ${rm(PLAN.tabarruSen, true)}: sum of tabarru_fund credits in the fund ledger.`)}
      ${kpi('Operator fees (wakalah)', rm(f.wakalahSen, true), `${f.contributionCount} × ${rm(PLAN.wakalahSen, true)}: sum of operator_wakalah credits in the fund ledger.`)}
      ${kpi('Simulated payouts', rm(f.payoutsSen, true), `${f.payoutsCount} payout(s) with provider status "succeeded".`)}
      ${kpi('Approved, not yet paid', rm(f.approvedUnpaidSen, true), `${f.approvedUnpaidCount} approved benefit(s) without a successful payout.`)}
      ${kpi('Shared fund balance', rm(f.fundBalanceSen, true), 'Tabarruʿ credits minus benefit payouts debited from the fund.')}
      ${kpi('Members covered today', String(f.activeMembers), `Members with a paid period that includes ${fmtDate(today, 'en')}.`)}
      ${kpi('Failed contribution attempts', String(f.failedPayments), 'Payment intents the sandbox provider reported as failed. These create no cover and no ledger entries.')}
    </div>
    <div class="two-col" style="margin-top:32px">
      <section><h2>Latest contributions</h2>
        ${recent.length ? html`<div class="table-wrap"><table class="data"><thead><tr><th>Receipt</th><th>Member</th><th class="num">Fund</th><th class="num">Fee</th><th>Paid</th></tr></thead>
        <tbody>${recent.map((r) => html`<tr><td>${r.receipt_no}</td><td>${r.full_name}</td><td class="num">${rm(r.tabarru_sen, true)}</td><td class="num">${rm(r.wakalah_sen, true)}</td><td>${fmtDateTimeMY(r.paid_at, 'en')}</td></tr>`)}</tbody></table></div>` : html`<p>No contributions yet.</p>`}
      </section>
      <section><h2>Approved benefits awaiting payout</h2>
        ${unpaid.length ? html`<ul class="stack-table">${unpaid.map((u) => html`<li><a href="/staff/claims/${u.ref}"><strong>${u.ref}</strong></a><span>${rm(PLAN.benefitSen)}</span><span class="meta">${u.full_name} · approved ${fmtDateTimeMY(u.approved_at, 'en')}</span></li>`)}</ul>` : html`<p>None.</p>`}
      </section>
    </div>
  </div>`;
  res.send(page(req, { title: 'Finance', body, area: 'staff' }));
});

// ---------- Support inbox and community assistance ----------

function ticketList(rows: ReturnType<typeof staffTickets>, lang: 'en' | 'ms'): SafeHtml {
  if (!rows.length) return html`<p>No messages.</p>`;
  return html`<div class="table-wrap"><table class="data"><thead><tr><th>Ticket</th><th>Status</th><th>From</th><th>Subject</th><th>Contact</th><th>Updated</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr><td><a href="/staff/support/${r.ref}"><strong>${r.ref}</strong></a></td>
      <td><span class="status ${r.status === 'open' ? 'st-info_requested' : r.status === 'answered' ? 'st-ok' : 'st-wait'}">${r.status === 'open' ? 'Needs reply' : r.status}</span></td>
      <td>${r.user_name}</td><td>${r.subject}<br><span class="muted small">${r.last_message.slice(0, 90)}</span></td>
      <td>${r.contact_preference === 'call' ? `Call back: ${r.contact_phone}` : 'In-app'}${r.preferred_lang ? html`<br><span class="muted small">${r.preferred_lang === 'ms' ? 'Bahasa Melayu' : 'English'}</span>` : ''}</td>
      <td>${fmtDateTimeMY(r.updated_at, lang)}</td></tr>`)}</tbody></table></div>`;
}

staffRouter.get('/staff/support', (req, res) => {
  const status = ['open', 'answered', 'closed', 'all'].includes(String(req.query.status)) ? String(req.query.status) : 'all';
  const body = html`<div class="wrap"><div class="page-head"><h1>Support inbox</h1><p class="muted">Replies appear in the member's own account and notifications.</p></div>
    <form method="get" class="filters"><div class="field"><label for="f-st">Status</label><select id="f-st" name="status">${['all', 'open', 'answered', 'closed'].map((s) => html`<option ${s === status ? raw('selected') : ''}>${s}</option>`)}</select></div><button class="btn btn-secondary">Filter</button></form>
    ${ticketList(staffTickets(false, status), 'en')}</div>`;
  res.send(page(req, { title: 'Support inbox', body, area: 'staff' }));
});

staffRouter.get('/staff/support/:ref', (req, res) => {
  const tk = ticketByRef(String(req.params.ref));
  if (!tk) throw Object.assign(new Error('nf'), { status: 404 });
  const u = get<{ display_name: string; email: string }>('SELECT display_name, email FROM users WHERE id = ?', tk.user_id)!;
  const msgs = messagesFor(tk.id);
  const body = html`<div class="wrap narrow form-page">
    <p style="margin:0"><a href="${tk.is_assistance ? '/staff/assistance' : '/staff/support'}">← Back</a></p>
    <h1>${tk.subject}</h1>
    <p class="muted">${tk.ref} · ${tk.category} · from ${u.display_name} (${u.email})${tk.contact_preference === 'call' ? ` · Call back requested: ${tk.contact_phone}` : ''}${tk.preferred_lang ? ` · Prefers ${tk.preferred_lang === 'ms' ? 'Bahasa Melayu' : 'English'}` : ''}</p>
    ${tk.is_assistance ? html`<p class="notice">Community assistance: explain the process and answer questions. Do not sign in as the member, and do not accept declarations or submit forms on their behalf.</p>` : ''}
    <ul class="thread">${msgs.map((m) => html`<li class="${m.author_type === 'staff' ? 'staff-msg' : ''}"><span class="who">${m.author_name} (${m.author_type})</span><span class="muted small">${fmtDateTimeMY(m.created_at, 'en', true)}</span><div class="body">${m.body}</div></li>`)}</ul>
    <form method="post" action="/staff/support/${tk.ref}/reply">${csrfField(req)}
      ${textarea({ name: 'body', label: 'Reply to member', rows: 4 })}
      <label class="check"><input type="checkbox" name="close"><span>Close the ticket after replying</span></label>
      <button class="btn btn-primary">Send reply</button></form>
  </div>`;
  res.send(page(req, { title: tk.ref, body, area: 'staff' }));
});

staffRouter.post('/staff/support/:ref/reply', (req, res) => {
  const tk = ticketByRef(String(req.params.ref));
  if (!tk) throw Object.assign(new Error('nf'), { status: 404 });
  const b = req.body as Record<string, string>;
  const text = String(b.body ?? '').trim();
  if (!text) flash(req, 'error', 'Write a reply first.');
  else { staffReply(tk, req.ctx.user!, text, b.close === 'on'); audit(req.ctx.user!.id, 'ticket_reply', 'ticket', tk.ref); flash(req, 'success', 'Reply sent. The member will see it in their account.'); }
  res.redirect(`/staff/support/${tk.ref}`);
});

staffRouter.get('/staff/assistance', (req, res) => {
  const slots = staffSlots();
  const tomorrow = addDays(todayMY(), 1);
  const body = html`<div class="wrap">
    <div class="page-head"><h1>Community assistance</h1><p class="muted">Requests for help with joining or claiming, and helper appointment slots. Times are Malaysia time.</p></div>
    <h2>Assistance requests</h2>
    ${ticketList(staffTickets(true, 'all'), 'en')}
    <div class="two-col" style="margin-top:32px">
      <section><h2>Upcoming helper slots</h2>
        ${slots.length ? html`<ul class="slot-list">${slots.map((s) => html`<li><strong>${fmtDateTimeMY(s.starts_at, 'en', true)}</strong> · ${s.duration_min} min · ${s.helper_name} (${s.languages})
          ${s.cancelled_at ? html` <span class="tag">cancelled</span>` : s.booking_id ? html`<br>Booked by <strong>${s.booked_by}</strong> · ${s.topic} · call ${s.contact_phone}${s.note ? html`<br><span class="muted">${s.note}</span>` : ''}` : html` <span class="tag">available</span>`}
          ${s.cancelled_at ? '' : html`<form method="post" action="/staff/slots/${s.id}/cancel" style="margin-top:6px">${csrfField(req)}<button class="btn btn-small btn-danger">Cancel slot${s.booking_id ? ' and notify member' : ''}</button></form>`}</li>`)}</ul>` : html`<p>No upcoming slots.</p>`}
      </section>
      <section><h2>Create a slot</h2>
        <form method="post" action="/staff/slots">${csrfField(req)}
          <div class="field"><label for="f-date">Date</label><input id="f-date" type="date" name="date" value="${tomorrow}" min="${todayMY()}"></div>
          <div class="field"><label for="f-time">Start time (Malaysia time)</label><input id="f-time" type="time" name="time" value="10:00"></div>
          <div class="field"><label for="f-dur">Length</label><select id="f-dur" name="duration"><option value="20">20 minutes</option><option value="30" selected>30 minutes</option><option value="45">45 minutes</option></select></div>
          <div class="field"><label for="f-helper">Helper name</label><input id="f-helper" type="text" name="helper" value="${req.ctx.user!.display_name}" maxlength="80"></div>
          <div class="field"><label for="f-langs">Languages</label><input id="f-langs" type="text" name="languages" value="Bahasa Melayu, English" maxlength="80"></div>
          <button class="btn btn-primary">Create slot</button></form>
      </section>
    </div>
  </div>`;
  res.send(page(req, { title: 'Community assistance', body, area: 'staff' }));
});

staffRouter.post('/staff/slots', (req, res) => {
  const b = req.body as Record<string, string>;
  const date = String(b.date ?? ''), time = String(b.time ?? '');
  if (!isValidDate(date) || !/^\d{2}:\d{2}$/.test(time) || !String(b.helper ?? '').trim()) { flash(req, 'error', 'Enter a valid date, time and helper name.'); res.redirect('/staff/assistance'); return; }
  const starts = malaysiaLocalToUTC(date, time);
  if (starts <= new Date().toISOString()) { flash(req, 'error', 'Choose a time in the future.'); res.redirect('/staff/assistance'); return; }
  createSlot(req.ctx.user!, starts, Math.min(90, Math.max(10, Number(b.duration) || 30)), String(b.helper).trim().slice(0, 80), String(b.languages ?? '').trim().slice(0, 80) || 'Bahasa Melayu');
  flash(req, 'success', 'Slot created. Members can book it now.');
  res.redirect('/staff/assistance');
});

staffRouter.post('/staff/slots/:id/cancel', (req, res) => {
  cancelSlot(Number(req.params.id));
  audit(req.ctx.user!.id, 'slot_cancelled', 'helper_slot', String(req.params.id));
  flash(req, 'success', 'Slot cancelled.');
  res.redirect('/staff/assistance');
});
