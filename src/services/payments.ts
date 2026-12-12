// Contributions and payouts go through provider interfaces. The only implementation here is a
// sandbox that keeps its own provider-side records. Cover is activated only after the server
// asks the provider for the status of the transaction, never because a browser reached a success page.

import { get, run, tx } from '../db.ts';
import { nowISO, todayMY } from '../dates.ts';
import { code, intentRef, providerRef } from '../ids.ts';
import { PLAN, nextPeriod, periodFor, splitContribution } from '../plan.ts';
import { contributionsFor } from './coverage.ts';
import { notify } from './notifications.ts';

export type TxStatus = 'pending' | 'succeeded' | 'failed' | 'cancelled';

export interface CollectionProvider {
  readonly name: string;
  createCollection(input: { merchantRef: string; amountSen: number }): { providerRef: string; checkoutUrl: string };
  getCollectionStatus(providerRef: string): TxStatus;
}

export interface PayoutProvider {
  readonly name: string;
  /** Sends money to the member. Must be idempotent on merchantRef. */
  sendPayout(input: { merchantRef: string; amountSen: number; simulateFailure?: boolean }): { providerRef: string; status: 'succeeded' | 'failed' };
}

type SandboxRow = { provider_ref: string; kind: string; merchant_ref: string; amount_sen: number; status: TxStatus };

/** Sandbox provider. Its records live in sandbox_transactions, separate from JagaKerja's own records. */
export const sandbox: CollectionProvider & PayoutProvider & {
  find(providerRef: string): SandboxRow | undefined;
  complete(providerRef: string, outcome: 'succeeded' | 'failed' | 'cancelled'): boolean;
} = {
  name: 'sandbox',
  createCollection({ merchantRef, amountSen }) {
    const ref = providerRef('collection');
    run("INSERT INTO sandbox_transactions (provider_ref, kind, merchant_ref, amount_sen, status, created_at) VALUES (?, 'collection', ?, ?, 'pending', ?)",
      ref, merchantRef, amountSen, nowISO());
    return { providerRef: ref, checkoutUrl: `/sandbox/checkout/${ref}` };
  },
  getCollectionStatus(ref) {
    return get<{ status: TxStatus }>('SELECT status FROM sandbox_transactions WHERE provider_ref = ?', ref)?.status ?? 'failed';
  },
  find(ref) {
    return get<SandboxRow>('SELECT provider_ref, kind, merchant_ref, amount_sen, status FROM sandbox_transactions WHERE provider_ref = ?', ref);
  },
  complete(ref, outcome) {
    const r = run("UPDATE sandbox_transactions SET status = ?, completed_at = ? WHERE provider_ref = ? AND status = 'pending'", outcome, nowISO(), ref);
    return r.changes > 0;
  },
  sendPayout({ merchantRef, amountSen, simulateFailure }) {
    const existing = get<SandboxRow>("SELECT * FROM sandbox_transactions WHERE kind = 'payout' AND merchant_ref = ? AND status = 'succeeded'", merchantRef);
    if (existing) return { providerRef: existing.provider_ref, status: 'succeeded' };
    const ref = providerRef('payout');
    const status = simulateFailure ? 'failed' : 'succeeded';
    run("INSERT INTO sandbox_transactions (provider_ref, kind, merchant_ref, amount_sen, status, created_at, completed_at) VALUES (?, 'payout', ?, ?, ?, ?, ?)",
      ref, merchantRef, amountSen, status, nowISO(), nowISO());
    return { providerRef: ref, status };
  },
};

export const collectionProvider: CollectionProvider = sandbox;
export const payoutProvider: PayoutProvider = sandbox;

export type Intent = {
  id: number; ref: string; member_id: number; amount_sen: number; status: TxStatus; provider: string;
  provider_ref: string | null; failure_reason: string | null; created_at: string; completed_at: string | null;
};

/**
 * Start a RM6 contribution. Reuses the member's open (pending) attempt if there is one,
 * so pressing "Pay" twice never creates two charges.
 */
export function startContribution(memberId: number, today = todayMY()): { intent: Intent; checkoutUrl: string } | { error: 'already_paid_ahead'; paidUntil: string } {
  return tx(() => {
    const decision = nextPeriod(contributionsFor(memberId), today);
    if (!decision.ok) return { error: decision.reason, paidUntil: decision.paidUntil };
    const open = get<Intent>("SELECT * FROM payment_intents WHERE member_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1", memberId);
    if (open?.provider_ref && sandbox.find(open.provider_ref)?.status === 'pending') {
      return { intent: open, checkoutUrl: `/sandbox/checkout/${open.provider_ref}` };
    }
    if (open) reconcileIntent(open.ref); // provider already finished it; record the outcome
    const ref = intentRef();
    const r = run("INSERT INTO payment_intents (ref, member_id, amount_sen, status, provider, created_at) VALUES (?, ?, ?, 'pending', ?, ?)",
      ref, memberId, PLAN.contributionSen, collectionProvider.name, nowISO());
    const created = collectionProvider.createCollection({ merchantRef: ref, amountSen: PLAN.contributionSen });
    run('UPDATE payment_intents SET provider_ref = ? WHERE id = ?', created.providerRef, r.lastInsertRowid);
    const intent = get<Intent>('SELECT * FROM payment_intents WHERE id = ?', r.lastInsertRowid)!;
    return { intent, checkoutUrl: created.checkoutUrl };
  });
}

/**
 * Ask the provider what happened and record it. Idempotent: calling it again after the intent
 * is settled changes nothing, so refreshing a confirmation page cannot create a second contribution.
 */
export function reconcileIntent(ref: string, today = todayMY()): Intent | undefined {
  return tx(() => {
    const intent = get<Intent>('SELECT * FROM payment_intents WHERE ref = ?', ref);
    if (!intent || intent.status !== 'pending' || !intent.provider_ref) return intent;
    const status = collectionProvider.getCollectionStatus(intent.provider_ref);
    if (status === 'pending') return intent;
    const now = nowISO();
    if (status === 'succeeded') {
      const paid = contributionsFor(intent.member_id);
      const decision = nextPeriod(paid, today);
      let period: { start: string; end: string; chainStart: string; index: number };
      if (decision.ok) period = decision;
      else {
        // Rare: two payments raced. Apply this one to the period after the last paid one so no money is lost.
        const last = paid[paid.length - 1];
        const p = periodFor(last.chain_start, last.period_index + 1);
        period = { ...p, chainStart: last.chain_start, index: last.period_index + 1 };
      }
      const split = splitContribution(intent.amount_sen);
      const receipt = `JK-R-${today.replace(/-/g, '')}-${code(5)}`;
      const c = run(`INSERT INTO contributions (member_id, payment_intent_id, receipt_no, amount_sen, tabarru_sen, wakalah_sen, period_start, period_end, chain_start, period_index, paid_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        intent.member_id, intent.id, receipt, intent.amount_sen, split.tabarruSen, split.wakalahSen, period.start, period.end, period.chainStart, period.index, now);
      run("INSERT INTO fund_ledger (account, direction, amount_sen, contribution_id, memo, created_at) VALUES ('tabarru_fund', 'credit', ?, ?, ?, ?)",
        split.tabarruSen, c.lastInsertRowid, `Tabarru from ${receipt}`, now);
      run("INSERT INTO fund_ledger (account, direction, amount_sen, contribution_id, memo, created_at) VALUES ('operator_wakalah', 'credit', ?, ?, ?, ?)",
        split.wakalahSen, c.lastInsertRowid, `Wakalah fee from ${receipt}`, now);
      const year = today.slice(0, 4);
      run('UPDATE members SET certificate_no = ? WHERE id = ? AND certificate_no IS NULL', `JK-C-${year}-${String(intent.member_id).padStart(6, '0')}`, intent.member_id);
    } else if (status === 'failed') {
      const m = get<{ user_id: number }>('SELECT user_id FROM members WHERE id = ?', intent.member_id)!;
      notify(m.user_id, 'payment_failed', `payfail:${intent.ref}`, { amount: 'RM6' }, '/account/pay');
    }
    run('UPDATE payment_intents SET status = ?, completed_at = ?, failure_reason = ? WHERE id = ?',
      status, now, status === 'failed' ? 'declined_by_provider' : null, intent.id);
    return get<Intent>('SELECT * FROM payment_intents WHERE id = ?', intent.id);
  });
}

/** Provider callback (webhook) in the sandbox: called after the provider changes a transaction. */
export function handleProviderCallback(providerRefValue: string): void {
  const row = sandbox.find(providerRefValue);
  if (row?.kind === 'collection') reconcileIntent(row.merchant_ref);
}

export function contributionByIntent(intentId: number): { receipt_no: string; period_start: string; period_end: string } | undefined {
  return get('SELECT receipt_no, period_start, period_end FROM contributions WHERE payment_intent_id = ?', intentId);
}

