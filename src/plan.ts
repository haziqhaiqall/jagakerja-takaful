// The one place where JagaKerja Takaful plan terms and benefit rules live.
// Website copy, forms, PDFs, staff checks and finance totals all read from here.
// Money is always integer sen (RM1 = 100 sen).

import { addDays, addMonthsClamped, ageOn, cmp, daysBetween, isValidDate } from './dates.ts';

export const PLAN = {
  name: 'JagaKerja Takaful',
  contributionSen: 600,          // RM6 per month, one plan, no tiers
  tabarruSen: 510,               // RM5.10 to the participants' shared fund (tabarruʿ)
  wakalahSen: 90,                // RM0.90 operator management fee (wakalah)
  contributionsPerYear: 12,      // 12 x RM6 = RM72
  benefitSen: 25000,             // RM250 fixed cash benefit per qualifying episode
  benefitsPerPeriod: 1,          // one approved benefit per household...
  benefitPeriodMonths: 12,       // ...per rolling 12 months from the previous qualifying admission date
  maxChildAgeYears: 12,          // child must be 12 or younger at enrolment
  minNights: 2,                  // at least two consecutive nights
  hospitalType: 'government',    // Malaysian government hospital
  coverMonths: 1,                // each successful contribution pays for one monthly period
  upcomingReminderDays: 7,       // remind this many days before the next due date
  coverageEndingDays: 2,         // warn this many days before the paid period ends
  maxUploadBytes: 8 * 1024 * 1024,
  uploadTypes: ['image/jpeg', 'image/png', 'application/pdf'] as const,
} as const;

if (PLAN.tabarruSen + PLAN.wakalahSen !== PLAN.contributionSen) {
  throw new Error('Plan terms are inconsistent: tabarru + wakalah must equal the contribution');
}

export const YEARLY_TOTAL_SEN = PLAN.contributionSen * PLAN.contributionsPerYear; // 7200 = RM72

/** Split a successful contribution into the shared fund and operator fee (integer sen). */
export function splitContribution(amountSen: number): { tabarruSen: number; wakalahSen: number } {
  if (!Number.isInteger(amountSen) || amountSen <= 0) throw new Error('Amount must be positive integer sen');
  const tabarruSen = Math.floor((amountSen * PLAN.tabarruSen) / PLAN.contributionSen);
  return { tabarruSen, wakalahSen: amountSen - tabarruSen };
}

/** "RM6", "RM5.10", "RM250"; fixed=true gives "RM6.00" for receipts. */
export function rm(sen: number, fixed = false): string {
  const neg = sen < 0;
  const abs = Math.abs(sen);
  const whole = Math.floor(abs / 100);
  const cents = abs % 100;
  const wholeStr = whole.toLocaleString('en-MY');
  const body = !fixed && cents === 0 ? wholeStr : `${wholeStr}.${String(cents).padStart(2, '0')}`;
  return `${neg ? '-' : ''}RM${body}`;
}

// ---------- Eligibility ----------

export type EligibilityAnswers = {
  livesInMalaysia?: 'yes' | 'no';
  selfEmployed?: 'yes' | 'no';
  relationship?: 'parent' | 'guardian' | 'neither';
  b40?: 'yes' | 'no' | 'unsure';
  childBirthDate?: string;
};

export type EligibilityProblem =
  | 'not_in_malaysia' | 'not_self_employed' | 'not_parent' | 'not_b40' | 'b40_unsure'
  | 'child_too_old' | 'child_not_born' | 'birth_date_invalid';

export function childAge(birthDate: string, onDate: string): number {
  return ageOn(birthDate, onDate);
}

export function checkEligibility(a: EligibilityAnswers, today: string): { eligible: boolean; problems: EligibilityProblem[]; childAge?: number } {
  const problems: EligibilityProblem[] = [];
  if (a.livesInMalaysia !== 'yes') problems.push('not_in_malaysia');
  if (a.selfEmployed !== 'yes') problems.push('not_self_employed');
  if (a.relationship !== 'parent' && a.relationship !== 'guardian') problems.push('not_parent');
  if (a.b40 === 'no') problems.push('not_b40');
  else if (a.b40 !== 'yes') problems.push('b40_unsure');
  let age: number | undefined;
  if (!a.childBirthDate || !isValidDate(a.childBirthDate)) problems.push('birth_date_invalid');
  else if (cmp(a.childBirthDate, today) > 0) problems.push('child_not_born');
  else {
    age = childAge(a.childBirthDate, today);
    if (age > PLAN.maxChildAgeYears) problems.push('child_too_old');
  }
  return { eligible: problems.length === 0, problems, childAge: age };
}

// ---------- Cover periods and renewal ----------
// Renewal rule (documented in README):
// * The first successful contribution starts cover on the payment date (Malaysia time).
//   That date is the "anchor". Period k runs from anchor + k months to the day before anchor + (k+1) months.
//   Months are added from the anchor each time, clamped to month end (anchor 31 Jan -> 28/29 Feb -> 31 Mar...).
// * The next contribution is due on the day after the current paid period ends.
//   Paying on or before that date continues cover with no gap. Members can pay at most one period ahead.
// * There is no grace period. If the due date passes unpaid, cover stops. The next successful payment
//   starts a new anchor on its payment date, and the days in between are a gap with no cover.

export function periodFor(anchor: string, index: number): { start: string; end: string } {
  const start = addMonthsClamped(anchor, index * PLAN.coverMonths);
  const end = addDays(addMonthsClamped(anchor, (index + 1) * PLAN.coverMonths), -1);
  return { start, end };
}

export type PaidPeriod = { period_start: string; period_end: string; chain_start: string; period_index: number };

export type NextPeriodDecision =
  | { ok: true; start: string; end: string; chainStart: string; index: number; continues: boolean }
  | { ok: false; reason: 'already_paid_ahead'; paidUntil: string };

export function nextPeriod(paid: PaidPeriod[], today: string): NextPeriodDecision {
  const sorted = [...paid].sort((a, b) => cmp(a.period_end, b.period_end));
  const last = sorted[sorted.length - 1];
  if (!last) {
    const p = periodFor(today, 0);
    return { ok: true, ...p, chainStart: today, index: 0, continues: false };
  }
  if (cmp(last.period_start, today) > 0) return { ok: false, reason: 'already_paid_ahead', paidUntil: last.period_end };
  const nextStart = addDays(last.period_end, 1);
  if (cmp(nextStart, today) >= 0) {
    const p = periodFor(last.chain_start, last.period_index + 1);
    return { ok: true, ...p, chainStart: last.chain_start, index: last.period_index + 1, continues: true };
  }
  const p = periodFor(today, 0);
  return { ok: true, ...p, chainStart: today, index: 0, continues: false };
}

export function coveredOn(paid: PaidPeriod[], date: string): PaidPeriod | undefined {
  return paid.find((p) => cmp(p.period_start, date) <= 0 && cmp(date, p.period_end) <= 0);
}

/** Next due date: the day after the latest paid period. */
export function nextDueDate(paid: PaidPeriod[]): string | null {
  if (!paid.length) return null;
  const last = [...paid].sort((a, b) => cmp(a.period_end, b.period_end))[paid.length - 1];
  return addDays(last.period_end, 1);
}

export type CoverSegment = { kind: 'covered' | 'gap'; start: string; end: string; period?: PaidPeriod };

/** Merge paid periods into a timeline of covered stretches and gaps, oldest first. */
export function coverTimeline(paid: PaidPeriod[]): CoverSegment[] {
  const sorted = [...paid].sort((a, b) => cmp(a.period_start, b.period_start));
  const out: CoverSegment[] = [];
  let prevEnd: string | null = null;
  for (const p of sorted) {
    if (prevEnd && daysBetween(prevEnd, p.period_start) > 1) {
      out.push({ kind: 'gap', start: addDays(prevEnd, 1), end: addDays(p.period_start, -1) });
    }
    out.push({ kind: 'covered', start: p.period_start, end: p.period_end, period: p });
    prevEnd = p.period_end;
  }
  return out;
}

// ---------- Claims ----------

/** Nights in hospital counted from Malaysia calendar dates. Monday admission, Wednesday discharge = 2 nights. */
export function countNights(admission: string, discharge: string): number {
  return daysBetween(admission, discharge);
}

/** Rolling 12-month limit: the benefit becomes available again on the anniversary of the previous qualifying admission date. */
export function benefitAvailableAgain(previousAdmission: string): string {
  return addMonthsClamped(previousAdmission, PLAN.benefitPeriodMonths);
}

/** Returns the conflicting approved admission date, or null if the new admission is outside every 12-month window. */
export function benefitConflict(newAdmission: string, approvedAdmissions: string[]): string | null {
  for (const prev of approvedAdmissions) {
    const afterPrevWindow = cmp(newAdmission, benefitAvailableAgain(prev)) >= 0;
    const beforePrevByWindow = cmp(prev, benefitAvailableAgain(newAdmission)) >= 0;
    if (!afterPrevWindow && !beforePrevByWindow) return prev;
  }
  return null;
}

export type ClaimFacts = {
  child_id: number | null;
  hospital_name: string | null;
  hospital_type: string | null;
  admission_date: string | null;
  discharge_date: string | null;
  admission_kind: string | null;
  circumstances: string | null;
  work_impact: string | null;
  declaration_accepted_at: string | null;
};

export type ReadinessItem = {
  id: 'child' | 'hospital' | 'dates' | 'nights' | 'cover' | 'document' | 'declaration' | 'limit' | 'circumstances';
  ok: boolean;
  /** i18n key describing the problem when not ok */
  problem?: string;
  params?: Record<string, string | number>;
  field: string;
};

export function claimReadiness(c: ClaimFacts, ctx: {
  childId: number; today: string; paid: PaidPeriod[]; documentCount: number; approvedAdmissions: string[];
}): ReadinessItem[] {
  const items: ReadinessItem[] = [];
  items.push({ id: 'child', ok: c.child_id === ctx.childId, problem: 'ready.child', field: 'child_id' });

  const hospitalOk = !!c.hospital_name?.trim() && c.hospital_type === 'government';
  items.push({
    id: 'hospital', ok: hospitalOk, field: c.hospital_name?.trim() ? 'hospital_type' : 'hospital_name',
    problem: !c.hospital_name?.trim() ? 'ready.hospital_missing' : c.hospital_type === 'private' ? 'ready.hospital_private' : 'ready.hospital_type',
  });

  const circOk = c.admission_kind === 'emergency' && !!c.circumstances?.trim();
  items.push({
    id: 'circumstances', ok: circOk, field: c.admission_kind === 'emergency' ? 'circumstances' : 'admission_kind',
    problem: c.admission_kind === 'planned' ? 'ready.planned' : !c.admission_kind ? 'ready.kind_missing' : 'ready.circumstances_missing',
  });

  const admOk = isValidDate(c.admission_date);
  const disOk = isValidDate(c.discharge_date);
  let datesOk = admOk && disOk;
  let datesProblem = 'ready.dates_missing';
  let datesField = admOk ? 'discharge_date' : 'admission_date';
  if (admOk && cmp(c.admission_date!, ctx.today) > 0) { datesOk = false; datesProblem = 'ready.admission_future'; datesField = 'admission_date'; }
  else if (datesOk && cmp(c.discharge_date!, c.admission_date!) < 0) { datesOk = false; datesProblem = 'ready.discharge_before'; datesField = 'discharge_date'; }
  else if (datesOk && cmp(c.discharge_date!, ctx.today) > 0) { datesOk = false; datesProblem = 'ready.discharge_future'; datesField = 'discharge_date'; }
  items.push({ id: 'dates', ok: datesOk, problem: datesProblem, field: datesField });

  const nights = datesOk ? countNights(c.admission_date!, c.discharge_date!) : null;
  items.push({
    id: 'nights', ok: nights !== null && nights >= PLAN.minNights, field: 'discharge_date',
    problem: nights === null ? 'ready.nights_unknown' : 'ready.nights_short', params: { nights: nights ?? 0, min: PLAN.minNights },
  });

  const cover = admOk ? coveredOn(ctx.paid, c.admission_date!) : undefined;
  items.push({ id: 'cover', ok: !!cover, field: 'admission_date', problem: admOk ? 'ready.no_cover' : 'ready.cover_unknown' });

  items.push({ id: 'document', ok: ctx.documentCount > 0, problem: 'ready.document', field: 'documents' });
  items.push({ id: 'declaration', ok: !!c.declaration_accepted_at && !!c.work_impact?.trim(), problem: !c.work_impact?.trim() ? 'ready.work_impact' : 'ready.declaration', field: !c.work_impact?.trim() ? 'work_impact' : 'declaration' });

  const conflict = admOk ? benefitConflict(c.admission_date!, ctx.approvedAdmissions) : null;
  items.push({
    id: 'limit', ok: admOk && !conflict, field: 'admission_date',
    problem: admOk ? 'ready.limit' : 'ready.limit_unknown',
    params: conflict ? { previous: conflict, again: benefitAvailableAgain(conflict) } : {},
  });
  return items;
}

export function isReady(items: ReadinessItem[]): boolean {
  return items.every((i) => i.ok);
}

// ---------- Claim states ----------

export const CLAIM_STATUSES = ['draft', 'submitted', 'under_review', 'info_requested', 'approved', 'declined', 'paid', 'review_requested'] as const;
export type ClaimStatus = typeof CLAIM_STATUSES[number];

/** Transitions the server allows, and who may perform them. */
export const TRANSITIONS: Record<string, { from: ClaimStatus[]; to: ClaimStatus; actor: 'member' | 'staff' }> = {
  submit: { from: ['draft'], to: 'submitted', actor: 'member' },
  start_review: { from: ['submitted', 'review_requested'], to: 'under_review', actor: 'staff' },
  request_info: { from: ['under_review'], to: 'info_requested', actor: 'staff' },
  respond_info: { from: ['info_requested'], to: 'submitted', actor: 'member' },
  approve: { from: ['under_review'], to: 'approved', actor: 'staff' },
  decline: { from: ['under_review'], to: 'declined', actor: 'staff' },
  record_payout: { from: ['approved'], to: 'paid', actor: 'staff' },
  request_review: { from: ['declined'], to: 'review_requested', actor: 'member' },
};

export const DECLINE_REASONS = ['short_stay', 'private_hospital', 'planned_admission', 'no_cover', 'benefit_limit', 'evidence', 'not_named_child', 'not_medically_necessary', 'other'] as const;
export type DeclineReason = typeof DECLINE_REASONS[number];

export const MALAYSIAN_STATES = [
  'Johor', 'Kedah', 'Kelantan', 'Melaka', 'Negeri Sembilan', 'Pahang', 'Perak', 'Perlis', 'Pulau Pinang',
  'Sabah', 'Sarawak', 'Selangor', 'Terengganu', 'W.P. Kuala Lumpur', 'W.P. Labuan', 'W.P. Putrajaya',
] as const;

export const WORK_TYPES = ['food_stall', 'hawker', 'delivery', 'ehailing', 'home_business', 'tailor', 'farmer_fisher', 'small_shop', 'other'] as const;
