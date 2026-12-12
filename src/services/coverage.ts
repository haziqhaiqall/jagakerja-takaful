import { all } from '../db.ts';
import { addDays, cmp, daysBetween, todayMY } from '../dates.ts';
import { benefitAvailableAgain, coveredOn, nextDueDate, type PaidPeriod } from '../plan.ts';

export type Contribution = PaidPeriod & {
  id: number; member_id: number; receipt_no: string; amount_sen: number; tabarru_sen: number; wakalah_sen: number; paid_at: string; payment_intent_id: number;
};

export function contributionsFor(memberId: number): Contribution[] {
  return all<Contribution>('SELECT * FROM contributions WHERE member_id = ? ORDER BY period_start', memberId);
}

export type CoverSummary = {
  paid: Contribution[];
  hasPaid: boolean;
  coveredToday: boolean;
  current?: PaidPeriod;
  /** End of the continuous run of paid periods that includes today (or the latest period if not covered). */
  paidUntil: string | null;
  firstStart: string | null;
  nextDue: string | null;
  dueState: 'none' | 'upcoming' | 'today' | 'overdue' | 'ahead';
  daysToDue: number | null;
};

export function coverSummary(memberId: number, today = todayMY()): CoverSummary {
  const paid = contributionsFor(memberId);
  const current = coveredOn(paid, today);
  let paidUntil: string | null = null;
  if (current) {
    paidUntil = current.period_end;
    // Follow consecutive paid periods forward.
    let moved = true;
    while (moved) {
      moved = false;
      const next = paid.find((p) => p.period_start === addDays(paidUntil!, 1));
      if (next) { paidUntil = next.period_end; moved = true; }
    }
  } else if (paid.length) {
    paidUntil = paid[paid.length - 1].period_end;
  }
  const nextDue = nextDueDate(paid);
  let dueState: CoverSummary['dueState'] = 'none';
  let daysToDue: number | null = null;
  if (nextDue) {
    daysToDue = daysBetween(today, nextDue);
    const last = paid[paid.length - 1];
    if (cmp(last.period_start, today) > 0) dueState = 'ahead';
    else if (daysToDue > 0) dueState = 'upcoming';
    else if (daysToDue === 0) dueState = 'today';
    else dueState = 'overdue';
  }
  return {
    paid, hasPaid: paid.length > 0, coveredToday: !!current, current, paidUntil,
    firstStart: paid[0]?.period_start ?? null, nextDue, dueState, daysToDue,
  };
}

export type ApprovedBenefit = { claim_id: number; ref: string; admission_date: string; approved_at: string; status: string };

export function approvedBenefits(memberId: number): ApprovedBenefit[] {
  return all<ApprovedBenefit>(
    `SELECT b.claim_id, c.ref, b.admission_date, b.approved_at, c.status
       FROM benefits b JOIN claims c ON c.id = b.claim_id
      WHERE b.member_id = ? ORDER BY b.admission_date`, memberId);
}

/** When the household can next receive a benefit (null = available now). */
export function benefitLimitState(memberId: number, today = todayMY()): { availableAgain: string | null; lastAdmission: ApprovedBenefit | null } {
  const b = approvedBenefits(memberId);
  const last = b[b.length - 1] ?? null;
  if (!last) return { availableAgain: null, lastAdmission: null };
  const again = benefitAvailableAgain(last.admission_date);
  return { availableAgain: cmp(again, today) > 0 ? again : null, lastAdmission: last };
}
