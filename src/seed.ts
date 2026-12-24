// Demonstration data. Every date is calculated from "today" in Malaysia so the walkthrough keeps working
// next month. Only accounts marked is_demo (emails ending @jagakerja.demo) and demo helper slots are touched.

import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { ROOT, isDemo } from './config.ts';
import { all, get, run, tx } from './db.ts';
import { addDays, addMonthsClamped, malaysiaLocalToUTC, todayMY } from './dates.ts';
import { hashPassword } from './auth.ts';
import { code } from './ids.ts';
import { PLAN, periodFor, splitContribution } from './plan.ts';
import { deleteStoredFile, storeFile } from './services/files.ts';

export const DEMO_MEMBER_PASSWORD = 'JagaDemo2026';
export const DEMO_STAFF_PASSWORD = 'JagaStaff2026';

const FONT_REG = path.join(ROOT, 'assets', 'pdf-fonts', 'source-sans-3-latin-400-normal.woff');
const FONT_BOLD = path.join(ROOT, 'assets', 'pdf-fonts', 'source-sans-3-latin-700-normal.woff');

/** A clearly fictional hospital discharge note for demonstrations. */
export function sampleDischargeNote(o: { patient: string; birth: string; hospital: string; admission: string; discharge: string; reason: string; cutOff?: boolean }): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 56 });
  doc.registerFont('reg', FONT_REG);
  doc.registerFont('bold', FONT_BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  doc.save().rect(0, 0, 595, 70).fill('#FFF4C4').restore();
  doc.font('bold').fontSize(13).fillColor('#A3192A').text('SAMPLE ONLY - FICTIONAL DOCUMENT FOR DEMONSTRATION. NOT A REAL MEDICAL RECORD.', 56, 22, { width: 483, align: 'center' });
  doc.font('bold').fontSize(20).fillColor('#1D5683').text(o.hospital, 56, 100);
  doc.font('reg').fontSize(11).fillColor('#444').text('Fictional government hospital used for JagaKerja demonstrations', 56, 126);
  doc.moveTo(56, 150).lineTo(539, 150).strokeColor('#1D5683').lineWidth(2).stroke();
  doc.font('bold').fontSize(16).fillColor('#222').text('DISCHARGE NOTE / NOTA DISCAJ', 56, 168);
  const rows: [string, string][] = [
    ['Patient / Pesakit', o.patient],
    ['Date of birth / Tarikh lahir', o.birth],
    ['Record number', `DEMO-${code(6)}`],
    ['Ward / Wad', 'Paediatric Ward 3 (Wad Kanak-kanak 3)'],
    ['Admission type', 'Emergency (via Emergency Department)'],
    ['Date admitted / Tarikh masuk', o.admission],
  ];
  if (!o.cutOff) rows.push(['Date discharged / Tarikh keluar', o.discharge]);
  let y = 205;
  for (const [k, v] of rows) {
    doc.font('reg').fontSize(12).fillColor('#555').text(k, 56, y, { width: 200 });
    doc.font('bold').fontSize(12).fillColor('#222').text(v, 260, y, { width: 280 });
    y += 26;
  }
  if (o.cutOff) {
    doc.save().rect(56, y + 4, 483, 360).fill('#DDDDDD').restore();
    doc.font('bold').fontSize(12).fillColor('#777').text('[Photo cut off - lower part of the note is missing]', 56, y + 160, { width: 483, align: 'center' });
  } else {
    y += 10;
    doc.font('bold').fontSize(12).fillColor('#222').text('Summary', 56, y);
    doc.font('reg').fontSize(12).fillColor('#333').text(o.reason, 56, y + 18, { width: 483 });
    doc.text('Condition on discharge: stable. Review at the paediatric clinic in 2 weeks.', { width: 483 });
    doc.moveDown(2);
    doc.font('reg').fontSize(12).text('Medical officer: Dr. Demo Fictional (sample signature)', { width: 483 });
  }
  doc.font('reg').fontSize(9).fillColor('#A3192A').text('This document is fictional. Do not upload real identity documents, bank details or medical records to the demonstration.', 56, 770, { width: 483, align: 'center' });
  doc.end();
  return done;
}

async function storeDemoFile(memberId: number, buf: Buffer, name: string): Promise<number> {
  return storeFile(memberId, buf, name, 'application/pdf', code(24).toLowerCase()).id;
}

/** The Malaysia date the demo accounts were last created, or null. */
/** Bump when the demo accounts or claims change, so the live site refreshes them the same day. */
export const DEMO_SET = 'v8';

export function demoSeededOn(): string | null {
  return get<{ value: string }>("SELECT value FROM app_meta WHERE key = 'demo_seeded_on'")?.value ?? null;
}

/** Timestamp at a Malaysia date and time. */
const at = (date: string, hhmm = '10:00') => malaysiaLocalToUTC(date, hhmm);

function removeDemoData(): void {
  const files = all<{ storage_name: string }>('SELECT f.storage_name FROM files f JOIN members m ON m.id = f.member_id JOIN users u ON u.id = m.user_id WHERE u.is_demo = 1');
  tx(() => {
    run('DELETE FROM qard'); // practice financing only exists in the demo
    run('DELETE FROM users WHERE is_demo = 1');
    run('DELETE FROM helper_slots WHERE is_demo = 1');
    run(`DELETE FROM sandbox_transactions WHERE merchant_ref NOT IN (SELECT ref FROM payment_intents) AND merchant_ref NOT IN (SELECT ref FROM payouts)`);
  });
  for (const f of files) deleteStoredFile(f.storage_name);
}

export async function resetDemo(today = todayMY()): Promise<{ members: number; claims: number; sampleFile: string }> {
  if (!isDemo()) throw new Error('Demo data is only available when APP_ENV is not "production".');
  removeDemoData();
  const memberHash = await hashPassword(DEMO_MEMBER_PASSWORD);
  const staffHash = await hashPassword(DEMO_STAFF_PASSWORD);
  const created = at(addMonthsClamped(today, -14));

  const user = (email: string, name: string, role: 'member' | 'staff', title: string | null = null, lang = 'en') =>
    run('INSERT INTO users (email, password_hash, role, display_name, staff_title, lang, is_demo, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
      email, role === 'staff' ? staffHash : memberHash, role, name, title, lang, created).lastInsertRowid;

  const officer = user('officer@jagakerja.demo', 'Nurul Huda', 'staff', 'Claims officer');
  const support = user('support@jagakerja.demo', 'Daniel Wong', 'staff', 'Support and community');
  user('finance@jagakerja.demo', 'Farid Osman', 'staff', 'Finance');
  user('manager@jagakerja.demo', 'Lee Siew Ling', 'staff', 'Manager');

  type Seeded = { memberId: number; userId: number; childId: number };
  const member = (email: string, name: string, state: string, work: string, child: string, childBirth: string, enrolled: string, lang = 'en'): Seeded => {
    const userId = user(email, name, 'member', null, lang);
    const m = run(`INSERT INTO members (user_id, full_name, phone, state, work_type, relationship, b40_declared, consent_at, enrolled_on, created_at)
                   VALUES (?, ?, NULL, ?, ?, 'parent', 1, ?, ?, ?)`, userId, name, state, work, at(enrolled, '09:00'), enrolled, at(enrolled, '09:00')).lastInsertRowid;
    const age = Number(enrolled.slice(0, 4)) - Number(childBirth.slice(0, 4)) - (enrolled.slice(5) < childBirth.slice(5) ? 1 : 0);
    const c = run('INSERT INTO children (member_id, full_name, birth_date, age_at_enrolment) VALUES (?, ?, ?, ?)', m, child, childBirth, age).lastInsertRowid;
    run('UPDATE members SET certificate_no = ? WHERE id = ?', `JK-C-${enrolled.slice(0, 4)}-${String(m).padStart(6, '0')}`, m);
    return { memberId: m, userId, childId: c };
  };

  const pay = (memberId: number, chainStart: string, fromIndex: number, toIndex: number): void => {
    for (let i = fromIndex; i <= toIndex; i++) {
      const p = periodFor(chainStart, i);
      const paidAt = at(p.start, '08:30');
      const iref = `PAY-${code(10)}`;
      const pref = `SBX-C-${code(12)}`;
      run("INSERT INTO sandbox_transactions (provider_ref, kind, merchant_ref, amount_sen, status, created_at, completed_at) VALUES (?, 'collection', ?, ?, 'succeeded', ?, ?)", pref, iref, PLAN.contributionSen, paidAt, paidAt);
      const pi = run("INSERT INTO payment_intents (ref, member_id, amount_sen, status, provider, provider_ref, created_at, completed_at) VALUES (?, ?, ?, 'succeeded', 'sandbox', ?, ?, ?)",
        iref, memberId, PLAN.contributionSen, pref, paidAt, paidAt).lastInsertRowid;
      const s = splitContribution(PLAN.contributionSen);
      const receipt = `JK-R-${p.start.replace(/-/g, '')}-${code(5)}`;
      const c = run(`INSERT INTO contributions (member_id, payment_intent_id, receipt_no, amount_sen, tabarru_sen, wakalah_sen, period_start, period_end, chain_start, period_index, paid_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, memberId, pi, receipt, PLAN.contributionSen, s.tabarruSen, s.wakalahSen, p.start, p.end, chainStart, i, paidAt).lastInsertRowid;
      run("INSERT INTO fund_ledger (account, direction, amount_sen, contribution_id, memo, created_at) VALUES ('tabarru_fund', 'credit', ?, ?, ?, ?)", s.tabarruSen, c, `Tabarru from ${receipt}`, paidAt);
      run("INSERT INTO fund_ledger (account, direction, amount_sen, contribution_id, memo, created_at) VALUES ('operator_wakalah', 'credit', ?, ?, ?, ?)", s.wakalahSen, c, `Wakalah fee from ${receipt}`, paidAt);
    }
  };

  const event = (claimId: number, actorType: string, actor: { id: number; name: string } | null, action: string, from: string | null, to: string | null, when: string, pub: string | null = null, priv: string | null = null) =>
    run(`INSERT INTO claim_events (claim_id, actor_type, actor_user_id, actor_name, action, from_status, to_status, public_message, private_note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      claimId, actorType, actor?.id ?? null, actor?.name ?? null, action, from, to, pub, priv, when);

  const claim = (s: Seeded, ref: string, status: string, f: { hospital: string; type: string; adm: string; dis: string; kind: string; what: string; work: string }, submitted: string) =>
    run(`INSERT INTO claims (ref, member_id, child_id, status, hospital_name, hospital_type, admission_date, discharge_date, admission_kind, circumstances, work_impact, declaration_accepted_at, submitted_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ref, s.memberId, s.childId, status, f.hospital, f.type, f.adm, f.dis, f.kind, f.what, f.work, submitted, submitted, submitted, submitted).lastInsertRowid;

  let claims = 0;
  const OFFICER = { id: officer, name: 'Nurul Huda' };

  // 1) Siti: active member with paid cover, ready to claim a recent 3-night stay. No claims yet.
  const sitiAnchor = addDays(addMonthsClamped(today, -3), -10);
  const siti = member('siti@jagakerja.demo', 'Siti Aminah binti Rahman', 'Selangor', 'food_stall', 'Nur Aisyah binti Hakim', addDays(addMonthsClamped(today, -87), 3), sitiAnchor);
  pay(siti.memberId, sitiAnchor, 0, 3);

  // 2) Kumar: claim waiting for more information; next contribution due in 4 days (shows a reminder).
  const kumarAnchor = addDays(addMonthsClamped(today, -3), 4);
  const kumar = member('kumar@jagakerja.demo', 'Kumar a/l Selvam', 'Perak', 'delivery', 'Kavin a/l Kumar', addMonthsClamped(today, -62), kumarAnchor);
  pay(kumar.memberId, kumarAnchor, 0, 2);
  {
    const adm = addDays(today, -14), dis = addDays(today, -11);
    const id = claim(kumar, 'JK-CL-KUMAR1', 'info_requested', {
      hospital: 'Hospital Seri Mutiara', type: 'government', adm, dis, kind: 'emergency',
      what: 'Dengue fever. Admitted through the emergency department after two days of high fever.',
      work: 'I could not do deliveries for five days because I stayed with Kavin in the ward.',
    }, at(addDays(today, -10), '21:15'));
    const doc = await sampleDischargeNote({ patient: 'Kavin a/l Kumar', birth: addMonthsClamped(today, -62), hospital: 'Hospital Seri Mutiara', admission: adm, discharge: dis, reason: 'Dengue fever without warning signs.', cutOff: true });
    const fid = await storeDemoFile(kumar.memberId, doc, 'discharge-note-photo.pdf');
    run("INSERT INTO claim_documents (claim_id, file_id, upload_key, purpose, created_at) VALUES (?, ?, 'seed-1', 'initial', ?)", id, fid, at(addDays(today, -10), '21:10'));
    event(id, 'member', { id: kumar.userId, name: 'Kumar a/l Selvam' }, 'created', null, 'draft', at(addDays(today, -12), '23:40'));
    event(id, 'member', { id: kumar.userId, name: 'Kumar a/l Selvam' }, 'submit', 'draft', 'submitted', at(addDays(today, -10), '21:15'));
    event(id, 'staff', OFFICER, 'start_review', 'submitted', 'under_review', at(addDays(today, -8), '10:05'));
    event(id, 'staff', OFFICER, 'request_info', 'under_review', 'info_requested', at(addDays(today, -8), '10:20'),
      'The photo of the discharge note is cut off, so we cannot see the discharge date. Please upload a clear photo or PDF showing the whole note, including the discharge date.',
      'Admission details match. Only the discharge date is missing.');
    run("INSERT INTO notifications (user_id, kind, dedupe_key, params, link, created_at) VALUES (?, 'info_requested', ?, ?, ?, ?)",
      kumar.userId, `info:JK-CL-KUMAR1:seed`, JSON.stringify({ ref: 'JK-CL-KUMAR1' }), '/account/claims/JK-CL-KUMAR1', at(addDays(today, -8), '10:20'));
    claims++;
    // An answered support message
    const tk = run(`INSERT INTO tickets (ref, user_id, category, is_assistance, subject, status, preferred_lang, created_at, updated_at) VALUES ('JK-T-KUMAR1', ?, 'contribution', 0, 'Can I pay for next month early?', 'answered', 'en', ?, ?)`,
      kumar.userId, at(addDays(today, -20), '20:00'), at(addDays(today, -19), '11:00')).lastInsertRowid;
    run("INSERT INTO ticket_messages (ticket_id, author_type, author_user_id, author_name, body, created_at) VALUES (?, 'member', ?, 'Kumar a/l Selvam', 'Hi, can I pay next month''s RM6 now so I don''t forget?', ?)", tk, kumar.userId, at(addDays(today, -20), '20:00'));
    run("INSERT INTO ticket_messages (ticket_id, author_type, author_user_id, author_name, body, created_at) VALUES (?, 'staff', ?, 'Daniel Wong', 'Yes. Choose Pay contribution in your account. You can pay one month ahead, and your cover continues without a break.', ?)", tk, support, at(addDays(today, -19), '11:00'));
  }

  // 3) Farah: declined claim (unclear evidence) ready for a review request, plus an open assistance request.
  const farahAnchor = addDays(addMonthsClamped(today, -6), 2);
  const farah = member('farah@jagakerja.demo', 'Farah binti Ismail', 'Kelantan', 'home_business', 'Adam bin Firdaus', addMonthsClamped(today, -110), farahAnchor, 'ms');
  pay(farah.memberId, farahAnchor, 0, 5);
  {
    const adm = addDays(today, -25), dis = addDays(today, -22);
    const id = claim(farah, 'JK-CL-FARAH1', 'declined', {
      hospital: 'Hospital Seri Mutiara', type: 'government', adm, dis, kind: 'emergency',
      what: 'Asma teruk, dimasukkan melalui jabatan kecemasan.', work: 'Saya tidak dapat mengambil tempahan kuih selama empat hari.',
    }, at(addDays(today, -21), '09:30'));
    const doc = await sampleDischargeNote({ patient: 'Adam bin Firdaus', birth: addMonthsClamped(today, -110), hospital: 'Hospital Seri Mutiara', admission: adm, discharge: dis, reason: 'Acute asthma.', cutOff: true });
    const fid = await storeDemoFile(farah.memberId, doc, 'nota-discaj.pdf');
    run("INSERT INTO claim_documents (claim_id, file_id, upload_key, purpose, created_at) VALUES (?, ?, 'seed-1', 'initial', ?)", id, fid, at(addDays(today, -21), '09:25'));
    event(id, 'member', { id: farah.userId, name: 'Farah binti Ismail' }, 'created', null, 'draft', at(addDays(today, -21), '09:00'));
    event(id, 'member', { id: farah.userId, name: 'Farah binti Ismail' }, 'submit', 'draft', 'submitted', at(addDays(today, -21), '09:30'));
    event(id, 'staff', OFFICER, 'start_review', 'submitted', 'under_review', at(addDays(today, -18), '14:00'));
    event(id, 'staff', OFFICER, 'decline', 'under_review', 'declined', at(addDays(today, -18), '14:30'),
      'The document does not show the discharge date, so we could not confirm a stay of two nights.', 'Discharge date not visible on the copy provided. Member may request a review with a clearer copy.');
    run("UPDATE claims SET decline_reason = 'evidence', decline_message = ?, decided_at = ? WHERE id = ?",
      'The document does not show the discharge date, so we could not confirm a stay of two nights.', at(addDays(today, -18), '14:30'), id);
    claims++;
    const tk = run(`INSERT INTO tickets (ref, user_id, category, is_assistance, subject, contact_preference, contact_phone, preferred_lang, status, created_at, updated_at)
                    VALUES ('JK-T-FARAH1', ?, 'assist_claim', 1, 'Bantuan dengan tuntutan', 'call', '012-345 6789', 'ms', 'open', ?, ?)`,
      farah.userId, at(addDays(today, -1), '20:30'), at(addDays(today, -1), '20:30')).lastInsertRowid;
    run("INSERT INTO ticket_messages (ticket_id, author_type, author_user_id, author_name, body, created_at) VALUES (?, 'member', ?, 'Farah binti Ismail', 'Saya mahu memohon semakan semula. Boleh terangkan dokumen apa yang perlu saya muat naik?', ?)",
      tk, farah.userId, at(addDays(today, -1), '20:30'));
  }

  // 4) Mei Ling: a benefit paid 10 months ago (rolling limit), and a gap in cover after a missed month.
  const meiChain1 = addMonthsClamped(today, -13);
  const mei = member('meiling@jagakerja.demo', 'Lim Mei Ling', 'Pulau Pinang', 'hawker', 'Tan Jia Hui', addMonthsClamped(today, -50), meiChain1);
  pay(mei.memberId, meiChain1, 0, 4);
  const meiChain2 = addDays(periodFor(meiChain1, 4).end, 19);
  let chain2Last = 0;
  while (periodFor(meiChain2, chain2Last).end < today) chain2Last++;
  pay(mei.memberId, meiChain2, 0, chain2Last);
  {
    const adm = addMonthsClamped(today, -10), dis = addDays(adm, 3);
    const id = claim(mei, 'JK-CL-MEI001', 'paid', {
      hospital: 'Hospital Seri Mutiara', type: 'government', adm, dis, kind: 'emergency',
      what: 'Severe gastroenteritis and dehydration.', work: 'My char kuey teow stall was closed for four days.',
    }, at(addDays(dis, 1), '22:00'));
    const doc = await sampleDischargeNote({ patient: 'Tan Jia Hui', birth: addMonthsClamped(today, -50), hospital: 'Hospital Seri Mutiara', admission: adm, discharge: dis, reason: 'Acute gastroenteritis with moderate dehydration.' });
    const fid = await storeDemoFile(mei.memberId, doc, 'discharge-note.pdf');
    run("INSERT INTO claim_documents (claim_id, file_id, upload_key, purpose, created_at) VALUES (?, ?, 'seed-1', 'initial', ?)", id, fid, at(addDays(dis, 1), '21:50'));
    const approvedAt = at(addDays(dis, 3), '11:00'), paidAt = at(addDays(dis, 4), '15:00');
    run('UPDATE claims SET decided_at = ? WHERE id = ?', approvedAt, id);
    const b = run('INSERT INTO benefits (claim_id, member_id, admission_date, amount_sen, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?)', id, mei.memberId, adm, PLAN.benefitSen, officer, approvedAt).lastInsertRowid;
    const oref = `OUT-${code(10)}`, pref = `SBX-P-${code(12)}`;
    run("INSERT INTO sandbox_transactions (provider_ref, kind, merchant_ref, amount_sen, status, created_at, completed_at) VALUES (?, 'payout', ?, ?, 'succeeded', ?, ?)", pref, oref, PLAN.benefitSen, paidAt, paidAt);
    const p = run("INSERT INTO payouts (ref, claim_id, benefit_id, amount_sen, status, provider_ref, attempts, recorded_by, created_at, completed_at) VALUES (?, ?, ?, ?, 'succeeded', ?, 1, ?, ?, ?)",
      oref, id, b, PLAN.benefitSen, pref, officer, paidAt, paidAt).lastInsertRowid;
    run("INSERT INTO fund_ledger (account, direction, amount_sen, payout_id, memo, created_at) VALUES ('tabarru_fund', 'debit', ?, ?, ?, ?)", PLAN.benefitSen, p, `Benefit payout ${oref}`, paidAt);
    event(id, 'member', { id: mei.userId, name: 'Lim Mei Ling' }, 'created', null, 'draft', at(addDays(dis, 1), '21:30'));
    event(id, 'member', { id: mei.userId, name: 'Lim Mei Ling' }, 'submit', 'draft', 'submitted', at(addDays(dis, 1), '22:00'));
    event(id, 'staff', OFFICER, 'start_review', 'submitted', 'under_review', at(addDays(dis, 3), '10:30'));
    event(id, 'staff', OFFICER, 'approve', 'under_review', 'approved', approvedAt, null, 'Government hospital, 3 nights, emergency admission. Evidence clear.');
    event(id, 'staff', OFFICER, 'record_payout', 'approved', 'paid', paidAt, null, `Sandbox payout ${pref}`);
    claims++;
  }

  // Teaching cases for officers, each waiting for a decision. Every one has a single clear point to find.
  const teach = async (s: Seeded, who: string, child: string, birth: string, ref: string,
    f: { hospital: string; type: string; adm: string; dis: string; kind: string; what: string; work: string }, sentDaysAgo: number, reason: string) => {
    const sent = at(addDays(today, -sentDaysAgo), '20:00');
    const id = claim(s, ref, 'submitted', f, sent);
    const doc = await sampleDischargeNote({ patient: child, birth, hospital: f.hospital, admission: f.adm, discharge: f.dis, reason });
    const fid = await storeDemoFile(s.memberId, doc, 'discharge-note.pdf');
    run("INSERT INTO claim_documents (claim_id, file_id, upload_key, purpose, created_at) VALUES (?, ?, 'seed-1', 'initial', ?)", id, fid, sent);
    event(id, 'member', { id: s.userId, name: who }, 'created', null, 'draft', at(addDays(today, -sentDaysAgo), '19:30'));
    event(id, 'member', { id: s.userId, name: who }, 'submit', 'draft', 'submitted', sent);
    claims++;
    return id;
  };
  // Ready to review: everything in order (the clean case to approve).
  await teach(farah, 'Farah binti Ismail', 'Adam bin Firdaus', addMonthsClamped(today, -110), 'JK-CL-FARAH2', {
    hospital: 'Hospital Seri Mutiara', type: 'government', adm: addDays(today, -9), dis: addDays(today, -6), kind: 'emergency',
    what: 'Demam panas dan sawan, dimasukkan melalui jabatan kecemasan.', work: 'Saya menutup perniagaan kuih di rumah selama tiga hari untuk menjaga Adam di wad.',
  }, 5, 'Febrile seizure. Observed and treated.');
  // Unplanned one-night stay: below the two-night minimum.
  await teach(kumar, 'Kumar a/l Selvam', 'Kavin a/l Kumar', addMonthsClamped(today, -62), 'JK-CL-KUMAR2', {
    hospital: 'Hospital Seri Mutiara', type: 'government', adm: addDays(today, -40), dis: addDays(today, -39), kind: 'emergency',
    what: 'Fell from a bicycle and was kept overnight for observation.', work: 'I missed one day of deliveries.',
  }, 38, 'Minor head injury. Observed overnight.');
  // Private hospital: outside this plan's cover.
  await teach(kumar, 'Kumar a/l Selvam', 'Kavin a/l Kumar', addMonthsClamped(today, -62), 'JK-CL-KUMAR3', {
    hospital: 'Pusat Perubatan Cahaya (private)', type: 'private', adm: addDays(today, -60), dis: addDays(today, -57), kind: 'emergency',
    what: 'Pneumonia. The nearest hospital at night was a private one.', work: 'I could not work for four days.',
  }, 55, 'Community-acquired pneumonia.');
  // A benefit was already paid within the last 12 months (Mei Ling's earlier claim).
  await teach(mei, 'Lim Mei Ling', 'Tan Jia Hui', addMonthsClamped(today, -50), 'JK-CL-MEI002', {
    hospital: 'Hospital Seri Mutiara', type: 'government', adm: addDays(today, -16), dis: addDays(today, -13), kind: 'emergency',
    what: 'Asthma attack needing oxygen.', work: 'My stall was closed for three days.',
  }, 12, 'Acute asthma exacerbation.');

  // 5) Nadia: a claim approved but not yet paid (for Finance).
  const nadiaAnchor = addDays(addMonthsClamped(today, -4), 1);
  const nadia = member('nadia@jagakerja.demo', 'Nadia binti Yusof', 'Johor', 'ehailing', 'Iman binti Zulkifli', addMonthsClamped(today, -40), nadiaAnchor);
  pay(nadia.memberId, nadiaAnchor, 0, 3);
  {
    const id = await teach(nadia, 'Nadia binti Yusof', 'Iman binti Zulkifli', addMonthsClamped(today, -40), 'JK-CL-NADIA1', {
      hospital: 'Hospital Seri Mutiara', type: 'government', adm: addDays(today, -12), dis: addDays(today, -9), kind: 'emergency',
      what: 'Bronchiolitis with breathing difficulty.', work: 'I could not drive for four days.',
    }, 8, 'Bronchiolitis. Oxygen support for two days.');
    const approvedAt = at(addDays(today, -2), '11:00');
    run("UPDATE claims SET status = 'approved', decided_at = ?, updated_at = ? WHERE id = ?", approvedAt, approvedAt, id);
    run('INSERT INTO benefits (claim_id, member_id, admission_date, amount_sen, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?)', id, nadia.memberId, addDays(today, -12), PLAN.benefitSen, officer, approvedAt);
    event(id, 'staff', OFFICER, 'start_review', 'submitted', 'under_review', at(addDays(today, -2), '10:30'));
    event(id, 'staff', OFFICER, 'approve', 'under_review', 'approved', approvedAt, null, 'Government hospital, 3 nights, emergency admission. Evidence clear.');
  }

  // 6) An account that has signed up but not joined yet (for "Finish joining").
  user('new.parent@jagakerja.demo', 'Aminah', 'member');

  // Helper appointment slots over the next week (fictional community helpers).
  const helpers = [['Kak Rosnah (community helper)', 'Bahasa Melayu, English'], ['Encik Hafiz (community helper)', 'Bahasa Melayu'], ['Ms Priya (community helper)', 'English, Tamil, Bahasa Melayu']];
  let k = 0;
  for (let d = 1; d <= 5; d++) {
    for (const time of ['10:00', '15:00']) {
      const [name, langs] = helpers[k++ % helpers.length];
      run('INSERT INTO helper_slots (starts_at, duration_min, helper_name, languages, created_by, is_demo, created_at) VALUES (?, 30, ?, ?, ?, 1, ?)',
        at(addDays(today, d), time), name, langs, support, new Date().toISOString());
    }
  }

  // The sample document for the live walkthrough: Siti's daughter, admitted 6 days ago, discharged 3 days ago (3 nights).
  const sample = await sampleDischargeNote({
    patient: 'Nur Aisyah binti Hakim', birth: addDays(addMonthsClamped(today, -87), 3), hospital: 'Hospital Seri Mutiara',
    admission: addDays(today, -6), discharge: addDays(today, -3), reason: 'Acute gastroenteritis with dehydration. Treated with intravenous fluids.',
  });
  const dir = path.join(ROOT, 'sample-documents');
  fs.mkdirSync(dir, { recursive: true });
  const sampleFile = path.join(dir, 'sample-discharge-note.pdf');
  fs.writeFileSync(sampleFile, sample);
  // A complete copy of Kumar's note, for answering the officer's information request.
  fs.writeFileSync(path.join(dir, 'sample-discharge-note-kavin-full.pdf'), await sampleDischargeNote({
    patient: 'Kavin a/l Kumar', birth: addMonthsClamped(today, -62), hospital: 'Hospital Seri Mutiara',
    admission: addDays(today, -14), discharge: addDays(today, -11), reason: 'Dengue fever without warning signs.',
  }));
  fs.writeFileSync(path.join(dir, 'DATES-TO-ENTER.txt'), [
    'JagaKerja demonstration - fictional sample document',
    `Generated for: ${today} (Malaysia date)`,
    '',
    'Sign in as siti@jagakerja.demo and enter:',
    '  Hospital name:   Hospital Seri Mutiara',
    '  Type:            Government hospital',
    `  Admission date:  ${addDays(today, -6)}`,
    `  Discharge date:  ${addDays(today, -3)}   (3 nights)`,
    '  Planned?         No, it was unplanned',
    '  Upload:          sample-discharge-note.pdf (this folder)',
    '',
    'Information-request loop: sign in as kumar@jagakerja.demo, open claim JK-CL-KUMAR1,',
    'upload sample-discharge-note-kavin-full.pdf (this folder) and send a short reply.',
    '',
    'Run "npm run demo:reset" again on the day of the presentation to refresh these dates.',
    '',
  ].join('\n'));

  run("INSERT INTO app_meta (key, value) VALUES ('demo_seeded_on', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", `${today}/${DEMO_SET}`);
  return { members: 6, claims, sampleFile };
}

