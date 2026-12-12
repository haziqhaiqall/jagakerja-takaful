import { all, get, run, tx } from '../db.ts';
import { nowISO } from '../dates.ts';
import type { User } from '../auth.ts';
import { notify } from './notifications.ts';

export type Slot = { id: number; starts_at: string; duration_min: number; helper_name: string; languages: string; cancelled_at: string | null; created_at: string };
export type Appointment = { id: number; slot_id: number; user_id: number; topic: string; contact_phone: string | null; note: string | null; status: 'booked' | 'cancelled'; created_at: string; cancelled_at: string | null; cancelled_by: string | null };
export type AppointmentWithSlot = Appointment & { starts_at: string; duration_min: number; helper_name: string; languages: string };

export const APPOINTMENT_TOPICS = ['enrolment', 'claim', 'contribution', 'other'] as const;

export function openSlots(now = nowISO()): Slot[] {
  return all<Slot>(`SELECT s.* FROM helper_slots s
     WHERE s.cancelled_at IS NULL AND s.starts_at > ?
       AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = s.id AND a.status = 'booked')
     ORDER BY s.starts_at LIMIT 30`, now);
}

export function appointmentsForUser(userId: number): AppointmentWithSlot[] {
  return all<AppointmentWithSlot>(`SELECT a.*, s.starts_at, s.duration_min, s.helper_name, s.languages FROM appointments a JOIN helper_slots s ON s.id = a.slot_id
     WHERE a.user_id = ? ORDER BY s.starts_at DESC`, userId);
}

export type BookResult = { ok: true; appointment: AppointmentWithSlot } | { ok: false; error: 'taken' | 'not_found' | 'has_upcoming' };

/** Book a slot. The partial UNIQUE index on appointments(slot_id) WHERE status='booked' stops double booking. */
export function bookSlot(user: User, slotId: number, topic: string, phone: string | null, note: string | null): BookResult {
  try {
    return tx(() => {
      const now = nowISO();
      const slot = get<Slot>('SELECT * FROM helper_slots WHERE id = ? AND cancelled_at IS NULL AND starts_at > ?', slotId, now);
      if (!slot) return { ok: false as const, error: 'not_found' as const };
      const upcoming = get(`SELECT a.id FROM appointments a JOIN helper_slots s ON s.id = a.slot_id WHERE a.user_id = ? AND a.status = 'booked' AND s.starts_at > ?`, user.id, now);
      if (upcoming) return { ok: false as const, error: 'has_upcoming' as const };
      const r = run("INSERT INTO appointments (slot_id, user_id, topic, contact_phone, note, status, created_at) VALUES (?, ?, ?, ?, ?, 'booked', ?)",
        slotId, user.id, topic, phone, note, now);
      const appointment = get<AppointmentWithSlot>(`SELECT a.*, s.starts_at, s.duration_min, s.helper_name, s.languages FROM appointments a JOIN helper_slots s ON s.id = a.slot_id WHERE a.id = ?`, r.lastInsertRowid)!;
      return { ok: true as const, appointment };
    });
  } catch (e) {
    if (String((e as Error).message).includes('UNIQUE')) return { ok: false, error: 'taken' };
    throw e;
  }
}

export function cancelAppointment(user: User, appointmentId: number): boolean {
  const r = run("UPDATE appointments SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'member' WHERE id = ? AND user_id = ? AND status = 'booked'", nowISO(), appointmentId, user.id);
  return r.changes > 0;
}

// ---------- Staff ----------

export function createSlot(staff: User, startsAtUtc: string, durationMin: number, helperName: string, languages: string): void {
  run('INSERT INTO helper_slots (starts_at, duration_min, helper_name, languages, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    startsAtUtc, durationMin, helperName, languages, staff.id, nowISO());
}

export function cancelSlot(slotId: number): void {
  tx(() => {
    const now = nowISO();
    run('UPDATE helper_slots SET cancelled_at = ? WHERE id = ? AND cancelled_at IS NULL', now, slotId);
    const booked = all<Appointment & { starts_at: string }>(`SELECT a.*, s.starts_at FROM appointments a JOIN helper_slots s ON s.id = a.slot_id WHERE a.slot_id = ? AND a.status = 'booked'`, slotId);
    for (const a of booked) {
      run("UPDATE appointments SET status = 'cancelled', cancelled_at = ?, cancelled_by = 'staff' WHERE id = ?", now, a.id);
      notify(a.user_id, 'appointment_cancelled', `apptcancel:${a.id}`, { when: a.starts_at }, '/help/assistance');
    }
  });
}

export type StaffSlotRow = Slot & { booking_id: number | null; booked_by: string | null; topic: string | null; contact_phone: string | null; note: string | null };
export function staffSlots(): StaffSlotRow[] {
  return all<StaffSlotRow>(`SELECT s.*, a.id AS booking_id, u.display_name AS booked_by, a.topic, a.contact_phone, a.note
      FROM helper_slots s
      LEFT JOIN appointments a ON a.slot_id = s.id AND a.status = 'booked'
      LEFT JOIN users u ON u.id = a.user_id
     WHERE s.starts_at > ? ORDER BY s.starts_at`, new Date(Date.now() - 86400000).toISOString());
}
