// Fund health & Qard (academic model), Hazeim's sustainability simulator and the manager home.
import { Router, type Request } from 'express';
import { audit, flash, requireStaff } from '../auth.ts';
import { all, get } from '../db.ts';
import { addDays, fmtDateTimeMY, isValidDate, todayMY } from '../dates.ts';
import { html, type SafeHtml } from '../html.ts';
import { PLAN, rm } from '../plan.ts';
import { financeTotals } from '../services/finance.ts';
import {
  FundError, SIM_DEFAULTS, decideQard, disburseQard, fundHealth, parseRm, parseSim, qardList, repayQard, requestQard, simulate, type QardRow,
} from '../services/fund.ts';
import { reportPdf } from '../services/pdf.ts';
import { REPORTS, buildReport, toCsv, type ReportKind } from '../services/reports.ts';
import { flaggedOpenClaims } from '../services/risk.ts';
import { ROLE_REPORTS, roleAllows } from '../services/workspaces.ts';
import { page } from '../views/layout.ts';
import { csrfField } from '../views/ui.ts';

export const fundRouter = Router();
fundRouter.use('/staff', (req, res, next) => { if (req.path === '/sign-in') return next(); requireStaff(req, res, next); });

const may = (req: Request, method: string, p: string) => !req.ctx.ws || roleAllows(req.ctx.ws.role, method, p);
const signed = (sen: number) => (sen > 0 ? `+${rm(sen, true)}` : sen < 0 ? `−${rm(-sen, true)}` : rm(0, true));

function tabs(req: Request, current: 'fund' | 'sim'): SafeHtml {
  const a = (href: string, label: string, on: boolean) => html`<a href="${href}" class="tab ${on ? 'tab-on' : ''}" ${on ? html`aria-current="page"` : ''}>${label}</a>`;
  return html`<nav class="tabs" aria-label="Fund views">${a('/staff/fund', 'Recorded demo ledger', current === 'fund')}${a('/staff/simulator', 'Hypothetical simulator', current === 'sim')}</nav>`;
}

const separationNote = (req: Request) => req.ctx.ws
  ? html`<p class="notice notice-sim"><strong>Simulated separation of duties.</strong> In this practice workspace one person can play Finance and Manager. That is a teaching simulation, not independent real-world approval.</p>` : '';

// ---------- Fund health & Qard ----------

fundRouter.get('/staff/fund', (req, res) => {
  const h = fundHealth(todayMY());
  const rows = qardList();
  const line = (label: string, sen: number, note: string, strong = false) => html`<tr${strong ? html` class="total"` : ''}><th scope="row">${label}</th><td class="num">${signed(sen)}</td><td class="muted small">${note}</td></tr>`;
  const body = html`<div class="wrap">
    <div class="page-head"><h1>Fund health &amp; Qard</h1>
      <p class="muted">An academic model of the participants' fund. Every figure comes from stored demo entries when this page loads. Nothing here is real money, a real loan or a real approval.</p></div>
    ${tabs(req, 'fund')}
    ${h.shortfall ? html`<div class="notice notice-warn" role="status"><strong>Shortfall before new payouts</strong>
      Fund cash is ${rm(h.closingSen, true)}${h.unpaidApprovedCount ? html` and ${h.unpaidApprovedCount} approved benefit(s) worth ${rm(h.unpaidApprovedSen, true)} are not yet paid` : ''}.
      ${h.gapSen ? html`Projected funding gap: <strong>${rm(h.gapSen, true)}</strong>.` : html`The fund cannot cover one more ${rm(PLAN.benefitSen)} benefit.`}
      In this model a shortfall is covered only by interest-free Qard that has actually been disbursed, never by operator fees.</div>` : ''}
    <section class="panel"><h2>Cash statement (participants' fund only)</h2>
      <div class="table-wrap"><table class="data"><caption class="sr-only">Participants' fund cash movements</caption>
      <thead><tr><th>Item</th><th class="num">Amount</th><th>How calculated</th></tr></thead><tbody>
        ${line('Opening cash', h.openingSen, 'The demonstration fund starts empty: there is no earlier period.')}
        ${line("Tabarru' contributions", h.contributionsSen, "Sum of tabarru' credits in the fund ledger (the share of each RM6 that goes to the shared fund).")}
        ${line('Benefit payments', -h.paymentsSen, 'Sum of simulated payouts debited from the fund.')}
        ${line('Movement before financing', h.beforeFinancingSen, 'Contributions minus payments. A small demo dataset can easily be negative.', true)}
        ${line('Qard financing received', h.financingSen, 'Only disbursed Qard counts. Approval alone adds no cash. Borrowed cash is not income.')}
        ${line('Qard repayments', -h.repaymentsSen, 'Repayments made from the fund back to the operator.')}
        ${line('Closing cash', h.closingSen, 'Opening + contributions − payments + financing − repayments.', true)}
      </tbody></table></div>
      <div class="kpis" style="margin-top:16px">
        <div><span class="k">Approved benefits not yet paid</span><span class="v">${rm(h.unpaidApprovedSen, true)}</span><span class="basis">${h.unpaidApprovedCount} approved claim(s) without a successful payout. Reserved, not yet paid, so not in the cash figures above.</span></div>
        <div><span class="k">Outstanding Qard</span><span class="v">${rm(h.outstandingQardSen, true)}</span><span class="basis">Disbursed financing minus repayments.</span></div>
        <div><span class="k">Projected funding gap</span><span class="v">${rm(h.gapSen, true)}</span><span class="basis">Approved unpaid benefits minus closing cash, if that is above zero.</span></div>
      </div>
      <p class="small muted">Operator fees (Wakalah) are kept separate and are never used as participants' cash.</p>
    </section>

    <section class="panel"><h2>Practice Qard (interest-free financing)</h2>
      <ol class="small"><li><strong>Request</strong> (Finance): the amount and why.</li><li><strong>Review</strong> (Manager): approve or decline with a note. Approval adds no cash.</li>
        <li><strong>Disburse</strong> (Finance): a simulated transfer into the fund. Only this step adds cash, and it can happen once.</li>
        <li><strong>Repay</strong> (Finance): from fund cash, never more than what is outstanding.</li><li><strong>Audit</strong>: every step is recorded with who did it and when.</li></ol>
      ${separationNote(req)}
      ${may(req, 'POST', '/staff/fund/qard') ? html`<form method="post" action="/staff/fund/qard" class="inline-grid">${csrfField(req)}
        <div class="field"><label for="q-amt">Amount (RM)</label><input id="q-amt" name="amount" inputmode="decimal" autocomplete="off" required
          value="${h.gapSen ? (h.gapSen / 100).toFixed(2) : h.closingSen < 0 ? (-h.closingSen / 100).toFixed(2) : ''}"></div>
        <div class="field"><label for="q-why">Purpose</label><input id="q-why" name="purpose" maxlength="200" required value="Cover the participants' fund shortfall"></div>
        <button class="btn btn-primary">Request practice Qard</button></form>` : ''}
      ${rows.length ? html`<div class="table-wrap"><table class="data"><thead><tr><th>Reference</th><th class="num">Amount</th><th>Status</th><th>History</th><th>Action</th></tr></thead>
        <tbody>${rows.map((q) => qardRow(req, q))}</tbody></table></div>` : html`<p>No practice Qard yet.</p>`}
    </section>

    <section class="panel"><h2>Proposed Shariah framework</h2>
      <p class="small muted">A proposal for academic discussion. It has not been reviewed or certified by any Shariah committee or regulator, and it does not guarantee the fund can always pay.</p>
      <ul>
        <li><strong>Tabarru'</strong>: ${rm(PLAN.tabarruSen, true)} of each ${rm(PLAN.contributionSen)} is donated into a shared fund that helps participants whose child is in hospital.</li>
        <li><strong>Wakalah</strong>: ${rm(PLAN.wakalahSen, true)} is the operator's fee for running the scheme. It belongs to the operator, not to the fund.</li>
        <li><strong>Fund separation</strong>: participants' money and operator money are kept in separate accounts and never mixed.</li>
        <li><strong>Interest-free Qard</strong>: if the fund runs short, the operator may lend to it without interest. The fund repays only the amount borrowed, from future surplus.</li>
        <li><strong>Review history</strong>: every request, decision, disbursement and repayment is kept in the audit log.</li>
        <li><strong>Proposed surplus policy</strong>: any surplus first repays outstanding Qard, then stays in the fund as a reserve or is shared with participants. The operator does not take it as income.</li>
      </ul>
    </section>
  </div>`;
  res.send(page(req, { title: 'Fund health & Qard', body, area: 'staff' }));
});

function qardRow(req: Request, q: QardRow): SafeHtml {
  const out = q.amount_sen - q.repaid_sen;
  const form = (action: string, label: string, extra: SafeHtml | string = '', cls = 'btn-secondary') =>
    may(req, 'POST', `/staff/fund/qard/${q.ref}/${action}`) ? html`<form method="post" action="/staff/fund/qard/${q.ref}/${action}" class="inline-form">${csrfField(req)}${extra}<button class="btn btn-small ${cls}">${label}</button></form>` : '';
  const act = q.status === 'requested' ? html`${form('approve', 'Approve', html`<label class="sr-only" for="n-${q.ref}">Note</label><input id="n-${q.ref}" name="note" placeholder="Note (optional)" maxlength="200">`, 'btn-primary')} ${form('decline', 'Decline')}`
    : q.status === 'approved' ? form('disburse', 'Record simulated disbursement', '', 'btn-primary')
    : q.status === 'disbursed' && out > 0 ? form('repay', 'Record repayment', html`<label class="sr-only" for="r-${q.ref}">Repayment amount (RM)</label><input id="r-${q.ref}" name="amount" inputmode="decimal" size="8" value="${(out / 100).toFixed(2)}">`)
    : '';
  return html`<tr><td><strong>${q.ref}</strong><br><span class="small muted">${q.purpose}</span></td><td class="num">${rm(q.amount_sen, true)}${q.status === 'disbursed' ? html`<br><span class="small muted">outstanding ${rm(out, true)}</span>` : ''}</td>
    <td>${q.status === 'disbursed' && out === 0 ? 'Repaid' : q.status[0].toUpperCase() + q.status.slice(1)}</td>
    <td class="small">Requested by ${q.requested_name ?? '—'} · ${fmtDateTimeMY(q.requested_at, 'en')}
      ${q.decided_at ? html`<br>${q.status === 'declined' ? 'Declined' : 'Approved'} by ${q.decided_name ?? '—'} · ${fmtDateTimeMY(q.decided_at, 'en')}${q.decision_note ? ` · “${q.decision_note}”` : ''}` : ''}
      ${q.disbursed_at ? html`<br>Disbursed (simulated) by ${q.disbursed_name ?? '—'} · ${fmtDateTimeMY(q.disbursed_at, 'en')}` : ''}
      ${q.repaid_sen ? html`<br>Repaid so far ${rm(q.repaid_sen, true)}` : ''}</td><td>${act}</td></tr>`;
}

const fundAction = (fn: (req: Request) => string) => (req: Request, res: import('express').Response) => {
  try { flash(req, 'success', fn(req)); } catch (e) {
    if (e instanceof FundError) flash(req, 'error', e.message); else throw e;
  }
  res.redirect('/staff/fund');
};

fundRouter.post('/staff/fund/qard', fundAction((req) => {
  const amount = parseRm(req.body.amount, 10_000_000);
  const purpose = String(req.body.purpose ?? '').trim().slice(0, 200);
  if (amount === null || !purpose) throw new FundError('Enter an amount above RM0 (up to RM100,000) and a purpose.');
  return `Practice Qard ${requestQard(req.ctx.user!.id, amount, purpose)} requested. It adds no cash until it is approved and disbursed.`;
}));
fundRouter.post('/staff/fund/qard/:ref/approve', fundAction((req) => { decideQard(req.ctx.user!.id, String(req.params.ref), true, String(req.body.note ?? '').trim().slice(0, 200)); return 'Approved. Cash is unchanged until the disbursement is recorded.'; }));
fundRouter.post('/staff/fund/qard/:ref/decline', fundAction((req) => { decideQard(req.ctx.user!.id, String(req.params.ref), false, String(req.body.note ?? '').trim().slice(0, 200)); return 'Declined.'; }));
fundRouter.post('/staff/fund/qard/:ref/disburse', fundAction((req) => { disburseQard(req.ctx.user!.id, String(req.params.ref)); return 'Simulated disbursement recorded. The fund received the cash; it is a debt, not income.'; }));
fundRouter.post('/staff/fund/qard/:ref/repay', fundAction((req) => {
  const amount = parseRm(req.body.amount);
  if (amount === null) throw new FundError('Enter a repayment amount above RM0.');
  repayQard(req.ctx.user!.id, String(req.params.ref), amount, todayMY());
  return `Repayment of ${rm(amount, true)} recorded.`;
}));

// ---------- Hazeim's sustainability simulator ----------

fundRouter.get('/staff/simulator', (req, res) => {
  const { input: i, errors } = parseSim(req.query as Record<string, unknown>);
  const s = simulate(i);
  const max = Math.max(1, ...s.rows.map((r) => Math.abs(r.resultSen)));
  const num = (id: string, label: string, value: string, min: number, max: number, step: string, hint: string) => html`<div class="field sim-field">
    <label for="s-${id}">${label}</label><span class="hint" id="h-${id}">${hint}</span>
    <div class="sim-pair"><input type="range" min="${min}" max="${max}" step="${step}" value="${value}" data-sync="s-${id}" aria-label="${label} slider" tabindex="-1">
    <input id="s-${id}" name="${id}" inputmode="decimal" value="${value}" aria-describedby="h-${id}" required></div></div>`;
  const body = html`<div class="wrap">
    <div class="page-head"><h1>Hazeim's sustainability simulator</h1>
      <p class="muted">Illustrative assumptions only. It excludes reserves, other expenses and actuarial validation. Changing it never alters plan terms or any ledger entry.</p></div>
    ${tabs(req, 'sim')}
    ${errors.length ? html`<div class="notice notice-warn" role="alert"><strong>Some values were not used</strong><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul>The default was kept for those fields.</div>` : ''}
    <div class="two-col">
      <form method="get" action="/staff/simulator" class="panel">
        <h2>Assumptions</h2>
        ${num('households', 'Households', String(i.households), 100, 20000, '100', 'Number of participating families.')}
        ${num('months', 'Months contributed', String(i.months), 1, 12, '1', 'Months each household pays in the year (1–12).')}
        ${num('contribution', 'Monthly contribution (RM)', (i.contributionSen / 100).toFixed(2), 1, 50, '0.5', 'Per household per month.')}
        ${num('tabarruPct', "Tabarru' share (%)", String(i.tabarruPct), 0, 100, '1', 'Wakalah is the rest, so the two always add up to 100%.')}
        <p class="small">Wakalah share: <strong data-wakalah>${100 - i.tabarruPct}%</strong> · Total: 100%</p>
        ${num('benefit', 'Benefit per claim (RM)', (i.benefitSen / 100).toFixed(2), 50, 1000, '10', 'Paid once per qualifying hospital stay.')}
        ${num('claimRate', 'Claim rate to highlight (%)', String(i.claimRate), 0, 50, '0.5', 'Share of households claiming once in the year.')}
        <div class="actions"><button class="btn btn-primary">Recalculate</button> <a class="btn btn-secondary" href="/staff/simulator">Reset assumptions</a></div>
        <p class="small muted">Reset only restores these defaults (${SIM_DEFAULTS.households.toLocaleString('en-MY')} households, 12 months, RM6, 85% / 15%, RM250). It does not touch any stored data.</p>
      </form>
      <section>
        <div class="kpis">
          <div><span class="k">Annual contributions</span><span class="v">${rm(s.contributionsSen)}</span><span class="basis">${i.households.toLocaleString('en-MY')} × ${i.months} × ${rm(i.contributionSen, true)}</span></div>
          <div><span class="k">Participants' fund (Tabarru')</span><span class="v">${rm(s.fundSen)}</span><span class="basis">${i.tabarruPct}% of contributions</span></div>
          <div><span class="k">Operator fees (Wakalah)</span><span class="v">${rm(s.feesSen)}</span><span class="basis">${100 - i.tabarruPct}% of contributions. Operator income, not fund money.</span></div>
          <div><span class="k">Capacity</span><span class="v">${s.capacity.toLocaleString('en-MY')}</span><span class="basis">Full benefits the fund can pay before other costs: ⌊${rm(s.fundSen)} ÷ ${rm(i.benefitSen)}⌋${i.benefitSen ? '' : ' (benefit is zero)'}</span></div>
        </div>
        <p class="notice"><strong>At ${i.claimRate}%:</strong> ${s.chosen.claims.toLocaleString('en-MY')} claims, ${rm(s.chosen.payoutSen)} paid, fund result ${signed(s.chosen.resultSen).replace('.00', '')} before other costs.</p>
      </section>
    </div>
    <section class="panel" style="margin-top:24px"><h2>Fund result by claim rate</h2>
      <div class="two-col">
        <div class="table-wrap"><table class="data"><caption class="sr-only">Claims, payout and fund result at each claim rate</caption>
          <thead><tr><th>Claim rate</th><th class="num">Claims</th><th class="num">Payout</th><th class="num">Fund result before other costs</th></tr></thead>
          <tbody>${s.rows.map((r) => html`<tr${r.rate === i.claimRate ? html` class="total"` : ''}><td>${r.rate}%</td><td class="num">${r.claims.toLocaleString('en-MY')}</td><td class="num">${rm(r.payoutSen)}</td><td class="num">${signed(r.resultSen).replace('.00', '')}</td></tr>`)}</tbody></table></div>
        <figure class="bars" aria-hidden="true">${s.rows.map((r) => html`<div class="bar-row"><span>${r.rate}%</span><span class="bar-track"><span class="bar ${r.resultSen < 0 ? 'bar-neg' : 'bar-pos'}" style="width:${Math.round((Math.abs(r.resultSen) / max) * 100)}%"></span></span><span class="num">${signed(r.resultSen).replace('.00', '')}</span></div>`)}
          <figcaption class="small muted">Green: surplus. Red: deficit. The table beside it has the same figures.</figcaption></figure>
      </div>
      <h3>Formula</h3>
      <ul class="small">
        <li>Contributions = households × months × monthly contribution.</li>
        <li>Participants' fund = contributions × Tabarru' %. Operator fees = contributions − participants' fund.</li>
        <li>Claims = households × claim rate, rounded to the nearest whole claim (halves round up).</li>
        <li>Payout = claims × benefit. Fund result = participants' fund − payout.</li>
      </ul>
      <p class="small"><strong>Surplus vs operator income:</strong> a positive fund result belongs to the participants' fund (to repay Qard, build reserves or share with participants). Operator income is only the Wakalah fee, whatever the claims.</p>
    </section>
  </div>`;
  res.send(page(req, { title: 'Sustainability simulator', body, area: 'staff' }));
});

// ---------- Manager home ----------

fundRouter.get('/staff/manager', (req, res) => {
  const today = todayMY();
  const h = fundHealth(today);
  const f = financeTotals(today);
  const byStatus = all<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM claims WHERE status <> 'draft' GROUP BY status ORDER BY n DESC");
  const appeals = all<{ ref: string; full_name: string }>("SELECT c.ref, m.full_name FROM claims c JOIN members m ON m.id = c.member_id WHERE c.status = 'review_requested' ORDER BY c.updated_at");
  const openTickets = get<{ n: number }>("SELECT COUNT(*) AS n FROM tickets WHERE status = 'open'")?.n ?? 0;
  const pending = qardList().filter((q) => q.status === 'requested');
  const flagged = flaggedOpenClaims();
  const failedPayouts = get<{ n: number }>("SELECT COUNT(*) AS n FROM payouts WHERE status = 'failed'")!.n;
  const log = all<{ action: string; entity: string; entity_id: string; created_at: string; name: string | null }>(
    'SELECT a.action, a.entity, a.entity_id, a.created_at, u.display_name AS name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT 25');
  const risks = [
    h.shortfall ? `Fund shortfall: cash ${rm(h.closingSen, true)}, projected gap ${rm(h.gapSen, true)}.` : '',
    h.outstandingQardSen ? `Outstanding practice Qard ${rm(h.outstandingQardSen, true)}.` : '',
    failedPayouts ? `${failedPayouts} payout(s) failed at the sandbox provider and need a retry.` : '',
    f.failedPayments ? `${f.failedPayments} contribution attempt(s) failed.` : '',
  ].filter(Boolean);
  const body = html`<div class="wrap">
    <div class="page-head"><h1>Manager overview</h1><p class="muted">Read-only overview. Medical documents are not shown here.</p></div>
    ${separationNote(req)}
    <div class="kpis">
      <div><span class="k">Members covered today</span><span class="v">${f.activeMembers}</span><span class="basis">Paid period includes today.</span></div>
      <div><span class="k">Claims (excluding drafts)</span><span class="v">${byStatus.reduce((a, r) => a + r.n, 0)}</span><span class="basis">${byStatus.map((r) => `${r.status.replace('_', ' ')} ${r.n}`).join(' · ') || 'None yet'}</span></div>
      <div><span class="k">Fund cash</span><span class="v">${rm(h.closingSen, true)}</span><span class="basis"><a href="/staff/fund">Fund health &amp; Qard</a></span></div>
      <div><span class="k">Outstanding Qard</span><span class="v">${rm(h.outstandingQardSen, true)}</span><span class="basis">Disbursed minus repaid.</span></div>
    </div>
    <div class="two-col" style="margin-top:24px">
      <section class="panel"><h2>Needs attention</h2>
        <h3>Risk indicators</h3>${risks.length ? html`<ul>${risks.map((r) => html`<li>${r}</li>`)}</ul>` : html`<p>No risk indicators right now.</p>`}
        <h3>Claims with risk flags</h3>
        ${flagged.length ? html`<ul>${flagged.map((x) => html`<li><strong>${x.ref}</strong>: ${x.flags.map((fl) => fl.title).join(', ')}</li>`)}</ul>` : html`<p>No open claims are flagged.</p>`}
        <p class="small muted">Flags ask for a manual check. They never decide a claim.</p>
        <h3>Escalations</h3>
        ${appeals.length ? html`<ul>${appeals.map((a) => html`<li>Review requested: <strong>${a.ref}</strong> (${a.full_name})</li>`)}</ul>` : html`<p>No claims waiting for a second review.</p>`}
        <p>${openTickets} support message(s) need a reply${may(req, 'GET', '/staff/support') ? html` · <a href="/staff/support">Support inbox</a>` : ''}.</p>
        <h3>Practice Qard approvals</h3>
        ${pending.length ? html`<ul>${pending.map((q) => html`<li><a href="/staff/fund">${q.ref}</a>: ${rm(q.amount_sen, true)} · ${q.purpose}</li>`)}</ul>` : html`<p>No requests waiting.</p>`}
      </section>
      <section class="panel"><h2>Audit log</h2><p class="small"><a href="/staff/reports">Reports</a>: full audit history as CSV or PDF.</p>
        ${log.length ? html`<div class="table-wrap"><table class="data"><thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
          <tbody>${log.map((l) => html`<tr><td class="small">${fmtDateTimeMY(l.created_at, 'en')}</td><td>${l.name ?? 'System'}</td><td>${l.action.replace(/_/g, ' ')} · ${l.entity} ${l.entity_id}</td></tr>`)}</tbody></table></div>` : html`<p>No entries yet.</p>`}
      </section>
    </div>
  </div>`;
  res.send(page(req, { title: 'Manager overview', body, area: 'staff' }));
});

// ---------- Reports (role-scoped CSV and printable PDF) ----------

function range(q: Record<string, unknown>): { from: string; to: string; error: string | null } {
  const today = todayMY();
  const from = String(q.from ?? '') || addDays(today, -365), to = String(q.to ?? '') || today;
  if (!isValidDate(from) || !isValidDate(to)) return { from: addDays(today, -365), to: today, error: 'Enter real dates. The last 12 months are shown instead.' };
  if (from > to) return { from: to, to: from, error: 'The start date was after the end date, so they were swapped.' };
  return { from, to, error: null };
}

const reportsFor = (req: Request) => (Object.keys(REPORTS) as ReportKind[]).filter((k) => !req.ctx.ws || ROLE_REPORTS[req.ctx.ws.role].includes(k));

fundRouter.get('/staff/reports', (req, res) => {
  const { from, to, error } = range(req.query as Record<string, unknown>);
  const kinds = reportsFor(req);
  const qs = `from=${from}&to=${to}`;
  const body = html`<div class="wrap">
    <div class="page-head"><h1>Reports</h1><p class="muted">Download what your role may see, as a spreadsheet (CSV) or a printable PDF. Every report is marked as demonstration data and leaves out medical text and private notes.</p></div>
    ${error ? html`<p class="notice notice-warn" role="status">${error}</p>` : ''}
    <form method="get" action="/staff/reports" class="inline-grid">
      <div class="field"><label for="r-from">From</label><input type="date" id="r-from" name="from" value="${from}"></div>
      <div class="field"><label for="r-to">To</label><input type="date" id="r-to" name="to" value="${to}"></div>
      <button class="btn btn-secondary">Use these dates</button></form>
    ${kinds.length ? html`<ul class="stack-table">${kinds.map((k) => html`<li><strong>${REPORTS[k].title}</strong><span class="meta">${REPORTS[k].about} ${buildReport(k, from, to).rows.length} record(s) in this range.</span>
      <span><a class="btn btn-small btn-secondary" href="/staff/reports/${k}.csv?${qs}" download>CSV</a> <a class="btn btn-small btn-secondary" href="/staff/reports/${k}.pdf?${qs}">PDF</a></span></li>`)}</ul>`
      : html`<p>Your role has no reports.</p>`}
  </div>`;
  res.send(page(req, { title: 'Reports', body, area: 'staff' }));
});

fundRouter.get('/staff/reports/:file', async (req, res) => {
  const m = /^([a-z]+)\.(csv|pdf)$/.exec(String(req.params.file));
  if (!m || !(m[1] in REPORTS) || !reportsFor(req).includes(m[1] as ReportKind)) throw Object.assign(new Error('nf'), { status: 404 });
  const kind = m[1] as ReportKind;
  const { from, to } = range(req.query as Record<string, unknown>);
  const r = buildReport(kind, from, to);
  const generated = fmtDateTimeMY(new Date().toISOString(), 'en');
  const name = `jagakerja-demo-${kind}-${from}-to-${to}.${m[2]}`;
  audit(req.ctx.user!.id, 'report_downloaded', 'report', kind, { from, to, format: m[2] });
  res.setHeader('Content-Disposition', `${m[2] === 'csv' ? 'attachment' : 'inline'}; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  if (m[2] === 'csv') { res.type('text/csv; charset=utf-8').send(toCsv(r, from, to, generated)); return; }
  res.type('application/pdf').send(await reportPdf(r, from, to, generated));
});
