// Explainable risk flags. They point an officer at something to check by hand; they never decide a claim.
import { all, get } from '../db.ts';
import { isValidDate, todayMY } from '../dates.ts';
import { benefitAvailableAgain, benefitConflict } from '../plan.ts';
import { approvedAdmissionsExcluding, documentsFor, type Claim } from './claims.ts';

export type RiskFlag = { id: 'duplicate' | 'dates' | 'child' | 'evidence' | 'limit'; title: string; reason: string };

export function riskFlags(c: Claim, today = todayMY()): RiskFlag[] {
  const flags: RiskFlag[] = [];
  const a = c.admission_date, d = c.discharge_date;
  if (a && isValidDate(a)) {
    const same = all<{ ref: string; status: string }>(`SELECT ref, status FROM claims WHERE member_id = ? AND id != ? AND status != 'draft'
      AND admission_date IS NOT NULL AND admission_date <= ? AND COALESCE(discharge_date, admission_date) >= ?`, c.member_id, c.id, d && isValidDate(d) ? d : a, a);
    if (same.length) flags.push({ id: 'duplicate', title: 'Possible duplicate submission',
      reason: `This member's claim ${same.map((s) => `${s.ref} (${s.status.replace('_', ' ')})`).join(', ')} covers some of the same hospital days. Check it is a different stay before deciding.` });
  }
  if (!a || !d || !isValidDate(a) || !isValidDate(d)) flags.push({ id: 'dates', title: 'Inconsistent dates', reason: 'The admission or discharge date is missing or not a real date.' });
  else if (d < a) flags.push({ id: 'dates', title: 'Inconsistent dates', reason: `Discharge (${d}) is before admission (${a}).` });
  else if (d > today) flags.push({ id: 'dates', title: 'Inconsistent dates', reason: `Discharge (${d}) is in the future.` });
  const child = get<{ id: number }>('SELECT id FROM children WHERE member_id = ?', c.member_id);
  if (!c.child_id || c.child_id !== child?.id) flags.push({ id: 'child', title: 'Unmatched child', reason: "The claim is not linked to the child named on this member's certificate." });
  if (!documentsFor(c.id).length) flags.push({ id: 'evidence', title: 'Missing evidence', reason: 'No discharge document is attached.' });
  if (a && isValidDate(a)) {
    const prev = benefitConflict(a, approvedAdmissionsExcluding(c.member_id, c.id));
    if (prev) flags.push({ id: 'limit', title: 'Benefit-limit conflict', reason: `A benefit was already approved for an admission on ${prev}. The next benefit is available from ${benefitAvailableAgain(prev)}.` });
  }
  return flags;
}

/** Claims still being decided that carry at least one flag (for the manager overview). */
export function flaggedOpenClaims(): { ref: string; flags: RiskFlag[] }[] {
  const open = all<Claim>("SELECT * FROM claims WHERE status IN ('submitted','under_review','info_requested','review_requested') ORDER BY submitted_at");
  return open.map((c) => ({ ref: c.ref, flags: riskFlags(c) })).filter((r) => r.flags.length);
}
