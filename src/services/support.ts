import { all, get, run, tx } from '../db.ts';
import { nowISO } from '../dates.ts';
import { ticketRef } from '../ids.ts';
import type { User } from '../auth.ts';
import { notify } from './notifications.ts';

export const TICKET_CATEGORIES = ['general', 'contribution', 'claim', 'account', 'assist_enrolment', 'assist_claim'] as const;
export type TicketCategory = typeof TICKET_CATEGORIES[number];

export type Ticket = {
  id: number; ref: string; user_id: number; category: TicketCategory; is_assistance: number; subject: string;
  contact_preference: string | null; contact_phone: string | null; preferred_lang: string | null;
  status: 'open' | 'answered' | 'closed'; created_at: string; updated_at: string; assigned_to: number | null;
};
export type TicketMessage = { id: number; ticket_id: number; author_type: 'member' | 'staff'; author_user_id: number | null; author_name: string; body: string; created_at: string };

export function createTicket(user: User, input: {
  category: TicketCategory; subject: string; body: string; contactPreference?: string; contactPhone?: string; preferredLang?: string;
}): Ticket {
  return tx(() => {
    const now = nowISO();
    const ref = ticketRef();
    const isAssist = input.category === 'assist_enrolment' || input.category === 'assist_claim';
    const r = run(`INSERT INTO tickets (ref, user_id, category, is_assistance, subject, contact_preference, contact_phone, preferred_lang, status, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
      ref, user.id, input.category, isAssist ? 1 : 0, input.subject.slice(0, 140), input.contactPreference ?? null, input.contactPhone ?? null, input.preferredLang ?? null, now, now);
    run("INSERT INTO ticket_messages (ticket_id, author_type, author_user_id, author_name, body, created_at) VALUES (?, 'member', ?, ?, ?, ?)",
      r.lastInsertRowid, user.id, user.display_name, input.body.slice(0, 4000), now);
    return get<Ticket>('SELECT * FROM tickets WHERE id = ?', r.lastInsertRowid)!;
  });
}

export const ticketsForUser = (userId: number) => all<Ticket>('SELECT * FROM tickets WHERE user_id = ? ORDER BY updated_at DESC', userId);
export const ticketForUser = (userId: number, ref: string) => get<Ticket>('SELECT * FROM tickets WHERE user_id = ? AND ref = ?', userId, ref);
export const ticketByRef = (ref: string) => get<Ticket>('SELECT * FROM tickets WHERE ref = ?', ref);
export const messagesFor = (ticketId: number) => all<TicketMessage>('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY created_at, id', ticketId);

export function memberReply(t: Ticket, user: User, body: string): void {
  const now = nowISO();
  run("INSERT INTO ticket_messages (ticket_id, author_type, author_user_id, author_name, body, created_at) VALUES (?, 'member', ?, ?, ?, ?)", t.id, user.id, user.display_name, body.slice(0, 4000), now);
  run("UPDATE tickets SET status = 'open', updated_at = ? WHERE id = ?", now, t.id);
}

export function staffReply(t: Ticket, staff: User, body: string, close: boolean): void {
  tx(() => {
    const now = nowISO();
    const r = run("INSERT INTO ticket_messages (ticket_id, author_type, author_user_id, author_name, body, created_at) VALUES (?, 'staff', ?, ?, ?, ?)", t.id, staff.id, staff.display_name, body.slice(0, 4000), now);
    run('UPDATE tickets SET status = ?, updated_at = ? WHERE id = ?', close ? 'closed' : 'answered', now, t.id);
    notify(t.user_id, 'support_reply', `reply:${t.ref}:${r.lastInsertRowid}`, { ref: t.ref }, `/help/messages/${t.ref}`);
  });
}

export type StaffTicketRow = Ticket & { user_name: string; email: string; last_message: string; assigned_name: string | null };
export function staffTickets(assistance: boolean, status?: string): StaffTicketRow[] {
  const params: (string | number)[] = [assistance ? 1 : 0];
  let extra = '';
  if (status && status !== 'all') { extra = 'AND t.status = ?'; params.push(status); }
  return all<StaffTicketRow>(
    `SELECT t.*, u.display_name AS user_name, u.email, (SELECT display_name FROM users a WHERE a.id = t.assigned_to) AS assigned_name,
            (SELECT body FROM ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_message
       FROM tickets t JOIN users u ON u.id = t.user_id
      WHERE t.is_assistance = ? ${extra}
      ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, t.updated_at DESC`, ...params);
}
