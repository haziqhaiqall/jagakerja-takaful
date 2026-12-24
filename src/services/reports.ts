// Role-scoped reports as CSV or printable PDF. Fields are chosen for privacy: no medical text, no private notes.
import { all } from '../db.ts';
import { fmtDateTimeMY } from '../dates.ts';
import { makeT, type Key } from '../i18n.ts';
import { DECLINE_REASONS, PLAN, rm } from '../plan.ts';

export type ReportKind = 'contributions' | 'payouts' | 'reasons' | 'processing' | 'qard' | 'fees' | 'support' | 'audit';
export type Report = { title: string; columns: string[]; rows: string[][] };

export const REPORTS: Record<ReportKind, { title: string; about: string; titleMs: string; aboutMs: string }> = {
  contributions: { title: 'Contributions', about: 'Each successful contribution with its fund and fee split.', titleMs: "Sumbangan", aboutMs: "Setiap sumbangan berjaya dengan pecahan dana dan fi." },
  payouts: { title: 'Payouts', about: 'Simulated benefit payouts and their provider status.', titleMs: "Bayaran", aboutMs: "Bayaran manfaat simulasi dan status penyedia." },
  reasons: { title: 'Decision reasons', about: 'Approved and declined claims with the reason shown to the member.', titleMs: "Sebab keputusan", aboutMs: "Tuntutan diluluskan dan ditolak dengan sebab yang ditunjukkan kepada ahli." },
  processing: { title: 'Processing time', about: 'Days from submission to decision.', titleMs: "Masa pemprosesan", aboutMs: "Hari dari penghantaran hingga keputusan." },
  qard: { title: 'Practice Qard', about: 'Requests, decisions, disbursements and repayments.', titleMs: "Qard latihan", aboutMs: "Permohonan, keputusan, penyaluran dan bayaran balik." },
  fees: { title: 'Operator fees (Wakalah)', about: 'Wakalah fees by month, kept apart from the participants\' fund.', titleMs: "Fi pengendali (Wakalah)", aboutMs: "Fi Wakalah mengikut bulan, diasingkan daripada dana peserta." },
  support: { title: 'Support', about: 'Tickets by category, status and age. Message text is not included.', titleMs: "Sokongan", aboutMs: "Tiket mengikut kategori, status dan umur. Teks mesej tidak disertakan." },
  audit: { title: 'Audit history', about: 'Who did what and when. Details are not included.', titleMs: "Sejarah audit", aboutMs: "Siapa melakukan apa dan bila. Butiran tidak disertakan." },
};

// Malaysia calendar date of a stored UTC timestamp, for filtering by date range.
const MY = (col: string) => `date(${col}, '+8 hours')`;
const when = (iso: string | null) => (iso ? fmtDateTimeMY(iso, 'en') : '');
const money = (sen: number) => rm(sen, true);

export function buildReport(kind: ReportKind, from: string, to: string): Report {
  const t = REPORTS[kind].title;
  switch (kind) {
    case 'contributions': return { title: t, columns: ['Paid', 'Receipt', 'Member', 'Amount', "Tabarru'", 'Wakalah'],
      rows: all<{ paid_at: string; receipt_no: string; full_name: string; amount_sen: number; tabarru_sen: number; wakalah_sen: number }>(
        `SELECT c.paid_at, c.receipt_no, m.full_name, c.amount_sen, c.tabarru_sen, c.wakalah_sen FROM contributions c JOIN members m ON m.id = c.member_id
         WHERE ${MY('c.paid_at')} BETWEEN ? AND ? ORDER BY c.paid_at`, from, to)
        .map((r) => [when(r.paid_at), r.receipt_no, r.full_name, money(r.amount_sen), money(r.tabarru_sen), money(r.wakalah_sen)]) };
    case 'payouts': return { title: t, columns: ['Created', 'Payout', 'Claim', 'Amount', 'Status', 'Attempts'],
      rows: all<{ created_at: string; ref: string; claim_ref: string; amount_sen: number; status: string; attempts: number }>(
        `SELECT p.created_at, p.ref, c.ref AS claim_ref, p.amount_sen, p.status, p.attempts FROM payouts p JOIN claims c ON c.id = p.claim_id
         WHERE ${MY('p.created_at')} BETWEEN ? AND ? ORDER BY p.created_at`, from, to)
        .map((r) => [when(r.created_at), r.ref, r.claim_ref, money(r.amount_sen), r.status, String(r.attempts)]) };
    case 'reasons': return { title: t, columns: ['Decided', 'Claim', 'Outcome', 'Reason'],
      rows: all<{ decided_at: string; ref: string; status: string; decline_reason: string | null }>(
        `SELECT decided_at, ref, status, decline_reason FROM claims WHERE decided_at IS NOT NULL AND status IN ('approved','paid','declined')
         AND ${MY('decided_at')} BETWEEN ? AND ? ORDER BY decided_at`, from, to)
        .map((r) => [when(r.decided_at), r.ref, r.status === 'declined' ? 'Declined' : 'Approved',
          r.status === 'declined' ? reasonLabel(r.decline_reason) : 'Met the plan rules']) };
    case 'processing': return { title: t, columns: ['Claim', 'Submitted', 'Decided', 'Days', 'Outcome'],
      rows: all<{ ref: string; submitted_at: string; decided_at: string | null; status: string }>(
        `SELECT ref, submitted_at, decided_at, status FROM claims WHERE submitted_at IS NOT NULL AND ${MY('submitted_at')} BETWEEN ? AND ? ORDER BY submitted_at`, from, to)
        .map((r) => [r.ref, when(r.submitted_at), when(r.decided_at),
          r.decided_at ? ((Date.parse(r.decided_at) - Date.parse(r.submitted_at)) / 86_400_000).toFixed(1) : 'Not decided', r.status.replace('_', ' ')]) };
    case 'qard': return { title: t, columns: ['Reference', 'Amount', 'Status', 'Requested', 'Decided', 'Disbursed', 'Repaid'],
      rows: all<{ ref: string; amount_sen: number; status: string; requested_at: string; decided_at: string | null; disbursed_at: string | null; repaid: number }>(
        `SELECT q.ref, q.amount_sen, q.status, q.requested_at, q.decided_at, q.disbursed_at,
           (SELECT COALESCE(SUM(amount_sen), 0) FROM qard_repayments r WHERE r.qard_id = q.id) AS repaid
         FROM qard q WHERE ${MY('q.requested_at')} BETWEEN ? AND ? ORDER BY q.requested_at`, from, to)
        .map((r) => [r.ref, money(r.amount_sen), r.status, when(r.requested_at), when(r.decided_at), when(r.disbursed_at), money(r.repaid)]) };
    case 'fees': return { title: t, columns: ['Month', 'Contributions', 'Wakalah fees'],
      rows: all<{ month: string; n: number; s: number }>(
        `SELECT substr(${MY('paid_at')}, 1, 7) AS month, COUNT(*) AS n, SUM(wakalah_sen) AS s FROM contributions
         WHERE ${MY('paid_at')} BETWEEN ? AND ? GROUP BY month ORDER BY month`, from, to)
        .map((r) => [r.month, String(r.n), money(r.s)]) };
    case 'support': return { title: t, columns: ['Ticket', 'Category', 'Status', 'Opened', 'Last update', 'Age (days)'],
      rows: all<{ ref: string; category: string; status: string; created_at: string; updated_at: string }>(
        `SELECT ref, category, status, created_at, updated_at FROM tickets WHERE ${MY('created_at')} BETWEEN ? AND ? ORDER BY created_at`, from, to)
        .map((r) => [r.ref, r.category.replace('_', ' '), r.status, when(r.created_at), when(r.updated_at), ((Date.now() - Date.parse(r.created_at)) / 86_400_000).toFixed(0)]) };
    case 'audit': return { title: t, columns: ['When', 'Who', 'Action', 'Record'],
      rows: all<{ created_at: string; name: string | null; action: string; entity: string; entity_id: string }>(
        `SELECT a.created_at, u.display_name AS name, a.action, a.entity, a.entity_id FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
         WHERE ${MY('a.created_at')} BETWEEN ? AND ? ORDER BY a.id`, from, to)
        .map((r) => [when(r.created_at), r.name ?? 'System', r.action.replace(/_/g, ' '), `${r.entity} ${r.entity_id}`]) };
  }
}

const en = makeT('en');
function reasonLabel(code: string | null): string {
  if (!code) return '';
  return (DECLINE_REASONS as readonly string[]).includes(code) ? en(`dr.${code}` as Key, { n: PLAN.minNights }) : code;
}

/** CSV with a header block. Cells that a spreadsheet would treat as a formula are made plain text. */
export function toCsv(r: Report, from: string, to: string, generatedAt: string): string {
  const cell = (v: string) => {
    const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    ['JagaKerja Takaful - DEMONSTRATION DATA - no real money or insurance cover'], [`Report: ${r.title}`], [`Date range: ${from} to ${to} (Malaysia time)`],
    [`Generated: ${generatedAt}`], [], r.columns, ...(r.rows.length ? r.rows : [['No records in this date range.']]),
  ];
  return '\uFEFF' + lines.map((l) => l.map(cell).join(',')).join('\r\n') + '\r\n';
}
