// Fund health, practice Qard and the sustainability simulator.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Server } from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-fund-'));
process.env.JK_DB = path.join(dir, 'test.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'demo';

const { createApp } = await import('../src/app.ts');
const { closeDb, withDb, get } = await import('../src/db.ts');
const { resetDemo } = await import('../src/seed.ts');
const { todayMY } = await import('../src/dates.ts');
const { workspaceDb, closeWorkspaces } = await import('../src/services/workspaces.ts');
const { simulate, parseSim, SIM_DEFAULTS, parseRm, fundHealth } = await import('../src/services/fund.ts');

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

describe('sustainability simulator', () => {
  test('defaults give the documented figures', () => {
    const s = simulate(SIM_DEFAULTS);
    assert.equal(s.contributionsSen, 216_000_00);
    assert.equal(s.fundSen, 183_600_00);
    assert.equal(s.feesSen, 32_400_00);
    assert.equal(s.capacity, 734);
    const want: Record<number, [number, number, number]> = { 5: [150, 37_500_00, 146_100_00], 10: [300, 75_000_00, 108_600_00], 15: [450, 112_500_00, 71_100_00],
      20: [600, 150_000_00, 33_600_00], 25: [750, 187_500_00, -3_900_00], 30: [900, 225_000_00, -41_400_00] };
    for (const r of s.rows) assert.deepEqual([r.claims, r.payoutSen, r.resultSen], want[r.rate], `row ${r.rate}%`);
  });
  test('rejects bad input and keeps defaults; zero benefit cannot divide by zero', () => {
    const p = parseSim({ households: '-5', months: '13', contribution: 'abc', tabarruPct: '101', benefit: '0', claimRate: '200' });
    assert.equal(p.errors.length, 6);
    assert.deepEqual(p.input, SIM_DEFAULTS);
    assert.equal(simulate({ ...SIM_DEFAULTS, benefitSen: 0 }).capacity, 0);
    assert.equal(parseRm('117.40'), 11740);
    assert.equal(parseRm('1.234'), null);
  });
  test('page shows the 25% deficit and never changes stored data', async () => {
    const c = new Client(); await c.signIn('officer@jagakerja.demo', 'JagaStaff2026', true);
    const before = get<{ n: number }>('SELECT COUNT(*) AS n FROM fund_ledger')!.n;
    const r = await c.get('/staff/simulator?claimRate=25');
    assert.equal(r.status, 200);
    assert.match(r.text, /RM216,000/); assert.match(r.text, /−RM3,900/);
    assert.equal((await c.get('/staff/simulator?households=0')).status, 200);
    assert.equal(get<{ n: number }>('SELECT COUNT(*) AS n FROM fund_ledger')!.n, before);
  });
});

describe('practice Qard workflow', () => {
  const c = new Client();
  let ws = '';
  const health = async () => withDb(await workspaceDb(ws), () => fundHealth(todayMY()));
  const ref = async () => withDb(await workspaceDb(ws), () => get<{ ref: string }>('SELECT ref FROM qard ORDER BY id DESC LIMIT 1')!.ref);
  const as = async (role: string) => { await c.get('/'); await c.post('/practice/view', { view: 'operator', role }); await c.get('/staff/simulator'); };

  test('finance requests, manager approves without adding cash, finance disburses once', async () => {
    await c.get('/try-demo');
    ws = get<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at DESC LIMIT 1')!.id;
    const h0 = await health();
    await as('finance');
    assert.equal((await c.get('/staff/fund')).status, 200);
    await c.get('/staff/fund');
    assert.equal((await c.post('/staff/fund/qard', { amount: '117.40', purpose: 'Shortfall' })).status, 302);
    const q = await ref();
    assert.equal((await c.post(`/staff/fund/qard/${q}/approve`, {})).status, 403, 'finance cannot approve');
    await as('manager');
    await c.get('/staff/fund');
    await c.post(`/staff/fund/qard/${q}/approve`, { note: 'ok' });
    assert.equal((await health()).closingSen, h0.closingSen, 'approval adds no cash');
    assert.equal((await c.post(`/staff/fund/qard/${q}/disburse`, {})).status, 403, 'manager cannot disburse');
    await as('finance');
    await c.get('/staff/fund');
    await c.post(`/staff/fund/qard/${q}/disburse`, {});
    const h1 = await health();
    assert.equal(h1.closingSen, h0.closingSen + 11740);
    assert.equal(h1.contributionsSen, h0.contributionsSen, 'borrowed cash is not income');
    assert.equal(h1.outstandingQardSen, 11740);
    await c.get('/staff/fund');
    await c.post(`/staff/fund/qard/${q}/disburse`, {});
    assert.equal((await health()).closingSen, h1.closingSen, 'no duplicate disbursement');
  });

  test('repayment cannot exceed what is outstanding', async () => {
    const q = await ref();
    await c.get('/staff/fund');
    await c.post(`/staff/fund/qard/${q}/repay`, { amount: '200.00' });
    assert.equal((await health()).outstandingQardSen, 11740);
  });

  test('support cannot open the fund; manager home is read-only and has the audit log', async () => {
    await as('support');
    assert.equal((await c.get('/staff/fund')).status, 403);
    await as('manager');
    const m = await c.get('/staff/manager');
    assert.equal(m.status, 200);
    assert.match(m.text, /qard disbursed/);
    assert.match(m.text, /Simulated separation of duties/);
  });

  test('the real database has no practice Qard', () => {
    assert.equal(get<{ n: number }>('SELECT COUNT(*) AS n FROM qard')!.n, 0);
  });
});
