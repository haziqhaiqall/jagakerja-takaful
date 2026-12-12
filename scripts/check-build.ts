// Build check: loads every module, runs migrations on a throwaway database and renders key pages.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-build-'));
process.env.JK_DB = path.join(dir, 'build.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'test';

const { createApp } = await import('../src/app.ts');
const { closeDb } = await import('../src/db.ts');
const app = createApp();
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const port = (server.address() as { port: number }).port;
let failed = 0;
for (const p of ['/', '/plan', '/how-to-claim', '/help', '/sign-in', '/join/eligibility', '/staff/sign-in', '/css/site.css', '/js/app.js']) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`);
  if (res.status !== 200) { failed++; console.error(`FAIL ${p} -> ${res.status}`); } else console.log(`ok   ${p}`);
}
server.close();
closeDb();
fs.rmSync(dir, { recursive: true, force: true });
if (failed) { console.error(`${failed} page(s) failed`); process.exit(1); }
console.log('Build check passed.');
