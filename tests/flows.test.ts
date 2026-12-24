// End-to-end HTTP tests against a throwaway database seeded with the demo data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Server } from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-test-'));
process.env.JK_DB = path.join(dir, 'test.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'demo';

const { createApp } = await import('../src/app.ts');
const { closeDb, get, all, run } = await import('../src/db.ts');
const { resetDemo } = await import('../src/seed.ts');
const { addDays, addMonthsClamped, todayMY } = await import('../src/dates.ts');
const { processDueReminders } = await import('../src/services/notifications.ts');
const { financeTotals } = await import('../src/services/finance.ts');
const { staffApprove, ClaimError } = await import('../src/services/claims.ts');
const { userById } = await import('../src/auth.ts');

let server: Server;
let base = '';
const today = todayMY();

// 1×1 PNG and a minimal PDF header: the server checks the file's content, not its name.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

class Client {
  cookies = new Map<string, string>();
  csrf = '';
  async req(method: string, p: string, body?: Record<string, string> | FormData | object, headers: Record<string, string> = {}): Promise<{ status: number; location: string; text: string; json: any }> {
    const h: Record<string, string> = { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...headers };
    let payload: string | FormData | undefined;
    if (body instanceof FormData) payload = body;
    else if (body && headers['Content-Type'] === 'application/json') payload = JSON.stringify(body);
    else if (body) { h['Content-Type'] = 'application/x-www-form-urlencoded'; payload = new URLSearchParams({ _csrf: this.csrf, ...(body as Record<string, string>) }).toString(); }
    const res = await fetch(base + p, { method, headers: h, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      this.cookies.set(kv.slice(0, i), kv.slice(i + 1));
    }
    const text = await res.text();
    const m = /data-csrf="([^"]+)"/.exec(text);
    if (m) this.csrf = m[1];
    let json: any = null;
    if ((res.headers.get('content-type') || '').includes('json')) json = JSON.parse(text);
    return { status: res.status, location: res.headers.get('location') || '', text, json };
  }
  get(p: string) { return this.req('GET', p); }
  post(p: string, body: Record<string, string> = {}) { return this.req('POST', p, body); }
  async signIn(email: string, password = 'JagaDemo2026', staff = false) {
    await this.get(staff ? '/staff/sign-in' : '/sign-in');
    const r = await this.post(staff ? '/staff/sign-in' : '/sign-in', { email, password });
    assert.equal(r.status, 302, `sign-in failed for ${email}`);
    await this.get(staff ? '/staff' : '/account');
    return this;
  }
  upload(ref: string, buf: Buffer, name: string, key: string, mime = 'application/pdf') {
    const fd = new FormData();
    fd.append('_csrf', this.csrf); fd.append('upload_key', key);
    fd.append('file', new Blob([new Uint8Array(buf)], { type: mime }), name);
    return this.req('POST', `/account/claims/${ref}/documents`, fd, { Accept: 'application/json' });
  }
}

const memberId = (email: string) => get<{ id: number }>('SELECT m.id FROM members m JOIN users u ON u.id = m.user_id WHERE u.email = ?', email)!.id;
const claim = (ref: string) => get<{ id: number; status: string; member_id: number }>('SELECT id, status, member_id FROM claims WHERE ref = ?', ref)!;
const childId = (email: string) => get<{ id: number }>('SELECT id FROM children WHERE member_id = ?', memberId(email))!.id;

before(async () => {
  await resetDemo(today);
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('public site', () => {
  test('every public page and asset loads', async () => {
    const c = new Client();
    for (const p of ['/', '/plan', '/how-to-claim', '/help', '/help?q=wakalah', '/sign-in', '/join/eligibility', '/join/eligibility?step=2', '/staff/sign-in',
      '/css/site.css', '/js/app.js', '/img/family-portrait.svg', '/img/stall-closing.svg', '/img/hospital-bedside.svg', '/fonts/plus-jakarta-sans-latin-400-normal.woff2']) {
      const r = await c.get(p);
      assert.equal(r.status, 200, p);
    }
    const home = await c.get('/');
    assert.match(home.text, /When your child needs you, work may have to wait\./);
    assert.match(home.text, /Check my eligibility/);
    assert.doesNotMatch(home.text, /INS510/);
    assert.equal((await c.get('/no-such-page')).status, 404);
  });

  test('Bahasa Melayu switch is remembered and the redirect stays on this site', async () => {
    const c = new Client();
    const r = await c.get('/lang/ms?next=/plan');
    assert.equal(r.location, '/plan');
    const plan = await c.get('/plan');
    assert.match(plan.text, /lang="ms"/);
    assert.equal((await c.get('/lang/en?next=//evil.example')).location, '/');
    assert.equal((await c.get('/lang/en?next=/%5Cevil.example')).location, '/');
  });
});

describe('joining and paying', () => {
  const email = `test.parent.${Date.now()}@example.com`;
  const c = new Client();

  test('a 13-year-old child is not eligible and the reason links back to the answer', async () => {
    const x = new Client();
    await x.get('/join/eligibility');
    await x.post('/join/eligibility', { livesInMalaysia: 'yes', selfEmployed: 'yes', relationship: 'parent', b40: 'yes' });
    await x.post('/join/eligibility?step=2', { childBirthDate: addMonthsClamped(today, -13 * 12) });
    const r = await x.get('/join/result');
    assert.match(r.text, /step=2#f-childBirthDate/);
  });

  test('eligibility → account → parent → child → consent creates one member', async () => {
    await c.get('/join/eligibility');
    assert.equal((await c.post('/join/eligibility', { livesInMalaysia: 'yes', selfEmployed: 'yes', relationship: 'parent', b40: 'yes' })).status, 302);
    const dob = addDays(addMonthsClamped(today, -13 * 12), 1); // 12 years and almost 12 months
    assert.equal((await c.post('/join/eligibility?step=2', { childBirthDate: dob })).location, '/join/result');
    const result = await c.get('/join/result');
    assert.match(result.text, /\/join\/account/);
    await c.get('/join/account');
    const acct = await c.post('/join/account', { name: 'Test Parent', email, password: 'longpassword1', password2: 'longpassword1' });
    assert.equal(acct.status, 302);
    await c.get('/join/parent');
    const bad = await c.post('/join/parent', { full_name: 'Test Parent', phone: '123', state: 'Selangor', work_type: 'food_stall', relationship: 'parent' });
    assert.equal(bad.status, 400, 'invalid phone is rejected inline');
    assert.equal((await c.post('/join/parent', { full_name: 'Test Parent', phone: '012-345 6789', state: 'Selangor', work_type: 'food_stall', relationship: 'parent' })).status, 302);
    await c.get('/join/child');
    assert.equal((await c.post('/join/child', { child_name: 'Test Child', child_dob: dob })).status, 302);
    await c.get('/join/review');
    assert.equal((await c.post('/join/review', { c_true: 'on' })).status, 400, 'all consents are required');
    const done = await c.post('/join/review', { c_true: 'on', c_b40: 'on', c_terms: 'on', c_data: 'on' });
    assert.equal(done.location, '/account/pay?first=1');
    assert.equal(get<{ n: number }>('SELECT COUNT(*) n FROM members m JOIN users u ON u.id = m.user_id WHERE u.email = ?', email)!.n, 1);
  });

  test('failed and cancelled payments create no cover; retry succeeds; refreshing never duplicates', async () => {
    const mid = memberId(email);
    const count = () => get<{ n: number }>('SELECT COUNT(*) n FROM contributions WHERE member_id = ?', mid)!.n;
    await c.get('/account/pay');
    const start = await c.post('/account/pay');
    assert.match(start.location, /^\/sandbox\/checkout\/SBX-C-/);
    await c.get(start.location);
    const failed = await c.post(start.location, { outcome: 'failed' });
    const ret = await c.get(failed.location);
    assert.match(ret.text, /did not go through|tidak berjaya/i);
    assert.equal(count(), 0);
    // A success page visit alone (without the provider confirming) never activates cover
    const retry = await c.post('/account/pay');
    const intentRef = get<{ merchant_ref: string }>('SELECT merchant_ref FROM sandbox_transactions WHERE provider_ref = ?', retry.location.split('/').pop())!.merchant_ref;
    const early = await c.get(`/account/pay/return/${intentRef}`);
    assert.equal(early.status, 200);
    assert.equal(count(), 0);
    await c.get(retry.location);
    const cancelled = await c.post(retry.location, { outcome: 'cancelled' });
    await c.get(cancelled.location);
    assert.equal(count(), 0);
    const again = await c.post('/account/pay');
    await c.get(again.location);
    const ok = await c.post(again.location, { outcome: 'succeeded' });
    await c.get(ok.location); await c.get(ok.location); await c.get(ok.location);
    await c.post(again.location, { outcome: 'succeeded' }); // pressing the button twice
    assert.equal(count(), 1);
    const row = get<{ amount_sen: number; tabarru_sen: number; wakalah_sen: number; period_start: string }>('SELECT * FROM contributions WHERE member_id = ?', mid)!;
    assert.deepEqual([row.amount_sen, row.tabarru_sen, row.wakalah_sen, row.period_start], [600, 510, 90, today]);
    const ledger = all<{ account: string; amount_sen: number }>('SELECT l.account, l.amount_sen FROM fund_ledger l JOIN contributions c ON c.id = l.contribution_id WHERE c.member_id = ? ORDER BY l.account', mid);
    assert.deepEqual(ledger.map((l) => [l.account, l.amount_sen]), [['operator_wakalah', 90], ['tabarru_fund', 510]]);
    const dash = await c.get('/account');
    assert.match(dash.text, /JK-C-/);
    assert.equal((await c.get('/account/certificate.pdf')).status, 200);
  });

  test('one month can be paid ahead, not two', async () => {
    const mid = memberId(email);
    const p2 = await c.post('/account/pay');
    await c.get(p2.location);
    await c.get((await c.post(p2.location, { outcome: 'succeeded' })).location);
    assert.equal(get<{ n: number }>('SELECT COUNT(*) n FROM contributions WHERE member_id = ?', mid)!.n, 2);
    const p3 = await c.post('/account/pay');
    assert.equal(p3.location, '/account/pay');
  });
});

describe('claims', () => {
  const siti = new Client();
  const kumar = new Client();
  const officer = new Client();
  let ref = '';

  before(async () => {
    await siti.signIn('siti@jagakerja.demo');
    await kumar.signIn('kumar@jagakerja.demo');
    await officer.signIn('officer@jagakerja.demo', 'JagaStaff2026', true);
  });

  test('My child is in hospital starts a draft even before discharge', async () => {
    await siti.get('/account/hospital');
    const r = await siti.post('/account/hospital', { admission_date: addDays(today, -1), discharge_date: '' });
    assert.match(r.location, /^\/account\/claims\/JK-CL-[A-Z0-9]+\/edit/);
    ref = r.location.split('/')[3];
    assert.equal(claim(ref).status, 'draft');
    const again = await siti.post('/account/claims/new');
    assert.equal(again.location, `/account/claims/${ref}/edit?from=step`, 'the same draft is reused');
  });

  test('uploads: wrong type and oversized files are refused; retrying with the same key does not duplicate', async () => {
    await siti.get(`/account/claims/${ref}/edit`);
    const bad = await siti.upload(ref, Buffer.from('hello'), 'note.txt', 'k1', 'text/plain');
    assert.equal(bad.status, 400); assert.equal(bad.json.error, 'bad_type');
    const disguised = await siti.upload(ref, Buffer.from('MZ fake exe'), 'photo.jpg', 'k2', 'image/jpeg');
    assert.equal(disguised.json.error, 'bad_type');
    const big = await siti.upload(ref, Buffer.concat([PDF, Buffer.alloc(9 * 1024 * 1024)]), 'big.pdf', 'k3');
    assert.equal(big.status, 413); assert.equal(big.json.error, 'too_big');
    const ok = await siti.upload(ref, PDF, 'discharge.pdf', 'k4');
    assert.equal(ok.json.ok, true); assert.equal(ok.json.duplicate, false);
    const retry = await siti.upload(ref, PDF, 'discharge.pdf', 'k4');
    assert.equal(retry.json.duplicate, true);
    assert.equal(get<{ n: number }>('SELECT COUNT(*) n FROM claim_documents WHERE claim_id = ?', claim(ref).id)!.n, 1);
    const img = await siti.upload(ref, PNG, 'photo.png', 'k5', 'image/png');
    assert.equal(img.json.ok, true);
  });

  test('autosave saves only the fields sent and reports nights', async () => {
    const r = await siti.req('PUT', `/account/claims/${ref}/draft`, { hospital_name: 'Hospital Seri Mutiara' }, { 'Content-Type': 'application/json', 'X-CSRF-Token': siti.csrf, Accept: 'application/json' });
    assert.equal(r.json.ok, true);
    const noCsrf = await siti.req('PUT', `/account/claims/${ref}/draft`, { hospital_name: 'X' }, { 'Content-Type': 'application/json', Accept: 'application/json' });
    assert.equal(noCsrf.status, 403);
    assert.equal(get<{ hospital_name: string }>('SELECT hospital_name FROM claims WHERE ref = ?', ref)!.hospital_name, 'Hospital Seri Mutiara');
  });

  const fields = (over: Record<string, string> = {}) => ({
    child_id: String(childId('siti@jagakerja.demo')), hospital_name: 'Hospital Seri Mutiara', hospital_type: 'government',
    admission_date: addDays(today, -6), discharge_date: addDays(today, -5), admission_kind: 'emergency',
    circumstances: 'High fever and fits', work_impact: 'Closed my stall for three days', declaration: 'on', ...over,
  });

  test('one night is not enough; a planned or private stay is not ready', async () => {
    await siti.post(`/account/claims/${ref}/edit`, fields());
    let r = await siti.post(`/account/claims/${ref}/submit`);
    assert.match(r.location, /\/review$/);
    assert.equal(claim(ref).status, 'draft');
    await siti.post(`/account/claims/${ref}/edit`, fields({ discharge_date: addDays(today, -4), admission_kind: 'planned' }));
    r = await siti.post(`/account/claims/${ref}/submit`);
    assert.equal(claim(ref).status, 'draft');
    await siti.post(`/account/claims/${ref}/edit`, fields({ discharge_date: addDays(today, -4), hospital_type: 'private' }));
    r = await siti.post(`/account/claims/${ref}/submit`);
    assert.equal(claim(ref).status, 'draft');
  });

  test('two nights in a government hospital can be submitted, once', async () => {
    await siti.post(`/account/claims/${ref}/edit`, fields({ discharge_date: addDays(today, -4) }));
    const review = await siti.get(`/account/claims/${ref}/review`);
    assert.equal(review.status, 200);
    const r = await siti.post(`/account/claims/${ref}/submit`);
    assert.equal(r.location, `/account/claims/${ref}/submitted`);
    await siti.post(`/account/claims/${ref}/submit`);
    assert.equal(claim(ref).status, 'submitted');
    assert.equal(get<{ n: number }>("SELECT COUNT(*) n FROM claim_events WHERE claim_id = ? AND action = 'submit'", claim(ref).id)!.n, 1);
    const page = await siti.get(`/account/claims/${ref}/submitted`);
    assert.match(page.text, new RegExp(ref));
  });

  test('another member cannot see this claim, its files or its receipts', async () => {
    const fileId = get<{ public_id: string }>('SELECT f.public_id FROM files f JOIN claim_documents d ON d.file_id = f.id WHERE d.claim_id = ? LIMIT 1', claim(ref).id)!.public_id;
    assert.equal((await siti.get(`/files/${fileId}`)).status, 200);
    assert.equal((await kumar.get(`/account/claims/${ref}`)).status, 404);
    assert.equal((await kumar.get(`/files/${fileId}`)).status, 404);
    assert.equal((await new Client().get(`/files/${fileId}`)).status, 404);
    const receipt = get<{ receipt_no: string }>('SELECT receipt_no FROM contributions WHERE member_id = ? LIMIT 1', memberId('siti@jagakerja.demo'))!.receipt_no;
    assert.equal((await siti.get(`/account/receipts/${receipt}.pdf`)).status, 200);
    assert.equal((await kumar.get(`/account/receipts/${receipt}.pdf`)).status, 404);
    const put = await kumar.req('PUT', `/account/claims/${ref}/draft`, { hospital_name: 'x' }, { 'Content-Type': 'application/json', 'X-CSRF-Token': kumar.csrf, Accept: 'application/json' });
    assert.equal(put.status, 404);
  });

  test('members cannot open staff pages or perform staff actions', async () => {
    assert.equal((await siti.get('/staff')).status, 403);
    assert.equal((await siti.get(`/staff/claims/${ref}`)).status, 403);
    assert.equal((await siti.post(`/staff/claims/${ref}/approve`, { expected_status: 'submitted', check_child: 'yes', check_hospital: 'yes', check_dates: 'yes', check_unplanned: 'yes' })).status, 403);
    assert.equal((await new Client().get('/staff/finance')).location, '/staff/sign-in');
    const x = new Client();
    await x.get('/staff/sign-in');
    assert.equal((await x.post('/staff/sign-in', { email: 'siti@jagakerja.demo', password: 'JagaDemo2026' })).status, 400, 'member password does not open staff sign-in');
    assert.equal(claim(ref).status, 'submitted');
  });

  test('officer: review, approve once even when pressed twice at the same time, payout failure then success', async () => {
    assert.equal((await officer.get(`/staff/claims/${ref}`)).status, 200);
    await officer.post(`/staff/claims/${ref}/start-review`, { expected_status: 'submitted' });
    assert.equal(claim(ref).status, 'under_review');
    await officer.post(`/staff/claims/${ref}/approve`, { expected_status: 'under_review' });
    assert.equal(claim(ref).status, 'under_review', 'approval needs the confirmation box');
    await Promise.all([
      officer.post(`/staff/claims/${ref}/approve`, { expected_status: 'under_review', check_child: 'yes', check_hospital: 'yes', check_dates: 'yes', check_unplanned: 'yes' }),
      officer.post(`/staff/claims/${ref}/approve`, { expected_status: 'under_review', check_child: 'yes', check_hospital: 'yes', check_dates: 'yes', check_unplanned: 'yes' }),
    ]);
    assert.equal(claim(ref).status, 'approved');
    assert.equal(get<{ n: number }>('SELECT COUNT(*) n FROM benefits WHERE claim_id = ?', claim(ref).id)!.n, 1);
    await officer.post(`/staff/claims/${ref}/payout`, { expected_status: 'approved', simulate: 'failure' });
    assert.equal(claim(ref).status, 'approved', 'a failed payout does not mark the claim paid');
    await Promise.all([
      officer.post(`/staff/claims/${ref}/payout`, { expected_status: 'approved' }),
      officer.post(`/staff/claims/${ref}/payout`, { expected_status: 'approved' }),
    ]);
    assert.equal(claim(ref).status, 'paid');
    assert.equal(get<{ n: number }>("SELECT COUNT(*) n FROM payouts WHERE claim_id = ? AND status = 'succeeded'", claim(ref).id)!.n, 1);
    assert.equal(get<{ n: number }>("SELECT COUNT(*) n FROM fund_ledger l JOIN payouts p ON p.id = l.payout_id WHERE p.claim_id = ?", claim(ref).id)!.n, 1);
    const detail = await siti.get(`/account/claims/${ref}`);
    assert.match(detail.text, /data-timeline/);
    assert.doesNotMatch(detail.text, /Sandbox payout SBX-P-/, 'private notes stay private');
  });

  test('a second benefit inside 12 months is blocked, also when approval is forced', async () => {
    const draft = await siti.post('/account/claims/new');
    const ref2 = draft.location.split('/')[3];
    await siti.get(`/account/claims/${ref2}/edit`);
    await siti.upload(ref2, PDF, 'd.pdf', 'z1');
    await siti.post(`/account/claims/${ref2}/edit`, fields({ admission_date: addDays(today, -3), discharge_date: addDays(today, -1) }));
    await siti.post(`/account/claims/${ref2}/submit`);
    assert.equal(claim(ref2).status, 'draft', 'member cannot submit a second claim inside the window');
    run("UPDATE claims SET status = 'under_review', submitted_at = ? WHERE ref = ?", new Date().toISOString(), ref2);
    const staff = userById(get<{ id: number }>("SELECT id FROM users WHERE email = 'officer@jagakerja.demo'")!.id)!;
    assert.throws(() => staffApprove(ref2, staff, 'under_review', '', true), (e: unknown) => e instanceof ClaimError && e.code === 'rules');
    assert.equal(get<{ n: number }>('SELECT COUNT(*) n FROM benefits WHERE claim_id = ?', claim(ref2).id)!.n, 0);
  });

  test('information request loop: empty reply refused, message returns the claim to the queue', async () => {
    const k = 'JK-CL-KUMAR1';
    await kumar.get(`/account/claims/${k}`);
    await kumar.post(`/account/claims/${k}/respond`, { message: '' });
    assert.equal(claim(k).status, 'info_requested');
    await kumar.get(`/account/claims/${k}`);
    const up = await kumar.upload(k, PDF, 'full-discharge-note.pdf', 'kk1');
    assert.equal(up.json.ok, true);
    await kumar.post(`/account/claims/${k}/respond`, { message: 'Here is the full discharge note.' });
    assert.equal(claim(k).status, 'submitted');
    await officer.post(`/staff/claims/${k}/request-info`, { expected_status: 'submitted', message: '' });
    assert.equal(claim(k).status, 'submitted', 'a request needs a message for the member');
    await officer.post(`/staff/claims/${k}/start-review`, { expected_status: 'info_requested' });
    assert.equal(claim(k).status, 'submitted', 'stale action is refused');
  });

  test('review request after a decline: tracked once, original kept, and approval pays only once', async () => {
    const farah = await new Client().signIn('farah@jagakerja.demo');
    const f = 'JK-CL-FARAH1';
    await farah.get(`/account/claims/${f}`);
    await farah.post(`/account/claims/${f}/review-request`, { reason: 'The first page was missing. I have added the full note.' });
    assert.equal(claim(f).status, 'review_requested');
    await farah.post(`/account/claims/${f}/review-request`, { reason: 'again' });
    assert.equal(get<{ n: number }>('SELECT COUNT(*) n FROM claim_reviews WHERE claim_id = ?', claim(f).id)!.n, 1);
    assert.equal(get<{ original_decline_reason: string }>('SELECT original_decline_reason FROM claim_reviews WHERE claim_id = ?', claim(f).id)!.original_decline_reason, 'evidence');
    await officer.post(`/staff/claims/${f}/approve`, { expected_status: 'review_requested', check_child: 'yes', check_hospital: 'yes', check_dates: 'yes', check_unplanned: 'yes' });
    assert.equal(claim(f).status, 'review_requested', 'a review request is picked up with Start review first');
    await officer.post(`/staff/claims/${f}/start-review`, { expected_status: 'review_requested' });
    await officer.post(`/staff/claims/${f}/approve`, { expected_status: 'under_review', check_child: 'yes', check_hospital: 'yes', check_dates: 'yes', check_unplanned: 'yes', note: 'Full note received' });
    assert.equal(claim(f).status, 'approved');
    await officer.post(`/staff/claims/${f}/payout`, { expected_status: 'approved' });
    await officer.post(`/staff/claims/${f}/payout`, { expected_status: 'paid' });
    assert.equal(get<{ n: number }>('SELECT COUNT(*) n FROM payouts WHERE claim_id = ?', claim(f).id)!.n, 1);
    assert.equal(get<{ status: string }>('SELECT status FROM claim_reviews WHERE claim_id = ?', claim(f).id)!.status, 'overturned');
  });

  test('staff pages: queue, finance totals match the ledger, support and assistance', async () => {
    for (const p of ['/staff', '/staff?status=all', '/staff/finance', '/staff/support', '/staff/assistance', '/staff/claims/JK-CL-MEI001']) {
      assert.equal((await officer.get(p)).status, 200, p);
    }
    const f = financeTotals(today);
    const sum = get<{ s: number; n: number }>('SELECT COALESCE(SUM(amount_sen),0) s, COUNT(*) n FROM contributions')!;
    assert.equal(f.contributionsSen, sum.s);
    assert.equal(f.tabarruCreditsSen, sum.n * 510);
    assert.equal(f.wakalahSen, sum.n * 90);
  });
});

describe('help, appointments and reminders', () => {
  test('a helper slot cannot be double booked and a member holds one upcoming booking', async () => {
    const a = await new Client().signIn('siti@jagakerja.demo');
    const b = await new Client().signIn('kumar@jagakerja.demo');
    const slots = all<{ id: number }>('SELECT id FROM helper_slots WHERE cancelled_at IS NULL AND starts_at > ? ORDER BY starts_at', new Date().toISOString());
    await a.get('/help/assistance');
    await b.get('/help/assistance');
    await Promise.all([
      a.post('/help/appointments', { slot_id: String(slots[0].id), topic: 'claim', phone: '012-345 6789' }),
      b.post('/help/appointments', { slot_id: String(slots[0].id), topic: 'claim', phone: '013-222 3333' }),
    ]);
    assert.equal(get<{ n: number }>("SELECT COUNT(*) n FROM appointments WHERE slot_id = ? AND status = 'booked'", slots[0].id)!.n, 1);
    const who = get<{ user_id: number }>("SELECT user_id FROM appointments WHERE slot_id = ? AND status = 'booked'", slots[0].id)!.user_id;
    const winner = who === get<{ id: number }>("SELECT id FROM users WHERE email = 'siti@jagakerja.demo'")!.id ? a : b;
    await winner.get('/help/assistance');
    await winner.post('/help/appointments', { slot_id: String(slots[1].id), topic: 'claim', phone: '012-345 6789' });
    assert.equal(get<{ n: number }>("SELECT COUNT(*) n FROM appointments WHERE user_id = ? AND status = 'booked'", who)!.n, 1);
  });

  test('support message and reply are visible to the member', async () => {
    const a = await new Client().signIn('siti@jagakerja.demo');
    await a.get('/help');
    const r = await a.post('/help/messages', { category: 'general', subject: 'Question', body: 'When is my next payment due?' });
    assert.equal(r.status, 302);
    const t = get<{ ref: string }>('SELECT ref FROM tickets t JOIN users u ON u.id = t.user_id WHERE u.email = ? ORDER BY t.id DESC', 'siti@jagakerja.demo')!.ref;
    const s = await new Client().signIn('support@jagakerja.demo', 'JagaStaff2026', true);
    await s.get(`/staff/support/${t}`);
    await s.post(`/staff/support/${t}/reply`, { body: 'Your next payment is due on the date shown on your dashboard.' });
    const page = await a.get(`/help/messages/${t}`);
    assert.match(page.text, /Your next payment is due/);
    const other = await new Client().signIn('kumar@jagakerja.demo');
    assert.equal((await other.get(`/help/messages/${t}`)).status, 404);
  });

  test('reminders are created once however often the scheduler runs', async () => {
    processDueReminders(today);
    const second = processDueReminders(today);
    assert.equal(second.created, 0);
    const n = get<{ n: number }>("SELECT COUNT(*) n FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 'kumar@jagakerja.demo' AND n.kind = 'contribution_due'")!.n;
    assert.equal(n, 1);
    const k = await new Client().signIn('kumar@jagakerja.demo');
    const page = await k.get('/account/notifications');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /SMS sent|email sent|delivered/i);
  });

  test('member pages render in both languages without errors', async () => {
    const k = await new Client().signIn('kumar@jagakerja.demo');
    for (const lang of ['en', 'ms']) {
      await k.get(`/lang/${lang}?next=/account`);
      for (const p of ['/account', '/account/claims', '/account/claims/JK-CL-KUMAR1', '/account/payments', '/account/certificate', '/account/calendar',
        '/account/calendar?view=calendar', '/account/profile', '/account/notifications', '/help', '/help/assistance', '/account/hospital']) {
        const r = await k.get(p);
        assert.equal(r.status, 200, `${lang} ${p}`);
        assert.doesNotMatch(r.text, /undefined|\[object Object\]|NaN/, `${lang} ${p}`);
      }
    }
  });
});
