// Fund health, practice Qard (interest-free financing) and the sustainability simulator.
// Cash is always derived from stored entries. Borrowed cash is never counted as contribution income.

import { audit } from '../auth.ts';
import { all, get, run, tx } from '../db.ts';
import { code } from '../ids.ts';
import { PLAN } from '../plan.ts';
import { financeTotals } from './finance.ts';

export type FundHealth = {
  openingSen: number; contributionsSen: number; paymentsSen: number; financingSen: number; repaymentsSen: number;
  closingSen: number; beforeFinancingSen: number; unpaidApprovedSen: number; unpaidApprovedCount: number;
  outstandingQardSen: number; gapSen: number; shortfall: boolean;
};

const sum = (sql: string, ...p: (string | number)[]) => get<{ s: number }>(sql, ...p)!.s;

export function fundHealth(today: string): FundHealth {
  const f = financeTotals(today);
  const opening = 0; // the demonstration fund starts empty: there is no earlier period
  const payments = sum("SELECT COALESCE(SUM(amount_sen), 0) AS s FROM fund_ledger WHERE account = 'tabarru_fund' AND direction = 'debit'");
  const financing = sum("SELECT COALESCE(SUM(amount_sen), 0) AS s FROM qard WHERE status = 'disbursed'");
  const repaid = sum('SELECT COALESCE(SUM(amount_sen), 0) AS s FROM qard_repayments');
  const before = f.tabarruCreditsSen - payments;
  const closing = opening + before + financing - repaid;
  const gap = Math.max(0, f.approvedUnpaidSen - closing);
  return {
    openingSen: opening, contributionsSen: f.tabarruCreditsSen, paymentsSen: payments, financingSen: financing, repaymentsSen: repaid,
    closingSen: closing, beforeFinancingSen: before, unpaidApprovedSen: f.approvedUnpaidSen, unpaidApprovedCount: f.approvedUnpaidCount,
    outstandingQardSen: financing - repaid, gapSen: gap, shortfall: closing < PLAN.benefitSen || gap > 0,
  };
}

export type QardRow = {
  id: number; ref: string; amount_sen: number; purpose: string; status: 'requested' | 'approved' | 'declined' | 'disbursed';
  requested_at: string; requested_name: string | null; decided_at: string | null; decided_name: string | null; decision_note: string | null;
  disbursed_at: string | null; disbursed_name: string | null; repaid_sen: number;
};

export function qardList(): QardRow[] {
  return all<QardRow>(`SELECT q.*, ru.display_name AS requested_name, du.display_name AS decided_name, bu.display_name AS disbursed_name,
      (SELECT COALESCE(SUM(amount_sen), 0) FROM qard_repayments r WHERE r.qard_id = q.id) AS repaid_sen
    FROM qard q LEFT JOIN users ru ON ru.id = q.requested_by LEFT JOIN users du ON du.id = q.decided_by LEFT JOIN users bu ON bu.id = q.disbursed_by
    ORDER BY q.requested_at DESC`);
}

export class FundError extends Error {}

/** Parses "117.40" or "117" into sen; null when it is not a positive amount with at most two decimals. */
export function parseRm(v: unknown, max = 100_000_000): number | null {
  const s = String(v ?? '').trim().replace(/^RM\s*/i, '').replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [w, c = ''] = s.split('.');
  const sen = Number(w) * 100 + Number(c.padEnd(2, '0'));
  return sen > 0 && sen <= max ? sen : null;
}

export function requestQard(userId: number, amountSen: number, purpose: string): string {
  const ref = `QD-${code(6)}`;
  run("INSERT INTO qard (ref, amount_sen, purpose, status, requested_by, requested_at) VALUES (?, ?, ?, 'requested', ?, ?)",
    ref, amountSen, purpose, userId, new Date().toISOString());
  audit(userId, 'qard_requested', 'qard', ref, { amount_sen: amountSen });
  return ref;
}

export function decideQard(userId: number, ref: string, approve: boolean, note: string): void {
  const r = run("UPDATE qard SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE ref = ? AND status = 'requested'",
    approve ? 'approved' : 'declined', userId, new Date().toISOString(), note || null, ref);
  if (!r.changes) throw new FundError('This request has already been decided.');
  audit(userId, approve ? 'qard_approved' : 'qard_declined', 'qard', ref, note ? { note } : undefined);
}

/** Simulated disbursement: the only step that adds cash. Runs once per request. */
export function disburseQard(userId: number, ref: string): void {
  const r = run("UPDATE qard SET status = 'disbursed', disbursed_by = ?, disbursed_at = ? WHERE ref = ? AND status = 'approved'",
    userId, new Date().toISOString(), ref);
  if (!r.changes) throw new FundError('Only an approved request that has not been disbursed can be disbursed.');
  audit(userId, 'qard_disbursed', 'qard', ref);
}

export function repayQard(userId: number, ref: string, amountSen: number, today: string): void {
  tx(() => {
    const q = qardList().find((x) => x.ref === ref);
    if (!q || q.status !== 'disbursed') throw new FundError('Only disbursed financing can be repaid.');
    const outstanding = q.amount_sen - q.repaid_sen;
    if (amountSen > outstanding) throw new FundError('The repayment is more than the amount still outstanding.');
    if (amountSen > fundHealth(today).closingSen) throw new FundError('The fund does not hold enough cash for this repayment.');
    run('INSERT INTO qard_repayments (qard_id, amount_sen, repaid_by, repaid_at) VALUES (?, ?, ?, ?)', q.id, amountSen, userId, new Date().toISOString());
    audit(userId, 'qard_repaid', 'qard', ref, { amount_sen: amountSen });
  });
}

// ---------- Sustainability simulator (illustrative, never touches stored data) ----------

export type SimInput = { households: number; months: number; contributionSen: number; tabarruPct: number; benefitSen: number; claimRate: number };
export const SIM_DEFAULTS: SimInput = { households: 3000, months: 12, contributionSen: 600, tabarruPct: 85, benefitSen: 25000, claimRate: 25 };
export const SIM_RATES = [5, 10, 15, 20, 25, 30];

export function parseSim(q: Record<string, unknown>): { input: SimInput; errors: string[] } {
  const errors: string[] = [];
  const input = { ...SIM_DEFAULTS };
  const int = (k: keyof SimInput, label: string, min: number, max: number) => {
    if (q[k] === undefined || q[k] === '') return;
    const n = Number(q[k]);
    if (Number.isInteger(n) && n >= min && n <= max) input[k] = n; else errors.push(`${label} must be a whole number from ${min.toLocaleString('en-MY')} to ${max.toLocaleString('en-MY')}.`);
  };
  int('households', 'Households', 1, 10_000_000);
  int('months', 'Months contributed', 1, 12);
  int('tabarruPct', "Tabarru' share", 0, 100);
  if (q.claimRate !== undefined && q.claimRate !== '') {
    const n = Number(q.claimRate);
    if (Number.isFinite(n) && n >= 0 && n <= 100 && /^\d+(\.\d)?$/.test(String(q.claimRate))) input.claimRate = n; else errors.push('Claim rate must be from 0 to 100, with at most one decimal place.');
  }
  for (const [k, label] of [['contribution', 'Monthly contribution'], ['benefit', 'Benefit']] as const) {
    if (q[k] === undefined || q[k] === '') continue;
    const sen = parseRm(q[k], 100_000_000);
    if (sen === null) errors.push(`${label} must be an amount above RM0, such as 6 or 6.50.`);
    else if (k === 'contribution') input.contributionSen = sen; else input.benefitSen = sen;
  }
  return { input, errors };
}

/** Claims are rounded to the nearest whole claim (halves round up). */
export const claimsAt = (households: number, ratePct: number) => Math.round((households * ratePct) / 100);

export function simulate(i: SimInput) {
  const contributionsSen = i.households * i.months * i.contributionSen;
  const fundSen = Math.round((contributionsSen * i.tabarruPct) / 100);
  const feesSen = contributionsSen - fundSen;
  const capacity = i.benefitSen > 0 ? Math.floor(fundSen / i.benefitSen) : 0;
  const row = (rate: number) => {
    const claims = claimsAt(i.households, rate);
    const payoutSen = claims * i.benefitSen;
    return { rate, claims, payoutSen, resultSen: fundSen - payoutSen };
  };
  const rates = SIM_RATES.includes(i.claimRate) ? SIM_RATES : [...SIM_RATES, i.claimRate].sort((a, b) => a - b);
  return { contributionsSen, fundSen, feesSen, capacity, rows: rates.map(row), chosen: row(i.claimRate) };
}
