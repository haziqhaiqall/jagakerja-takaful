// Stage 7: structured assessment, escalation, ticket assignment, reply templates, needs-reply count.
// Fund health, practice Qard and the sustainability simulator.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Server } from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-stage7-'));
process.env.JK_DB = path.join(dir, 'test.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'demo';

const { createApp } = await import('../src/app.ts');
const { closeDb, get } = await import('../src/db.ts');
const { resetDemo } = await import('../src/seed.ts');
const { todayMY } = await import('../src/dates.ts');
const { closeWorkspaces } = await import('../src/services/workspaces.ts');
const { run } = await import('../src/db.ts');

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

const officer = new Client();
const REF = 'JK-CL-KUMAR1';
const ALL4 = { check_child: 'yes', check_hospital: 'yes', check_dates: 'yes', check_unplanned: 'yes' };

describe('structured assessment and escalation', () => {
  test('approval is refused until all four checks are ticked', async () => {
    await officer.signIn('officer@jagakerja.demo', 'JagaStaff2026', true);
    run("UPDATE claims SET status = 'under_review' WHERE ref = ?", REF);
    await officer.get(`/staff/claims/${REF}`);
    await officer.post(`/staff/claims/${REF}/approve`, { expected_status: 'under_review', check_child: 'yes', check_hospital: 'yes', check_dates: 'yes' });
    assert.match((await officer.get(`/staff/claims/${REF}`)).text, /Tick all four assessment checks/);
    assert.equal(get<{ status: string }>('SELECT status FROM claims WHERE ref = ?', REF)!.status, 'under_review');
  });

  test('escalation needs a note, shows on the manager overview, and happens once', async () => {
    await officer.post(`/staff/claims/${REF}/escalate`, { note: '' });
    assert.equal(get<{ e: string | null }>('SELECT escalated_at AS e FROM claims WHERE ref = ?', REF)!.e, null);
    await officer.get(`/staff/claims/${REF}`);
    await officer.post(`/staff/claims/${REF}/escalate`, { note: 'Member says the discharge note is lost. Please advise.' });
    const mgr = (await officer.get('/staff/manager')).text;
    assert.match(mgr, /Escalated by officer:.*JK-CL-KUMAR1/s);
    assert.match(mgr, /discharge note is lost/);
    assert.match((await officer.get(`/staff/claims/${REF}`)).text, /Escalated to manager/);
    await officer.post(`/staff/claims/${REF}/escalate`, { note: 'again' });
    assert.equal(get<{ n: string }>('SELECT escalation_note AS n FROM claims WHERE ref = ?', REF)!.n, 'Member says the discharge note is lost. Please advise.');
  });

  test('with all four ticked the claim is approved and leaves the escalation list', async () => {
    await officer.get(`/staff/claims/${REF}`);
    await officer.post(`/staff/claims/${REF}/approve`, { expected_status: 'under_review', ...ALL4 });
    assert.equal(get<{ status: string }>('SELECT status FROM claims WHERE ref = ?', REF)!.status, 'approved');
    assert.doesNotMatch((await officer.get('/staff/manager')).text, /Escalated by officer:/);
  });
});

describe('support inbox', () => {
  test('assign to me, reply templates and the needs-reply count', async () => {
    const s = new Client(); await s.signIn('support@jagakerja.demo', 'JagaStaff2026', true);
    const tk = (await s.get('/staff/support/JK-T-KUMAR1')).text;
    assert.match(tk, /Start from a template/);
    assert.match(tk, /Dokumen discaj diperlukan/);
    assert.doesNotMatch(tk, /<span class="badge-count"/, 'no open member tickets yet');
    await s.post('/staff/support/JK-T-KUMAR1/assign', {});
    assert.match((await s.get('/staff/support')).text, /Assigned: Daniel Wong/);
    run("UPDATE tickets SET status = 'open' WHERE ref = 'JK-T-KUMAR1'");
    assert.match((await s.get('/staff/support')).text, /<span class="badge-count" aria-hidden="true">1<\/span>/);
  });
});
