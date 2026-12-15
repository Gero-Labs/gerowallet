// Proposals that spend the same funds (GV-27): when a revoke is offered, what a proposal would end,
// and which proposal spent the funds of one that can no longer go through.
import { describe, expect, it } from 'vitest';
import type { SpendReview } from '@/modules/gerovault/spend/review';
import type { ProposalView } from './proposalClient';
import { proposalRow } from './proposalModel';
import { canRevoke, liveInputs, liveSharing, movesNothing, proposalLabel, sharingInputs, spentBy } from './revokeModel';

const ME = 'aa'.repeat(28);
const DANA = 'bb'.repeat(28);
const context = { threshold: 2, owners: [ME, DANA], self: { credential: ME } as never };
const NOW = 1_000_000_000_000;
const A = { txId: 'd1'.repeat(32), index: 0 };
const B = { txId: 'd2'.repeat(32), index: 1 };
const C = { txId: 'd3'.repeat(32), index: 0 };
const key = (ref: { txId: string; index: number }) => `${ref.txId}#${ref.index}`;

function view(id: string, inputs: ProposalView['inputs'], patch: Partial<ProposalView> = {}): ProposalView {
  return {
    vaultId: 'c3'.repeat(32), proposalId: id.repeat(16), status: 'open', txId: id.repeat(32), expiresAt: NOW / 1000 + 3600, memo: '',
    inputs, proposer: DANA, proposedHere: false, signed: [DANA], rejects: [], cancelled: false,
    submitted: false, submittedHere: false, chunks: { have: 1, of: 1 }, unsent: 0, uploadFailed: false, createdAt: 1, updatedAt: 1, ...patch,
  };
}
const unspent = (...refs: { txId: string; index: number }[]) => ({ utxoRefs: new Set(refs.map(key)) });

describe('a revoke is offered', () => {
  it('while the proposal could still confirm and its inputs are all in the vault', () => {
    const chain = unspent(A, B);
    for (const patch of [{}, { signed: [DANA, ME] }, { cancelled: true }]) {
      const v = view('e1', [A, B], patch);
      expect(canRevoke(proposalRow(v, context, NOW, chain), chain), JSON.stringify(patch)).toBe(true);
    }
  });

  it('not once it is sent, closed, unreadable or its funds moved, nor before the chain answered', () => {
    const chain = unspent(A, B);
    const no = (v: ProposalView, facts: Parameters<typeof proposalRow>[3] = chain) => expect(canRevoke(proposalRow(v, context, NOW, facts), facts)).toBe(false);
    no(view('e1', [A, B], { submitted: true }));
    no(view('e1', [A, B], { expiresAt: NOW / 1000 - 1 }));
    no(view('e1', [A, B], { status: 'invalid' }));
    no(view('e1', [A, B], { status: 'incomplete' }));
    no(view('e1', undefined));
    no(view('e1', [A, C]));
    no(view('e1', [A, B]), {});
    // A record of a request (GV-112), cancelled or open when this device let it go: nothing to revoke.
    no(view('e1', [A, B], { archived: true, cancelled: true }));
    no(view('e1', [A, B], { archived: true }));
  });

  it('shows a record of a request still open when its vault was removed as closed here, with nothing to do (GV-112)', () => {
    const chain = unspent(A, B);
    for (const patch of [{}, { signed: [DANA, ME] }, { status: 'incomplete' as const }]) {
      const row = proposalRow(view('e1', [A, B], { archived: true, ...patch }), context, NOW, chain);
      expect(row, JSON.stringify(patch)).toMatchObject({ state: 'closed', closed: true, canSign: false, canSubmit: false, needsMe: false });
    }
    // A record whose transaction the chain holds is confirmed, as any proposal.
    const confirmed = proposalRow(view('e1', [A, B], { archived: true }), context, NOW, { confirmed: new Set(['e1'.repeat(32)]) });
    expect(confirmed.state).toBe('confirmed');
  });
});

describe('proposals that share an input', () => {
  const chain = unspent(A, B, C);
  const rows = [
    proposalRow(view('e2', [B]), context, NOW, chain),
    proposalRow(view('e3', [C]), context, NOW, chain),
    proposalRow(view('e4', [A], { expiresAt: NOW / 1000 - 1 }), context, NOW, chain),
    proposalRow(view('e5', [A], { cancelled: true }), context, NOW, chain),
  ];

  it('are the live ones spending one of the same inputs', () => {
    const mine = view('e1', [A, B]);
    expect(sharingInputs(mine, rows.map(r => r.view)).map(v => v.proposalId)).toEqual(['e2', 'e4', 'e5'].map(id => id.repeat(16)));
    // An expired proposal can no longer confirm, so ending it is nothing to warn about; a cancelled one still can.
    expect(liveSharing(mine, rows).map(r => r.view.proposalId)).toEqual(['e2', 'e5'].map(id => id.repeat(16)));
    expect(liveSharing(view('e1', undefined), rows)).toEqual([]);
  });

  it('are what the revoke builder avoids, the revoked one left out', () => {
    expect(liveInputs(rows, 'e2'.repeat(16))).toEqual([[C], [A]]);
  });

  it('name who spent the funds of one that can no longer go through', () => {
    const others = [view('e2', [B]), view('e6', [A], { submitted: true })];
    expect(spentBy(view('e1', [A, B]), others)?.proposalId).toBe('e6'.repeat(16));
    expect(spentBy(view('e1', [B]), others)).toBeUndefined();
  });
});

describe('the sheet of a revoke', () => {
  const ready = (kinds: string[]) => ({ status: 'ready', outputs: kinds.map((kind, index) => ({ index, kind })) }) as unknown as SpendReview;

  it('moves nothing out of the vault: every output is change', () => {
    expect(movesNothing(ready(['change']))).toBe(true);
    expect(movesNothing(ready(['change', 'change']))).toBe(true);
    expect(movesNothing(ready(['change', 'external']))).toBe(false);
    expect(movesNothing(ready(['other_vault']))).toBe(false);
    expect(movesNothing(ready([]))).toBe(false);
    expect(movesNothing({ status: 'refused', txId: null, refusals: [] })).toBe(false);
    expect(movesNothing(null)).toBe(false);
  });

  it('names a proposal by its note, isolated, else by its short transaction id', () => {
    expect(proposalLabel(view('e1', [A], { memo: 'Rent' }))).toBe('\u2068Rent\u2069');
    expect(proposalLabel(view('e1', [A]))).toBe('e1e1…e1e1');
  });
});
