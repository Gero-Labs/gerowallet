import { describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { certificateDeposits, certificateTagRefusal, decodeCertificate, decodeCertificates, RENDERED_CERTIFICATE_TAGS } from './certificates';
import { fromHex } from './cbor';
import type { DecodeContext } from './context';
import { FieldRefusal, Refusals } from './refusals';
import { array, bytes, POOL_KEY_HASH, uint, VAULT_SCRIPT_HASH } from './__fixtures__/vaultTxs';
import { toCip129 } from '@/shared/utils/drepId';

const ctx = (stakeKeyDepositLovelace: bigint | null = 2_000_000n): DecodeContext => ({
  networkId: 0,
  stakeKeyDepositLovelace: stakeKeyDepositLovelace ?? undefined,
  refusals: new Refusals(),
});
const cred = array(uint(1), bytes(VAULT_SCRIPT_HASH));
const keyCred = array(uint(0), bytes('ab'.repeat(28)));
const credential = { kind: 'script', hash: VAULT_SCRIPT_HASH };
const pool = { keyHash: POOL_KEY_HASH, poolId: String(Cardano.PoolId.fromKeyHash(POOL_KEY_HASH as never)) };
const decode = (hex: string, c = ctx()) => decodeCertificate(fromHex(hex), 'c', c);
const refusalOf = (hex: string, c = ctx()) => {
  try {
    decode(hex, c);
  } catch (e) {
    if (e instanceof FieldRefusal) return e.refusal;
    throw e;
  }
  throw new Error('expected a refusal');
};

describe('decodeCertificate: rendered', () => {
  it('Shelley registration and deregistration take the protocol deposit', () => {
    expect(decode(array(uint(0), cred))).toEqual({ kind: 'stake_registration', form: 'shelley', credential, deposit: { lovelace: 2_000_000n, source: 'protocol' } });
    expect(decode(array(uint(1), keyCred))).toEqual({
      kind: 'stake_deregistration', form: 'shelley', credential: { kind: 'key', hash: 'ab'.repeat(28) }, refund: { lovelace: 2_000_000n, source: 'protocol' },
    });
  });

  it('Conway registration and deregistration state their amount', () => {
    expect(decode(array(uint(7), cred, uint(3_000_000)))).toEqual({ kind: 'stake_registration', form: 'conway', credential, deposit: { lovelace: 3_000_000n, source: 'body' } });
    expect(decode(array(uint(8), cred, uint(3_000_000)))).toEqual({ kind: 'stake_deregistration', form: 'conway', credential, refund: { lovelace: 3_000_000n, source: 'body' } });
  });

  it('delegation and registration with delegation name the pool in full', () => {
    expect(decode(array(uint(2), cred, bytes(POOL_KEY_HASH)))).toEqual({ kind: 'stake_delegation', credential, pool });
    expect(decode(array(uint(11), cred, bytes(POOL_KEY_HASH), uint(2_000_000)))).toEqual({
      kind: 'stake_registration_delegation', credential, pool, deposit: { lovelace: 2_000_000n, source: 'body' },
    });
  });

  it('sums deposits paid and refunds returned', () => {
    const views = [
      decode(array(uint(7), cred, uint(2_000_000))),
      decode(array(uint(11), cred, bytes(POOL_KEY_HASH), uint(1_000_000))),
      decode(array(uint(8), cred, uint(500_000))),
      decode(array(uint(2), cred, bytes(POOL_KEY_HASH))),
    ];
    expect(certificateDeposits(views)).toEqual({ paid: 3_000_000n, refunded: 500_000n });
  });
});

// GV-92: the vote delegation of the vault's stake, alone or with its registration.
describe('decodeCertificate: vote delegation', () => {
  const DREP_KEY = 'cd'.repeat(28);

  it.each([
    ['always abstain', array(uint(2)), { kind: 'always_abstain' }],
    ['always no confidence', array(uint(3)), { kind: 'always_no_confidence' }],
    ['a key DRep, named by its CIP-129 id', array(uint(0), bytes(DREP_KEY)), { kind: 'key', hash: DREP_KEY, drepId: toCip129(DREP_KEY, 'keyHash') }],
    ['a script DRep', array(uint(1), bytes(DREP_KEY)), { kind: 'script', hash: DREP_KEY, drepId: toCip129(DREP_KEY, 'scriptHash') }],
  ])('tag 9 renders %s', (_, drep, view) => {
    expect(decode(array(uint(9), cred, drep))).toEqual({ kind: 'vote_delegation', credential, drep: view });
  });

  it('tag 12 renders the registration with its stated deposit, counted as paid', () => {
    const view = decode(array(uint(12), cred, array(uint(2)), uint(2_000_000)));
    expect(view).toEqual({ kind: 'vote_registration_delegation', credential, drep: { kind: 'always_abstain' }, deposit: { lovelace: 2_000_000n, source: 'body' } });
    expect(certificateDeposits([view])).toEqual({ paid: 2_000_000n, refunded: 0n });
  });

  it.each([
    ['a DRep tag that does not exist', array(uint(9), cred, array(uint(4)))],
    ['a key DRep without its hash', array(uint(9), cred, array(uint(0)))],
    ['always abstain with a hash', array(uint(9), cred, array(uint(2), bytes(DREP_KEY)))],
    ['a vote registration without its deposit', array(uint(12), cred, array(uint(2)))],
  ])('refuses %s', (_, hex) => {
    expect(refusalOf(hex)).toMatchObject({ code: 'field_malformed' });
  });
});

// GV-93: a DRep's registration, retirement and update, each with what it pays, returns or points to.
describe('decodeCertificate: DRep', () => {
  const text = (s: string): string => {
    const hex = Buffer.from(s, 'utf8').toString('hex');
    const n = hex.length / 2;
    return (n < 24 ? (0x60 + n).toString(16) : `78${n.toString(16).padStart(2, '0')}`) + hex;
  };
  const URL = 'https://ops.example/drep.jsonld';
  const HASH = 'ef'.repeat(32);
  const anchor = array(text(URL), bytes(HASH));

  it('tag 16 renders the registration with its deposit and anchor, counted as paid', () => {
    const view = decode(array(uint(16), cred, uint(500_000_000), anchor));
    expect(view).toEqual({ kind: 'drep_registration', credential, deposit: { lovelace: 500_000_000n, source: 'body' }, anchor: { url: URL, dataHash: HASH } });
    expect(certificateDeposits([view])).toEqual({ paid: 500_000_000n, refunded: 0n });
  });

  it('tag 16 takes a null anchor', () => {
    expect(decode(array(uint(16), cred, uint(500_000_000), 'f6'))).toMatchObject({ kind: 'drep_registration', anchor: null });
  });

  it('tag 17 renders the retirement with its refund, counted as refunded', () => {
    const view = decode(array(uint(17), cred, uint(500_000_000)));
    expect(view).toEqual({ kind: 'drep_retirement', credential, refund: { lovelace: 500_000_000n, source: 'body' } });
    expect(certificateDeposits([view])).toEqual({ paid: 0n, refunded: 500_000_000n });
  });

  it('tag 18 renders the update with its anchor', () => {
    expect(decode(array(uint(18), cred, anchor))).toEqual({ kind: 'drep_update', credential, anchor: { url: URL, dataHash: HASH } });
  });

  it.each([
    ['an anchor hash of the wrong length', array(uint(18), cred, array(text(URL), bytes('ef'.repeat(31))))],
    ['an anchor URL longer than the ledger allows', array(uint(18), cred, array(text(`https://${'a'.repeat(130)}`), bytes(HASH)))],
    ['an anchor of one field', array(uint(18), cred, array(text(URL)))],
    ['a registration without its deposit', array(uint(16), cred, anchor)],
  ])('refuses %s', (_, hex) => {
    expect(refusalOf(hex)).toMatchObject({ code: 'field_malformed' });
  });
});

describe('decodeCertificate: refused', () => {
  it.each([
    [3, 'certificate_pool_unsupported'],
    [4, 'certificate_pool_unsupported'],
    [5, 'certificate_unknown'],
    [6, 'certificate_unknown'],
    [10, 'certificate_vote_delegation_unsupported'],
    [13, 'certificate_vote_delegation_unsupported'],
    [14, 'certificate_governance_unsupported'],
    [15, 'certificate_governance_unsupported'],
    [19, 'certificate_unknown'],
    [255, 'certificate_unknown'],
    [70_000, 'certificate_unknown'],
  ])('tag %i refuses as %s, whatever follows it', (tag, code) => {
    expect(refusalOf(array(uint(tag), cred))).toEqual({ code, path: 'c', detail: `tag_${tag}` });
  });

  it('every tag from 0 to 63 is rendered or refused', () => {
    for (let tag = 0; tag < 64; tag++) {
      expect(RENDERED_CERTIFICATE_TAGS.includes(tag) !== (certificateTagRefusal(tag) !== null)).toBe(true);
    }
  });

  it('a Shelley certificate without a stake key deposit refuses', () => {
    expect(refusalOf(array(uint(0), cred), ctx(null))).toEqual({ code: 'deposit_unknown', path: 'c' });
    expect(refusalOf(array(uint(1), cred), ctx(null))).toEqual({ code: 'deposit_unknown', path: 'c' });
  });

  it.each([
    ['a registration with an amount (Shelley tag, Conway shape)', array(uint(0), cred, uint(2_000_000))],
    ['a delegation without a pool', array(uint(2), cred)],
    ['a Conway registration without an amount', array(uint(7), cred)],
    ['a registration with delegation without a deposit', array(uint(11), cred, bytes(POOL_KEY_HASH))],
    ['an empty certificate', array()],
  ])('refuses %s', (_, hex) => {
    expect(refusalOf(hex)).toMatchObject({ code: 'field_malformed', path: 'c' });
  });

  it('a pool key hash of the wrong length refuses', () => {
    expect(refusalOf(array(uint(2), cred, bytes('9a'.repeat(27))))).toEqual({ code: 'field_malformed', path: 'c.pool', detail: 'expected_28_bytes' });
  });
});

describe('decodeCertificates', () => {
  it('records a refusal per certificate and renders the rest', () => {
    const c = ctx();
    const views = decodeCertificates(fromHex(array(array(uint(2), cred, bytes(POOL_KEY_HASH)), array(uint(3)), array(uint(10), cred, bytes(POOL_KEY_HASH), array(uint(2))))), 'body.4', c);
    expect(views).toHaveLength(1);
    expect(c.refusals.list).toEqual([
      { code: 'certificate_pool_unsupported', path: 'body.4[1]', detail: 'tag_3' },
      { code: 'certificate_vote_delegation_unsupported', path: 'body.4[2]', detail: 'tag_10' },
    ]);
  });

  it('refuses an empty set and a repeated certificate', () => {
    expect(() => decodeCertificates(fromHex(array()), 'body.4', ctx())).toThrow(FieldRefusal);
    const same = array(uint(2), cred, bytes(POOL_KEY_HASH));
    expect(() => decodeCertificates(fromHex(array(same, same)), 'body.4', ctx())).toThrow(/duplicate_element/);
  });
});

describe('decodeCertificates: a repeat is judged by meaning, not bytes', () => {
  const delegation = array(uint(2), cred, bytes(POOL_KEY_HASH));
  /** The same certificate as an indefinite-length array: other bytes, one meaning. */
  const indefinite = `9f${uint(2)}${cred}${bytes(POOL_KEY_HASH)}ff`;
  /** And with its tag in a two-byte head (0x18 0x02). */
  const longHead = `83${'1802'}${cred}${bytes(POOL_KEY_HASH)}`;

  it('the two encodings decode to the same certificate', () => {
    expect(indefinite).not.toBe(delegation);
    expect(decode(indefinite)).toEqual(decode(delegation));
  });

  it.each([
    ['an indefinite-length array', indefinite],
    ['a longer integer head', longHead],
  ])('refuses the same certificate written twice, once as %s', (_, other) => {
    expect(decode(other)).toEqual(decode(delegation));
    expect(() => decodeCertificates(fromHex(array(delegation, other)), 'body.4', ctx())).toThrow(/duplicate_element/);
  });

  it('a Conway registration twice with different deposits, and the Shelley and Conway forms, are different certificates', () => {
    const views = decodeCertificates(fromHex(array(array(uint(7), cred, uint(2_000_000)), array(uint(7), cred, uint(3_000_000)), array(uint(0), cred))), 'body.4', ctx());
    expect(views).toHaveLength(3);
  });
});
