// Stage 8: the teaching cases each show the one point they are meant to teach.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-stage8-'));
process.env.JK_DB = path.join(dir, 'test.db');
process.env.JK_UPLOADS = path.join(dir, 'uploads');
process.env.APP_ENV = 'demo';

const { closeDb } = await import('../src/db.ts');
const { resetDemo } = await import('../src/seed.ts');
const { todayMY } = await import('../src/dates.ts');
const { claimByRef, ruleChecks } = await import('../src/services/claims.ts');
const { riskFlags } = await import('../src/services/risk.ts');
const { financeTotals } = await import('../src/services/finance.ts');

before(async () => { await resetDemo(todayMY()); });
after(() => closeDb());

const failing = (ref: string) => ruleChecks(claimByRef(ref)!).filter((i) => !i.ok).map((i) => i.id);
const flags = (ref: string) => riskFlags(claimByRef(ref)!).map((f) => f.id);

describe('teaching cases', () => {
  test('Farah\'s second claim is ready to approve: every check passes, no flags', () => {
    assert.equal(claimByRef('JK-CL-FARAH2')!.status, 'submitted');
    assert.deepEqual(failing('JK-CL-FARAH2'), []);
    assert.deepEqual(flags('JK-CL-FARAH2'), []);
  });
  test('Kumar\'s one-night stay fails only the two-night minimum', () => {
    assert.deepEqual(failing('JK-CL-KUMAR2'), ['nights']);
  });
  test('Kumar\'s private hospital claim fails only the hospital check', () => {
    assert.deepEqual(failing('JK-CL-KUMAR3'), ['hospital']);
  });
  test('Mei Ling\'s second claim within 12 months fails the benefit limit and is flagged', () => {
    assert.ok(failing('JK-CL-MEI002').length === 1, failing('JK-CL-MEI002').join());
    assert.deepEqual(flags('JK-CL-MEI002'), ['limit']);
  });
  test('Nadia\'s claim is approved and waiting for payout', () => {
    assert.equal(claimByRef('JK-CL-NADIA1')!.status, 'approved');
    assert.equal(financeTotals(todayMY()).approvedUnpaidCount, 1);
  });
});
