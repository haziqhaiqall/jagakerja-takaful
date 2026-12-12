// Unit tests for the shared plan terms module: eligibility, money split, renewal, nights and the 12-month limit.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addMonthsClamped, ageOn } from '../src/dates.ts';
import {
  PLAN, YEARLY_TOTAL_SEN, benefitAvailableAgain, benefitConflict, checkEligibility, claimReadiness, countNights, coverTimeline,
  coveredOn, isReady, nextDueDate, nextPeriod, periodFor, rm, splitContribution, type ClaimFacts, type PaidPeriod,
} from '../src/plan.ts';

const yes = { livesInMalaysia: 'yes', selfEmployed: 'yes', relationship: 'parent', b40: 'yes' } as const;

test('RM6 splits into RM5.10 tabarru and RM0.90 wakalah, in integer sen', () => {
  assert.equal(PLAN.contributionSen, 600);
  assert.deepEqual(splitContribution(600), { tabarruSen: 510, wakalahSen: 90 });
  assert.equal(YEARLY_TOTAL_SEN, 7200);
  assert.equal(rm(510, true), 'RM5.10');
  assert.equal(rm(90, true), 'RM0.90');
  assert.equal(rm(25000), 'RM250');
});

test('child aged 12 years 11 months qualifies; 13 does not', () => {
  const today = '2026-12-13';
  const r12 = checkEligibility({ ...yes, childBirthDate: '2014-01-14' }, today); // 12y 11m
  assert.equal(r12.eligible, true);
  assert.equal(r12.childAge, 12);
  const r13 = checkEligibility({ ...yes, childBirthDate: '2013-12-13' }, today); // 13th birthday today
  assert.equal(r13.eligible, false);
  assert.deepEqual(r13.problems, ['child_too_old']);
  const r13eve = checkEligibility({ ...yes, childBirthDate: '2013-12-14' }, today); // turns 13 tomorrow
  assert.equal(r13eve.eligible, true);
});

test('eligibility explains every failed answer', () => {
  const r = checkEligibility({ livesInMalaysia: 'no', selfEmployed: 'no', relationship: 'neither', b40: 'unsure', childBirthDate: '2030-01-01' }, '2026-12-13');
  assert.deepEqual(r.problems, ['not_in_malaysia', 'not_self_employed', 'not_parent', 'b40_unsure', 'child_not_born']);
  assert.equal(checkEligibility({ ...yes, b40: 'no', childBirthDate: '2020-01-01' }, '2026-12-13').problems[0], 'not_b40');
  assert.equal(checkEligibility({ ...yes, childBirthDate: 'nope' }, '2026-12-13').problems[0], 'birth_date_invalid');
});

test('29 February birthdays count from 1 March in non-leap years', () => {
  assert.equal(ageOn('2012-02-29', '2025-02-28'), 12);
  assert.equal(ageOn('2012-02-29', '2025-03-01'), 13);
});

test('cover periods follow the anchor date and clamp to month end', () => {
  assert.deepEqual(periodFor('2026-01-31', 0), { start: '2026-01-31', end: '2026-02-27' });
  assert.deepEqual(periodFor('2026-01-31', 1), { start: '2026-02-28', end: '2026-03-30' });
  assert.deepEqual(periodFor('2026-01-31', 2), { start: '2026-03-31', end: '2026-04-29' });
  assert.deepEqual(periodFor('2026-03-15', 0), { start: '2026-03-15', end: '2026-04-14' });
  assert.equal(addMonthsClamped('2024-01-31', 1), '2024-02-29');
});

const pp = (start: string, end: string, chain: string, i: number): PaidPeriod => ({ period_start: start, period_end: end, chain_start: chain, period_index: i });

test('renewal: on-time payment continues, one period ahead max, late payment starts a new anchor', () => {
  const first = nextPeriod([], '2026-03-15');
  assert.ok(first.ok);
  assert.equal(first.ok && first.start, '2026-03-15');
  const paid = [pp('2026-03-15', '2026-04-14', '2026-03-15', 0)];
  const onTime = nextPeriod(paid, '2026-04-10');
  assert.ok(onTime.ok && onTime.continues && onTime.start === '2026-04-15' && onTime.end === '2026-05-14');
  const dueDay = nextPeriod(paid, '2026-04-15');
  assert.ok(dueDay.ok && dueDay.continues);
  const ahead = nextPeriod([...paid, pp('2026-04-15', '2026-05-14', '2026-03-15', 1)], '2026-04-10');
  assert.deepEqual(ahead, { ok: false, reason: 'already_paid_ahead', paidUntil: '2026-05-14' });
  const late = nextPeriod(paid, '2026-04-20');
  assert.ok(late.ok && !late.continues && late.start === '2026-04-20' && late.chainStart === '2026-04-20');
  assert.equal(nextDueDate(paid), '2026-04-15');
});

test('cover timeline shows gaps between paid stretches', () => {
  const paid = [pp('2026-01-01', '2026-01-31', '2026-01-01', 0), pp('2026-02-10', '2026-03-09', '2026-02-10', 0)];
  const tl = coverTimeline(paid);
  assert.deepEqual(tl.map((s) => [s.kind, s.start, s.end]), [
    ['covered', '2026-01-01', '2026-01-31'], ['gap', '2026-02-01', '2026-02-09'], ['covered', '2026-02-10', '2026-03-09']]);
  assert.equal(coveredOn(paid, '2026-02-05'), undefined);
  assert.ok(coveredOn(paid, '2026-02-10'));
});

test('nights are counted from Malaysia calendar dates: 1 night fails, 2 nights pass', () => {
  assert.equal(countNights('2026-12-07', '2026-12-08'), 1);
  assert.equal(countNights('2026-12-07', '2026-12-09'), 2);
  assert.equal(countNights('2026-12-31', '2027-01-02'), 2);
  assert.equal(countNights('2026-12-07', '2026-12-07'), 0);
});

test('12-month limit: blocked the day before the anniversary, available on it, symmetric', () => {
  assert.equal(benefitAvailableAgain('2026-03-10'), '2027-03-10');
  assert.equal(benefitConflict('2027-03-09', ['2026-03-10']), '2026-03-10');
  assert.equal(benefitConflict('2027-03-10', ['2026-03-10']), null);
  assert.equal(benefitConflict('2025-03-11', ['2026-03-10']), '2026-03-10'); // earlier admission within 12 months
  assert.equal(benefitConflict('2025-03-10', ['2026-03-10']), null);
  assert.equal(benefitAvailableAgain('2024-02-29'), '2025-02-28');
});

const base: ClaimFacts = {
  child_id: 1, hospital_name: 'Hospital Seri Mutiara', hospital_type: 'government', admission_date: '2026-12-07', discharge_date: '2026-12-09',
  admission_kind: 'emergency', circumstances: 'High fever', work_impact: 'Closed my stall for 3 days', declaration_accepted_at: '2026-12-10T00:00:00Z',
};
const ctx = { childId: 1, today: '2026-12-13', paid: [pp('2026-11-20', '2026-12-19', '2026-11-20', 0)], documentCount: 1, approvedAdmissions: [] as string[] };
const failing = (c: Partial<ClaimFacts>, extra: Partial<typeof ctx> = {}) => claimReadiness({ ...base, ...c }, { ...ctx, ...extra }).filter((i) => !i.ok).map((i) => i.id);

test('claim readiness: a complete qualifying claim passes', () => {
  assert.equal(isReady(claimReadiness(base, ctx)), true);
});

test('claim readiness flags planned, private, short, outside cover, missing document and limit', () => {
  assert.deepEqual(failing({ admission_kind: 'planned' }), ['circumstances']);
  assert.deepEqual(failing({ hospital_type: 'private' }), ['hospital']);
  assert.deepEqual(failing({ discharge_date: '2026-12-08' }), ['nights']);
  assert.deepEqual(failing({ admission_date: '2026-11-19', discharge_date: '2026-11-22' }), ['cover']);
  assert.deepEqual(failing({}, { documentCount: 0 }), ['document']);
  assert.deepEqual(failing({ declaration_accepted_at: null }), ['declaration']);
  assert.deepEqual(failing({}, { approvedAdmissions: ['2026-06-01'] }), ['limit']);
  assert.deepEqual(failing({ discharge_date: null }), ['dates', 'nights']);
  assert.deepEqual(failing({ discharge_date: '2026-12-20' }), ['dates', 'nights']);
});
