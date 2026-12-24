// "Guide me": a short lecturer route through one claim, member → officer → finance → member.
// Everything runs in the visitor's private practice workspace, on real pages with current data.
import type { User } from '../auth.ts';
import { get } from '../db.ts';
import { addDays, todayMY } from '../dates.ts';
import { sampleDischargeNote } from '../seed.ts';
import { addDocument, claimByRef, startDraft, updateDraft } from './claims.ts';
import { PERSONA_EMAIL, type PracticeRole } from './workspaces.ts';

export type GuideStep = { key: string; view: 'demo' | 'operator'; role?: PracticeRole; url: (ref: string) => string };

export const GUIDE_STEPS: GuideStep[] = [
  { key: 'member', view: 'demo', url: (ref) => `/account/claims/${ref}/edit` },
  { key: 'officer', view: 'operator', role: 'officer', url: (ref) => `/staff/claims/${ref}` },
  { key: 'finance', view: 'operator', role: 'finance', url: (ref) => `/staff/claims/${ref}` },
  { key: 'paid', view: 'demo', url: (ref) => `/account/claims/${ref}` },
  { key: 'more', view: 'demo', url: () => '/account' },
];

/** Optional shortcuts for a longer look around. Each opens a real record in the right role. */
export const GUIDE_SHORTCUTS: { key: string; view: 'demo' | 'operator'; role?: PracticeRole; url: string }[] = [
  { key: 'ready', view: 'operator', role: 'officer', url: '/staff/claims/JK-CL-FARAH2' },
  { key: 'kumar', view: 'operator', role: 'officer', url: '/staff/claims/JK-CL-KUMAR1' },
  { key: 'onenight', view: 'operator', role: 'officer', url: '/staff/claims/JK-CL-KUMAR2' },
  { key: 'private', view: 'operator', role: 'officer', url: '/staff/claims/JK-CL-KUMAR3' },
  { key: 'limit', view: 'operator', role: 'officer', url: '/staff/claims/JK-CL-MEI002' },
  { key: 'unpaid', view: 'operator', role: 'finance', url: '/staff/claims/JK-CL-NADIA1' },
  { key: 'farah', view: 'operator', role: 'officer', url: '/staff/claims/JK-CL-FARAH1' },
  { key: 'mei', view: 'operator', role: 'finance', url: '/staff/claims/JK-CL-MEI001' },
  { key: 'daniel', view: 'operator', role: 'support', url: '/staff/support' },
  { key: 'deficit', view: 'operator', role: 'finance', url: '/staff/simulator?claimRate=25' },
  { key: 'fund', view: 'operator', role: 'finance', url: '/staff/fund' },
];

/**
 * Siti's walkthrough claim: reuses her current claim if she has one (never a second Siti claim),
 * otherwise a draft prefilled with a fictional three-night stay and the matching sample document.
 * The declaration is left for the lecturer to accept. Must run inside the practice workspace.
 */
export async function ensureGuideClaim(today = todayMY()): Promise<string> {
  const siti = get<User>('SELECT * FROM users WHERE email = ?', PERSONA_EMAIL.demo)!;
  const m = get<{ id: number }>('SELECT id FROM members WHERE user_id = ?', siti.id)!;
  const latest = get<{ ref: string; status: string }>('SELECT ref, status FROM claims WHERE member_id = ? ORDER BY id DESC LIMIT 1', m.id);
  if (latest) return latest.ref;
  const child = get<{ id: number; full_name: string; birth_date: string }>('SELECT id, full_name, birth_date FROM children WHERE member_id = ?', m.id)!;
  const admission = addDays(today, -6), discharge = addDays(today, -3);
  const c = startDraft(m.id, siti, { admission_date: admission, discharge_date: discharge });
  updateDraft(c, {
    child_id: child.id, hospital_name: 'Hospital Seri Mutiara', hospital_type: 'government', admission_kind: 'emergency',
    circumstances: 'Nur Aisyah had a high fever and vomiting and was admitted through the emergency department.',
    work_impact: 'I closed my food stall for four days to stay with her in hospital.',
  }, siti, today);
  const pdf = await sampleDischargeNote({ patient: child.full_name, birth: child.birth_date, hospital: 'Hospital Seri Mutiara',
    admission, discharge, reason: 'Acute gastroenteritis with dehydration. Treated with intravenous fluids.' });
  addDocument(claimByRef(c.ref)!, pdf, 'sample-discharge-note.pdf', 'guide-sample', siti);
  return c.ref;
}

/** Status of the walkthrough claim, for step hints. Null if it is gone (for example after a reset). */
export const guideClaimStatus = (ref: string | undefined) =>
  ref ? get<{ status: string }>('SELECT status FROM claims WHERE ref = ?', ref)?.status ?? null : null;
