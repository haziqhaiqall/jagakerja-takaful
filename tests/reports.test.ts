// Fund health, practice Qard and the sustainability simulator.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Server } from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-reports-'));
process.env.JK_DB = path.join(dir, 'test.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'demo';

const { createApp } = await import('../src/app.ts');
const { closeDb, get } = await import('../src/db.ts');
const { resetDemo } = await import('../src/seed.ts');
const { todayMY } = await import('../src/dates.ts');
const { closeWorkspaces } = await import('../src/services/workspaces.ts');
const { run } = await import('../src/db.ts');
const { riskFlags } = await import('../src/services/risk.ts');
const { claimByRef } = await import('../src/services/claims.ts');
const { toCsv } = await import('../src/services/reports.ts');

let server: Server;
let base = '';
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


before(async () => {
  await resetDemo(todayMY());
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); closeWorkspaces(); closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('risk flags', () => {
  test('a second claim over the same days is flagged as a possible duplicate, with the reason', () => {
    const k = claimByRef('JK-CL-KUMAR1')!;
    run(`INSERT INTO claims (ref, member_id, child_id, status, admission_date, discharge_date, submitted_at, created_at, updated_at)
         VALUES ('JK-CL-DUP001', ?, ?, 'submitted', ?, ?, ?, ?, ?)`, k.member_id, k.child_id, k.admission_date, k.discharge_date, k.submitted_at ?? '2026-01-01', '2026-01-01', '2026-01-01');
    const flags = riskFlags(claimByRef('JK-CL-DUP001')!);
    const dup = flags.find((f) => f.id === 'duplicate');
    assert.ok(dup, 'duplicate flagged');
    assert.match(dup!.reason, /JK-CL-KUMAR1/);
    assert.ok(flags.some((f) => f.id === 'evidence'), 'no document attached');
  });
  test('reversed dates and a different child are flagged', () => {
    run("UPDATE claims SET admission_date = '2026-03-10', discharge_date = '2026-03-08', child_id = NULL WHERE ref = 'JK-CL-DUP001'");
    const ids = riskFlags(claimByRef('JK-CL-DUP001')!).map((f) => f.id);
    assert.ok(ids.includes('dates')); assert.ok(ids.includes('child'));
    run("DELETE FROM claims WHERE ref = 'JK-CL-DUP001'");
  });
  test('the claim page shows flags without deciding anything', async () => {
    const c = new Client(); await c.signIn('officer@jagakerja.demo', 'JagaStaff2026', true);
    const r = await c.get('/staff/claims/JK-CL-KUMAR1');
    assert.match(r.text, /Risk flags/);
    assert.equal(claimByRef('JK-CL-KUMAR1')!.status, 'info_requested');
  });
});

describe('reports', () => {
  test('CSV is marked as demo data and neutralises spreadsheet formulas', () => {
    const csv = toCsv({ title: 'T', columns: ['A'], rows: [['=HYPERLINK("x")'], ['-1+2'], ['ok, "quoted"']] }, '2026-01-01', '2026-12-31', 'now');
    assert.match(csv, /DEMONSTRATION DATA/);
    assert.match(csv, /Date range: 2026-01-01 to 2026-12-31/);
    assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
    assert.match(csv, /'-1\+2/);
    assert.match(csv, /"ok, ""quoted"""/);
  });
  test('real staff can download every report as CSV and PDF', async () => {
    const c = new Client(); await c.signIn('officer@jagakerja.demo', 'JagaStaff2026', true);
    assert.equal((await c.get('/staff/reports')).status, 200);
    for (const k of ['contributions', 'payouts', 'reasons', 'processing', 'qard', 'fees', 'support', 'audit']) {
      const csv = await c.get(`/staff/reports/${k}.csv`);
      assert.equal(csv.status, 200, k);
      assert.match(csv.text, /DEMONSTRATION/);
      const pdf = await c.get(`/staff/reports/${k}.pdf?from=2026-01-01&to=2027-12-31`);
      assert.equal(pdf.status, 200, k);
      assert.ok(pdf.text.startsWith('%PDF'));
    }
    assert.equal((await c.get('/staff/reports/nothing.csv')).status, 404);
  });
  test('support exports leave out message text and private notes', async () => {
    const c = new Client(); await c.signIn('officer@jagakerja.demo', 'JagaStaff2026', true);
    const msg = get<{ body: string }>('SELECT body FROM ticket_messages ORDER BY id LIMIT 1');
    const csv = (await c.get('/staff/reports/support.csv')).text;
    if (msg) assert.ok(!csv.includes(msg.body.slice(0, 30)));
    const note = get<{ private_note: string }>('SELECT private_note FROM claim_events WHERE private_note IS NOT NULL LIMIT 1');
    for (const k of ['reasons', 'processing', 'audit']) if (note) assert.ok(!(await c.get(`/staff/reports/${k}.csv`)).text.includes(note.private_note));
  });
  test('practice roles only get their own reports', async () => {
    const c = new Client();
    await c.get('/try-demo'); await c.get('/');
    await c.post('/practice/view', { view: 'operator', role: 'support' });
    assert.equal((await c.get('/staff/reports/support.csv')).status, 200);
    assert.equal((await c.get('/staff/reports/contributions.csv')).status, 403);
    const page = await c.get('/staff/reports');
    assert.doesNotMatch(page.text, /Operator fees \(Wakalah\)/);
  });
});

describe('staff pages in Malay', () => {
  test('every staff page renders in Bahasa Melayu after switching language', async () => {
    const c = new Client(); await c.signIn('officer@jagakerja.demo', 'JagaStaff2026', true);
    await c.get('/lang/ms');
    const expect: Record<string, RegExp> = {
      '/staff': /Senarai tuntutan/, '/staff/claims/JK-CL-KUMAR1': /Bendera risiko/, '/staff/finance': /Sumbangan diterima/,
      '/staff/fund': /Kesihatan dana &amp; Qard/, '/staff/simulator': /Simulator kemampanan/, '/staff/manager': /Perlu perhatian/,
      '/staff/reports': /Guna tarikh ini/, '/staff/support': /Peti sokongan/, '/staff/assistance': /Cipta slot/,
    };
    for (const [p, re] of Object.entries(expect)) {
      const r = await c.get(p);
      assert.equal(r.status, 200, p);
      assert.match(r.text, re, p);
    }
    await c.get('/lang/en');
    assert.match((await c.get('/staff')).text, /Claims queue/);
  });
});
