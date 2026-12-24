// Explainable risk flags. They point an officer at something to check by hand; they never decide a claim.
import { all, get } from '../db.ts';
import { isValidDate, todayMY } from '../dates.ts';
import { benefitAvailableAgain, benefitConflict } from '../plan.ts';
import { approvedAdmissionsExcluding, documentsFor, type Claim } from './claims.ts';
import { bi, type Lang } from '../i18n.ts';

export type RiskFlag = { id: 'duplicate' | 'dates' | 'child' | 'evidence' | 'limit'; title: string; reason: string };

export function riskFlags(c: Claim, today = todayMY(), lang: Lang = 'en'): RiskFlag[] {
  const L = bi(lang);
  const flags: RiskFlag[] = [];
  const a = c.admission_date, d = c.discharge_date;
  if (a && isValidDate(a)) {
    const same = all<{ ref: string; status: string }>(`SELECT ref, status FROM claims WHERE member_id = ? AND id != ? AND status != 'draft'
      AND admission_date IS NOT NULL AND admission_date <= ? AND COALESCE(discharge_date, admission_date) >= ?`, c.member_id, c.id, d && isValidDate(d) ? d : a, a);
    if (same.length) flags.push({ id: 'duplicate', title: L("Possible duplicate submission", "Kemungkinan penghantaran berganda"),
      reason: L(`This member's claim ${same.map((s) => s.ref).join(', ')} covers some of the same hospital days. Check it is a different stay before deciding.`, `Tuntutan ahli ini ${same.map((s) => s.ref).join(', ')} meliputi sebahagian hari hospital yang sama. Pastikan ia penginapan berbeza sebelum membuat keputusan.`) });
  }
  if (!a || !d || !isValidDate(a) || !isValidDate(d)) flags.push({ id: 'dates', title: L("Inconsistent dates", "Tarikh tidak konsisten"), reason: L("The admission or discharge date is missing or not a real date.", "Tarikh kemasukan atau discaj tiada atau bukan tarikh sebenar.") });
  else if (d < a) flags.push({ id: 'dates', title: L("Inconsistent dates", "Tarikh tidak konsisten"), reason: L(`Discharge (${d}) is before admission (${a}).`, `Discaj (${d}) sebelum kemasukan (${a}).`) });
  else if (d > today) flags.push({ id: 'dates', title: L("Inconsistent dates", "Tarikh tidak konsisten"), reason: L(`Discharge (${d}) is in the future.`, `Discaj (${d}) pada masa hadapan.`) });
  const child = get<{ id: number }>('SELECT id FROM children WHERE member_id = ?', c.member_id);
  if (!c.child_id || c.child_id !== child?.id) flags.push({ id: 'child', title: L("Unmatched child", "Anak tidak sepadan"), reason: L("The claim is not linked to the child named on this member's certificate.", "Tuntutan tidak dipautkan kepada anak yang dinamakan pada sijil ahli ini.") });
  if (!documentsFor(c.id).length) flags.push({ id: 'evidence', title: L("Missing evidence", "Bukti tiada"), reason: L("No discharge document is attached.", "Tiada dokumen discaj dilampirkan.") });
  if (a && isValidDate(a)) {
    const prev = benefitConflict(a, approvedAdmissionsExcluding(c.member_id, c.id));
    if (prev) flags.push({ id: 'limit', title: L("Benefit-limit conflict", "Konflik had manfaat"), reason: L(`A benefit was already approved for an admission on ${prev}. The next benefit is available from ${benefitAvailableAgain(prev)}.`, `Manfaat telah diluluskan untuk kemasukan pada ${prev}. Manfaat seterusnya tersedia mulai ${benefitAvailableAgain(prev)}.`) });
  }
  return flags;
}

/** Claims still being decided that carry at least one flag (for the manager overview). */
export function flaggedOpenClaims(lang: Lang = 'en'): { ref: string; flags: RiskFlag[] }[] {
  const open = all<Claim>("SELECT * FROM claims WHERE status IN ('submitted','under_review','info_requested','review_requested') ORDER BY submitted_at");
  return open.map((c) => ({ ref: c.ref, flags: riskFlags(c, todayMY(), lang) })).filter((r) => r.flags.length);
}
