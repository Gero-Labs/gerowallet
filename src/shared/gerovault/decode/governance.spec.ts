// GV-93: votes in a vault body (key 19), read strictly. Which voter a vault may vote as is the review's rule.
import { describe, expect, it } from 'vitest';
import { fromHex } from './cbor';
import type { DecodeContext } from './context';
import { decodeVotingProcedures } from './governance';
import { Refusals } from './refusals';
import { array, bytes, map, uint, VAULT_SCRIPT_HASH } from './__fixtures__/vaultTxs';

const ctx = (): DecodeContext => ({ networkId: 0, refusals: new Refusals() });
const ACTION = 'ab'.repeat(32);
const drepScript = array(uint(3), bytes(VAULT_SCRIPT_HASH));
const decode = (hex: string, c = ctx()) => ({ votes: decodeVotingProcedures(fromHex(hex), 'body.19', c), refusals: c.refusals.list });

describe('voting procedures', () => {
  it('reads a DRep script’s Yes on one action, without an anchor', () => {
    const { votes, refusals } = decode(map([drepScript, map([array(bytes(ACTION), uint(2)), array(uint(1), 'f6')])]));
    expect(refusals).toEqual([]);
    expect(votes).toEqual([{ voter: { kind: 'drep_script', hash: VAULT_SCRIPT_HASH }, actionTxId: ACTION, actionIndex: 2, vote: 'yes', anchor: null }]);
  });

  it('reads every voter kind and every vote', () => {
    const voters = [0, 1, 2, 3, 4].map(tag => [array(uint(tag), bytes(VAULT_SCRIPT_HASH)), map([array(bytes(ACTION), uint(0)), array(uint(tag % 3), 'f6')])] as [string, string]);
    const { votes } = decode(map(...voters));
    expect(votes.map(v => v.voter.kind)).toEqual(['committee_key', 'committee_script', 'drep_key', 'drep_script', 'pool']);
    expect(votes.map(v => v.vote)).toEqual(['no', 'yes', 'abstain', 'no', 'yes']);
  });

  it.each([
    ['a voter tag that does not exist', map([array(uint(5), bytes(VAULT_SCRIPT_HASH)), map([array(bytes(ACTION), uint(0)), array(uint(1), 'f6')])])],
    ['a vote that does not exist', map([drepScript, map([array(bytes(ACTION), uint(0)), array(uint(3), 'f6')])])],
    ['an action index above 65535', map([drepScript, map([array(bytes(ACTION), '1a00010000'), array(uint(1), 'f6')])])],
    ['an action id of the wrong length', map([drepScript, map([array(bytes('ab'.repeat(31)), uint(0)), array(uint(1), 'f6')])])],
    ['a voter with no actions', map([drepScript, map()])],
  ])('refuses %s', (_, hex) => {
    expect(decode(hex).refusals).toEqual([expect.objectContaining({ code: 'field_malformed' })]);
  });

  it('refuses an empty map', () => {
    expect(() => decode(map())).toThrow();
  });
});
