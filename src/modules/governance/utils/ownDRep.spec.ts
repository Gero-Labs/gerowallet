// Whether this wallet's own DRep is registered, from the wallet's own evidence first. The cases are
// the ones the directory alone got wrong: it shows a registration hours late, and for the first
// minutes after a transaction confirms the stored row has no body to read a certificate from.
import { describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import {
  isConfirmedInHistory,
  ownDRepFromHistory,
  ownDRepStanding,
  readSubmissions,
  RECHECK_DELAYS_MS,
  SUBMISSION_KEPT_MS,
  withSubmission,
  type OwnDRepSubmission,
} from './ownDRep';

const OWN = 'ab'.repeat(28);
const OTHER = 'cd'.repeat(28);
const HASH_1 = '11'.repeat(32);
const HASH_2 = '22'.repeat(32);
const id = (n: number): string => n.toString(16).padStart(64, '0');

const keyCred = (hash: string) => ({ type: Cardano.CredentialType.KeyHash, hash });
const register = (hash = OWN, anchorHash: string | null = HASH_1) => ({
  __typename: Cardano.CertificateType.RegisterDelegateRepresentative, dRepCredential: keyCred(hash), deposit: '500000000',
  anchor: anchorHash ? { url: 'https://example.org/d.jsonld', dataHash: anchorHash } : null,
});
const update = (hash = OWN, anchorHash: string | null = HASH_2) => ({
  __typename: Cardano.CertificateType.UpdateDelegateRepresentative, dRepCredential: keyCred(hash),
  anchor: anchorHash ? { url: 'https://example.org/d2.jsonld', dataHash: anchorHash } : null,
});
const retire = (hash = OWN) => ({
  __typename: Cardano.CertificateType.UnregisterDelegateRepresentative, dRepCredential: keyCred(hash), deposit: '500000000',
});
/** A stored row with its body. */
const row = (n: number, height: number, certificates: unknown[], extra: Record<string, unknown> = {}) => ({
  id: id(n), tx_hash: id(n), pending: false, isValid: true, block_height: height, tx_timestamp: 1_700_000_000 + height,
  body: { inputs: [], outputs: [], fee: '0', certificates }, ...extra,
});
/** A confirmed row stored before the backend had its CBOR: no body at all. */
const thin = (n: number, height: number) => ({ id: id(n), tx_hash: id(n), pending: false, block_height: height, tx_timestamp: 1_700_000_000 + height, cbor: null });

describe('ownDRepFromHistory: the certificates in the wallet’s own confirmed transactions', () => {
  it('is null when the history says nothing about this DRep', () => {
    expect(ownDRepFromHistory([], OWN)).toBeNull();
    expect(ownDRepFromHistory(null, OWN)).toBeNull();
    expect(ownDRepFromHistory([row(1, 10, [register(OTHER)])], OWN)).toBeNull();
    expect(ownDRepFromHistory([row(1, 10, [{ __typename: Cardano.CertificateType.VoteDelegation }])], OWN)).toBeNull();
    expect(ownDRepFromHistory([row(1, 10, [register()])], '')).toBeNull();
  });

  it('reads a confirmed registration, with the anchor it published', () => {
    expect(ownDRepFromHistory([row(1, 10, [register()])], OWN)).toEqual({ state: 'registered', txId: id(1), anchorHash: HASH_1 });
    expect(ownDRepFromHistory([row(1, 10, [register(OWN.toUpperCase(), HASH_1.toUpperCase())])], OWN.toUpperCase()))
      .toEqual({ state: 'registered', txId: id(1), anchorHash: HASH_1 });
    expect(ownDRepFromHistory([row(1, 10, [register(OWN, null)])], OWN)?.anchorHash).toBeNull();
  });

  it('lets the newest certificate decide, whatever order the rows are stored in', () => {
    const history = [row(3, 30, [retire()]), row(1, 10, [register()]), row(2, 20, [update()])];
    expect(ownDRepFromHistory(history, OWN)).toEqual({ state: 'retired', txId: id(3), anchorHash: null });
    expect(ownDRepFromHistory([...history, row(4, 40, [register(OWN, HASH_2)])], OWN))
      .toEqual({ state: 'registered', txId: id(4), anchorHash: HASH_2 });
  });

  it('takes an update as registered, with the update’s anchor', () => {
    expect(ownDRepFromHistory([row(1, 10, [register()]), row(2, 20, [update()])], OWN))
      .toEqual({ state: 'registered', txId: id(2), anchorHash: HASH_2 });
    // An update alone: the chain accepts one only from a registered DRep.
    expect(ownDRepFromHistory([row(2, 20, [update()])], OWN)?.state).toBe('registered');
  });

  it('applies the certificates of one transaction in their order', () => {
    expect(ownDRepFromHistory([row(1, 10, [retire(), register(OWN, HASH_2)])], OWN)).toMatchObject({ state: 'registered', anchorHash: HASH_2 });
    expect(ownDRepFromHistory([row(1, 10, [register(), retire()])], OWN)?.state).toBe('retired');
  });

  it('counts nothing that is pending, marked invalid, or of a script with the same hash', () => {
    expect(ownDRepFromHistory([row(1, 10, [register()], { pending: true })], OWN)).toBeNull();
    expect(ownDRepFromHistory([row(1, 10, [register()], { isValid: false })], OWN)).toBeNull();
    const script = { ...register(), dRepCredential: { type: Cardano.CredentialType.ScriptHash, hash: OWN } };
    expect(ownDRepFromHistory([row(1, 10, [script])], OWN)).toBeNull();
  });

  it('survives rows that are not what they should be', () => {
    const junk = [null, 7, 'x', {}, { body: null }, { body: { certificates: 'no' } }, row(1, 10, [null, 'x', { __typename: 5 }, {}])];
    expect(ownDRepFromHistory(junk, OWN)).toBeNull();
    expect(ownDRepFromHistory([...junk, row(2, 20, [register()])], OWN)?.state).toBe('registered');
  });
});

describe('ownDRepFromHistory: a confirmed row stored without its body', () => {
  const noted: OwnDRepSubmission = { txId: id(5), act: 'register', at: 1, anchorHash: HASH_1 };

  it('shows no certificate by itself', () => {
    expect(ownDRepFromHistory([thin(5, 50)], OWN)).toBeNull();
  });

  it('speaks through the wallet’s own note of what it submitted under that id', () => {
    expect(ownDRepFromHistory([thin(5, 50)], OWN, [noted])).toEqual({ state: 'registered', txId: id(5), anchorHash: HASH_1 });
    expect(ownDRepFromHistory([thin(5, 50)], OWN, [{ ...noted, act: 'retire' }])).toEqual({ state: 'retired', txId: id(5), anchorHash: null });
    expect(ownDRepFromHistory([thin(5, 50)], OWN, [{ ...noted, act: 'update', anchorHash: HASH_2 }]))
      .toEqual({ state: 'registered', txId: id(5), anchorHash: HASH_2 });
  });

  it('needs the transaction to be in the history, and confirmed: a note alone proves nothing', () => {
    expect(ownDRepFromHistory([], OWN, [noted])).toBeNull();
    expect(ownDRepFromHistory([thin(6, 60)], OWN, [noted])).toBeNull();
    expect(ownDRepFromHistory([{ ...thin(5, 50), pending: true }], OWN, [noted])).toBeNull();
  });

  it('is ordered with the certificates that are readable', () => {
    // Registered long ago (readable), retired just now (no body yet).
    expect(ownDRepFromHistory([row(1, 10, [register()]), thin(5, 50)], OWN, [{ ...noted, act: 'retire' }])?.state).toBe('retired');
    // A note of an older transaction never outranks a newer certificate.
    expect(ownDRepFromHistory([thin(5, 50), row(7, 70, [retire()])], OWN, [noted])?.state).toBe('retired');
  });

  it('gives way to the body once it is stored: the certificate itself is the better witness', () => {
    // The note says "register", but the transaction that landed under that id retires.
    expect(ownDRepFromHistory([row(5, 50, [retire()])], OWN, [noted])?.state).toBe('retired');
    // A transaction with a body and no DRep certificate of ours is not vouched for by a note.
    expect(ownDRepFromHistory([row(5, 50, [register(OTHER)])], OWN, [noted])).toBeNull();
  });
});

describe('isConfirmedInHistory', () => {
  it('is true only for a transaction the history holds and that is not pending', () => {
    expect(isConfirmedInHistory([thin(5, 50)], id(5))).toBe(true);
    expect(isConfirmedInHistory([thin(5, 50)], id(5).toUpperCase())).toBe(true);
    expect(isConfirmedInHistory([{ tx_hash: id(5), pending: false }], id(5))).toBe(true);
    expect(isConfirmedInHistory([{ ...thin(5, 50), pending: true }], id(5))).toBe(false);
    expect(isConfirmedInHistory([thin(6, 60)], id(5))).toBe(false);
    expect(isConfirmedInHistory([], id(5))).toBe(false);
    expect(isConfirmedInHistory([thin(5, 50)], '')).toBe(false);
    expect(isConfirmedInHistory(undefined, id(5))).toBe(false);
  });
});

describe('ownDRepStanding: the wallet’s own evidence, then the directory', () => {
  const registered = { state: 'registered' as const, txId: id(1), anchorHash: HASH_2 };
  const retired = { state: 'retired' as const, txId: id(3), anchorHash: null };
  const loaded = (record: unknown) => ({ loaded: true, record });
  const notLoaded = { loaded: false, record: null };

  it('says nothing until something does', () => {
    expect(ownDRepStanding(null, notLoaded)).toEqual({ registered: null, source: 'none', directoryBehind: false });
  });

  it('follows the directory when the wallet holds no evidence of its own', () => {
    expect(ownDRepStanding(null, loaded({ registered: true }))).toEqual({ registered: true, source: 'directory', directoryBehind: false });
    expect(ownDRepStanding(null, loaded({ registered: false }))).toMatchObject({ registered: false, source: 'directory' });
    expect(ownDRepStanding(null, loaded(null))).toMatchObject({ registered: false, source: 'directory' });
  });

  it('is registered by its own history while the directory has no row, or still says retired', () => {
    for (const record of [null, { registered: false }]) {
      expect(ownDRepStanding(registered, loaded(record))).toEqual({ registered: true, source: 'history', directoryBehind: true });
    }
    // Before any answer from the directory there is nothing for it to be behind.
    expect(ownDRepStanding(registered, notLoaded)).toEqual({ registered: true, source: 'history', directoryBehind: false });
  });

  it('is retired by its own history while the directory still lists it', () => {
    expect(ownDRepStanding(retired, loaded({ registered: true }))).toEqual({ registered: false, source: 'history', directoryBehind: true });
    expect(ownDRepStanding(retired, loaded({ registered: false }))).toEqual({ registered: false, source: 'history', directoryBehind: false });
    expect(ownDRepStanding(retired, loaded(null))).toMatchObject({ registered: false, directoryBehind: false });
  });

  it('knows the directory’s profile is an older one by its anchor hash', () => {
    expect(ownDRepStanding(registered, loaded({ registered: true, hash: HASH_1 })).directoryBehind).toBe(true);
    expect(ownDRepStanding(registered, loaded({ registered: true, metadata: { meta_hash: HASH_1 } })).directoryBehind).toBe(true);
    expect(ownDRepStanding(registered, loaded({ registered: true, hash: HASH_2.toUpperCase() })).directoryBehind).toBe(false);
    expect(ownDRepStanding(registered, loaded({ registered: true, metadata: { meta_hash: HASH_2 } })).directoryBehind).toBe(false);
    // An anchor the wallet does not know (a note without one) is not compared.
    expect(ownDRepStanding({ ...registered, anchorHash: null }, loaded({ registered: true, hash: HASH_1 })).directoryBehind).toBe(false);
  });
});

describe('the wallet’s notes of its own DRep transactions', () => {
  const note = (n: number, at: number, act: OwnDRepSubmission['act'] = 'register'): OwnDRepSubmission => ({ txId: id(n), act, at });

  it('keeps the newest note of a transaction, and drops what is too old to matter', () => {
    const now = SUBMISSION_KEPT_MS + 1_000;
    expect(withSubmission([note(1, 500), note(2, now - 10)], note(3, now), now)).toEqual([note(2, now - 10), note(3, now)]);
    expect(withSubmission([note(2, now - 10, 'register')], note(2, now, 'retire'), now)).toEqual([note(2, now, 'retire')]);
    expect(withSubmission([note(1, 500)], null, now)).toEqual([]);
  });

  it('never grows without bound', () => {
    const many = Array.from({ length: 30 }, (_, n) => note(n, 1_000 + n));
    expect(withSubmission(many, note(99, 2_000), 2_000)).toHaveLength(8);
    expect(withSubmission(many, note(99, 2_000), 2_000).at(-1)).toEqual(note(99, 2_000));
  });

  it('reads back only what is a note', () => {
    expect(readSubmissions([{ txId: id(1).toUpperCase(), act: 'update', at: 5, anchorHash: HASH_1.toUpperCase() }]))
      .toEqual([{ txId: id(1), act: 'update', at: 5, anchorHash: HASH_1 }]);
    expect(readSubmissions([{ txId: id(1), act: 'retire', at: 5, anchorHash: 'nope' }])).toEqual([{ txId: id(1), act: 'retire', at: 5 }]);
    for (const bad of [null, 'x', {}, [null], [{ txId: 'short', act: 'register', at: 1 }], [{ txId: id(1), act: 'vote', at: 1 }], [{ txId: id(1), act: 'register', at: 'now' }]]) {
      expect(readSubmissions(bad)).toEqual([]);
    }
  });
});

describe('RECHECK_DELAYS_MS', () => {
  it('grows, and ends: no fixed interval, and none forever', () => {
    expect(RECHECK_DELAYS_MS.length).toBeGreaterThan(3);
    expect(RECHECK_DELAYS_MS.length).toBeLessThanOrEqual(10);
    for (let i = 1; i < RECHECK_DELAYS_MS.length; i++) expect(RECHECK_DELAYS_MS[i]).toBeGreaterThan(RECHECK_DELAYS_MS[i - 1]);
    expect(RECHECK_DELAYS_MS[0]).toBeGreaterThanOrEqual(30_000);
  });
});
