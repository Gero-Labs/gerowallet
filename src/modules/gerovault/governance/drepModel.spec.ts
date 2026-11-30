// The vault-as-DRep rules (GV-93, slice 3): anchors as typed, the DRep record read as status and
// votes, and the deposit from the protocol parameters.
import { describe, expect, it } from 'vitest';
import { drepDepositOf, readAnchorInput, vaultDRepStatusOf, vaultVoteOn } from './drepModel';

const HASH = 'ab'.repeat(32);
const TX = 'cd'.repeat(32);
const action = { govActionId: `${TX}#1`, govActionIdCip129: 'gov_action1xyz', txHash: TX, index: 1 };

describe('an anchor as typed', () => {
  it('is none when both fields are empty, and the pair otherwise', () => {
    expect(readAnchorInput('  ', '')).toEqual({ ok: true });
    expect(readAnchorInput(' https://example.org/drep.jsonld ', HASH.toUpperCase())).toEqual({ ok: true, anchor: { url: 'https://example.org/drep.jsonld', dataHash: HASH } });
  });

  it.each([
    ['a link alone', 'https://example.org/a', '', 'incomplete'],
    ['a hash alone', '', HASH, 'incomplete'],
    ['an http link', 'http://example.org/a', HASH, 'url'],
    ['a link over 128 characters', `https://example.org/${'a'.repeat(120)}`, HASH, 'url'],
    ['a short hash', 'https://example.org/a', 'ab', 'hash'],
  ])('refuses %s', (_, url, hash, problem) => {
    expect(readAnchorInput(url, hash)).toEqual({ ok: false, problem });
  });
});

describe('the DRep record', () => {
  it('counts only an explicit registered: false as retired, and no record as unregistered', () => {
    expect(vaultDRepStatusOf(null).registered).toBe(false);
    expect(vaultDRepStatusOf({ registered: false }).registered).toBe(false);
    expect(vaultDRepStatusOf({ registered: true }).registered).toBe(true);
    expect(vaultDRepStatusOf({}).registered).toBe(true);
  });

  it('reads the deposit the registration paid, when the record says', () => {
    expect(vaultDRepStatusOf({ registered: true, deposit: '400000000' }).depositLovelace).toBe(400_000_000n);
    expect(vaultDRepStatusOf({ registered: true }).depositLovelace).toBeNull();
    expect(vaultDRepStatusOf({ registered: true, deposit: '0' }).depositLovelace).toBeNull();
  });

  it('keeps the latest vote on each action, under any of its ids', () => {
    const status = vaultDRepStatusOf({
      registered: true,
      votes: [
        { proposal_id: `${TX}#1`, vote: 'No', block_time: 20 },
        { proposal_id: `${TX}#1`, vote: 'Yes', block_time: 10 },
        { proposal_id: 'gov_action1other', vote: 'maybe' },
      ],
    });
    expect(vaultVoteOn(status, action)).toBe('no');
    expect(vaultVoteOn(status, { ...action, govActionId: 'x', txHash: 'ef'.repeat(32) })).toBeNull();
    expect(vaultVoteOn(vaultDRepStatusOf({ votes: [{ proposal_id: 'GOV_ACTION1XYZ', vote: 'abstain' }] }), action)).toBe('abstain');
  });
});

describe('the DRep deposit', () => {
  it('reads the protocol parameter, and gives 0 for one that is missing or does not read', () => {
    expect(drepDepositOf({ dRepDeposit: 500_000_000 })).toBe(500_000_000n);
    expect(drepDepositOf({ dRepDeposit: '500000000' })).toBe(500_000_000n);
    expect(drepDepositOf({ dRepDeposit: 2n })).toBe(2n);
    for (const params of [null, {}, { dRepDeposit: -1 }, { dRepDeposit: 'x' }, { dRepDeposit: 1.5 }]) expect(drepDepositOf(params)).toBe(0n);
  });
});
