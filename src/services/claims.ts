import { all, get, run, tx } from '../db.ts';
import { isValidDate, nowISO, todayMY } from '../dates.ts';
import { claimRef, payoutRef } from '../ids.ts';
import { DECLINE_REASONS, PLAN, TRANSITIONS, claimReadiness, countNights, isReady, rm, type ClaimStatus, type ReadinessItem } from '../plan.ts';
import type { User } from '../auth.ts';
import { contributionsFor } from './coverage.ts';
import { deleteStoredFile, storeFile, validateUpload, type UploadError } from './files.ts';
import { notify } from './notifications.ts';
import { payoutProvider } from './payments.ts';

export type Claim = {
  id: number; ref: string; member_id: number; child_id: number | null; status: ClaimStatus;
  hospital_name: string | null; hospital_type: 'government' | 'private' | null;
  admission_date: string | null; discharge_date: string | null; admission_kind: 'emergency' | 'planned' | null;
  circumstances: string | null; work_impact: string | null; declaration_accepted_at: string | null;
  draft_version: number; decline_reason: string | null; decline_message: string | null;
  submitted_at: string | null; decided_at: string | null; created_at: string; updated_at: string;
  escalated_at: string | null; escalated_by: number | null; escalation_note: string | null;
};

export type ClaimEvent = {
  id: number; claim_id: number; actor_type: 'member' | 'staff' | 'system'; actor_user_id: number | null; actor_name: string | null;
  action: string; from_status: string | null; to_status: string | null; public_message: string | null; private_note: string | null; created_at: string;
};

export type ClaimDoc = { id: number; claim_id: number; file_id: number; upload_key: string; purpose: string; removed_at: string | null; created_at: string; public_id: string; original_name: string; mime: string; size_bytes: number };

export class ClaimError extends Error {
  code: string;
  params: Record<string, unknown>;
  constructor(code: string, params: Record<string, unknown> = {}) {
    super(code);
    this.code = code;
    this.params = params;
  }
}

export const OPEN_STATUSES: ClaimStatus[] = ['submitted', 'under_review', 'info_requested', 'review_requested', 'approved'];

export const claimByRef = (ref: string) => get<Claim>('SELECT * FROM claims WHERE ref = ?', ref);
export const claimForMember = (memberId: number, ref: string) => get<Claim>('SELECT * FROM claims WHERE member_id = ? AND ref = ?', memberId, ref);
export const claimsForMember = (memberId: number) => all<Claim>('SELECT * FROM claims WHERE member_id = ? ORDER BY created_at DESC, id DESC', memberId);
export const draftFor = (memberId: number) => get<Claim>("SELECT * FROM claims WHERE member_id = ? AND status = 'draft' ORDER BY id DESC LIMIT 1", memberId);
export const openClaimFor = (memberId: number) =>
  get<Claim>(`SELECT * FROM claims WHERE member_id = ? AND status IN (${OPEN_STATUSES.map(() => '?').join(',')}) ORDER BY id DESC LIMIT 1`, memberId, ...OPEN_STATUSES);

export function events(claimId: number): ClaimEvent[] {
  return all<ClaimEvent>('SELECT * FROM claim_events WHERE claim_id = ? ORDER BY created_at, id', claimId);
}

export function addEvent(claimId: number, actorType: ClaimEvent['actor_type'], actor: { id: number; display_name: string } | null, action: string,
  from: string | null, to: string | null, publicMessage: string | null = null, privateNote: string | null = null): void {
  run(`INSERT INTO claim_events (claim_id, actor_type, actor_user_id, actor_name, action, from_status, to_status, public_message, private_note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    claimId, actorType, actor?.id ?? null, actor?.display_name ?? null, action, from, to, publicMessage, privateNote, nowISO());
}

export function documentsFor(claimId: number, includeRemoved = false): ClaimDoc[] {
  return all<ClaimDoc>(
    `SELECT d.*, f.public_id, f.original_name, f.mime, f.size_bytes FROM claim_documents d JOIN files f ON f.id = d.file_id
      WHERE d.claim_id = ? ${includeRemoved ? '' : 'AND d.removed_at IS NULL'} ORDER BY d.created_at, d.id`, claimId);
}

function childIdOf(memberId: number): number {
  return get<{ id: number }>('SELECT id FROM children WHERE member_id = ?', memberId)!.id;
}

export function approvedAdmissionsExcluding(memberId: number, claimId: number): string[] {
  return all<{ admission_date: string }>('SELECT admission_date FROM benefits WHERE member_id = ? AND claim_id != ?', memberId, claimId).map((r) => r.admission_date);
}

export function readinessFor(c: Claim, today = todayMY()): ReadinessItem[] {
  return claimReadiness(c, {
    childId: childIdOf(c.member_id),
    today,
    paid: contributionsFor(c.member_id),
    documentCount: documentsFor(c.id).length,
    approvedAdmissions: approvedAdmissionsExcluding(c.member_id, c.id),
  });
}

export function nightsOf(c: Pick<Claim, 'admission_date' | 'discharge_date'>): number | null {
  if (!isValidDate(c.admission_date) || !isValidDate(c.discharge_date)) return null;
  return countNights(c.admission_date, c.discharge_date);
}

// ---------- Member actions ----------

export function startDraft(memberId: number, actor: User, init: { admission_date?: string | null; discharge_date?: string | null } = {}): Claim {
  return tx(() => {
    const existing = draftFor(memberId);
    if (existing) {
      if (init.admission_date !== undefined) updateDraft(existing, init, actor);
      return claimByRef(existing.ref)!;
    }
    const open = openClaimFor(memberId);
    if (open) throw new ClaimError('has_open', { ref: open.ref });
    const now = nowISO();
    const ref = claimRef();
    const r = run(`INSERT INTO claims (ref, member_id, child_id, status, admission_date, discharge_date, created_at, updated_at)
                   VALUES (?, ?, ?, 'draft', ?, ?, ?, ?)`,
      ref, memberId, childIdOf(memberId), init.admission_date || null, init.discharge_date || null, now, now);
    addEvent(r.lastInsertRowid, 'member', actor, 'created', null, 'draft');
    return claimByRef(ref)!;
  });
}

export type DraftInput = Partial<Record<'child_id' | 'hospital_name' | 'hospital_type' | 'admission_date' | 'discharge_date' | 'admission_kind' | 'circumstances' | 'work_impact' | 'declaration', unknown>>;

/** Validate and normalise draft fields. Invalid values are reported per field and not saved. */
export function sanitizeDraft(input: DraftInput, today = todayMY()): { values: Partial<Claim> & { declaration?: boolean }; errors: Record<string, string> } {
  const values: Partial<Claim> & { declaration?: boolean } = {};
  const errors: Record<string, string> = {};
  const text = (k: 'hospital_name' | 'circumstances' | 'work_impact', max: number) => {
    if (!(k in input)) return;
    const v = String(input[k] ?? '').trim();
    if (v.length > max) errors[k] = 'v.too_long';
    else values[k] = v || null;
  };
  if ('child_id' in input) values.child_id = input.child_id ? Number(input.child_id) || null : null;
  text('hospital_name', 120);
  text('circumstances', 1000);
  text('work_impact', 1000);
  if ('hospital_type' in input) {
    const v = String(input.hospital_type ?? '');
    values.hospital_type = v === 'government' || v === 'private' ? v : null;
  }
  if ('admission_kind' in input) {
    const v = String(input.admission_kind ?? '');
    values.admission_kind = v === 'emergency' || v === 'planned' ? v : null;
  }
  for (const k of ['admission_date', 'discharge_date'] as const) {
    if (!(k in input)) continue;
    const v = String(input[k] ?? '').trim();
    if (!v) values[k] = null;
    else if (!isValidDate(v)) errors[k] = 'v.date';
    else if (v > today) errors[k] = 'v.date_future';
    else values[k] = v;
  }
  if ('declaration' in input) values.declaration = input.declaration === true || input.declaration === 'on' || input.declaration === '1' || input.declaration === 'true';
  return { values, errors };
}

export function updateDraft(c: Claim, input: DraftInput, actor: User, today = todayMY()): { claim: Claim; errors: Record<string, string> } {
  return tx(() => {
    const fresh = claimByRef(c.ref)!;
    if (fresh.status !== 'draft') throw new ClaimError('not_draft');
    const { values, errors } = sanitizeDraft(input, today);
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(values)) {
      if (k === 'declaration') continue;
      sets.push(`${k} = ?`);
      params.push(v as string | number | null);
    }
    if (values.declaration !== undefined) {
      sets.push('declaration_accepted_at = ?');
      params.push(values.declaration ? (fresh.declaration_accepted_at || nowISO()) : null);
    }
    sets.push('draft_version = draft_version + 1', 'updated_at = ?');
    params.push(nowISO());
    run(`UPDATE claims SET ${sets.join(', ')} WHERE id = ?`, ...params, fresh.id);
    void actor;
    return { claim: claimByRef(c.ref)!, errors };
  });
}

export function deleteDraft(c: Claim): void {
  tx(() => {
    const fresh = claimByRef(c.ref)!;
    if (fresh.status !== 'draft') throw new ClaimError('not_draft');
    const files = all<{ storage_name: string; id: number }>('SELECT f.id, f.storage_name FROM claim_documents d JOIN files f ON f.id = d.file_id WHERE d.claim_id = ?', fresh.id);
    run('DELETE FROM claims WHERE id = ?', fresh.id);
    for (const f of files) { run('DELETE FROM files WHERE id = ?', f.id); deleteStoredFile(f.storage_name); }
  });
}

const UPLOAD_PURPOSE: Partial<Record<ClaimStatus, ClaimDoc['purpose']>> = { draft: 'initial', info_requested: 'info_response', declined: 'review' };

/**
 * Attach an uploaded file to a claim. The client sends a stable upload key per selected file,
 * so retrying after a network failure returns the already-saved document instead of a duplicate.
 */
export function addDocument(c: Claim, buf: Buffer | undefined, originalName: string, uploadKey: string, actor: User):
  { ok: true; doc: ClaimDoc; duplicate: boolean } | { ok: false; error: UploadError | 'not_allowed' } {
  return tx(() => {
    const fresh = claimByRef(c.ref)!;
    const purpose = UPLOAD_PURPOSE[fresh.status];
    if (!purpose) return { ok: false as const, error: 'not_allowed' as const };
    const key = (uploadKey || '').slice(0, 64) || `k-${Date.now()}`;
    const dup = get<{ id: number }>('SELECT id FROM claim_documents WHERE claim_id = ? AND upload_key = ?', fresh.id, key);
    if (dup) return { ok: true as const, doc: documentsFor(fresh.id, true).find((d) => d.id === dup.id)!, duplicate: true };
    const v = validateUpload(buf);
    if (!v.ok) return { ok: false as const, error: v.error };
    const f = storeFile(fresh.member_id, buf!, originalName, v.mime);
    const r = run('INSERT INTO claim_documents (claim_id, file_id, upload_key, purpose, created_at) VALUES (?, ?, ?, ?, ?)', fresh.id, f.id, key, purpose, nowISO());
    if (fresh.status !== 'draft') addEvent(fresh.id, 'member', actor, 'document_added', fresh.status, fresh.status, f.original_name);
    run('UPDATE claims SET updated_at = ? WHERE id = ?', nowISO(), fresh.id);
    return { ok: true as const, doc: documentsFor(fresh.id).find((d) => d.id === r.lastInsertRowid)!, duplicate: false };
  });
}

export function removeDocument(c: Claim, docId: number): boolean {
  return tx(() => {
    const fresh = claimByRef(c.ref)!;
    const doc = get<{ id: number; purpose: string }>('SELECT id, purpose FROM claim_documents WHERE id = ? AND claim_id = ? AND removed_at IS NULL', docId, fresh.id);
    if (!doc) return false;
    const allowed = fresh.status === 'draft' || (fresh.status === 'info_requested' && doc.purpose === 'info_response') || (fresh.status === 'declined' && doc.purpose === 'review');
    if (!allowed) return false;
    run('UPDATE claim_documents SET removed_at = ? WHERE id = ?', nowISO(), doc.id);
    return true;
  });
}

export function submitClaim(c: Claim, actor: User, today = todayMY()): Claim {
  return tx(() => {
    const fresh = claimByRef(c.ref)!;
    if (fresh.status !== 'draft') {
      if (fresh.submitted_at) return fresh; // already submitted: a repeated click or a retry after reconnecting
      throw new ClaimError('not_allowed');
    }
    const items = readinessFor(fresh, today);
    if (!isReady(items)) throw new ClaimError('not_ready', { items });
    const now = nowISO();
    run("UPDATE claims SET status = 'submitted', submitted_at = ?, updated_at = ? WHERE id = ?", now, now, fresh.id);
    addEvent(fresh.id, 'member', actor, 'submit', 'draft', 'submitted');
    return claimByRef(c.ref)!;
  });
}

export function respondToInfoRequest(c: Claim, actor: User, message: string): Claim {
  return tx(() => {
    const fresh = claimByRef(c.ref)!;
    if (fresh.status !== 'info_requested') throw new ClaimError('stale');
    const lastRequest = get<{ created_at: string }>("SELECT created_at FROM claim_events WHERE claim_id = ? AND action = 'request_info' ORDER BY id DESC LIMIT 1", fresh.id);
    const newDocs = get<{ n: number }>("SELECT COUNT(*) AS n FROM claim_documents WHERE claim_id = ? AND purpose = 'info_response' AND removed_at IS NULL AND created_at >= ?",
      fresh.id, lastRequest?.created_at ?? '')!.n;
    const msg = message.trim().slice(0, 2000);
    if (!msg && newDocs === 0) throw new ClaimError('respond_empty');
    run("UPDATE claims SET status = 'submitted', updated_at = ? WHERE id = ?", nowISO(), fresh.id);
    addEvent(fresh.id, 'member', actor, 'respond_info', 'info_requested', 'submitted', msg || null);
    return claimByRef(c.ref)!;
  });
}

export function requestReview(c: Claim, actor: User, reason: string): Claim {
  return tx(() => {
    const fresh = claimByRef(c.ref)!;
    if (fresh.status !== 'declined') throw new ClaimError('stale');
    if (get('SELECT id FROM claim_reviews WHERE claim_id = ?', fresh.id)) throw new ClaimError('review_once');
    const msg = reason.trim().slice(0, 2000);
    if (!msg) throw new ClaimError('review_empty');
    run(`INSERT INTO claim_reviews (claim_id, reason, original_decline_reason, original_decline_message, status, created_at) VALUES (?, ?, ?, ?, 'open', ?)`,
      fresh.id, msg, fresh.decline_reason, fresh.decline_message, nowISO());
    run("UPDATE claims SET status = 'review_requested', updated_at = ? WHERE id = ?", nowISO(), fresh.id);
    addEvent(fresh.id, 'member', actor, 'request_review', 'declined', 'review_requested', msg);
    return claimByRef(c.ref)!;
  });
}

export type ClaimReview = { id: number; claim_id: number; reason: string; original_decline_reason: string | null; original_decline_message: string | null; status: 'open' | 'upheld' | 'overturned'; outcome_explanation: string | null; created_at: string; decided_at: string | null };
export const reviewFor = (claimId: number) => get<ClaimReview>('SELECT * FROM claim_reviews WHERE claim_id = ?', claimId);

// ---------- Staff actions ----------

function memberUserId(memberId: number): number {
  return get<{ user_id: number }>('SELECT user_id FROM members WHERE id = ?', memberId)!.user_id;
}

/** Load a claim and check the transition is allowed from the status the officer was looking at. */
function forTransition(ref: string, action: keyof typeof TRANSITIONS, expected: string): Claim {
  const c = claimByRef(ref);
  if (!c) throw new ClaimError('not_found');
  if (c.status !== expected) throw new ClaimError('stale', { status: c.status });
  if (!TRANSITIONS[action].from.includes(c.status)) throw new ClaimError('not_allowed');
  return c;
}

export function staffStartReview(ref: string, staff: User, expected: string): void {
  tx(() => {
    const c = forTransition(ref, 'start_review', expected);
    run("UPDATE claims SET status = 'under_review', updated_at = ? WHERE id = ?", nowISO(), c.id);
    addEvent(c.id, 'staff', staff, 'start_review', c.status, 'under_review');
  });
}

export function staffRequestInfo(ref: string, staff: User, expected: string, message: string, note: string): void {
  tx(() => {
    const c = forTransition(ref, 'request_info', expected);
    const msg = message.trim();
    if (!msg) throw new ClaimError('message_required');
    run("UPDATE claims SET status = 'info_requested', updated_at = ? WHERE id = ?", nowISO(), c.id);
    addEvent(c.id, 'staff', staff, 'request_info', c.status, 'info_requested', msg.slice(0, 2000), note.trim() || null);
    notify(memberUserId(c.member_id), 'info_requested', `info:${c.ref}:${Date.now()}`, { ref: c.ref }, `/account/claims/${c.ref}`);
  });
}

/** Automated rule checks shown to the officer. Medical necessity and evidence quality stay with the officer. */
export function ruleChecks(c: Claim, today = todayMY()): ReadinessItem[] {
  return readinessFor(c, today).filter((i) => i.id !== 'dates' || i.problem !== 'ready.discharge_future');
}

export function staffApprove(ref: string, staff: User, expected: string, note: string, confirmed: boolean, today = todayMY()): void {
  tx(() => {
    const c = forTransition(ref, 'approve', expected);
    if (!confirmed) throw new ClaimError('confirm_required');
    const failing = ruleChecks(c, today).filter((i) => !i.ok);
    if (failing.length) throw new ClaimError('rules', { failing: failing.map((f) => f.id) });
    // The rule checks above include the 12-month benefit limit. They run inside this write transaction
    // (BEGIN IMMEDIATE), so two officers approving at the same moment cannot both succeed.
    const now = nowISO();
    run('INSERT INTO benefits (claim_id, member_id, admission_date, amount_sen, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?)',
      c.id, c.member_id, c.admission_date, PLAN.benefitSen, staff.id, now);
    const review = reviewFor(c.id);
    if (review?.status === 'open') {
      run("UPDATE claim_reviews SET status = 'overturned', outcome_explanation = ?, decided_by = ?, decided_at = ? WHERE id = ?", note.trim() || null, staff.id, now, review.id);
      addEvent(c.id, 'staff', staff, 'review_overturned', c.status, 'approved', note.trim() || null);
    }
    run("UPDATE claims SET status = 'approved', decided_at = ?, updated_at = ? WHERE id = ?", now, now, c.id);
    addEvent(c.id, 'staff', staff, 'approve', c.status, 'approved', null, note.trim() || null);
    notify(memberUserId(c.member_id), 'claim_approved', `approved:${c.ref}`, { ref: c.ref }, `/account/claims/${c.ref}`);
  });
}

export function staffDecline(ref: string, staff: User, expected: string, reason: string, message: string, note: string): void {
  tx(() => {
    const c = forTransition(ref, 'decline', expected);
    if (!(DECLINE_REASONS as readonly string[]).includes(reason)) throw new ClaimError('reason_required');
    const msg = message.trim().slice(0, 2000);
    const review = reviewFor(c.id);
    if ((reason === 'other' || review?.status === 'open') && !msg) throw new ClaimError('message_required');
    const now = nowISO();
    if (review?.status === 'open') {
      run("UPDATE claim_reviews SET status = 'upheld', outcome_explanation = ?, decided_by = ?, decided_at = ? WHERE id = ?", msg, staff.id, now, review.id);
      addEvent(c.id, 'staff', staff, 'review_upheld', c.status, 'declined', msg);
    }
    // The original decision stays in claim_reviews and claim_events; the claim row shows the latest decision.
    run("UPDATE claims SET status = 'declined', decline_reason = ?, decline_message = ?, decided_at = ?, updated_at = ? WHERE id = ?", reason, msg || null, now, now, c.id);
    addEvent(c.id, 'staff', staff, 'decline', c.status, 'declined', msg || null, note.trim() || null);
    notify(memberUserId(c.member_id), 'claim_declined', `declined:${c.ref}:${now}`, { ref: c.ref }, `/account/claims/${c.ref}`);
  });
}

export type Payout = { id: number; ref: string; claim_id: number; benefit_id: number; amount_sen: number; status: 'pending' | 'succeeded' | 'failed'; provider_ref: string | null; attempts: number; created_at: string; completed_at: string | null };
export const payoutFor = (claimId: number) => get<Payout>('SELECT * FROM payouts WHERE claim_id = ?', claimId);

/**
 * Record the simulated RM250 payout. One payout row per claim (UNIQUE), the provider call is idempotent
 * on the payout reference, and the claim only becomes "paid" after the provider reports success.
 */
export function staffRecordPayout(ref: string, staff: User, expected: string, simulateFailure: boolean): 'paid' | 'failed' | 'already_paid' {
  return tx(() => {
    const c0 = claimByRef(ref);
    if (c0?.status === 'paid') return 'already_paid' as const;
    const c = forTransition(ref, 'record_payout', expected);
    const benefit = get<{ id: number; amount_sen: number }>('SELECT id, amount_sen FROM benefits WHERE claim_id = ?', c.id);
    if (!benefit) throw new ClaimError('not_allowed');
    let p = payoutFor(c.id);
    if (p?.status === 'succeeded') return 'already_paid' as const;
    const now = nowISO();
    if (!p) {
      run("INSERT INTO payouts (ref, claim_id, benefit_id, amount_sen, status, attempts, recorded_by, created_at) VALUES (?, ?, ?, ?, 'pending', 0, ?, ?)",
        payoutRef(), c.id, benefit.id, benefit.amount_sen, staff.id, now);
      p = payoutFor(c.id)!;
    }
    const result = payoutProvider.sendPayout({ merchantRef: p.ref, amountSen: p.amount_sen, simulateFailure });
    run('UPDATE payouts SET status = ?, provider_ref = ?, attempts = attempts + 1, recorded_by = ?, completed_at = ? WHERE id = ?',
      result.status, result.providerRef, staff.id, result.status === 'succeeded' ? now : null, p.id);
    if (result.status === 'failed') {
      addEvent(c.id, 'staff', staff, 'payout_failed', 'approved', 'approved', null, `Sandbox payout ${result.providerRef} failed`);
      return 'failed' as const;
    }
    run("INSERT OR IGNORE INTO fund_ledger (account, direction, amount_sen, payout_id, memo, created_at) VALUES ('tabarru_fund', 'debit', ?, ?, ?, ?)",
      p.amount_sen, p.id, `Benefit payout ${p.ref} for ${c.ref}`, now);
    run("UPDATE claims SET status = 'paid', updated_at = ? WHERE id = ?", now, c.id);
    addEvent(c.id, 'staff', staff, 'record_payout', 'approved', 'paid', null, `Sandbox payout ${result.providerRef}`);
    notify(memberUserId(c.member_id), 'claim_paid', `paid:${c.ref}`, { ref: c.ref, amount: rm(p.amount_sen) }, `/account/claims/${c.ref}`);
    return 'paid' as const;
  });
}

export function staffAddNote(ref: string, staff: User, note: string): void {
  const c = claimByRef(ref);
  if (!c) throw new ClaimError('not_found');
  const n = note.trim();
  if (!n) throw new ClaimError('message_required');
  addEvent(c.id, 'staff', staff, 'note', c.status, c.status, null, n.slice(0, 2000));
}

export type QueueRow = Claim & { member_name: string; child_name: string };
export function staffQueue(filter: { status?: string; q?: string }): QueueRow[] {
  const where: string[] = ["c.status != 'draft'"];
  const params: string[] = [];
  if (filter.status && filter.status !== 'all') {
    if (filter.status === 'queue') where.push("c.status IN ('submitted','review_requested')");
    else { where.push('c.status = ?'); params.push(filter.status); }
  }
  if (filter.q) { where.push('c.ref LIKE ?'); params.push(`%${filter.q.trim().toUpperCase()}%`); }
  return all<QueueRow>(
    `SELECT c.*, m.full_name AS member_name, ch.full_name AS child_name FROM claims c
       JOIN members m ON m.id = c.member_id LEFT JOIN children ch ON ch.id = c.child_id
      WHERE ${where.join(' AND ')}
      ORDER BY CASE c.status WHEN 'submitted' THEN 0 WHEN 'review_requested' THEN 0 WHEN 'under_review' THEN 1 WHEN 'approved' THEN 2 WHEN 'info_requested' THEN 3 ELSE 4 END,
               COALESCE(c.submitted_at, c.created_at)`, ...params);
}
