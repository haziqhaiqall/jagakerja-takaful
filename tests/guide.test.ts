// Fund health, practice Qard and the sustainability simulator.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Server } from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-guide-'));
process.env.JK_DB = path.join(dir, 'test.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'demo';

const { createApp } = await import('../src/app.ts');
const { closeDb, withDb, get } = await import('../src/db.ts');
const { resetDemo } = await import('../src/seed.ts');
const { todayMY } = await import('../src/dates.ts');
const { workspaceDb, closeWorkspaces } = await import('../src/services/workspaces.ts');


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

describe('Guide me walkthrough', () => {
  const c = new Client();
  let ws = '';
  const sitiClaims = async () => withDb(await workspaceDb(ws), () => get<{ n: number }>("SELECT COUNT(*) AS n FROM claims c JOIN members m ON m.id = c.member_id JOIN users u ON u.id = m.user_id WHERE u.email = 'siti@jagakerja.demo'")!.n);
  const status = async (ref: string) => withDb(await workspaceDb(ws), () => get<{ status: string }>('SELECT status FROM claims WHERE ref = ?', ref)!.status);
  let ref = '';

  test('starts without sign-up on a prefilled draft with the sample document, declaration left to the lecturer', async () => {
    await c.get('/');
    const r = await c.get('/try-demo?guide=1');
    const m = /^\/account\/claims\/(JK-CL-[A-Z0-9]+)\/edit$/.exec(r.location);
    assert.ok(m, r.location);
    ref = m![1];
    ws = get<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at DESC LIMIT 1')!.id;
    const draft = await withDb(await workspaceDb(ws), () => get<{ hospital_name: string; declaration_accepted_at: string | null; d: number }>(
      'SELECT c.hospital_name, c.declaration_accepted_at, (SELECT COUNT(*) FROM claim_documents d WHERE d.claim_id = c.id) AS d FROM claims c WHERE ref = ?', ref)!);
    assert.equal(draft.hospital_name, 'Hospital Seri Mutiara');
    assert.equal(draft.declaration_accepted_at, null);
    assert.equal(draft.d, 1);
    const page = await c.get(r.location);
    assert.match(page.text, /Step 1 of 5/);
    assert.match(page.text, new RegExp(ref));
  });

  test('member submits, officer approves, finance pays, member sees Paid with the next benefit date', async () => {
    await c.get(`/account/claims/${ref}/edit`);
    // Post the whole form as a browser would: the prefilled values plus the ticked declaration.
    const f0 = await withDb(await workspaceDb(ws), () => get<Record<string, string | number | null>>(
      'SELECT child_id, hospital_name, hospital_type, admission_date, discharge_date, admission_kind, circumstances, work_impact FROM claims WHERE ref = ?', ref)!);
    const form = Object.fromEntries(Object.entries(f0).map(([k, v]) => [k, String(v ?? '')]));
    await c.post(`/account/claims/${ref}/edit`, { ...form, declaration: 'on', action: 'review' });
    await c.get(`/account/claims/${ref}/review`);
    await c.post(`/account/claims/${ref}/submit`);
    assert.equal(await status(ref), 'submitted');
    const o = await c.post('/practice/guide/step', { to: '1' });
    assert.equal(o.location, `/staff/claims/${ref}`);
    let p = await c.get(o.location);
    assert.match(p.text, /Nurul Huda · Claims officer/);
    await c.post(`/staff/claims/${ref}/start-review`, { expected_status: 'submitted' });
    await c.get(o.location);
    await c.post(`/staff/claims/${ref}/approve`, { expected_status: 'under_review', check_child: 'yes', check_hospital: 'yes', check_dates: 'yes', check_unplanned: 'yes' });
    assert.equal(await status(ref), 'approved');
    await c.get(o.location);
    const f = await c.post('/practice/guide/step', { to: '2' });
    p = await c.get(f.location);
    assert.match(p.text, /Farid Osman · Finance/);
    assert.match(p.text, /Fund shortfall/, 'the deficit stays visible');
    await c.post(`/staff/claims/${ref}/payout`, { expected_status: 'approved', simulate: 'success' });
    assert.equal(await status(ref), 'paid');
    await c.get(f.location);
    const m = await c.post('/practice/guide/step', { to: '3' });
    p = await c.get(m.location);
    assert.match(p.text, /Benefit available again/);
    assert.match(p.text, /Step 4 of 5/);
  });

  test('restart and repeat never create a second Siti claim', async () => {
    await c.get('/account');
    await c.post('/practice/guide/start');
    await c.get('/account');
    await c.post('/practice/guide/step', { to: '0' });
    assert.equal(await sitiClaims(), 1);
  });

  test('after a practice reset the guide recovers instead of a dead end', async () => {
    await c.get('/practice/reset');
    await c.post('/practice/reset');
    await c.get('/account');
    const r = await c.post('/practice/guide/step', { to: '1' });
    assert.match(r.location, /^\/staff\/claims\/JK-CL-/);
    assert.equal(await sitiClaims(), 1);
  });

  test('shortcuts open real records in the right role, and Skip closes the guide', async () => {
    await c.get('/account');
    const s = await c.post('/practice/guide/shortcut', { key: 'kumar' });
    assert.equal(s.location, '/staff/claims/JK-CL-KUMAR1');
    assert.equal((await c.get(s.location)).status, 200);
    await c.post('/practice/guide/stop', { back: '/staff' });
    assert.doesNotMatch((await c.get('/staff')).text, /Step \d of 5/);
  });

  test('the real database is untouched', () => {
    assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM claims c JOIN members m ON m.id = c.member_id JOIN users u ON u.id = m.user_id WHERE u.email = 'siti@jagakerja.demo'")!.n, 0);
  });
});
