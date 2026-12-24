// Stage 9: automatic accessibility checks on every main page, in both languages.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Server } from 'node:http';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-a11y-'));
process.env.JK_DB = path.join(dir, 'test.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'demo';

const { createApp } = await import('../src/app.ts');
const { closeDb } = await import('../src/db.ts');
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
}


before(async () => {
  await resetDemo(todayMY());
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server.close(); closeWorkspaces(); closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });

/** Problems a screen-reader or keyboard user would hit, found from the HTML alone. */
function problems(html: string): string[] {
  const out: string[] = [];
  if (!/<html lang="(en-MY|ms)"/.test(html)) out.push('missing html lang');
  const h1 = (html.match(/<h1[\s>]/g) ?? []).length;
  if (h1 !== 1) out.push(`${h1} <h1> elements`);
  for (const m of html.matchAll(/<img\b[^>]*>/g)) if (!/\balt="/.test(m[0])) out.push(`img without alt: ${m[0].slice(0, 80)}`);
  // Label ranges, so inputs wrapped in a <label> count as labelled.
  const labels = [...html.matchAll(/<label\b[^>]*>[\s\S]*?<\/label>/g)].map((m) => [m.index!, m.index! + m[0].length]);
  const forIds = new Set([...html.matchAll(/<label\b[^>]*\bfor="([^"]+)"/g)].map((m) => m[1]));
  for (const m of html.matchAll(/<(input|select|textarea)\b[^>]*>/g)) {
    const tag = m[0];
    if (/type="(hidden|submit|button)"/.test(tag)) continue;
    const id = /\bid="([^"]+)"/.exec(tag)?.[1];
    const ok = /aria-label(ledby)?="[^"]+"/.test(tag) || (id && forIds.has(id)) || labels.some(([a, b]) => m.index! > a && m.index! < b);
    if (!ok) out.push(`unlabelled ${m[1]}: ${tag.slice(0, 100)}`);
  }
  for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
    if (!m[2].replace(/<[^>]+>/g, '').trim() && !/aria-label="[^"]+"/.test(m[1])) out.push(`button without a name: ${m[0].slice(0, 80)}`);
  }
  return out;
}

const PUBLIC = ['/', '/plan', '/how-to-claim', '/help', '/sign-in', '/join/account', '/forgot-password', '/staff/sign-in'];
const MEMBER = ['/account', '/account/claims', '/account/payments', '/account/calendar', '/account/hospital', '/account/profile', '/account/notifications', '/account/password', '/account/claims/JK-CL-KUMAR1'];
const STAFF = ['/staff', '/staff/claims/JK-CL-FARAH2', '/staff/claims/JK-CL-KUMAR1', '/staff/finance', '/staff/fund', '/staff/simulator', '/staff/manager', '/staff/reports', '/staff/support', '/staff/support/JK-T-KUMAR1', '/staff/assistance'];

describe('accessibility basics', () => {
  for (const lang of ['en', 'ms']) {
    test(`public, member and staff pages (${lang})`, async () => {
      const found: string[] = [];
      const check = async (c: Client, pages: string[]) => {
        await c.get(`/lang/${lang}`);
        for (const p of pages) {
          const r = await c.get(p);
          if (r.status !== 200) { found.push(`${p}: status ${r.status}`); continue; }
          for (const x of problems(r.text)) found.push(`${p}: ${x}`);
        }
      };
      await check(new Client(), PUBLIC);
      await check(await new Client().signIn('kumar@jagakerja.demo'), MEMBER);
      await check(await new Client().signIn('officer@jagakerja.demo', 'JagaStaff2026', true), STAFF);
      assert.deepEqual(found, []);
    });
  }
});

test('the checker itself catches broken markup', () => {
  const bad = problems('<html lang="en-MY"><h1>A</h1><h1>B</h1><input name="q"><img src="x.png"><button></button><label class="check"><input type="checkbox"> ok</label>');
  assert.equal(bad.length, 4, bad.join(' | '));
  assert.deepEqual(problems('<html lang="ms"><h1>A</h1><label for="f-q">Q</label><input id="f-q"><img src="x" alt=""><button>Go</button>'), []);
});
