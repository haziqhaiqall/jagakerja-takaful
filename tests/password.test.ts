// Fund health, practice Qard and the sustainability simulator.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Server } from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-password-'));
process.env.JK_DB = path.join(dir, 'test.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'demo';
process.env.JK_MAIL_PREVIEW = '1';

const { createApp } = await import('../src/app.ts');
const { closeDb, get, run } = await import('../src/db.ts');
const { resetDemo } = await import('../src/seed.ts');
const { todayMY } = await import('../src/dates.ts');
const { closeWorkspaces } = await import('../src/services/workspaces.ts');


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

const EMAIL = 'reset.tester@gmail.com';
const linkFromPreview = () => /\/reset-password\/[A-Za-z0-9_-]+/.exec(get<{ body: string }>('SELECT body FROM mail_preview ORDER BY id DESC LIMIT 1')!.body)![0];

describe('forgot password', () => {
  const a = new Client();
  test('sign up a real account', async () => {
    await a.get('/join/account');
    const r = await a.post('/join/account', { start_view: 'member', name: 'Reset Tester', email: EMAIL, password: 'firstpass1', password2: 'firstpass1' });
    assert.equal(r.status, 302);
  });

  test('the answer is the same for unknown emails, and only real accounts get a link', async () => {
    const c = new Client();
    await c.get('/forgot-password');
    const unknown = await c.post('/forgot-password', { email: 'nobody@example.com' });
    await c.get('/forgot-password');
    const demo = await c.post('/forgot-password', { email: 'siti@jagakerja.demo' });
    assert.equal(get<{ n: number }>('SELECT COUNT(*) AS n FROM mail_preview')!.n, 0);
    await c.get('/forgot-password');
    const real = await c.post('/forgot-password', { email: EMAIL });
    assert.equal(unknown.text.replace(/data-csrf="[^"]+"|name="_csrf" value="[^"]+"/g, ''), real.text.replace(/data-csrf="[^"]+"|name="_csrf" value="[^"]+"/g, ''));
    assert.match(real.text, /nothing was emailed/);
    assert.equal(demo.status, 200);
    assert.equal(get<{ n: number }>('SELECT COUNT(*) AS n FROM mail_preview')!.n, 1);
  });

  test('the link works once, signs out other sessions, and the new password works', async () => {
    const link = linkFromPreview();
    const c = new Client();
    assert.equal((await c.get(link)).status, 200);
    const short = await c.post(link, { password: 'short', password2: 'short' });
    assert.equal(short.status, 400);
    const ok = await c.post(link, { password: 'secondpass2', password2: 'secondpass2' });
    assert.equal(ok.location, '/sign-in');
    assert.equal((await a.get('/account')).status, 302, 'the other session was signed out');
    assert.equal((await c.get(link)).status, 410, 'single use');
    await c.get('/sign-in');
    assert.equal((await c.post('/sign-in', { email: EMAIL, password: 'secondpass2' })).status, 302);
  });

  test('an expired link is refused, and a newer link replaces an older one', async () => {
    const c = new Client();
    await c.get('/forgot-password'); await c.post('/forgot-password', { email: EMAIL });
    const first = linkFromPreview();
    await c.get('/forgot-password'); await c.post('/forgot-password', { email: EMAIL });
    const second = linkFromPreview();
    assert.equal((await c.get(first)).status, 410);
    run("UPDATE password_resets SET expires_at = '2000-01-01T00:00:00Z' WHERE used_at IS NULL");
    assert.equal((await c.get(second)).status, 410);
  });
});

describe('change password', () => {
  test('needs the current password; sample accounts cannot change theirs', async () => {
    const c = new Client();
    await c.get('/sign-in'); await c.post('/sign-in', { email: EMAIL, password: 'secondpass2' });
    await c.get('/account/password');
    assert.equal((await c.post('/account/password', { current: 'wrong', password: 'thirdpass33', password2: 'thirdpass33' })).status, 400);
    await c.get('/account/password');
    assert.equal((await c.post('/account/password', { current: 'secondpass2', password: 'thirdpass33', password2: 'thirdpass33' })).location, '/account/profile');
    const s = new Client(); await s.signIn('siti@jagakerja.demo');
    assert.match((await s.get('/account/password')).text, /shared sample account/);
  });
});
