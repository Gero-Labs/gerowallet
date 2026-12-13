// What the inbox draws beside the state of a proposal: the one action a row offers, the countdown,
// who and when, each owner's standing on the newest open proposal, and the form a Rebuild fills.
import { describe, expect, it } from 'vitest';
import type { SpendReview } from '@/modules/gerovault/spend/review';
import type { ProposalView } from './proposalClient';
import {
  adaInputOf,
  ageText,
  countdown,
  countdownText,
  isUntouchedForm,
  destinationText,
  newestOpenRow,
  ownerStatuses,
  rebuildRecipients,
  rowAction,
  shortAddress,
} from './proposalDisplay';
import { proposalRow } from './proposalModel';

const ME = 'aa'.repeat(28);
const DANA = 'bb'.repeat(28);
const YUVAL = 'cc'.repeat(28);
const context = { threshold: 2, owners: [ME, DANA, YUVAL], self: { credential: ME } as never };
const NOW = 1_000_000_000_000;
const TX = 'ab'.repeat(32);

function view(patch: Partial<ProposalView> = {}): ProposalView {
  return {
    vaultId: 'c3'.repeat(32), proposalId: 'b2'.repeat(16), status: 'open', txId: TX, expiresAt: NOW / 1000 + 6000, memo: '',
    inputs: [{ txId: 'dd'.repeat(32), index: 0 }], proposer: DANA, proposedHere: false, signed: [DANA], rejects: [], cancelled: false,
    submitted: false, submittedHere: false, chunks: { have: 1, of: 1 }, unsent: 0, uploadFailed: false, createdAt: NOW - 3 * 3600_000, updatedAt: 1, ...patch,
  };
}
const row = (patch: Partial<ProposalView> = {}, chain = {}) => proposalRow(view(patch), context, NOW, chain);

describe('the action a row offers', () => {
  it.each([
    ['needs this wallet\'s signature', {}, {}, 'sign'],
    ['signed here, waiting for the others', { signed: [ME] }, {}, 'view'],
    ['enough owners signed', { signed: [DANA, YUVAL] }, {}, 'submit'],
    ['rejected by this wallet', { rejects: [{ credential: ME, reason: 'policy_violation' as const }] }, {}, 'view'],
    ['sent, not confirmed yet', { submitted: true, submittedAt: NOW - 1000, signed: [ME, DANA] }, { confirmed: new Set<string>() }, 'view'],
    ['confirmed on chain', { signed: [ME, DANA] }, { confirmed: new Set([TX]) }, 'view'],
    ['cancelled', { cancelled: true }, {}, 'view'],
    ['in conflict', { status: 'conflict' as const }, {}, 'view'],
    ['not verified', { status: 'invalid' as const }, {}, 'view'],
    ['still arriving', { status: 'incomplete' as const, signed: [] }, {}, 'view'],
    ['expired', { expiresAt: NOW / 1000 - 1 }, {}, 'rebuild'],
    ['stale', {}, { utxoRefs: new Set<string>(), confirmed: new Set<string>() }, 'rebuild'],
    ['expired before its bundle arrived: nothing to rebuild from', { status: 'incomplete' as const, expiresAt: NOW / 1000 - 1 }, {}, 'view'],
  ] as const)('%s', (_name, patch, chain, action) => {
    expect(rowAction(row(patch as Partial<ProposalView>, chain))).toBe(action);
  });

  it('never offers Sign to a wallet that cannot sign for a vault here; Submit and Rebuild stay', () => {
    expect(rowAction(row(), false)).toBe('view');
    expect(rowAction(row({ signed: [DANA, YUVAL] }), false)).toBe('submit');
    expect(rowAction(row({ expiresAt: NOW / 1000 - 1 }), false)).toBe('rebuild');
  });

  it('offers Rebuild once: a proposal already rebuilt on this device is only viewed', () => {
    expect(rowAction(row({ expiresAt: NOW / 1000 - 1, rebuilt: true }))).toBe('view');
  });
});

/** The translator of these tests: the unit letters as English writes them. */
const UNITS: Record<string, string> = { 'gerovault.time.days': 'd', 'gerovault.time.hours': 'h', 'gerovault.time.minutes': 'm', 'gerovault.time.seconds': 's' };
const t = (key: string, values?: Record<string, unknown>): string => {
  if (key === 'gerovault.time.underMinute') return '<1m';
  if (key === 'notify.inbox.justNow') return 'now';
  return `${String(values?.['n'])}${UNITS[key] ?? key}`;
};

describe('time on a row', () => {
  it('counts down to the expiry, in the two largest units, and warns when it is near', () => {
    const at = (ms: number) => {
      const left = countdown((NOW + ms) / 1000, NOW);
      return left ? { text: countdownText(left, t), near: left.near } : null;
    };
    expect(countdown((NOW + 50 * 3600_000) / 1000, NOW)).toEqual({ days: 2, hours: 2, minutes: 0, near: false });
    expect(at(100 * 60_000)).toEqual({ text: '1h 40m', near: true });
    expect(at(3 * 3600_000)).toEqual({ text: '3h 0m', near: false });
    expect(at(50 * 3600_000)).toEqual({ text: '2d 2h', near: false });
    expect(at(12 * 60_000)).toEqual({ text: '12m', near: true });
    expect(at(20_000)).toEqual({ text: '<1m', near: true });
    expect(at(0)).toBeNull();
    expect(at(-1)).toBeNull();
    expect(countdown(undefined, NOW)).toBeNull();
  });

  it('says how long ago', () => {
    expect(ageText(NOW - 20_000, NOW, t)).toBe('now');
    expect(ageText(NOW - 5 * 60_000, NOW, t)).toBe('5m');
    expect(ageText(NOW - 3 * 3600_000, NOW, t)).toBe('3h');
    expect(ageText(NOW - 49 * 3600_000, NOW, t)).toBe('2d');
    expect(ageText(NOW + 5000, NOW, t)).toBe('now');
  });
});

describe('where a payment goes, in one line', () => {
  const address = 'addr_test1vz' + 'q'.repeat(40) + 'x0cp77';
  const out = (kind: string, vault?: { vaultId: string; name?: string }) => ({ index: 0, kind, address, value: { lovelace: 1n, tokens: [] }, hasDatum: false, hasReferenceScript: false, ...(vault ? { vault } : {}) }) as never;

  it('keeps both ends of an address and never the whole middle', () => {
    expect(shortAddress(address)).toBe('addr_test1vzqq…x0cp77');
    expect(shortAddress('short')).toBe('short');
    expect(shortAddress(address).length).toBeLessThan(address.length);
  });

  it('names another vault of this wallet instead of its address', () => {
    expect(destinationText(out('external'), 'Vault')).toBe(shortAddress(address));
    expect(destinationText(out('other_vault', { vaultId: 'v', name: 'Petty cash' }), 'Vault')).toBe('Petty cash');
    expect(destinationText(out('other_vault', { vaultId: 'v' }), 'Vault')).toBe('Vault');
    expect(destinationText(undefined, 'Vault')).toBe('');
  });
});

describe('the owners card', () => {
  const statuses = (rows: ReturnType<typeof row>[]) => Object.fromEntries(ownerStatuses(rows, context));

  it('shows each owner on the newest open proposal: to sign, signed, waiting', () => {
    expect(statuses([row()])).toEqual({ [ME]: 'toSign', [DANA]: 'signed', [YUVAL]: 'waiting' });
    expect(statuses([row({ signed: [ME] })])).toEqual({ [ME]: 'signed', [DANA]: 'waiting', [YUVAL]: 'waiting' });
  });

  it('never says "to sign" for a wallet that cannot sign for a vault here', () => {
    expect(Object.fromEntries(ownerStatuses([row()], context, false))).toEqual({ [ME]: 'waiting', [DANA]: 'signed', [YUVAL]: 'waiting' });
  });

  it('asks nobody else once the threshold is met', () => {
    expect(statuses([row({ signed: [DANA, YUVAL] })])).toEqual({ [DANA]: 'signed', [YUVAL]: 'signed' });
  });

  it('follows the newest open one, past closed and sent proposals, and shows nothing when none is open', () => {
    const closed = row({ cancelled: true, signed: [ME, DANA] });
    const sent = row({ submitted: true, submittedAt: NOW, signed: [ME, DANA] });
    const open = row({ proposalId: 'c4'.repeat(16), signed: [YUVAL] });
    expect(newestOpenRow([closed, sent, open])).toBe(open);
    expect(statuses([closed, sent, open])).toEqual({ [ME]: 'toSign', [DANA]: 'waiting', [YUVAL]: 'signed' });
    expect(statuses([closed, sent])).toEqual({});
    expect(statuses([])).toEqual({});
  });
});

describe('rebuilding a proposal', () => {
  const output = (index: number, kind: string, lovelace: bigint, tokens: { policyId: string; assetNameHex: string; quantity: bigint }[] = []) =>
    ({ index, kind, address: `addr${index}`, value: { lovelace, tokens }, hasDatum: false, hasReferenceScript: false });

  it('fills the form with every payment that left the vault, and never the change', () => {
    const review = {
      status: 'ready',
      outputs: [
        output(0, 'external', 12_500_000n),
        output(1, 'change', 171_000_000n),
        output(2, 'other_vault', 1_500_000n, [{ policyId: 'ab'.repeat(28), assetNameHex: '474552', quantity: 250n }]),
      ],
    } as unknown as SpendReview;
    expect(rebuildRecipients(review)).toEqual([
      { address: 'addr0', ada: '12.5', tokens: [] },
      { address: 'addr2', ada: '1.5', tokens: [{ unit: `${'ab'.repeat(28)}474552`, quantity: '250' }] },
    ]);
  });

  it('has nothing to fill from a bundle that does not review, or that pays nobody', () => {
    expect(rebuildRecipients({ status: 'refused', txId: null, refusals: [] })).toBeUndefined();
    expect(rebuildRecipients(undefined)).toBeUndefined();
    expect(rebuildRecipients({ status: 'ready', outputs: [output(0, 'change', 5n)] } as unknown as SpendReview)).toBeUndefined();
  });

  it('fills by itself only a form nobody typed into', () => {
    const empty = { address: '', ada: '', tokens: [] };
    expect(isUntouchedForm([empty])).toBe(true);
    expect(isUntouchedForm([{ ...empty, address: ' ' }])).toBe(true);
    expect(isUntouchedForm([{ ...empty, ada: '7' }])).toBe(false);
    expect(isUntouchedForm([{ ...empty, address: 'addr_test1' }])).toBe(false);
    expect(isUntouchedForm([{ ...empty, tokens: [{}] }])).toBe(false);
    expect(isUntouchedForm([empty, empty])).toBe(false);
  });

  it('writes lovelace as the amount field reads it', () => {
    expect(adaInputOf(12_500_000n)).toBe('12.5');
    expect(adaInputOf(30_000_000n)).toBe('30');
    expect(adaInputOf(1n)).toBe('0.000001');
    expect(adaInputOf(1_234_567_890_123n)).toBe('1234567.890123');
    expect(adaInputOf(0n)).toBe('0');
  });
});
