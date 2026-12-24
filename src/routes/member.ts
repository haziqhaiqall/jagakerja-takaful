import { Router, type Request } from 'express';
import { flash, requireEnrolled, requireMemberUser } from '../auth.ts';
import { all, get, run } from '../db.ts';
import { addDays, addMonthsClamped, cmp, daysInMonth, fmtDate, fmtDateTimeMY, monthLong, parts, todayMY, weekdayIndex, weekdayNames } from '../dates.ts';
import { html, raw, type SafeHtml } from '../html.ts';
import type { Key } from '../i18n.ts';
import { PLAN, benefitAvailableAgain, coverTimeline, rm } from '../plan.ts';
import { approvedBenefits, benefitLimitState, coverSummary } from '../services/coverage.ts';
import { claimsForMember, draftFor, type Claim } from '../services/claims.ts';
import { memberAllocations } from '../services/finance.ts';
import { listNotifications, markAllRead } from '../services/notifications.ts';
import { contributionByIntent, handleProviderCallback, reconcileIntent, sandbox, startContribution, type Intent } from '../services/payments.ts';
import { certificatePdf, receiptPdf } from '../services/pdf.ts';
import { HOSPITAL_ICON, csrfField, splitStrip, statusPill } from '../views/ui.ts';
import { page } from '../views/layout.ts';

export const memberRouter = Router();

type Child = { id: number; full_name: string; birth_date: string; age_at_enrolment: number };
const childOf = (memberId: number) => get<Child>('SELECT * FROM children WHERE member_id = ?', memberId)!;
const firstName = (n: string) => n.split(' ')[0];

// ---------- Dashboard ----------

memberRouter.get('/account', requireMemberUser, (req, res) => {
  const { t, member, user, lang } = req.ctx;
  if (!member) {
    const body = html`<div class="wrap narrow form-page"><h1>${t('dash.hello', { name: firstName(user!.display_name) })}</h1>
      <h2>${t('dash.pending_enrol')}</h2><p class="lead">${t('dash.pending_enrol_body')}</p>
      <div class="actions"><a class="btn btn-primary" href="/join/parent">${t('dash.pending_enrol')}</a><a class="btn btn-secondary" href="/help">${t('dash.a.help')}</a></div></div>`;
    res.send(page(req, { title: t('nav.myaccount'), body }));
    return;
  }
  const today = todayMY();
  const child = childOf(member.id);
  const s = coverSummary(member.id, today);
  const claims = claimsForMember(member.id);
  const latest = claims[0];
  const draft = draftFor(member.id);
  const mine = memberAllocations(member.id);
  const amount = rm(PLAN.contributionSen);

  const q1 = s.coveredToday
    ? html`<p class="a ok"><span class="sym" aria-hidden="true">✓</span>${t('dash.covered_yes')}</p><p class="sub">${t('dash.covered_until', { date: fmtDate(s.paidUntil, lang) })}</p>`
    : s.hasPaid
      ? html`<p class="a bad"><span class="sym" aria-hidden="true">✕</span>${t('dash.covered_no')}</p><p class="sub">${t('dash.covered_no_body')}</p>`
      : html`<p class="a bad"><span class="sym" aria-hidden="true">✕</span>${t('dash.covered_no')}</p><p class="sub">${t('dash.awaiting_payment', { amount })}</p>`;

  let q2: SafeHtml;
  if (!s.hasPaid) q2 = html`<p class="a">${t('dash.not_started')}</p><a class="btn btn-primary" href="/account/pay">${t('dash.pay', { amount })}</a>`;
  else if (s.dueState === 'ahead') q2 = html`<p class="a ok"><span class="sym" aria-hidden="true">✓</span>${t('dash.paid_ahead', { date: fmtDate(s.paidUntil, lang) })}</p><p class="sub">${t('dash.due_on', { date: fmtDate(s.nextDue, lang) })}</p>`;
  else if (s.dueState === 'overdue') q2 = html`<p class="a bad"><span class="sym" aria-hidden="true">!</span>${t('dash.due_overdue', { date: fmtDate(s.nextDue, lang) })}</p><a class="btn btn-primary" href="/account/pay">${t('dash.pay', { amount })}</a>`;
  else if (s.dueState === 'today') q2 = html`<p class="a">${t('dash.due_today')}</p><p class="sub">${fmtDate(s.nextDue, lang)}</p><a class="btn btn-primary" href="/account/pay">${t('dash.pay', { amount })}</a>`;
  else q2 = html`<p class="a">${fmtDate(s.nextDue, lang)}</p><p class="sub">${t('dash.due_in', { n: s.daysToDue ?? 0 })}</p><a class="btn btn-secondary" href="/account/pay">${t('dash.pay', { amount })}</a>`;

  const q3 = latest
    ? html`<p class="a" style="flex-wrap:wrap">${statusPill(t, latest.status)}</p><p class="sub"><strong>${t('dash.claim_latest', { ref: latest.ref })}</strong><br>${t(`stx.${latest.status}` as Key, { benefit: rm(PLAN.benefitSen) })}</p>
       <a class="btn btn-secondary" href="${latest.status === 'draft' ? `/account/claims/${latest.ref}/edit` : `/account/claims/${latest.ref}`}">${latest.status === 'draft' ? t('dash.a.draft') : t('dash.track')}</a>`
    : html`<p class="a">${t('dash.claim_none')}</p><p class="sub">${t('dash.claim_none_body', { child: firstName(child.full_name) })}</p>`;

  const body = html`<div class="wrap">
    <div class="dash-head"><h1>${t('dash.hello', { name: firstName(member.full_name) })}</h1>
      ${member.certificate_no ? html`<span class="muted">${t('dash.cert_no')}: <strong>${member.certificate_no}</strong></span>` : ''}</div>
    ${s.hasPaid ? html`<a class="hospital-cta" href="/account/hospital">${HOSPITAL_ICON}<span><strong>${t('dash.hospital_btn')}</strong>${t('dash.hospital_sub')}</span><span class="arrow" aria-hidden="true">→</span></a>` : html`<div style="height:20px"></div>`}
    <div class="board">
      <section aria-labelledby="q1"><h2 class="q" id="q1">${t('dash.q1')}</h2>${q1}</section>
      <section aria-labelledby="q2"><h2 class="q" id="q2">${t('dash.q2', { amount })}</h2>${q2}</section>
      <section aria-labelledby="q3"><h2 class="q" id="q3">${t('dash.q3')}</h2>${q3}</section>
    </div>

    <div class="two-col" style="margin-top:40px">
      <section>
        <h2>${t('dash.details')}</h2>
        <dl class="details-grid">
          <div><dt>${t('dash.member')}</dt><dd>${member.full_name}</dd></div>
          <div><dt>${t('dash.child')}</dt><dd>${child.full_name}</dd></div>
          <div><dt>${t('dash.cert_no')}</dt><dd>${member.certificate_no ?? '—'}</dd></div>
          <div><dt>${t('dash.cover_dates')}</dt><dd>${s.coveredToday && s.current ? `${fmtDate(s.current.period_start, lang)} – ${fmtDate(s.paidUntil, lang)}` : '—'}</dd></div>
        </dl>
        <h2 style="margin-top:32px">${t('dash.actions')}</h2>
        <ul class="action-list">
          <li><a href="/account/certificate">${t('dash.a.cert')}</a></li>
          <li><a href="/account/pay">${t('dash.a.pay')}</a></li>
          ${draft ? html`<li><a href="/account/claims/${draft.ref}/edit">${t('dash.a.draft')}</a></li>` : html`<li><a href="/account/claims/new">${t('dash.a.claim')}</a></li>`}
          <li><a href="/account/calendar">${t('dash.a.calendar')}</a></li>
          <li><a href="/help">${t('dash.a.help')}</a></li>
        </ul>
      </section>
      <div>${splitStrip(t, { mine, heading: 'h2' })}</div>
    </div>
  </div>`;
  res.send(page(req, { title: t('nav.m.overview'), body, area: 'member' }));
});

// ---------- Paying a contribution ----------

memberRouter.get('/account/pay', requireEnrolled, (req, res) => {
  const { t, member, lang } = req.ctx;
  const today = todayMY();
  const s = coverSummary(member!.id, today);
  const first = !s.hasPaid;
  const amount = rm(PLAN.contributionSen);
  let periodInfo: SafeHtml;
  if (s.dueState === 'ahead') {
    periodInfo = html`<div class="notice">${t('pay.ahead', { date: fmtDate(s.paidUntil, lang) })}</div>`;
  } else {
    const last = s.paid[s.paid.length - 1];
    const continues = !!last && cmp(addDays(last.period_end, 1), today) >= 0;
    const start = continues ? addDays(last.period_end, 1) : today;
    const anchor = continues ? last.chain_start : today;
    const idx = continues ? last.period_index + 1 : 0;
    const end = addDays(addMonthsClamped(anchor, idx + 1), -1);
    periodInfo = html`<p class="lead"><strong>${t('pay.period', { start: fmtDate(start, lang), end: fmtDate(end, lang) })}</strong></p>
      <p>${first ? t('pay.intro') : continues ? t('pay.continues') : t('pay.restart')}</p>`;
  }
  const body = html`<div class="wrap narrow form-page">
    ${first && req.query.first ? html`<p class="stepper">${t('common.step', { n: 6, total: 6 })}</p><div class="progress" aria-hidden="true"><span style="width:100%"></span></div>` : ''}
    <h1 class="reveal" tabindex="-1">${first ? t('pay.first_title') : t('pay.title')}</h1>
    ${periodInfo}
    ${splitStrip(t, { heading: 'h2' })}
    <div class="notice notice-sim" style="margin-top:20px"><strong>${t('common.simulated')}</strong>${t('pay.sim_note')}</div>
    ${s.dueState === 'ahead' ? html`<div class="actions"><a class="btn btn-secondary" href="/account">${t('pay.to_dashboard')}</a></div>` : html`
    <form method="post" action="/account/pay">${csrfField(req)}
      <div class="actions"><a class="btn btn-secondary" href="/account">${t('common.back')}</a><button class="btn btn-primary">${t('pay.btn', { amount })}</button></div>
    </form>`}
    <details class="disclosure" style="margin-top:24px"><summary>${t('pay.what_if')}</summary>
      <p>${t('plan.cover.body', { amount })}</p><p>${t('plan.cover.lapse')}</p><p class="muted">${t('plan.cover.monthend')}</p></details>
  </div>`;
  res.send(page(req, { title: t('pay.title'), body, area: 'member', focusHeading: !!req.query.first }));
});

memberRouter.post('/account/pay', requireEnrolled, (req, res) => {
  const r = startContribution(req.ctx.member!.id);
  if ('error' in r) { flash(req, 'info', req.ctx.t('pay.ahead', { date: fmtDate(r.paidUntil, req.ctx.lang) })); res.redirect('/account/pay'); return; }
  res.redirect(r.checkoutUrl);
});

function intentForMember(req: Request, ref: string): Intent | undefined {
  return get<Intent>('SELECT * FROM payment_intents WHERE ref = ? AND member_id = ?', ref, req.ctx.member!.id);
}

memberRouter.get('/account/pay/return/:ref', requireEnrolled, (req, res) => {
  const { t, lang } = req.ctx;
  const ref = String(req.params.ref);
  if (!intentForMember(req, ref)) { res.status(404); throw Object.assign(new Error('nf'), { status: 404 }); }
  // Re-check with the provider. Settled intents are returned unchanged, so refreshing is safe.
  const intent = reconcileIntent(ref)!;
  const amount = rm(PLAN.contributionSen);
  let body: SafeHtml;
  if (intent.status === 'succeeded') {
    const c = contributionByIntent(intent.id)!;
    body = html`<h1 class="reveal" tabindex="-1">✓ ${t('pay.result.success')}</h1>
      <p class="lead">${t('pay.result.success_body', { receipt: c.receipt_no, start: fmtDate(c.period_start, lang), end: fmtDate(c.period_end, lang), amount, due: fmtDate(addDays(c.period_end, 1), lang) })}</p>
      <div class="notice notice-sim">${t('pay.sim_note')}</div>
      <div class="actions"><a class="btn btn-primary" href="/account">${t('pay.to_dashboard')}</a>
        <a class="btn btn-secondary" href="/account/receipts/${c.receipt_no}.pdf">${t('pay.view_receipt')}</a>
        <a class="btn btn-secondary" href="/account/certificate">${t('pay.view_cert')}</a></div>`;
  } else if (intent.status === 'pending') {
    body = html`<h1 class="reveal" tabindex="-1">${t('pay.result.pending')}</h1><p class="lead">${t('pay.result.pending_body')}</p>
      <div class="actions"><a class="btn btn-primary" href="/account/pay/return/${intent.ref}">${t('common.try_again')}</a></div>`;
  } else {
    const failed = intent.status === 'failed';
    body = html`<h1 class="reveal" tabindex="-1">${failed ? t('pay.result.failed') : t('pay.result.cancelled')}</h1>
      <p class="lead">${failed ? t('pay.result.failed_body') : t('pay.result.cancelled_body')}</p>
      <form method="post" action="/account/pay">${csrfField(req)}<div class="actions"><button class="btn btn-primary">${t('pay.retry')}</button><a class="btn btn-secondary" href="/account">${t('pay.to_dashboard')}</a></div></form>`;
  }
  res.send(page(req, { title: t('pay.title'), body: html`<div class="wrap narrow form-page" role="status">${body}</div>`, area: 'member', focusHeading: true }));
});

// ---------- Sandbox payment provider pages ----------

function sandboxIntent(req: Request, providerRefValue: string): { row: NonNullable<ReturnType<typeof sandbox.find>>; intent: Intent } | null {
  const row = sandbox.find(providerRefValue);
  if (!row || row.kind !== 'collection') return null;
  const intent = intentForMember(req, row.merchant_ref);
  return intent ? { row, intent } : null;
}

memberRouter.get('/sandbox/checkout/:pref', requireEnrolled, (req, res) => {
  const { t } = req.ctx;
  const found = sandboxIntent(req, String(req.params.pref));
  if (!found) { res.status(404); throw Object.assign(new Error('nf'), { status: 404 }); }
  const done = found.row.status !== 'pending';
  const body = html`<div class="sandbox-card">
    <header><strong>${t('sandbox.title')}</strong></header>
    <div class="sandbox-banner">${t('sandbox.banner')}</div>
    <div class="body">
      <p>${t('sandbox.paying', { amount: rm(found.row.amount_sen) })}</p>
      <p class="amount">${rm(found.row.amount_sen, true)}</p>
      <p class="muted small">${t('common.reference')}: ${found.row.provider_ref}</p>
      ${done ? html`<p><strong>${t('sandbox.done')}</strong></p><a class="btn btn-primary" href="/account/pay/return/${found.intent.ref}">${t('common.continue')}</a>` : html`
      <p>${t('sandbox.choose')}</p>
      <form method="post" action="/sandbox/checkout/${found.row.provider_ref}">${csrfField(req)}
        <button class="btn btn-primary" name="outcome" value="succeeded">${t('sandbox.success')}</button>
        <button class="btn btn-secondary" name="outcome" value="failed">${t('sandbox.fail')}</button>
        <button class="btn btn-quiet" name="outcome" value="cancelled">${t('sandbox.cancel')}</button>
      </form>`}
    </div></div>`;
  res.send(page(req, { title: t('sandbox.title'), body: html`<div class="sandbox-page wrap">${body}</div>`, area: 'bare' }));
});

memberRouter.post('/sandbox/checkout/:pref', requireEnrolled, (req, res) => {
  const found = sandboxIntent(req, String(req.params.pref));
  if (!found) { res.status(404); throw Object.assign(new Error('nf'), { status: 404 }); }
  const outcome = String((req.body as Record<string, string>).outcome);
  if (outcome === 'succeeded' || outcome === 'failed' || outcome === 'cancelled') {
    if (sandbox.complete(found.row.provider_ref, outcome)) handleProviderCallback(found.row.provider_ref); // provider notifies JagaKerja server-to-server
  }
  res.redirect(`/account/pay/return/${found.intent.ref}`);
});

// ---------- Payments history and receipts ----------

memberRouter.get('/account/payments', requireEnrolled, (req, res) => {
  const { t, member, lang } = req.ctx;
  const s = coverSummary(member!.id);
  const attempts = all<Intent>("SELECT * FROM payment_intents WHERE member_id = ? AND status IN ('failed','cancelled') ORDER BY created_at DESC LIMIT 10", member!.id);
  const amount = rm(PLAN.contributionSen);
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${t('nav.m.payments')}</h1></div>
    <div class="two-col">
      <section>
        <h2>${t('pay.next_due')}</h2>
        <p class="lead">${s.nextDue ? fmtDate(s.nextDue, lang) : t('dash.not_started')}${s.dueState === 'ahead' ? html` · ${t('dash.paid_ahead', { date: fmtDate(s.paidUntil, lang) })}` : ''}</p>
        <a class="btn btn-primary" href="/account/pay">${t('dash.pay', { amount })}</a>
        <details class="disclosure" style="margin-top:16px"><summary>${t('pay.what_if')}</summary><p>${t('plan.cover.body', { amount })}</p><p>${t('plan.cover.lapse')}</p><p class="muted">${t('plan.cover.monthend')}</p></details>
      </section>
      <div>${splitStrip(t, { mine: memberAllocations(member!.id), heading: 'h2' })}</div>
    </div>
    <h2 style="margin-top:40px">${t('pay.history')}</h2>
    ${s.paid.length ? html`<div class="table-wrap"><table class="data">
      <thead><tr><th>${t('pay.receipt')}</th><th>${t('pay.covered_period')}</th><th>${t('pay.paid_on')}</th><th class="num">${t('common.amount')}</th><th class="num">${t('split.fund_label')}</th><th class="num">${t('split.fee_label')}</th><th><span class="visually-hidden">PDF</span></th></tr></thead>
      <tbody>${[...s.paid].reverse().map((c) => html`<tr>
        <td>${c.receipt_no}</td><td>${fmtDate(c.period_start, lang)} – ${fmtDate(c.period_end, lang)}</td><td>${fmtDateTimeMY(c.paid_at, lang)}</td>
        <td class="num">${rm(c.amount_sen, true)}</td><td class="num">${rm(c.tabarru_sen, true)}</td><td class="num">${rm(c.wakalah_sen, true)}</td>
        <td><a href="/account/receipts/${c.receipt_no}.pdf">${t('common.download_pdf')}<span class="visually-hidden"> ${c.receipt_no}</span></a></td></tr>`)}</tbody>
    </table></div>` : html`<p class="muted">${t('pay.history_empty')}</p>`}
    ${attempts.length ? html`<h3 style="margin-top:28px">${t('pay.attempts')}</h3><ul class="stack-table">${attempts.map((a) => html`<li><span>${a.ref}</span><span class="status ${a.status === 'failed' ? 'st-bad' : 'st-wait'}">${t(`pay.st.${a.status}` as Key)}</span><span class="meta">${fmtDateTimeMY(a.created_at, lang)} · ${rm(a.amount_sen, true)}</span></li>`)}</ul>` : ''}
  </div>`;
  res.send(page(req, { title: t('nav.m.payments'), body, area: 'member' }));
});

memberRouter.get('/account/receipts/:no.pdf', requireEnrolled, async (req, res) => {
  const { member, t } = req.ctx;
  const c = get<{ receipt_no: string; paid_at: string; amount_sen: number; tabarru_sen: number; wakalah_sen: number; period_start: string; period_end: string; ref: string }>(
    `SELECT c.*, p.ref FROM contributions c JOIN payment_intents p ON p.id = c.payment_intent_id WHERE c.receipt_no = ? AND c.member_id = ?`, String(req.params.no), member!.id);
  if (!c) { res.status(404); throw Object.assign(new Error('nf'), { status: 404 }); }
  const child = childOf(member!.id);
  const pdf = await receiptPdf({ ...c, member_name: member!.full_name, certificate_no: member!.certificate_no, child_name: child.full_name, payment_ref: c.ref }, t);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${c.receipt_no}.pdf"`, 'Cache-Control': 'private, no-store' }).send(pdf);
});

// ---------- Certificate ----------

memberRouter.get('/account/certificate', requireEnrolled, (req, res) => {
  const { t, member, lang } = req.ctx;
  const child = childOf(member!.id);
  const s = coverSummary(member!.id);
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${t('cert.title')}</h1></div>
    ${!member!.certificate_no ? html`<p class="lead">${t('cert.none')}</p><a class="btn btn-primary" href="/account/pay">${t('dash.pay', { amount: rm(PLAN.contributionSen) })}</a>` : html`
    <div class="notice notice-sim"><strong>${t('cert.sample')}</strong>${t('cert.sample_note')}</div>
    <article class="cert" data-watermark="${t('cert.sample').toUpperCase()}" aria-label="${t('cert.heading')}">
      <div class="cert-head"><div><div class="brand">JagaKerja Takaful</div><h2 style="margin:4px 0 0">${t('cert.heading')}</h2></div>${raw('<svg viewBox="0 0 40 44" aria-hidden="true"><path d="M20 3 L36 8 V21 C36 31 29 37.5 20 41 C11 37.5 4 31 4 21 V8 L14 5" fill="none" stroke="#FFD342" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>')}</div>
      <dl>
        <dt>${t('cert.number')}</dt><dd>${member!.certificate_no}</dd>
        <dt>${t('cert.participant')}</dt><dd>${member!.full_name}</dd>
        <dt>${t('cert.child')}</dt><dd>${child.full_name}</dd>
        <dt>${t('cert.dob')}</dt><dd>${fmtDate(child.birth_date, lang)}</dd>
        <dt>${t('cert.first_cover')}</dt><dd>${fmtDate(s.firstStart, lang)}</dd>
        <dt>${t('cert.paid_until')}</dt><dd>${fmtDate(s.paidUntil, lang)}</dd>
        <dt>${t('cert.benefit')}</dt><dd>${t('cert.benefit_text', { benefit: rm(PLAN.benefitSen), n: PLAN.minNights })}</dd>
        <dt>${t('cert.contribution')}</dt><dd>${t('cert.contribution_text', { amount: rm(PLAN.contributionSen), fund: rm(PLAN.tabarruSen), fee: rm(PLAN.wakalahSen) })}</dd>
      </dl>
    </article>
    <div class="actions"><a class="btn btn-primary" href="/account/certificate.pdf">${t('common.download_pdf')}</a><a class="btn btn-secondary" href="/account">${t('pay.to_dashboard')}</a></div>`}
  </div>`;
  res.send(page(req, { title: t('cert.title'), body, area: 'member' }));
});

memberRouter.get('/account/certificate.pdf', requireEnrolled, async (req, res) => {
  const { member, t } = req.ctx;
  if (!member!.certificate_no) { res.redirect('/account/certificate'); return; }
  const child = childOf(member!.id);
  const s = coverSummary(member!.id);
  const pdf = await certificatePdf({ member_name: member!.full_name, certificate_no: member!.certificate_no, child_name: child.full_name, child_birth_date: child.birth_date, first_start: s.firstStart!, paid_until: s.paidUntil, issued_on: todayMY() }, t);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${member!.certificate_no}-sample.pdf"`, 'Cache-Control': 'private, no-store' }).send(pdf);
});

// ---------- Protection calendar ----------

memberRouter.get('/account/calendar', requireEnrolled, (req, res) => {
  const { t, member, lang } = req.ctx;
  const today = todayMY();
  const s = coverSummary(member!.id, today);
  const benefits = approvedBenefits(member!.id);
  const limit = benefitLimitState(member!.id, today);
  const view = req.query.view === 'calendar' ? 'calendar' : 'list';
  const amount = rm(PLAN.contributionSen);
  const segs = coverTimeline(s.paid);

  type Item = { date: string; cls: string; sym: string; title: string | SafeHtml; sub?: string | SafeHtml };
  const items: Item[] = [];
  for (const seg of segs) {
    if (seg.kind === 'covered') {
      const c = s.paid.find((p) => p.period_start === seg.start)!;
      items.push({ date: seg.start, cls: 'covered', sym: '✓', title: html`${t('cal.covered')}: ${fmtDate(seg.start, lang)} – ${fmtDate(seg.end, lang)}`, sub: html`<a href="/account/receipts/${c.receipt_no}.pdf">${t('pay.receipt')} ${c.receipt_no}</a>` });
    } else {
      items.push({ date: seg.start, cls: 'gap', sym: '✕', title: html`${t('cal.gap')}: ${fmtDate(seg.start, lang)} – ${fmtDate(seg.end, lang)}` });
    }
  }
  if (s.nextDue) items.push({ date: s.nextDue, cls: 'due', sym: '●', title: html`${t('cal.due', { amount })}: ${fmtDate(s.nextDue, lang)}`, sub: html`<a href="/account/pay">${t('dash.pay', { amount })}</a>` });
  for (const b of benefits) {
    items.push({ date: b.admission_date, cls: 'admission', sym: '★', title: html`${t('cal.admission', { ref: b.ref })}: ${fmtDate(b.admission_date, lang)}`, sub: html`<a href="/account/claims/${b.ref}">${t('dash.track')}</a>` });
    items.push({ date: benefitAvailableAgain(b.admission_date), cls: 'again', sym: '↺', title: html`${t('cal.again')}: ${fmtDate(benefitAvailableAgain(b.admission_date), lang)}`, sub: t('cal.again_body') });
  }
  items.push({ date: today, cls: 'today', sym: '◆', title: html`${t('cal.today')}: ${fmtDate(today, lang)}`, sub: s.coveredToday ? t('dash.covered_yes') : t('dash.covered_no') });
  items.sort((a, b) => cmp(a.date, b.date) || (a.cls === 'today' ? 1 : -1));

  const legend = html`<ul class="legend" aria-label="${t('cal.legend')}">
    <li><span class="sw" style="background:var(--green-soft);color:var(--green)">✓</span>${t('cal.covered')}</li>
    <li><span class="sw" style="background:var(--danger-soft);color:var(--danger)">✕</span>${t('cal.gap')}</li>
    <li><span class="sw" style="background:var(--yellow)">●</span>${t('cal.due', { amount })}</li>
    <li><span class="sw" style="background:var(--blue-soft)">★</span>${t('cal.admission', { ref: '' }).replace(/\s+$/, '')}</li>
    <li><span class="sw" style="box-shadow:inset 0 0 0 3px var(--green)">↺</span>${t('cal.again')}</li>
    <li><span class="sw" style="outline:3px solid var(--ink);outline-offset:-3px">◆</span>${t('cal.today')}</li></ul>`;

  let content: SafeHtml;
  if (!s.hasPaid) content = html`<p class="lead">${t('cal.empty')}</p><a class="btn btn-primary" href="/account/pay">${t('dash.pay', { amount })}</a>`;
  else if (view === 'list') {
    content = html`<ol class="cover-line">${items.map((i) => html`<li class="${i.cls}"><span class="sym" aria-hidden="true">${i.sym}</span><span><span class="title">${i.title}</span>${i.sub ? html`<span class="muted">${i.sub}</span>` : ''}</span></li>`)}</ol>`;
  } else {
    const firstStart = s.firstStart!;
    const lastEnd = s.paid[s.paid.length - 1].period_end;
    const startMonth = addMonthsClamped(today.slice(0, 8) + '01', -2) < firstStart.slice(0, 8) + '01' ? firstStart.slice(0, 8) + '01' : addMonthsClamped(today.slice(0, 8) + '01', -2);
    const months: SafeHtml[] = [];
    const admissions = new Set(benefits.map((b) => b.admission_date));
    const agains = new Set(benefits.map((b) => benefitAvailableAgain(b.admission_date)));
    for (let k = 0; k < 4; k++) {
      const m0 = addMonthsClamped(startMonth, k);
      const { y, m } = parts(m0);
      const dim = daysInMonth(y, m);
      const lead = (weekdayIndex(m0) + 6) % 7; // weeks start on Monday
      const cells: SafeHtml[] = [];
      for (let i = 0; i < lead; i++) cells.push(html`<td aria-hidden="true"></td>`);
      for (let d = 1; d <= dim; d++) {
        const date = `${m0.slice(0, 8)}${String(d).padStart(2, '0')}`;
        const covered = s.paid.some((p) => p.period_start <= date && date <= p.period_end);
        const inRange = date >= firstStart && date <= lastEnd;
        let cls = '', sym = '', label = '';
        if (admissions.has(date)) { cls = 'admission'; sym = '★'; label = t('cal.admission', { ref: '' }); }
        else if (agains.has(date)) { cls = 'again'; sym = '↺'; label = t('cal.again'); }
        else if (date === s.nextDue) { cls = 'due'; sym = '●'; label = t('cal.due', { amount }); }
        else if (covered) { cls = 'covered'; sym = '✓'; label = t('cal.covered'); }
        else if (inRange) { cls = 'gap'; sym = '✕'; label = t('cal.gap'); }
        if (date === today) cls += ' today';
        cells.push(html`<td class="${cls}"><span class="n">${d}</span><span class="s" aria-hidden="true">${sym}</span><span class="visually-hidden">${fmtDate(date, lang)}${label ? `: ${label}` : ''}${date === today ? ` (${t('cal.today')})` : ''}</span></td>`);
      }
      const rows: SafeHtml[] = [];
      for (let i = 0; i < cells.length; i += 7) rows.push(html`<tr>${cells.slice(i, i + 7)}</tr>`);
      const wd = weekdayNames(lang);
      const order = [1, 2, 3, 4, 5, 6, 0];
      months.push(html`<div class="month"><h3>${monthLong(m, lang)} ${y}</h3><table><thead><tr>${order.map((i) => html`<th scope="col">${wd[i]}</th>`)}</tr></thead><tbody>${rows}</tbody></table></div>`);
    }
    content = html`${legend}<div class="months">${months}</div>`;
  }

  const body = html`<div class="wrap">
    <div class="page-head"><h1>${t('cal.title')}</h1><p class="lead">${t('cal.intro')}</p></div>
    <nav class="view-switch" aria-label="${t('cal.title')}"><a href="/account/calendar" ${view === 'list' ? raw('aria-current="page"') : ''}>${t('cal.view_list')}</a><a href="/account/calendar?view=calendar" ${view === 'calendar' ? raw('aria-current="page"') : ''}>${t('cal.view_cal')}</a></nav>
    <div class="notice">${limit.availableAgain ? html`<strong>${t('cal.again')}: ${fmtDate(limit.availableAgain, lang)}</strong>${t('cal.again_body')}` : html`<strong>${t('cal.limit_now')}</strong>${t('cal.limit_now_body')}`}</div>
    ${content}
  </div>`;
  res.send(page(req, { title: t('cal.title'), body, area: 'member' }));
});

// ---------- Profile and settings ----------

const REMINDERS = ['remind_upcoming', 'remind_failed', 'remind_coverage_end', 'remind_claims', 'remind_support'] as const;
const REMINDER_LABEL: Record<typeof REMINDERS[number], Key> = {
  remind_upcoming: 'prof.r.upcoming', remind_failed: 'prof.r.failed', remind_coverage_end: 'prof.r.coverage_end', remind_claims: 'prof.r.claims', remind_support: 'prof.r.support',
};

memberRouter.get('/account/profile', requireMemberUser, (req, res) => {
  const { t, user, member, lang, lowData, easy } = req.ctx;
  const child = member ? childOf(member.id) : null;
  const body = html`<div class="wrap narrow form-page">
    <h1>${t('prof.title')}</h1>
    ${member ? html`<dl class="details-grid" style="margin-bottom:28px">
      <div><dt>${t('dash.member')}</dt><dd>${member.full_name}</dd></div><div><dt>${t('dash.child')}</dt><dd>${child?.full_name}</dd></div>
      <div><dt>${t('auth.email')}</dt><dd>${user!.email}</dd></div><div><dt>${t('enrol.phone')}</dt><dd>${member.phone ?? '—'}</dd></div>
    </dl>` : ''}
    <form method="post" action="/account/profile">${csrfField(req)}
      <fieldset><legend>${t('prof.display')}</legend>
        <label class="check"><input type="checkbox" name="low_data" ${lowData ? raw('checked') : ''}><span><strong>${t('prof.lowdata')}</strong><br><span class="muted">${t('prof.lowdata_hint')}</span></span></label>
        <label class="check"><input type="checkbox" name="easy_read" ${easy ? raw('checked') : ''}><span><strong>${t('prof.easy')}</strong><br><span class="muted">${t('prof.easy_hint')}</span></span></label>
      </fieldset>
      <fieldset><legend>${t('prof.language')}</legend>
        <label class="choice"><input type="radio" name="lang" value="en" ${lang === 'en' ? raw('checked') : ''}><span>English</span></label>
        <label class="choice"><input type="radio" name="lang" value="ms" ${lang === 'ms' ? raw('checked') : ''}><span>Bahasa Melayu</span></label>
      </fieldset>
      ${member ? html`<fieldset><legend>${t('prof.reminders')}</legend><p class="hint">${t('prof.reminders_hint')}</p>
        ${REMINDERS.map((r) => html`<label class="check"><input type="checkbox" name="${r}" ${member[r] ? raw('checked') : ''}><span>${t(REMINDER_LABEL[r], { days: PLAN.upcomingReminderDays })}</span></label>`)}
      </fieldset>` : ''}
      <div class="actions"><button class="btn btn-primary">${t('common.save')}</button></div>
    </form>
    ${req.ctx.ws ? '' : html`<p style="margin-top:24px"><a href="/account/password">${t('pw.change.title')}</a></p>`}
  </div>`;
  res.send(page(req, { title: t('prof.title'), body, area: 'member' }));
});

memberRouter.post('/account/profile', requireMemberUser, (req, res) => {
  const b = req.body as Record<string, string>;
  const { user, member } = req.ctx;
  const lang = b.lang === 'ms' ? 'ms' : 'en';
  run('UPDATE users SET lang = ?, low_data = ?, easy_read = ? WHERE id = ?', lang, b.low_data === 'on' ? 1 : 0, b.easy_read === 'on' ? 1 : 0, user!.id);
  if (member) run(`UPDATE members SET ${REMINDERS.map((r) => `${r} = ?`).join(', ')} WHERE id = ?`, ...REMINDERS.map((r) => (b[r] === 'on' ? 1 : 0)), member.id);
  res.cookie('jk_lang', lang, { sameSite: 'lax', path: '/', maxAge: 365 * 86400000 });
  flash(req, 'success', lang === 'ms' ? 'Tetapan disimpan.' : 'Settings saved.');
  res.redirect('/account/profile');
});

// ---------- Notifications ----------

function notificationText(req: Request, kind: string, params: Record<string, string>): string {
  const { t, lang } = req.ctx;
  const p: Record<string, string> = { ...params, amount: params.amount ?? rm(PLAN.contributionSen) };
  if (p.date) p.date = fmtDate(p.date, lang);
  if (p.when) p.when = fmtDateTimeMY(p.when, lang, true);
  const key = `notif.${kind}`;
  return t.has(key) ? t(key as Key, p) : kind;
}

memberRouter.get('/account/notifications', requireMemberUser, (req, res) => {
  const { t, user, lang } = req.ctx;
  const list = listNotifications(user!.id);
  const body = html`<div class="wrap narrow form-page">
    <h1>${t('notif.title')}</h1>
    <p class="muted">${t('prof.reminders_hint')} <a href="/account/profile">${t('nav.m.profile')}</a></p>
    ${list.length ? html`<ul class="notif-list">${list.map((n) => html`<li class="${n.read_at ? '' : 'unread'}">
      ${n.read_at ? '' : html`<span class="tag">${t('notif.new')}</span>`}
      <span>${n.link ? html`<a href="${n.link}">${notificationText(req, n.kind, JSON.parse(n.params))}</a>` : notificationText(req, n.kind, JSON.parse(n.params))}
      <br><span class="muted small">${fmtDateTimeMY(n.created_at, lang, true)}</span></span></li>`)}</ul>` : html`<p class="lead">${t('notif.empty')}</p>`}
  </div>`;
  res.send(page(req, { title: t('notif.title'), body, area: 'member' }));
  markAllRead(user!.id); // shown once as "New", then read
});

export { notificationText };
export type { Claim };
