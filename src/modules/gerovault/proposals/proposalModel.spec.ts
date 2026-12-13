// What the proposal screens work out on the device: the state of a proposal from its view, the
// vault's own record and the chain, who it waits for, the inbox filters and the text of failures.
import { describe, expect, it } from 'vitest';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import type { SpendReview } from '@/modules/gerovault/spend/review';
import { ProposalClientError, type ProposalView } from './proposalClient';
import {
  chainFactsOf,
  filterRows,
  proposalErrorText,
  proposalRow,
  rollbackRechecks,
  rowSummary,
  stateTone,
  suggestedRejectReason,
  summarySlot,
  syncErrorKey,
  trackSpentInputs,
} from './proposalModel';

const ME = 'aa'.repeat(28);
const DANA = 'bb'.repeat(28);
const YUVAL = 'cc'.repeat(28);
const context = { threshold: 2, owners: [ME, DANA, YUVAL], self: { credential: ME } as never };
const TX = 'ab'.repeat(32);
const NOW = 1_000_000_000_000;

function view(patch: Partial<ProposalView> = {}): ProposalView {
  return {
    vaultId: 'c3'.repeat(32), proposalId: 'b2'.repeat(16), status: 'open', txId: TX, expiresAt: NOW / 1000 + 3600, memo: '',
    inputs: [{ txId: 'dd'.repeat(32), index: 0 }], proposer: DANA, proposedHere: false, signed: [DANA], rejects: [], cancelled: false,
    submitted: false, submittedHere: false, chunks: { have: 1, of: 1 }, unsent: 0, uploadFailed: false, createdAt: 1, updatedAt: 1, ...patch,
  };
}
const row = (patch: Partial<ProposalView> = {}, chain = {}) => proposalRow(view(patch), context, NOW, chain);
const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key);

describe('a proposal row', () => {
  it('waits for this wallet until it signs, then for the others', () => {
    expect(row()).toMatchObject({ state: 'collecting', signed: 1, threshold: 2, ownSigned: false, needsMe: true, canSign: true, canSubmit: false, closed: false });
    expect(row({ signed: [ME] })).toMatchObject({ state: 'collecting', ownSigned: true, needsMe: false, canSign: false });
  });

  it('is ready for anyone to submit at the threshold, signed here or not', () => {
    expect(row({ signed: [DANA, YUVAL] })).toMatchObject({ state: 'ready', needsMe: true, canSubmit: true, ownSigned: false });
    expect(row({ signed: [ME, DANA] })).toMatchObject({ state: 'ready', needsMe: true, canSubmit: true, canSign: false });
  });

  it('counts each owner once and nobody else', () => {
    expect(row({ signed: [DANA, DANA, 'ee'.repeat(28)] })).toMatchObject({ state: 'collecting', signed: 1 });
  });

  it('no longer waits for a wallet that rejected, which can still sign', () => {
    expect(row({ rejects: [{ credential: ME, reason: 'policy_violation' }] })).toMatchObject({ ownRejected: true, needsMe: false, canSign: true });
  });

  it('closes on expiry, a cancel, spent inputs, a conflict and a failed check', () => {
    expect(row({ expiresAt: NOW / 1000 })).toMatchObject({ state: 'expired', closed: true, needsMe: false, canSign: false });
    expect(row({ cancelled: true, signed: [ME, DANA] })).toMatchObject({ state: 'cancelled', closed: true, canSubmit: false });
    expect(row({}, { utxoRefs: new Set<string>(), confirmed: new Set<string>() })).toMatchObject({ state: 'stale', closed: true });
    expect(row({ status: 'conflict' })).toMatchObject({ state: 'conflict', closed: true, canSign: false });
    expect(row({ status: 'invalid', code: 'DIGEST_MISMATCH' })).toMatchObject({ state: 'invalid', closed: true, canSign: false });
  });

  it('follows the chain: submitted until seen, then confirmed whatever was said', () => {
    expect(row({ submitted: true, signed: [ME, DANA] })).toMatchObject({ state: 'submitted', closed: false, needsMe: false, canSubmit: false });
    expect(row({ cancelled: true }, { confirmed: new Set([TX]) })).toMatchObject({ state: 'confirmed', closed: true });
    expect(row({}, { utxoRefs: new Set([`${'dd'.repeat(32)}#0`]) })).toMatchObject({ state: 'collecting' });
  });

  it('treats a `submitted` as a hint: after a short wait the chain decides, and the proposal is offered again', () => {
    const unseen = { confirmed: new Set<string>(), utxoRefs: new Set([`${'dd'.repeat(32)}#0`]) };
    expect(row({ submitted: true, submittedAt: NOW - 60_000, signed: [DANA, YUVAL] }, unseen)).toMatchObject({ state: 'submitted', canSubmit: false });
    expect(row({ submitted: true, submittedAt: NOW - 6 * 60_000, signed: [DANA, YUVAL] }, unseen)).toMatchObject({ state: 'ready', canSubmit: true, needsMe: true });
    expect(row({ submitted: true, submittedAt: NOW - 6 * 60_000 }, unseen)).toMatchObject({ state: 'collecting', canSign: true });
    // The chain cannot be read: it may be there, so nothing is offered.
    expect(row({ submitted: true, submittedAt: NOW - 6 * 60_000, signed: [DANA, YUVAL] })).toMatchObject({ state: 'submitted', canSubmit: false });
  });

  it('is not stale while it is not known whether the transaction itself spent the inputs', () => {
    expect(row({}, { utxoRefs: new Set<string>() })).toMatchObject({ state: 'collecting', closed: false });
  });

  it('shows a proposal that is still arriving as receiving, with nothing to do', () => {
    expect(row({ status: 'incomplete', signed: [], inputs: undefined })).toMatchObject({ state: 'receiving', closed: false, canSign: false, needsMe: false });
    expect(row({ status: 'incomplete', expiresAt: NOW / 1000 - 1 })).toMatchObject({ state: 'expired', closed: true });
  });

  it('reads chain facts only where they are known', () => {
    expect(chainFactsOf(view(), {})).toEqual({});
    expect(chainFactsOf(view(), { confirmed: new Set<string>() })).toEqual({ confirmed: false });
    expect(chainFactsOf(view({ inputs: undefined }), { utxoRefs: new Set<string>() })).toEqual({});
  });

  it('shows a just-sent proposal as submitted, not stale, while the provider has not served its transaction', () => {
    const notFound = new Set<string>();
    // The inputs are gone and the lookup has not found the transaction yet, but its change is at the vault.
    expect(row({ signed: [DANA, ME] }, { utxoRefs: new Set([`${TX}#1`]), confirmed: notFound })).toMatchObject({ state: 'submitted', closed: false, canSign: false });
    // Nothing of it at the vault, and no spend watched here: stale, as before.
    expect(row({ signed: [DANA, ME] }, { utxoRefs: new Set(['ee'.repeat(32) + '#0']), confirmed: notFound })).toMatchObject({ state: 'stale' });
  });

  it('times a spend only when this page saw the inputs unspent first', () => {
    const input = `${'dd'.repeat(32)}#0`;
    const seen = new Set<string>();
    // First read: the inputs are there.
    expect(trackSpentInputs([view()], new Set([input]), seen, new Map(), NOW)).toBeUndefined();
    // Next read: gone. Timed now.
    const since = trackSpentInputs([view()], new Set(), seen, new Map(), NOW + 5_000);
    expect(since?.get(TX)).toBe(NOW + 5_000);
    // Within the grace it is submitted; after it, stale.
    const chain = (at: number) => ({ utxoRefs: new Set<string>(), confirmed: new Set<string>(), spentSince: since, nowMs: at });
    expect(row({ signed: [DANA, ME] }, chain(NOW + 65_000)).state).toBe('submitted');
    expect(row({ signed: [DANA, ME] }, chain(NOW + 5_000 + 5 * 60_000)).state).toBe('stale');
    // Already spent when the page first looked: never timed, judged at once.
    expect(trackSpentInputs([view()], new Set(), new Set(), new Map(), NOW)).toBeUndefined();
  });
  it('asks again about a transaction found before when any of its inputs is back in the vault', () => {
    const one = { txId: 'dd'.repeat(32), index: 0 };
    const two = { txId: 'ee'.repeat(32), index: 1 };
    const found = new Set([TX]);
    const twoInputs = view({ inputs: [one, two] });
    // One input back, the other spent again since: a rollback all the same.
    expect(rollbackRechecks([twoInputs], found, new Set([`${one.txId}#0`]))).toEqual(new Set([TX]));
    // A submitted request too.
    expect(rollbackRechecks([view({ inputs: [one, two], submitted: true } as Partial<ProposalView>)], found, new Set([`${two.txId}#1`]))).toEqual(new Set([TX]));
    // Every input spent: on chain as found.
    expect(rollbackRechecks([twoInputs], found, new Set(['ff'.repeat(32) + '#0']))).toEqual(new Set());
    // Not found before, or no UTxO read: nothing to ask again.
    expect(rollbackRechecks([twoInputs], new Set(), new Set([`${one.txId}#0`]))).toEqual(new Set());
    expect(rollbackRechecks([twoInputs], found, undefined)).toEqual(new Set());
  });
});

describe('the inbox', () => {
  const rows = [row(), row({ signed: [ME] }), row({ cancelled: true }), row({ signed: [DANA, YUVAL] })];

  it('filters to what needs this wallet and to what is closed', () => {
    expect(filterRows(rows, 'all')).toHaveLength(4);
    expect(filterRows(rows, 'needsMe').map(r => r.state)).toEqual(['collecting', 'ready']);
    expect(filterRows(rows, 'closed').map(r => r.state)).toEqual(['cancelled']);
  });

  it('tones the chip by what the state asks for', () => {
    expect([stateTone('collecting'), stateTone('ready'), stateTone('confirmed'), stateTone('conflict'), stateTone('invalid'), stateTone('expired'), stateTone('submitted')])
      .toEqual(['warning', 'warning', 'success', 'error', 'error', 'neutral', 'neutral']);
    // Stale cannot be sent as it is: the tone of a problem, not of something that merely ended.
    expect(stateTone('stale')).toBe('error');
  });

  it('summarizes what leaves: the total, the first destination, how many more', () => {
    const output = (index: number, kind: string) => ({ index, kind, address: `addr${index}`, value: { lovelace: 1n, tokens: [] }, hasDatum: false, hasReferenceScript: false });
    const review = { status: 'ready', leaves: { lovelace: 9n, tokens: [] }, outputs: [output(0, 'change'), output(1, 'external'), output(2, 'external')] } as unknown as SpendReview;
    expect(rowSummary(review)).toMatchObject({ leaves: { lovelace: 9n }, to: { address: 'addr1' }, more: 1 });
    expect(rowSummary({ status: 'refused', txId: null, refusals: [] })).toBeUndefined();
    expect(rowSummary(undefined)).toBeUndefined();
  });

  it('computes a row summary just before the body expires, so an expired proposal still shows what it moved', () => {
    expect(summarySlot(1000, null)).toBe(999);
    expect(summarySlot(1000, 500)).toBe(500);
    expect(summarySlot(1000, 2000)).toBe(999);
    expect(summarySlot(undefined, 7)).toBe(7);
  });
});

describe('words', () => {
  it('starts a rejection on what this device found', () => {
    expect(suggestedRejectReason(null, 'collecting')).toBe('declined_by_owner');
    expect(suggestedRejectReason(null, 'stale')).toBe('state_stale');
    expect(suggestedRejectReason(null, 'expired')).toBe('expired');
    expect(suggestedRejectReason({ status: 'refused', txId: null, refusals: [{ code: 'expired', path: 'body.3' }] }, 'collecting')).toBe('expired');
    expect(suggestedRejectReason({ status: 'refused', txId: null, refusals: [{ code: 'input_not_vault', path: 'x' }] }, 'collecting')).toBe('input_unresolved');
    expect(suggestedRejectReason({ status: 'refused', txId: null, refusals: [{ code: 'not_a_plain_spend', path: 'x' }] }, 'collecting')).toBe('policy_violation');
  });

  it('reads the signing flow\'s failures as the spend screens do, and the service\'s own by code', () => {
    expect(proposalErrorText(new ProposalClientError('wrong-password'), t)).toBe('gerovault.spend.error.wrongPassword');
    expect(proposalErrorText(new ProposalClientError('key-mismatch'), t)).toBe('gerovault.spend.error.keyMismatch');
    expect(proposalErrorText(new ProposalClientError('EXPIRED'), t)).toBe('gerovault.proposals.error.expired');
    expect(proposalErrorText(new ProposalClientError('CLOSED', { reason: 'cancelled' }), t)).toBe('gerovault.proposals.error.closed');
    expect(proposalErrorText(new ProposalClientError('VIEWER_DEVICE'), t)).toBe('gerovault.proposals.error.viewerDevice');
    expect(proposalErrorText(new ProposalClientError('NOT_AT_THRESHOLD'), t)).toBe('gerovault.spend.error.notAtThreshold');
    expect(proposalErrorText(new ProposalClientError('WITNESS_INVALID', { reason: 'witness:other_body' }), t)).toBe(proposalErrorText(new VaultSpendError('WITNESS_INVALID', 'x', 'other_body'), t));
    expect(proposalErrorText(new ProposalClientError('SERVER'), t)).toBe('gerovault.spend.error.generic');
    expect(proposalErrorText(new Error('boom'), t)).toBe('gerovault.spend.error.generic');
  });

  it('says why the room could not be reached', () => {
    expect(syncErrorKey(undefined)).toBeNull();
    expect(syncErrorKey('rate_limited')).toBe('gerovault.proposals.sync.rateLimited');
    expect(syncErrorKey('not_found')).toBe('gerovault.proposals.sync.unavailable');
    expect(syncErrorKey('network')).toBe('gerovault.proposals.sync.offline');
  });
});
