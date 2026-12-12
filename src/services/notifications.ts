import { all, get, run } from '../db.ts';
import { addDays, cmp, daysBetween, nowISO, todayMY } from '../dates.ts';
import { PLAN } from '../plan.ts';
import { coverSummary } from './coverage.ts';

export type NotificationKind =
  | 'contribution_due' | 'coverage_ending' | 'coverage_ended' | 'payment_failed'
  | 'info_requested' | 'claim_approved' | 'claim_declined' | 'claim_paid' | 'support_reply' | 'appointment_cancelled';

type PrefColumn = 'remind_upcoming' | 'remind_failed' | 'remind_coverage_end' | 'remind_claims' | 'remind_support';

const PREF: Record<NotificationKind, PrefColumn | null> = {
  contribution_due: 'remind_upcoming',
  coverage_ending: 'remind_coverage_end',
  coverage_ended: 'remind_coverage_end',
  payment_failed: 'remind_failed',
  info_requested: 'remind_claims',
  claim_approved: 'remind_claims',
  claim_declined: 'remind_claims',
  claim_paid: 'remind_claims',
  support_reply: 'remind_support',
  appointment_cancelled: null,
};

/**
 * Create an in-app notification once. The dedupe key is UNIQUE in the database,
 * so running the same reminder twice (or two processes at once) never creates a duplicate.
 * Returns true if a new notification was created.
 */
export function notify(userId: number, kind: NotificationKind, dedupeKey: string, params: Record<string, string | number>, link: string | null): boolean {
  const pref = PREF[kind];
  if (pref) {
    const m = get<Record<string, number>>(`SELECT ${pref} AS on_ FROM members WHERE user_id = ?`, userId);
    if (m && !m.on_) return false;
  }
  const r = run('INSERT OR IGNORE INTO notifications (user_id, kind, dedupe_key, params, link, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    userId, kind, dedupeKey, JSON.stringify(params), link, nowISO());
  return r.changes > 0;
}

export type NotificationRow = { id: number; kind: NotificationKind; params: string; link: string | null; read_at: string | null; created_at: string };

export function listNotifications(userId: number): NotificationRow[] {
  return all<NotificationRow>('SELECT id, kind, params, link, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 100', userId);
}

export function markAllRead(userId: number): void {
  run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', nowISO(), userId);
}

/**
 * Scan every member and create any reminders that are due today. Safe to run repeatedly:
 * each reminder has a dedupe key tied to the specific due date or period end.
 */
export function processDueReminders(today = todayMY()): { checked: number; created: number } {
  const members = all<{ id: number; user_id: number }>('SELECT id, user_id FROM members');
  let created = 0;
  for (const m of members) {
    const s = coverSummary(m.id, today);
    if (!s.hasPaid || !s.nextDue || s.dueState === 'ahead') continue;
    const lastEnd = addDays(s.nextDue, -1);
    const daysToDue = daysBetween(today, s.nextDue);
    if (daysToDue >= 0 && daysToDue <= PLAN.upcomingReminderDays) {
      if (notify(m.user_id, 'contribution_due', `due:${m.id}:${s.nextDue}`, { date: s.nextDue }, '/account/pay')) created++;
    }
    const daysToEnd = daysBetween(today, lastEnd);
    if (daysToEnd >= 0 && daysToEnd <= PLAN.coverageEndingDays) {
      if (notify(m.user_id, 'coverage_ending', `ending:${m.id}:${lastEnd}`, { date: lastEnd }, '/account/pay')) created++;
    }
    if (cmp(today, lastEnd) > 0) {
      if (notify(m.user_id, 'coverage_ended', `ended:${m.id}:${lastEnd}`, { date: lastEnd }, '/account/pay')) created++;
    }
  }
  return { checked: members.length, created };
}
