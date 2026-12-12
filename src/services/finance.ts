// Finance totals are always calculated from stored transactions, never kept as running counters.

import { get } from '../db.ts';

export type FinanceTotals = {
  contributionCount: number;
  contributionsSen: number;
  tabarruCreditsSen: number;
  wakalahSen: number;
  payoutsCount: number;
  payoutsSen: number;
  fundBalanceSen: number;
  approvedUnpaidCount: number;
  approvedUnpaidSen: number;
  failedPayments: number;
  activeMembers: number;
};

export function financeTotals(today: string): FinanceTotals {
  const c = get<{ n: number; s: number }>('SELECT COUNT(*) AS n, COALESCE(SUM(amount_sen), 0) AS s FROM contributions')!;
  const tab = get<{ s: number }>("SELECT COALESCE(SUM(amount_sen), 0) AS s FROM fund_ledger WHERE account = 'tabarru_fund' AND direction = 'credit'")!;
  const wak = get<{ s: number }>("SELECT COALESCE(SUM(amount_sen), 0) AS s FROM fund_ledger WHERE account = 'operator_wakalah' AND direction = 'credit'")!;
  const out = get<{ n: number; s: number }>("SELECT COUNT(*) AS n, COALESCE(SUM(amount_sen), 0) AS s FROM payouts WHERE status = 'succeeded'")!;
  const debits = get<{ s: number }>("SELECT COALESCE(SUM(amount_sen), 0) AS s FROM fund_ledger WHERE account = 'tabarru_fund' AND direction = 'debit'")!;
  const unpaid = get<{ n: number; s: number }>(`SELECT COUNT(*) AS n, COALESCE(SUM(b.amount_sen), 0) AS s FROM benefits b
     LEFT JOIN payouts p ON p.benefit_id = b.id AND p.status = 'succeeded' WHERE p.id IS NULL`)!;
  const failed = get<{ n: number }>("SELECT COUNT(*) AS n FROM payment_intents WHERE status = 'failed'")!;
  const active = get<{ n: number }>('SELECT COUNT(DISTINCT member_id) AS n FROM contributions WHERE period_start <= ? AND period_end >= ?', today, today)!;
  return {
    contributionCount: c.n, contributionsSen: c.s, tabarruCreditsSen: tab.s, wakalahSen: wak.s,
    payoutsCount: out.n, payoutsSen: out.s, fundBalanceSen: tab.s - debits.s,
    approvedUnpaidCount: unpaid.n, approvedUnpaidSen: unpaid.s, failedPayments: failed.n, activeMembers: active.n,
  };
}

export function memberAllocations(memberId: number): { n: number; tabarru: number; wakalah: number; total: number } {
  const r = get<{ n: number; t: number; w: number; a: number }>(
    'SELECT COUNT(*) AS n, COALESCE(SUM(tabarru_sen), 0) AS t, COALESCE(SUM(wakalah_sen), 0) AS w, COALESCE(SUM(amount_sen), 0) AS a FROM contributions WHERE member_id = ?', memberId)!;
  return { n: r.n, tabarru: r.t, wakalah: r.w, total: r.a };
}
