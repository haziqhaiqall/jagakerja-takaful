import path from 'node:path';
import PDFDocument from 'pdfkit';
import { ROOT } from '../config.ts';
import { fmtDate, fmtDateTimeMY } from '../dates.ts';
import type { Translator } from '../i18n.ts';
import { PLAN, rm } from '../plan.ts';

const FONT_REG = path.join(ROOT, 'assets', 'pdf-fonts', 'source-sans-3-latin-400-normal.woff');
const FONT_BOLD = path.join(ROOT, 'assets', 'pdf-fonts', 'source-sans-3-latin-700-normal.woff');

const RED = '#C92332', INK = '#272226', MUTED = '#5E5559', YELLOW = '#FFDA35', LINE = '#E6DCCB';

// The latin subset used for PDFs has no ʿ (ayn) glyph, so PDFs use a plain apostrophe.
const p = (s: string) => s.replace(/ʿ/g, "'");

function newDoc(): { doc: PDFKit.PDFDocument; done: Promise<Buffer> } {
  const doc = new PDFDocument({ size: 'A4', margin: 56, info: { Title: 'JagaKerja Takaful', Author: 'JagaKerja Takaful (demonstration)' } });
  doc.registerFont('reg', FONT_REG);
  doc.registerFont('bold', FONT_BOLD);
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  return { doc, done };
}

function brandHeader(doc: PDFKit.PDFDocument, title: string): void {
  // Open shield line, echoing the campaign artwork.
  doc.save().lineWidth(5).strokeColor(YELLOW)
    .moveTo(470, 40).lineTo(530, 58).lineTo(530, 100).bezierCurveTo(530, 135, 500, 155, 470, 168)
    .bezierCurveTo(440, 155, 410, 135, 410, 100).lineTo(410, 58).stroke().restore();
  doc.font('bold').fontSize(20).fillColor(RED).text('JagaKerja Takaful', 56, 56);
  doc.font('reg').fontSize(10).fillColor(MUTED).text('Income protection for self-employed parents', 56, 80);
  doc.moveTo(56, 108).lineTo(539, 108).lineWidth(1).strokeColor(LINE).stroke();
  doc.font('bold').fontSize(16).fillColor(INK).text(p(title), 56, 124);
  doc.moveDown(0.6);
}

function row(doc: PDFKit.PDFDocument, label: string, value: string, opts: { bold?: boolean } = {}): void {
  const y = doc.y;
  doc.font('reg').fontSize(11).fillColor(MUTED).text(p(label), 56, y, { width: 190 });
  doc.font(opts.bold ? 'bold' : 'reg').fontSize(11).fillColor(INK).text(p(value), 250, y, { width: 289 });
  doc.y = Math.max(doc.y, y + 16) + 6;
}

function simulatedBanner(doc: PDFKit.PDFDocument, text: string): void {
  const y = doc.y + 6;
  doc.save().rect(56, y, 483, 34).fill('#FFF3C4').restore();
  doc.font('bold').fontSize(10).fillColor(INK).text(p(text), 66, y + 11, { width: 463 });
  doc.y = y + 46;
}

export type ReceiptData = {
  receipt_no: string; paid_at: string; amount_sen: number; tabarru_sen: number; wakalah_sen: number;
  period_start: string; period_end: string; member_name: string; certificate_no: string | null; child_name: string; payment_ref: string;
};

export async function receiptPdf(r: ReceiptData, t: Translator): Promise<Buffer> {
  const { doc, done } = newDoc();
  const L = t.lang;
  brandHeader(doc, `${t('pay.receipt')} ${r.receipt_no}`);
  simulatedBanner(doc, L === 'ms' ? 'TRANSAKSI SIMULASI: tiada wang sebenar dipindahkan.' : 'SIMULATED TRANSACTION: no real money was moved.');
  row(doc, t('dash.member'), r.member_name, { bold: true });
  row(doc, t('dash.cert_no'), r.certificate_no ?? '—');
  row(doc, t('dash.child'), r.child_name);
  row(doc, t('pay.paid_on'), fmtDateTimeMY(r.paid_at, L, true));
  row(doc, t('common.reference'), r.payment_ref);
  row(doc, t('pay.covered_period'), `${fmtDate(r.period_start, L)} – ${fmtDate(r.period_end, L)}`);
  doc.moveDown(0.5);
  doc.moveTo(56, doc.y).lineTo(539, doc.y).strokeColor(LINE).stroke();
  doc.moveDown(0.6);
  row(doc, L === 'ms' ? 'Caruman bulanan' : 'Monthly contribution', rm(r.amount_sen, true), { bold: true });
  row(doc, `${t('split.fund_label')} (tabarru')`, rm(r.tabarru_sen, true));
  row(doc, `${t('split.fee_label')} (wakalah)`, rm(r.wakalah_sen, true));
  // Proportional strip
  const y = doc.y + 6, w = 483;
  const fw = Math.round((w * r.tabarru_sen) / r.amount_sen);
  doc.save().rect(56, y, fw, 14).fill(RED).rect(56 + fw, y, w - fw, 14).fill(YELLOW).restore();
  doc.y = y + 26;
  doc.font('reg').fontSize(10).fillColor(MUTED).text(p(t('split.fund', { amount: rm(r.tabarru_sen) })), 56, doc.y, { width: 483 });
  doc.text(p(t('split.fee', { amount: rm(r.wakalah_sen) })), { width: 483 });
  doc.moveDown(1.5);
  doc.font('reg').fontSize(9).fillColor(MUTED).text(p(t('footer.demo')), { width: 483 });
  doc.end();
  return done;
}

export type CertificateData = {
  member_name: string; certificate_no: string; child_name: string; child_birth_date: string; first_start: string; paid_until: string | null; issued_on: string;
};

export async function certificatePdf(c: CertificateData, t: Translator): Promise<Buffer> {
  const { doc, done } = newDoc();
  const L = t.lang;
  // Watermark
  doc.save().rotate(-30, { origin: [297, 420] }).font('bold').fontSize(64).fillColor('#C92332').opacity(0.07)
    .text(L === 'ms' ? 'SIJIL CONTOH' : 'SAMPLE', 60, 380, { width: 480, align: 'center' }).restore();
  brandHeader(doc, t('cert.heading'));
  simulatedBanner(doc, t('cert.sample_note'));
  row(doc, t('cert.number'), c.certificate_no, { bold: true });
  row(doc, t('cert.participant'), c.member_name, { bold: true });
  row(doc, t('cert.child'), c.child_name);
  row(doc, t('cert.dob'), fmtDate(c.child_birth_date, L));
  row(doc, t('cert.first_cover'), fmtDate(c.first_start, L));
  row(doc, t('cert.paid_until'), fmtDate(c.paid_until, L));
  row(doc, t('cert.benefit'), t('cert.benefit_text', { benefit: rm(PLAN.benefitSen), n: PLAN.minNights }));
  row(doc, t('cert.contribution'), t('cert.contribution_text', { amount: rm(PLAN.contributionSen), fund: rm(PLAN.tabarruSen), fee: rm(PLAN.wakalahSen) }));
  row(doc, t('cert.issued'), fmtDate(c.issued_on, L));
  doc.moveDown(1);
  doc.font('reg').fontSize(10).fillColor(MUTED).text(p(t('plan.limit.rule')), 56, doc.y, { width: 483 });
  doc.moveDown(0.8);
  doc.text(p(t('plan.cover.lapse')), { width: 483 });
  doc.moveDown(1.5);
  doc.fontSize(9).text(p(t('footer.demo')), { width: 483 });
  doc.end();
  return done;
}

/** Printable report: demo watermark, date range, generation time, one row per record. */
export async function reportPdf(r: { title: string; columns: string[]; rows: string[][] }, from: string, to: string, generatedAt: string): Promise<Buffer> {
  const { doc, done } = newDoc();
  const ascii = (s: string) => p(s).replace(/[−–]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  const mark = () => {
    doc.save().rotate(-35, { origin: [297, 420] }).font('bold').fontSize(64).fillColor(LINE).opacity(0.5)
      .text('DEMONSTRATION', 40, 390, { width: 520, align: 'center', lineBreak: false }).restore().opacity(1);
  };
  mark();
  brandHeader(doc, r.title);
  doc.font('reg').fontSize(10).fillColor(MUTED)
    .text(`Date range: ${from} to ${to} (Malaysia time) · Generated: ${ascii(generatedAt)}`, 56)
    .text('Demonstration data only. No real money, insurance cover or official approval.');
  doc.moveDown(0.8);
  const width = 483 / r.columns.length;
  const line = (cells: string[], bold: boolean) => {
    if (doc.y > 760) { doc.addPage(); mark(); doc.y = 56; }
    const y = doc.y;
    let h = 0;
    cells.forEach((c, i) => {
      doc.font(bold ? 'bold' : 'reg').fontSize(9).fillColor(INK).text(ascii(c), 56 + i * width, y, { width: width - 6 });
      h = Math.max(h, doc.y - y);
    });
    doc.y = y + h + 4;
    doc.moveTo(56, doc.y - 2).lineTo(539, doc.y - 2).lineWidth(0.5).strokeColor(LINE).stroke();
  };
  line(r.columns, true);
  if (!r.rows.length) doc.font('reg').fontSize(11).fillColor(MUTED).text('No records in this date range.', 56);
  for (const row of r.rows) line(row, false);
  doc.end();
  return done;
}
