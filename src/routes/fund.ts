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
import { bi, type Key } from '../i18n.ts';

export const fundRouter = Router();
fundRouter.use('/staff', (req, res, next) => { if (req.path === '/sign-in') return next(); requireStaff(req, res, next); });

const may = (req: Request, method: string, p: string) => !req.ctx.ws || roleAllows(req.ctx.ws.role, method, p);
const Lr = (req: Request) => bi(req.ctx.lang);
const signed = (sen: number) => (sen > 0 ? `+${rm(sen, true)}` : sen < 0 ? `−${rm(-sen, true)}` : rm(0, true));

function tabs(req: Request, current: 'fund' | 'sim'): SafeHtml {
  const L = Lr(req);
  const a = (href: string, label: string, on: boolean) => html`<a href="${href}" class="tab ${on ? 'tab-on' : ''}" ${on ? html`aria-current="page"` : ''}>${label}</a>`;
  return html`<nav class="tabs" aria-label="${L("Fund views", "Paparan dana")}">${a('/staff/fund', L("Recorded demo ledger", "Lejar demo yang direkodkan"), current === 'fund')}${a('/staff/simulator', L("Hypothetical simulator", "Simulator hipotetikal"), current === 'sim')}</nav>`;
}

const separationNote = (req: Request) => req.ctx.ws
  ? html`<p class="notice notice-sim"><strong>${Lr(req)('Simulated separation of duties.', 'Pengasingan tugas simulasi.')}</strong> ${Lr(req)('In this practice workspace one person can play Finance and Manager. That is a teaching simulation, not independent real-world approval.', 'Dalam ruang latihan ini seorang boleh memainkan peranan Kewangan dan Pengurus. Itu simulasi pengajaran, bukan kelulusan bebas di dunia sebenar.')}</p>` : '';

// ---------- Fund health & Qard ----------

fundRouter.get('/staff/fund', (req, res) => {
  const h = fundHealth(todayMY());
  const rows = qardList();
  const L = Lr(req);
  const line = (label: string, sen: number, note: string, strong = false) => html`<tr${strong ? html` class="total"` : ''}><th scope="row">${label}</th><td class="num">${signed(sen)}</td><td class="muted small">${note}</td></tr>`;
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${L('Fund health & Qard', 'Kesihatan dana & Qard')}</h1>
      <p class="muted">${L("An academic model of the participants' fund. Every figure comes from stored demo entries when this page loads. Nothing here is real money, a real loan or a real approval.", "Model akademik dana peserta. Setiap angka datang daripada catatan demo tersimpan semasa halaman ini dimuatkan. Tiada apa di sini wang sebenar, pinjaman sebenar atau kelulusan sebenar.")}</p></div>
    ${tabs(req, 'fund')}
    ${h.shortfall ? html`<div class="notice notice-warn" role="status"><strong>${L('Shortfall before new payouts', 'Kekurangan sebelum bayaran baharu')}</strong>
      ${L('Fund cash is', 'Tunai dana ialah')} ${rm(h.closingSen, true)}${h.unpaidApprovedCount ? html` ${L(`and ${h.unpaidApprovedCount} approved benefit(s) worth ${rm(h.unpaidApprovedSen, true)} are not yet paid`, `dan ${h.unpaidApprovedCount} manfaat diluluskan bernilai ${rm(h.unpaidApprovedSen, true)} belum dibayar`)}` : ''}.
      ${h.gapSen ? html`${L('Projected funding gap:', 'Jurang pembiayaan unjuran:')} <strong>${rm(h.gapSen, true)}</strong>.` : L(`The fund cannot cover one more ${rm(PLAN.benefitSen)} benefit.`, `Dana tidak dapat menampung satu lagi manfaat ${rm(PLAN.benefitSen)}.`)}
      ${L('In this model a shortfall is covered only by interest-free Qard that has actually been disbursed, never by operator fees.', 'Dalam model ini kekurangan hanya ditampung oleh Qard tanpa faedah yang benar-benar telah disalurkan, tidak sekali-kali oleh fi pengendali.')}</div>` : ''}
    <section class="panel"><h2>${L("Cash statement (participants' fund only)", "Penyata tunai (dana peserta sahaja)")}</h2>
      <div class="table-wrap"><table class="data"><caption class="sr-only">${L("Participants' fund cash movements", "Pergerakan tunai dana peserta")}</caption>
      <thead><tr><th>${L("Item", "Butiran")}</th><th class="num">${L("Amount", "Jumlah")}</th><th>${L("How calculated", "Cara dikira")}</th></tr></thead><tbody>
        ${line(L("Opening cash", "Tunai pembukaan"), h.openingSen, L("The demonstration fund starts empty: there is no earlier period.", "Dana demonstrasi bermula kosong: tiada tempoh sebelumnya."))}
        ${line(L("Tabarru' contributions", "Sumbangan tabarru'"), h.contributionsSen, L("Sum of tabarru' credits in the fund ledger (the share of each RM6 that goes to the shared fund).", "Jumlah kredit tabarru' dalam lejar dana (bahagian setiap RM6 yang masuk ke dana bersama)."))}
        ${line(L("Benefit payments", "Bayaran manfaat"), -h.paymentsSen, L("Sum of simulated payouts debited from the fund.", "Jumlah bayaran simulasi yang didebitkan daripada dana."))}
        ${line(L("Movement before financing", "Pergerakan sebelum pembiayaan"), h.beforeFinancingSen, L("Contributions minus payments. A small demo dataset can easily be negative.", "Sumbangan tolak bayaran. Set data demo yang kecil mudah menjadi negatif."), true)}
        ${line(L("Qard financing received", "Pembiayaan Qard diterima"), h.financingSen, L("Only disbursed Qard counts. Approval alone adds no cash. Borrowed cash is not income.", "Hanya Qard yang disalurkan dikira. Kelulusan sahaja tidak menambah tunai. Tunai pinjaman bukan pendapatan."))}
        ${line(L("Qard repayments", "Bayaran balik Qard"), -h.repaymentsSen, L("Repayments made from the fund back to the operator.", "Bayaran balik daripada dana kepada pengendali."))}
        ${line(L("Closing cash", "Tunai penutup"), h.closingSen, L("Opening + contributions − payments + financing − repayments.", "Pembukaan + sumbangan − bayaran + pembiayaan − bayaran balik."), true)}
      </tbody></table></div>
      <div class="kpis" style="margin-top:16px">
        <div><span class="k">${L("Approved benefits not yet paid", "Manfaat diluluskan belum dibayar")}</span><span class="v">${rm(h.unpaidApprovedSen, true)}</span><span class="basis">${h.unpaidApprovedCount} ${L('approved claim(s) without a successful payout. Reserved, not yet paid, so not in the cash figures above.', 'tuntutan diluluskan tanpa bayaran berjaya. Dikhaskan, belum dibayar, jadi tiada dalam angka tunai di atas.')}</span></div>
        <div><span class="k">${L("Outstanding Qard", "Qard tertunggak")}</span><span class="v">${rm(h.outstandingQardSen, true)}</span><span class="basis">${L("Disbursed financing minus repayments.", "Pembiayaan disalurkan tolak bayaran balik.")}</span></div>
        <div><span class="k">${L("Projected funding gap", "Jurang pembiayaan unjuran")}</span><span class="v">${rm(h.gapSen, true)}</span><span class="basis">${L("Approved unpaid benefits minus closing cash, if that is above zero.", "Manfaat diluluskan belum dibayar tolak tunai penutup, jika melebihi sifar.")}</span></div>
      </div>
      <p class="small muted">${L("Operator fees (Wakalah) are kept separate and are never used as participants' cash.", "Fi pengendali (Wakalah) diasingkan dan tidak sekali-kali digunakan sebagai tunai peserta.")}</p>
    </section>

    <section class="panel"><h2>${L("Practice Qard (interest-free financing)", "Qard latihan (pembiayaan tanpa faedah)")}</h2>
      <ol class="small"><li><strong>${L("Request", "Mohon")}</strong> (${L("Finance", "Kewangan")}): ${L("the amount and why.", "jumlah dan sebabnya.")}</li><li><strong>${L("Review", "Semak")}</strong> (${L("Manager", "Pengurus")}): ${L("approve or decline with a note. Approval adds no cash.", "lulus atau tolak dengan nota. Kelulusan tidak menambah tunai.")}</li>
        <li><strong>${L("Disburse", "Salurkan")}</strong> (${L("Finance", "Kewangan")}): ${L("a simulated transfer into the fund. Only this step adds cash, and it can happen once.", "pindahan simulasi ke dalam dana. Hanya langkah ini menambah tunai, dan ia boleh berlaku sekali.")}</li>
        <li><strong>${L("Repay", "Bayar balik")}</strong> (${L("Finance", "Kewangan")}): ${L("from fund cash, never more than what is outstanding.", "daripada tunai dana, tidak lebih daripada baki tertunggak.")}</li><li><strong>Audit</strong>: ${L("every step is recorded with who did it and when.", "setiap langkah direkodkan dengan siapa yang melakukannya dan bila.")}</li></ol>
      ${separationNote(req)}
      ${may(req, 'POST', '/staff/fund/qard') ? html`<form method="post" action="/staff/fund/qard" class="inline-grid">${csrfField(req)}
        <div class="field"><label for="q-amt">${L("Amount (RM)", "Jumlah (RM)")}</label><input id="q-amt" name="amount" inputmode="decimal" autocomplete="off" required
          value="${h.gapSen ? (h.gapSen / 100).toFixed(2) : h.closingSen < 0 ? (-h.closingSen / 100).toFixed(2) : ''}"></div>
        <div class="field"><label for="q-why">${L("Purpose", "Tujuan")}</label><input id="q-why" name="purpose" maxlength="200" required value="${L("Cover the participants' fund shortfall", "Menampung kekurangan dana peserta")}"></div>
        <button class="btn btn-primary">${L("Request practice Qard", "Mohon Qard latihan")}</button></form>` : ''}
      ${rows.length ? html`<div class="table-wrap"><table class="data"><thead><tr><th>${L("Reference", "Rujukan")}</th><th class="num">${L("Amount", "Jumlah")}</th><th>Status</th><th>${L("History", "Sejarah")}</th><th>${L("Action", "Tindakan")}</th></tr></thead>
        <tbody>${rows.map((q) => qardRow(req, q))}</tbody></table></div>` : html`<p>${L("No practice Qard yet.", "Belum ada Qard latihan.")}</p>`}
    </section>

    <section class="panel"><h2>${L("Proposed Shariah framework", "Cadangan rangka kerja Syariah")}</h2>
      <p class="small muted">${L("A proposal for academic discussion. It has not been reviewed or certified by any Shariah committee or regulator, and it does not guarantee the fund can always pay.", "Cadangan untuk perbincangan akademik. Ia belum disemak atau diperakui oleh mana-mana jawatankuasa Syariah atau pengawal selia, dan tidak menjamin dana sentiasa boleh membayar.")}</p>
      <ul>
        <li><strong>Tabarru'</strong>: ${L(`${rm(PLAN.tabarruSen, true)} of each ${rm(PLAN.contributionSen)} is donated into a shared fund that helps participants whose child is in hospital.`, `${rm(PLAN.tabarruSen, true)} daripada setiap ${rm(PLAN.contributionSen)} didermakan ke dana bersama yang membantu peserta yang anaknya di hospital.`)}</li>
        <li><strong>Wakalah</strong>: ${L(`${rm(PLAN.wakalahSen, true)} is the operator's fee for running the scheme. It belongs to the operator, not to the fund.`, `${rm(PLAN.wakalahSen, true)} ialah fi pengendali untuk menjalankan skim. Ia milik pengendali, bukan dana.`)}</li>
        <li><strong>${L("Fund separation", "Pengasingan dana")}</strong>: ${L("participants' money and operator money are kept in separate accounts and never mixed.", "wang peserta dan wang pengendali disimpan dalam akaun berasingan dan tidak dicampur.")}</li>
        <li><strong>${L("Interest-free Qard", "Qard tanpa faedah")}</strong>: ${L("if the fund runs short, the operator may lend to it without interest. The fund repays only the amount borrowed, from future surplus.", "jika dana tidak mencukupi, pengendali boleh memberi pinjaman tanpa faedah. Dana membayar balik jumlah yang dipinjam sahaja, daripada lebihan masa hadapan.")}</li>
        <li><strong>${L("Review history", "Sejarah semakan")}</strong>: ${L("every request, decision, disbursement and repayment is kept in the audit log.", "setiap permohonan, keputusan, penyaluran dan bayaran balik disimpan dalam log audit.")}</li>
        <li><strong>${L("Proposed surplus policy", "Cadangan dasar lebihan")}</strong>: ${L("any surplus first repays outstanding Qard, then stays in the fund as a reserve or is shared with participants. The operator does not take it as income.", "sebarang lebihan terlebih dahulu membayar balik Qard tertunggak, kemudian kekal dalam dana sebagai rizab atau dikongsi dengan peserta. Pengendali tidak mengambilnya sebagai pendapatan.")}</li>
      </ul>
    </section>
  </div>`;
  res.send(page(req, { title: L("Fund health & Qard", "Kesihatan dana & Qard"), body, area: 'staff' }));
});

function qardRow(req: Request, q: QardRow): SafeHtml {
  const L = Lr(req);
  const lang = req.ctx.lang;
  const out = q.amount_sen - q.repaid_sen;
  const form = (action: string, label: string, extra: SafeHtml | string = '', cls = 'btn-secondary') =>
    may(req, 'POST', `/staff/fund/qard/${q.ref}/${action}`) ? html`<form method="post" action="/staff/fund/qard/${q.ref}/${action}" class="inline-form">${csrfField(req)}${extra}<button class="btn btn-small ${cls}">${label}</button></form>` : '';
  const act = q.status === 'requested' ? html`${form('approve', L('Approve', 'Lulus'), html`<label class="sr-only" for="n-${q.ref}">${L('Note', 'Nota')}</label><input id="n-${q.ref}" name="note" placeholder="${L('Note (optional)', 'Nota (pilihan)')}" maxlength="200">`, 'btn-primary')} ${form('decline', L('Decline', 'Tolak'))}`
    : q.status === 'approved' ? form('disburse', L("Record simulated disbursement", "Rekod penyaluran simulasi"), '', 'btn-primary')
    : q.status === 'disbursed' && out > 0 ? form('repay', L('Record repayment', 'Rekod bayaran balik'), html`<label class="sr-only" for="r-${q.ref}">${L('Repayment amount (RM)', 'Jumlah bayaran balik (RM)')}</label><input id="r-${q.ref}" name="amount" inputmode="decimal" size="8" value="${(out / 100).toFixed(2)}">`)
    : '';
  return html`<tr><td><strong>${q.ref}</strong><br><span class="small muted">${q.purpose}</span></td><td class="num">${rm(q.amount_sen, true)}${q.status === 'disbursed' ? html`<br><span class="small muted">${L('outstanding', 'tertunggak')} ${rm(out, true)}</span>` : ''}</td>
    <td>${q.status === 'disbursed' && out === 0 ? L('Repaid', 'Dibayar balik') : ({ requested: L('Requested', 'Dimohon'), approved: L('Approved', 'Diluluskan'), declined: L('Declined', 'Ditolak'), disbursed: L('Disbursed', 'Disalurkan') } as Record<string, string>)[q.status]}</td>
    <td class="small">${L('Requested by', 'Dimohon oleh')} ${q.requested_name ?? '—'} · ${fmtDateTimeMY(q.requested_at, lang)}
      ${q.decided_at ? html`<br>${q.status === 'declined' ? L('Declined by', 'Ditolak oleh') : L('Approved by', 'Diluluskan oleh')} ${q.decided_name ?? '—'} · ${fmtDateTimeMY(q.decided_at, lang)}${q.decision_note ? ` · “${q.decision_note}”` : ''}` : ''}
      ${q.disbursed_at ? html`<br>${L('Disbursed (simulated) by', 'Disalurkan (simulasi) oleh')} ${q.disbursed_name ?? '—'} · ${fmtDateTimeMY(q.disbursed_at, lang)}` : ''}
      ${q.repaid_sen ? html`<br>${L('Repaid so far', 'Dibayar balik setakat ini')} ${rm(q.repaid_sen, true)}` : ''}</td><td>${act}</td></tr>`;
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
  if (amount === null || !purpose) throw new FundError(Lr(req)('Enter an amount above RM0 (up to RM100,000) and a purpose.', 'Masukkan jumlah melebihi RM0 (sehingga RM100,000) dan tujuan.'));
  const ref = requestQard(req.ctx.user!.id, amount, purpose);
  return Lr(req)(`Practice Qard ${ref} requested. It adds no cash until it is approved and disbursed.`, `Qard latihan ${ref} dimohon. Ia tidak menambah tunai sehingga diluluskan dan disalurkan.`);
}));
fundRouter.post('/staff/fund/qard/:ref/approve', fundAction((req) => { decideQard(req.ctx.user!.id, String(req.params.ref), true, String(req.body.note ?? '').trim().slice(0, 200)); return Lr(req)('Approved. Cash is unchanged until the disbursement is recorded.', 'Diluluskan. Tunai tidak berubah sehingga penyaluran direkodkan.'); }));
fundRouter.post('/staff/fund/qard/:ref/decline', fundAction((req) => { decideQard(req.ctx.user!.id, String(req.params.ref), false, String(req.body.note ?? '').trim().slice(0, 200)); return Lr(req)('Declined.', 'Ditolak.'); }));
fundRouter.post('/staff/fund/qard/:ref/disburse', fundAction((req) => { disburseQard(req.ctx.user!.id, String(req.params.ref)); return Lr(req)('Simulated disbursement recorded. The fund received the cash; it is a debt, not income.', 'Penyaluran simulasi direkodkan. Dana menerima tunai; ia hutang, bukan pendapatan.'); }));
fundRouter.post('/staff/fund/qard/:ref/repay', fundAction((req) => {
  const amount = parseRm(req.body.amount);
  if (amount === null) throw new FundError(Lr(req)('Enter a repayment amount above RM0.', 'Masukkan jumlah bayaran balik melebihi RM0.'));
  repayQard(req.ctx.user!.id, String(req.params.ref), amount, todayMY());
  return Lr(req)(`Repayment of ${rm(amount, true)} recorded.`, `Bayaran balik ${rm(amount, true)} direkodkan.`);
}));

// ---------- Hazeim's sustainability simulator ----------

fundRouter.get('/staff/simulator', (req, res) => {
  const { input: i, errors } = parseSim(req.query as Record<string, unknown>);
  const s = simulate(i);
  const L = Lr(req);
  const max = Math.max(1, ...s.rows.map((r) => Math.abs(r.resultSen)));
  const num = (id: string, label: string, value: string, min: number, max: number, step: string, hint: string) => html`<div class="field sim-field">
    <label for="s-${id}">${label}</label><span class="hint" id="h-${id}">${hint}</span>
    <div class="sim-pair"><input type="range" min="${min}" max="${max}" step="${step}" value="${value}" data-sync="s-${id}" aria-label="${label} ${L('slider', 'gelangsar')}" tabindex="-1">
    <input id="s-${id}" name="${id}" inputmode="decimal" value="${value}" aria-describedby="h-${id}" required></div></div>`;
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${L("Hazeim's sustainability simulator", "Simulator kemampanan Hazeim")}</h1>
      <p class="muted">${L("Illustrative assumptions only. It excludes reserves, other expenses and actuarial validation. Changing it never alters plan terms or any ledger entry.", "Andaian ilustrasi sahaja. Ia tidak termasuk rizab, perbelanjaan lain dan pengesahan aktuari. Mengubahnya tidak sekali-kali mengubah terma pelan atau mana-mana catatan lejar.")}</p></div>
    ${tabs(req, 'sim')}
    ${errors.length ? html`<div class="notice notice-warn" role="alert"><strong>${L("Some values were not used", "Sesetengah nilai tidak digunakan")}</strong><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul>${L("The default was kept for those fields.", "Nilai lalai dikekalkan untuk medan tersebut.")}</div>` : ''}
    <div class="two-col">
      <form method="get" action="/staff/simulator" class="panel">
        <h2>${L("Assumptions", "Andaian")}</h2>
        ${num('households', L("Households", "Isi rumah"), String(i.households), 100, 20000, '100', L("Number of participating families.", "Bilangan keluarga yang menyertai."))}
        ${num('months', L("Months contributed", "Bulan menyumbang"), String(i.months), 1, 12, '1', L("Months each household pays in the year (1–12).", "Bulan setiap isi rumah membayar dalam setahun (1–12)."))}
        ${num('contribution', L("Monthly contribution (RM)", "Sumbangan bulanan (RM)"), (i.contributionSen / 100).toFixed(2), 1, 50, '0.5', L("Per household per month.", "Bagi setiap isi rumah sebulan."))}
        ${num('tabarruPct', L("Tabarru' share (%)", "Bahagian tabarru' (%)"), String(i.tabarruPct), 0, 100, '1', L("Wakalah is the rest, so the two always add up to 100%.", "Wakalah ialah bakinya, jadi kedua-duanya sentiasa berjumlah 100%."))}
        <p class="small">${L('Wakalah share:', 'Bahagian Wakalah:')} <strong data-wakalah>${100 - i.tabarruPct}%</strong> · ${L('Total:', 'Jumlah:')} 100%</p>
        ${num('benefit', L("Benefit per claim (RM)", "Manfaat setiap tuntutan (RM)"), (i.benefitSen / 100).toFixed(2), 50, 1000, '10', L("Paid once per qualifying hospital stay.", "Dibayar sekali bagi setiap penginapan hospital yang layak."))}
        ${num('claimRate', L("Claim rate to highlight (%)", "Kadar tuntutan untuk diserlahkan (%)"), String(i.claimRate), 0, 50, '0.5', L("Share of households claiming once in the year.", "Bahagian isi rumah yang menuntut sekali dalam setahun."))}
        <div class="actions"><button class="btn btn-primary">${L("Recalculate", "Kira semula")}</button> <a class="btn btn-secondary" href="/staff/simulator">${L("Reset assumptions", "Set semula andaian")}</a></div>
        <p class="small muted">${L(`Reset only restores these defaults (${SIM_DEFAULTS.households.toLocaleString('en-MY')} households, 12 months, RM6, 85% / 15%, RM250). It does not touch any stored data.`, `Set semula hanya memulihkan nilai lalai ini (${SIM_DEFAULTS.households.toLocaleString('en-MY')} isi rumah, 12 bulan, RM6, 85% / 15%, RM250). Ia tidak menyentuh data tersimpan.`)}</p>
      </form>
      <section>
        <div class="kpis">
          <div><span class="k">${L("Annual contributions", "Sumbangan tahunan")}</span><span class="v">${rm(s.contributionsSen)}</span><span class="basis">${i.households.toLocaleString('en-MY')} × ${i.months} × ${rm(i.contributionSen, true)}</span></div>
          <div><span class="k">${L("Participants' fund (Tabarru')", "Dana peserta (Tabarru')")}</span><span class="v">${rm(s.fundSen)}</span><span class="basis">${i.tabarruPct}% ${L('of contributions', 'daripada sumbangan')}</span></div>
          <div><span class="k">${L("Operator fees (Wakalah)", "Fi pengendali (Wakalah)")}</span><span class="v">${rm(s.feesSen)}</span><span class="basis">${100 - i.tabarruPct}% ${L('of contributions. Operator income, not fund money.', 'daripada sumbangan. Pendapatan pengendali, bukan wang dana.')}</span></div>
          <div><span class="k">${L("Capacity", "Kapasiti")}</span><span class="v">${s.capacity.toLocaleString('en-MY')}</span><span class="basis">${L('Full benefits the fund can pay before other costs:', 'Manfaat penuh yang boleh dibayar oleh dana sebelum kos lain:')} ⌊${rm(s.fundSen)} ÷ ${rm(i.benefitSen)}⌋${i.benefitSen ? '' : L(' (benefit is zero)', ' (manfaat sifar)')}</span></div>
        </div>
        <p class="notice"><strong>${L('At', 'Pada')} ${i.claimRate}%:</strong> ${s.chosen.claims.toLocaleString('en-MY')} ${L('claims', 'tuntutan')}, ${rm(s.chosen.payoutSen)} ${L('paid, fund result', 'dibayar, keputusan dana')} ${signed(s.chosen.resultSen).replace('.00', '')} ${L('before other costs.', 'sebelum kos lain.')}</p>
      </section>
    </div>
    <section class="panel" style="margin-top:24px"><h2>${L("Fund result by claim rate", "Keputusan dana mengikut kadar tuntutan")}</h2>
      <div class="two-col">
        <div class="table-wrap"><table class="data"><caption class="sr-only">${L("Claims, payout and fund result at each claim rate", "Tuntutan, bayaran dan keputusan dana pada setiap kadar tuntutan")}</caption>
          <thead><tr><th>${L("Claim rate", "Kadar tuntutan")}</th><th class="num">${L("Claims", "Tuntutan")}</th><th class="num">${L("Payout", "Bayaran")}</th><th class="num">${L("Fund result before other costs", "Keputusan dana sebelum kos lain")}</th></tr></thead>
          <tbody>${s.rows.map((r) => html`<tr${r.rate === i.claimRate ? html` class="total"` : ''}><td>${r.rate}%</td><td class="num">${r.claims.toLocaleString('en-MY')}</td><td class="num">${rm(r.payoutSen)}</td><td class="num">${signed(r.resultSen).replace('.00', '')}</td></tr>`)}</tbody></table></div>
        <figure class="bars" aria-hidden="true">${s.rows.map((r) => html`<div class="bar-row"><span>${r.rate}%</span><span class="bar-track"><span class="bar ${r.resultSen < 0 ? 'bar-neg' : 'bar-pos'}" style="width:${Math.round((Math.abs(r.resultSen) / max) * 100)}%"></span></span><span class="num">${signed(r.resultSen).replace('.00', '')}</span></div>`)}
          <figcaption class="small muted">${L("Green: surplus. Red: deficit. The table beside it has the same figures.", "Hijau: lebihan. Merah: defisit. Jadual di sebelahnya mempunyai angka yang sama.")}</figcaption></figure>
      </div>
      <h3>${L("Formula", "Formula")}</h3>
      <ul class="small">
        <li>${L("Contributions = households × months × monthly contribution.", "Sumbangan = isi rumah × bulan × sumbangan bulanan.")}</li>
        <li>${L("Participants' fund = contributions × Tabarru' %. Operator fees = contributions − participants' fund.", "Dana peserta = sumbangan × % Tabarru'. Fi pengendali = sumbangan − dana peserta.")}</li>
        <li>${L("Claims = households × claim rate, rounded to the nearest whole claim (halves round up).", "Tuntutan = isi rumah × kadar tuntutan, dibundarkan kepada tuntutan penuh terdekat (separuh dibundarkan ke atas).")}</li>
        <li>${L("Payout = claims × benefit. Fund result = participants' fund − payout.", "Bayaran = tuntutan × manfaat. Keputusan dana = dana peserta − bayaran.")}</li>
      </ul>
      <p class="small"><strong>${L("Surplus vs operator income:", "Lebihan berbanding pendapatan pengendali:")}</strong> ${L("a positive fund result belongs to the participants' fund (to repay Qard, build reserves or share with participants). Operator income is only the Wakalah fee, whatever the claims.", "keputusan dana yang positif milik dana peserta (untuk membayar balik Qard, membina rizab atau dikongsi dengan peserta). Pendapatan pengendali hanyalah fi Wakalah, walau apa pun tuntutannya.")}</p>
    </section>
  </div>`;
  res.send(page(req, { title: L("Sustainability simulator", "Simulator kemampanan"), body, area: 'staff' }));
});

// ---------- Manager home ----------

fundRouter.get('/staff/manager', (req, res) => {
  const today = todayMY();
  const h = fundHealth(today);
  const f = financeTotals(today);
  const L = Lr(req);
  const { t, lang } = req.ctx;
  const byStatus = all<{ status: string; n: number }>("SELECT status, COUNT(*) AS n FROM claims WHERE status <> 'draft' GROUP BY status ORDER BY n DESC");
  const appeals = all<{ ref: string; full_name: string }>("SELECT c.ref, m.full_name FROM claims c JOIN members m ON m.id = c.member_id WHERE c.status = 'review_requested' ORDER BY c.updated_at");
  const openTickets = get<{ n: number }>("SELECT COUNT(*) AS n FROM tickets WHERE status = 'open'")?.n ?? 0;
  const pending = qardList().filter((q) => q.status === 'requested');
  const escalated = all<{ ref: string; full_name: string; escalation_note: string; escalated_at: string; by: string | null }>(
    `SELECT c.ref, m.full_name, c.escalation_note, c.escalated_at, u.display_name AS by FROM claims c JOIN members m ON m.id = c.member_id LEFT JOIN users u ON u.id = c.escalated_by
      WHERE c.escalated_at IS NOT NULL AND c.status IN ('submitted','under_review','info_requested','review_requested') ORDER BY c.escalated_at`);
  const flagged = flaggedOpenClaims(lang);
  const failedPayouts = get<{ n: number }>("SELECT COUNT(*) AS n FROM payouts WHERE status = 'failed'")!.n;
  const log = all<{ action: string; entity: string; entity_id: string; created_at: string; name: string | null }>(
    'SELECT a.action, a.entity, a.entity_id, a.created_at, u.display_name AS name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id ORDER BY a.id DESC LIMIT 25');
  const risks = [
    h.shortfall ? L(`Fund shortfall: cash ${rm(h.closingSen, true)}, projected gap ${rm(h.gapSen, true)}.`, `Kekurangan dana: tunai ${rm(h.closingSen, true)}, jurang unjuran ${rm(h.gapSen, true)}.`) : '',
    h.outstandingQardSen ? L(`Outstanding practice Qard ${rm(h.outstandingQardSen, true)}.`, `Qard latihan tertunggak ${rm(h.outstandingQardSen, true)}.`) : '',
    failedPayouts ? L(`${failedPayouts} payout(s) failed at the sandbox provider and need a retry.`, `${failedPayouts} bayaran gagal di penyedia sandbox dan perlu dicuba semula.`) : '',
    f.failedPayments ? L(`${f.failedPayments} contribution attempt(s) failed.`, `${f.failedPayments} cubaan sumbangan gagal.`) : '',
  ].filter(Boolean);
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${L("Manager overview", "Gambaran keseluruhan pengurus")}</h1><p class="muted">${L("Read-only overview. Medical documents are not shown here.", "Gambaran baca sahaja. Dokumen perubatan tidak dipaparkan di sini.")}</p></div>
    ${separationNote(req)}
    <div class="kpis">
      <div><span class="k">${L("Members covered today", "Ahli dilindungi hari ini")}</span><span class="v">${f.activeMembers}</span><span class="basis">${L("Paid period includes today.", "Tempoh berbayar merangkumi hari ini.")}</span></div>
      <div><span class="k">${L("Claims (excluding drafts)", "Tuntutan (tidak termasuk draf)")}</span><span class="v">${byStatus.reduce((a, r) => a + r.n, 0)}</span><span class="basis">${byStatus.map((r) => `${t(`st.${r.status}` as Key)} ${r.n}`).join(' · ') || L('None yet', 'Belum ada')}</span></div>
      <div><span class="k">${L("Fund cash", "Tunai dana")}</span><span class="v">${rm(h.closingSen, true)}</span><span class="basis"><a href="/staff/fund">${L("Fund health & Qard", "Kesihatan dana & Qard")}</a></span></div>
      <div><span class="k">${L("Outstanding Qard", "Qard tertunggak")}</span><span class="v">${rm(h.outstandingQardSen, true)}</span><span class="basis">${L("Disbursed minus repaid.", "Disalurkan tolak dibayar balik.")}</span></div>
    </div>
    <div class="two-col" style="margin-top:24px">
      <section class="panel"><h2>${L("Needs attention", "Perlu perhatian")}</h2>
        <h3>${L("Risk indicators", "Penunjuk risiko")}</h3>${risks.length ? html`<ul>${risks.map((r) => html`<li>${r}</li>`)}</ul>` : html`<p>${L("No risk indicators right now.", "Tiada penunjuk risiko buat masa ini.")}</p>`}
        <h3>${L("Claims with risk flags", "Tuntutan dengan bendera risiko")}</h3>
        ${flagged.length ? html`<ul>${flagged.map((x) => html`<li><strong>${x.ref}</strong>: ${x.flags.map((fl) => fl.title).join(', ')}</li>`)}</ul>` : html`<p>${L("No open claims are flagged.", "Tiada tuntutan terbuka yang dibenderakan.")}</p>`}
        <p class="small muted">${L("Flags ask for a manual check. They never decide a claim.", "Bendera meminta semakan manual. Ia tidak pernah memutuskan tuntutan.")}</p>
        <h3>${L("Escalations", "Eskalasi")}</h3>
        ${escalated.length ? html`<ul>${escalated.map((e) => html`<li>${L('Escalated by officer:', 'Dieskalasi oleh pegawai:')} <strong>${e.ref}</strong> (${e.full_name}) · ${e.by ?? '—'}, ${fmtDateTimeMY(e.escalated_at, lang)}<br><span class="small">${e.escalation_note}</span></li>`)}</ul>` : ''}
        ${appeals.length ? html`<ul>${appeals.map((a) => html`<li>${L('Review requested:', 'Semakan diminta:')} <strong>${a.ref}</strong> (${a.full_name})</li>`)}</ul>` : html`<p>${L("No claims waiting for a second review.", "Tiada tuntutan menunggu semakan kedua.")}</p>`}
        <p>${openTickets} ${L('support message(s) need a reply', 'mesej sokongan perlu dibalas')}${may(req, 'GET', '/staff/support') ? html` · <a href="/staff/support">${L('Support inbox', 'Peti sokongan')}</a>` : ''}.</p>
        <h3>${L("Practice Qard approvals", "Kelulusan Qard latihan")}</h3>
        ${pending.length ? html`<ul>${pending.map((q) => html`<li><a href="/staff/fund">${q.ref}</a>: ${rm(q.amount_sen, true)} · ${q.purpose}</li>`)}</ul>` : html`<p>${L("No requests waiting.", "Tiada permohonan menunggu.")}</p>`}
      </section>
      <section class="panel"><h2>${L("Audit log", "Log audit")}</h2><p class="small"><a href="/staff/reports">${L("Reports", "Laporan")}</a>: ${L("full audit history as CSV or PDF.", "sejarah audit penuh sebagai CSV atau PDF.")}</p>
        ${log.length ? html`<div class="table-wrap"><table class="data"><thead><tr><th>${L("When", "Bila")}</th><th>${L("Who", "Siapa")}</th><th>${L("What", "Apa")}</th></tr></thead>
          <tbody>${log.map((l) => html`<tr><td class="small">${fmtDateTimeMY(l.created_at, lang)}</td><td>${l.name ?? L('System', 'Sistem')}</td><td>${l.action.replace(/_/g, ' ')} · ${l.entity} ${l.entity_id}</td></tr>`)}</tbody></table></div>` : html`<p>${L("No entries yet.", "Belum ada catatan.")}</p>`}
      </section>
    </div>
  </div>`;
  res.send(page(req, { title: L("Manager overview", "Gambaran keseluruhan pengurus"), body, area: 'staff' }));
});

// ---------- Reports (role-scoped CSV and printable PDF) ----------

function range(q: Record<string, unknown>, L = bi('en')): { from: string; to: string; error: string | null } {
  const today = todayMY();
  const from = String(q.from ?? '') || addDays(today, -365), to = String(q.to ?? '') || today;
  if (!isValidDate(from) || !isValidDate(to)) return { from: addDays(today, -365), to: today, error: L('Enter real dates. The last 12 months are shown instead.', 'Masukkan tarikh sebenar. 12 bulan terakhir dipaparkan sebagai ganti.') };
  if (from > to) return { from: to, to: from, error: L('The start date was after the end date, so they were swapped.', 'Tarikh mula selepas tarikh akhir, jadi ia ditukar.') };
  return { from, to, error: null };
}

const reportsFor = (req: Request) => (Object.keys(REPORTS) as ReportKind[]).filter((k) => !req.ctx.ws || ROLE_REPORTS[req.ctx.ws.role].includes(k));

fundRouter.get('/staff/reports', (req, res) => {
  const L = Lr(req);
  const ms = req.ctx.lang === 'ms';
  const { from, to, error } = range(req.query as Record<string, unknown>, L);
  const kinds = reportsFor(req);
  const qs = `from=${from}&to=${to}`;
  const body = html`<div class="wrap">
    <div class="page-head"><h1>${L("Reports", "Laporan")}</h1><p class="muted">${L("Download what your role may see, as a spreadsheet (CSV) or a printable PDF. Every report is marked as demonstration data and leaves out medical text and private notes.", "Muat turun apa yang boleh dilihat oleh peranan anda, sebagai hamparan (CSV) atau PDF boleh cetak. Setiap laporan ditanda sebagai data demonstrasi dan tidak termasuk teks perubatan dan nota peribadi.")} ${L("The files themselves are in English.", "Fail itu sendiri dalam bahasa Inggeris.")}</p></div>
    ${error ? html`<p class="notice notice-warn" role="status">${error}</p>` : ''}
    <form method="get" action="/staff/reports" class="inline-grid">
      <div class="field"><label for="r-from">${L("From", "Dari")}</label><input type="date" id="r-from" name="from" value="${from}"></div>
      <div class="field"><label for="r-to">${L("To", "Hingga")}</label><input type="date" id="r-to" name="to" value="${to}"></div>
      <button class="btn btn-secondary">${L("Use these dates", "Guna tarikh ini")}</button></form>
    ${kinds.length ? html`<ul class="stack-table">${kinds.map((k) => html`<li><strong>${ms ? REPORTS[k].titleMs : REPORTS[k].title}</strong><span class="meta">${ms ? REPORTS[k].aboutMs : REPORTS[k].about} ${buildReport(k, from, to).rows.length} ${L('record(s) in this range.', 'rekod dalam julat ini.')}</span>
      <span><a class="btn btn-small btn-secondary" href="/staff/reports/${k}.csv?${qs}" download>CSV</a> <a class="btn btn-small btn-secondary" href="/staff/reports/${k}.pdf?${qs}">PDF</a></span></li>`)}</ul>`
      : html`<p>${L("Your role has no reports.", "Peranan anda tiada laporan.")}</p>`}
  </div>`;
  res.send(page(req, { title: L("Reports", "Laporan"), body, area: 'staff' }));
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
