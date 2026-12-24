// Member | Operator views, practice roles and private practice workspaces.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Server } from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-practice-'));
process.env.JK_DB = path.join(dir, 'test.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'demo';

const { createApp } = await import('../src/app.ts');
const { closeDb, get, all, withDb } = await import('../src/db.ts');
const { resetDemo } = await import('../src/seed.ts');
const { todayMY } = await import('../src/dates.ts');
const { workspaceDb, deleteExpiredGuests, closeWorkspaces } = await import('../src/services/workspaces.ts');

let server: Server;
let base = '';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
void PNG;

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


const REF = 'JK-CL-KUMAR1';
const eventsIn = async (wsId: string | null) => {
  const q = () => get<{ n: number }>('SELECT COUNT(*) AS n FROM claim_events e JOIN claims c ON c.id = e.claim_id WHERE c.ref = ?', REF)!.n;
  return wsId ? withDb(await workspaceDb(wsId), q) : q();
};
const workspaces = () => all<{ id: string; owner_user_id: number | null; guest_hash: string | null }>('SELECT id, owner_user_id, guest_hash FROM workspaces ORDER BY created_at');

before(async () => {
  await resetDemo(todayMY());
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); closeWorkspaces(); closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('lecturer demo (guest)', () => {
  const a = new Client(), b = new Client();
  let wsA = '';

  test('starts as the demo family without signing up', async () => {
    await a.get('/');
    const r = await a.get('/try-demo');
    assert.equal(r.location, '/account');
    const home = await a.get('/account');
    assert.equal(home.status, 200);
    assert.match(home.text, /Demo family · Siti/);
    assert.match(home.text, /Practice workspace: fictional records only/);
    assert.match(home.text, /Guest demo: your progress is kept until/);
    wsA = workspaces().at(-1)!.id;
  });

  test('switches to Operator as claims officer and acts only inside its own workspace', async () => {
    const before = await eventsIn(null);
    const r = await a.post('/practice/view', { view: 'operator', role: 'officer' });
    assert.equal(r.location, '/staff');
    const q = await a.get('/staff');
    assert.equal(q.status, 200);
    assert.match(q.text, /Nurul Huda · Claims officer/);
    await a.get(`/staff/claims/${REF}`);
    const n = await a.post(`/staff/claims/${REF}/note`, { note: 'Practice note' });
    assert.equal(n.status, 302);
    assert.equal(await eventsIn(wsA), (await eventsIn(null)) + 1, 'the note lands in the guest workspace');
    assert.equal(await eventsIn(null), before, 'the real database is untouched');
  });

  test('a second guest gets a separate workspace and cannot see the first one', async () => {
    await b.get('/try-demo');
    const wsB = workspaces().at(-1)!.id;
    assert.notEqual(wsB, wsA);
    assert.equal(await eventsIn(wsB), await eventsIn(null));
  });

  test('practice roles are restricted: support cannot open claims or evidence', async () => {
    await a.post('/practice/view', { view: 'operator', role: 'support' });
    assert.equal((await a.get(`/staff/claims/${REF}`)).status, 403);
    assert.equal((await a.get('/staff/finance')).status, 403);
    assert.equal((await a.get('/staff/support')).status, 200);
    const pid = withDb(await workspaceDb(wsA), () => get<{ public_id: string }>('SELECT f.public_id FROM files f LIMIT 1'))?.public_id;
    if (pid) assert.equal((await a.get(`/files/${pid}`)).status, 404);
  });

  test('finance can pay but not approve; manager is read-only', async () => {
    await a.post('/practice/view', { view: 'operator', role: 'finance' });
    assert.equal((await a.get('/staff/finance')).status, 200);
    assert.equal((await a.post(`/staff/claims/${REF}/approve`, { check_child: 'yes', check_hospital: 'yes', check_dates: 'yes', check_unplanned: 'yes' })).status, 403);
    await a.post('/practice/view', { view: 'operator', role: 'manager' });
    assert.equal((await a.get('/staff')).status, 200);
    assert.equal((await a.post(`/staff/claims/${REF}/note`, { note: 'x' })).status, 403);
  });

  test('the real staff workspace still needs the real staff sign-in', async () => {
    const r = await a.get('/staff/sign-in');
    assert.equal(r.status, 200);
    const bad = await a.post('/staff/sign-in', { email: 'officer@jagakerja.demo', password: 'wrong' });
    assert.equal(bad.status, 400);
  });

  test('saving the demo moves the workspace into a new account, never into an existing one', async () => {
    await a.get('/join/account?save=1');
    const r = await a.post('/join/account', { start_view: 'member', name: 'Lecturer Test', email: 'lecturer.test@example.com', password: 'longpassword1', password2: 'longpassword1', save_demo: '1' });
    assert.equal(r.status, 302);
    const row = workspaces().find((w) => w.id === wsA)!;
    assert.ok(row.owner_user_id, 'workspace now belongs to the account');
    assert.equal(row.guest_hash, null);
    const home = await a.get('/account');
    assert.match(home.text, /Demo family · Siti/);
    assert.match(home.text, /Return to my profile/);
  });
});

describe('accounts that start as Operator', () => {
  const c = new Client();
  test('sign up as Operator, act, sign out and come back to the same workspace', async () => {
    await c.get('/join/account');
    const r = await c.post('/join/account', { start_view: 'operator', name: 'Op Tester', email: 'op.tester@gmail.com', password: 'longpassword1', password2: 'longpassword1' });
    assert.equal(r.location, '/staff');
    assert.equal((await c.get('/staff')).status, 200);
    await c.get(`/staff/claims/${REF}`);
    await c.post(`/staff/claims/${REF}/note`, { note: 'Saved work' });
    const ws = workspaces().find((w) => w.owner_user_id === get<{ id: number }>("SELECT id FROM users WHERE email = 'op.tester@gmail.com'")!.id)!.id;
    const n = await eventsIn(ws);
    await c.post('/sign-out');
    await c.get('/sign-in');
    const again = await c.post('/sign-in', { email: 'op.tester@gmail.com', password: 'longpassword1' });
    assert.equal(again.location, '/staff', 'returns to the last view');
    assert.equal(await eventsIn(ws), n, 'work is still there');
  });

  test('switching to Member shows the personal account, not the demo family', async () => {
    await c.get('/staff');
    const r = await c.post('/practice/view', { view: 'member' });
    assert.equal(r.location, '/account');
    const home = await c.get('/account');
    assert.ok(home.status === 302 || home.status === 200);
    assert.doesNotMatch(home.text, /Demo family · Siti/);
  });
});

describe('legacy demo accounts and clean-up', () => {
  test('daily-reset demo members still sign in to the real database', async () => {
    const s = new Client();
    await s.signIn('siti@jagakerja.demo');
    const home = await s.get('/account');
    assert.doesNotMatch(home.text, /Practice workspace/);
  });
  test('expired guest workspaces are removed', async () => {
    const { run } = await import('../src/db.ts');
    run("UPDATE workspaces SET expires_at = '2000-01-01T00:00:00Z' WHERE guest_hash IS NOT NULL");
    assert.ok((await deleteExpiredGuests()) >= 1);
    assert.equal(all("SELECT id FROM workspaces WHERE guest_hash IS NOT NULL").length, 0);
  });
});
