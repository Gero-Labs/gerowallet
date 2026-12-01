// @vitest-environment node
// Maintenance updates on ledger 9: build, carrier bytes, read back, the data the committee signs
// (against fixtures computed with @midnightntwrk/ledger-v9 directly), and every refusal.
import * as ledger from '@midnightntwrk/ledger-v9';
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';
import { MIDNIGHT_VAULT_BUILDS, MIDNIGHT_VAULT_CIRCUITS, loadMidnightVaultVerifierKeys, type MidnightVaultCircuit } from '@/chains/midnight/vault/build';
import type { MidnightOwnerSetBody } from '@/modules/gerovault/midnight/contracts';
import { signUpgrade } from '@/shared/gerovault/midnight/keys';
import fixture from './__fixtures__/dataToSign.json';
import {
  MIDNIGHT_MAINTENANCE_MAX_COUNTER,
  MIDNIGHT_VERIFIER_KEY_HEADER,
  MidnightMaintenanceError,
  buildMidnightCommitteeHandover,
  buildMidnightCompletionUpdate,
  buildMidnightMaintenanceUpdate,
  decodeMidnightMaintenanceUpdate,
  midnightMaintenanceDataToSign,
  midnightVerifierKeySha256,
  readMidnightMaintenanceUpdate,
  signedMidnightMaintenanceUpdate,
  type MidnightMaintenanceErrorCode,
} from './maintenanceUpdate';

const TEST = MIDNIGHT_VAULT_BUILDS.test;
const PRODUCTION = MIDNIGHT_VAULT_BUILDS.production;
const CONTRACT = '22'.repeat(32);
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const secret = (fill: number) => new Uint8Array(32).fill(fill);
/** Fixture keys: `signingKeyFromBip340(01..01)` and so on, as the fixture was made. */
const KEYS = [1, 2, 3].map(fill => ledger.signatureVerifyingKey(ledger.signingKeyFromBip340(secret(fill))).value);
const OUTSIDER = ledger.signatureVerifyingKey(ledger.signingKeyFromBip340(secret(9))).value;

function owners(keys: readonly string[], threshold: number): MidnightOwnerSetBody {
  const slots = keys.map((upgradeKey, i) => ({ approvalKey: (i + 1).toString(16).padStart(2, '0').repeat(64), upgradeKey }));
  return { owners: [...slots, ...Array.from({ length: 5 - slots.length }, () => null)], threshold };
}

async function refusal(promise: Promise<unknown> | (() => unknown)): Promise<MidnightMaintenanceErrorCode> {
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (error) {
    expect(error).toBeInstanceOf(MidnightMaintenanceError);
    return (error as MidnightMaintenanceError).code;
  }
  throw new Error('expected a refusal');
}

/** A carrier made with the ledger directly, for shapes the builder never makes. */
function carrier(updates: ledger.SingleUpdate[], options: { counter?: bigint; network?: string; ttl?: Date; signed?: boolean; extra?: boolean } = {}): string {
  let update = new ledger.MaintenanceUpdate(CONTRACT, updates, options.counter ?? 1n);
  if (options.signed) update = update.addSignature(0n, ledger.signData(ledger.signingKeyFromBip340(secret(1)), update.dataToSign));
  let intent = ledger.Intent.new(options.ttl ?? new Date(0)).addMaintenanceUpdate(update);
  if (options.extra) intent = intent.addMaintenanceUpdate(new ledger.MaintenanceUpdate(CONTRACT, updates, (options.counter ?? 1n) + 1n));
  return hex(ledger.Transaction.fromParts(options.network ?? 'preprod', undefined, undefined, intent).serialize());
}

async function verifierKey(circuit: MidnightVaultCircuit, buildId = TEST.buildId): Promise<ledger.ContractOperationVersionedVerifierKey> {
  return new ledger.ContractOperationVersionedVerifierKey('v4', (await loadMidnightVaultVerifierKeys(buildId))[circuit]);
}
const remove = (name: string, version: 'v3' | 'v4' = 'v4') => new ledger.VerifierKeyRemove(name, new ledger.ContractOperationVersion(version));
const authority = (keys: readonly string[], threshold: number, counter: bigint) =>
  new ledger.ReplaceAuthority(new ledger.ContractMaintenanceAuthority(keys.map(value => ({ tag: 'schnorr' as const, value })), threshold, counter));

describe('the data the committee signs', () => {
  it('is the ledger\'s own, byte for byte (fixtures computed with ledger-v9 directly)', async () => {
    expect(KEYS).toEqual(fixture.keys);
    const handover = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '1', owners: owners(KEYS, 2) });
    expect(hex(handover.dataToSign)).toBe(fixture.handover.dataToSign);

    const completion = await buildMidnightCompletionUpdate({ network: 'preprod', contract: CONTRACT, counter: '0', build: TEST.buildId, owners: owners(KEYS, 2) });
    expect(completion.body.inserts.map(i => i.circuit)).toEqual(fixture.completion.inserts);
    expect(completion.dataToSign.length).toBe(fixture.completion.bytes);
    expect(hex(sha256(completion.dataToSign))).toBe(fixture.completion.sha256);

    const rekey = await buildMidnightMaintenanceUpdate({ network: 'preprod', contract: CONTRACT, counter: '5', build: TEST.buildId, inserts: ['execute'], removals: ['execute'] });
    expect(rekey.dataToSign.length).toBe(fixture.rekey.bytes);
    expect(hex(sha256(rekey.dataToSign))).toBe(fixture.rekey.sha256);
  });

  it('opens with the ledger\'s signing envelope and the contract address, and leaves the network out', async () => {
    const envelope = new TextEncoder().encode('midnight:contract-maintenance-update-signing-envelope[v3]:');
    const built = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '1', owners: owners(KEYS, 2) });
    expect(hex(built.dataToSign.slice(0, envelope.length))).toBe(hex(envelope));
    expect(hex(built.dataToSign.slice(envelope.length, envelope.length + 32))).toBe(CONTRACT);
    // The same update read on another network signs the same bytes: the network is not in them.
    const preview = carrier([authority(KEYS, 2, 2n)], { network: 'preview' });
    expect(hex(decodeMidnightMaintenanceUpdate(preview, 'preview')!.dataToSign)).toBe(hex(built.dataToSign));
  });

  it('is what midnightMaintenanceDataToSign returns, and a w1 signature over it verifies in the ledger', async () => {
    const built = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '1', owners: owners(KEYS, 2) });
    const data = midnightMaintenanceDataToSign(built.update, 'preprod')!;
    expect(hex(data)).toBe(hex(built.dataToSign));
    const signature = signUpgrade(secret(1), data, secret(7));
    expect(ledger.verifySignature({ tag: 'schnorr', value: KEYS[0] }, data, { tag: 'schnorr', value: signature })).toBe(true);
    expect(midnightMaintenanceDataToSign('beef', 'preprod')).toBeUndefined();
  });
});

describe('building and reading back', () => {
  it('round-trips each narrow case: build, carrier bytes, decode', async () => {
    const cases = [
      { network: 'preprod' as const, contract: CONTRACT, counter: '3', build: TEST.buildId, inserts: ['execute', 'deposit'] as MidnightVaultCircuit[] },
      { network: 'preprod' as const, contract: CONTRACT, counter: '3', removals: ['narrowPolicy', 'deposit'] as MidnightVaultCircuit[] },
      { network: 'preprod' as const, contract: CONTRACT, counter: '3', committee: owners(KEYS.slice(0, 2), 1) },
      { network: 'preprod' as const, contract: CONTRACT, counter: '0', build: PRODUCTION.buildId, inserts: ['applyGuardians'] as MidnightVaultCircuit[], removals: ['applyGuardians'] as MidnightVaultCircuit[], committee: owners(KEYS, 3) },
    ];
    for (const spec of cases) {
      const built = await buildMidnightMaintenanceUpdate(spec);
      const decoded = decodeMidnightMaintenanceUpdate(built.update, 'preprod')!;
      expect(decoded).toEqual({ contract: built.contract, counter: built.counter, body: built.body, dataToSign: built.dataToSign });
      expect(decoded.contract).toBe(CONTRACT);
      expect(decoded.counter).toBe(spec.counter);
    }
  });

  it('names inserts by circuit and the pinned SHA-256, in the contract\'s circuit order, removals first', async () => {
    const built = await buildMidnightMaintenanceUpdate({ network: 'preprod', contract: CONTRACT, counter: '3', build: TEST.buildId, inserts: ['execute', 'deposit'], removals: ['execute', 'deposit'] });
    expect(built.body).toEqual({
      inserts: [
        { circuit: 'deposit', verifierKeySha256: TEST.circuits.deposit.verifierKey.sha256 },
        { circuit: 'execute', verifierKeySha256: TEST.circuits.execute.verifierKey.sha256 },
      ],
      removals: ['deposit', 'execute'],
      authority: null,
    });
    const update = readMidnightMaintenanceUpdate(built.update, 'preprod')!;
    expect(update.updates.map(u => u.constructor.name)).toEqual(['VerifierKeyRemove', 'VerifierKeyRemove', 'VerifierKeyInsert', 'VerifierKeyInsert']);
  });

  it('installs the owners\' upgrade keys in slot order, at their threshold, at the next counter', async () => {
    const set: MidnightOwnerSetBody = { owners: [null, { approvalKey: '01'.repeat(64), upgradeKey: KEYS[2] }, null, { approvalKey: '02'.repeat(64), upgradeKey: KEYS[0] }, null], threshold: 2 };
    const built = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '41', owners: set });
    expect(built.body).toEqual({ inserts: [], removals: [], authority: { keys: [KEYS[2], KEYS[0]], threshold: 2 } });
    const replace = readMidnightMaintenanceUpdate(built.update, 'preprod')!.updates[0] as ledger.ReplaceAuthority;
    expect(replace.authority.counter).toBe(42n);
  });

  it('completes a split deployment with the build\'s deferred keys and the owners\' committee', async () => {
    for (const build of [TEST, PRODUCTION]) {
      const built = await buildMidnightCompletionUpdate({ network: 'preprod', contract: CONTRACT, counter: '0', build: build.buildId, owners: owners(KEYS, 2) });
      expect(built.body.inserts).toEqual(build.deferred.map(circuit => ({ circuit, verifierKeySha256: build.circuits[circuit].verifierKey.sha256 })));
      expect(built.body.removals).toEqual([]);
      expect(built.body.authority).toEqual({ keys: KEYS, threshold: 2 });
      expect(built.update.length / 2).toBeLessThan(32 * 1024);
    }
  });

  it('reads the pinned SHA-256 of every verifier key of both builds from the ledger\'s header-less rawVk', async () => {
    for (const build of [TEST, PRODUCTION]) {
      const keys = await loadMidnightVaultVerifierKeys(build.buildId);
      for (const circuit of MIDNIGHT_VAULT_CIRCUITS) {
        const versioned = new ledger.ContractOperationVersionedVerifierKey('v4', keys[circuit]);
        expect(new TextDecoder().decode(keys[circuit].slice(0, MIDNIGHT_VERIFIER_KEY_HEADER.length))).toBe(MIDNIGHT_VERIFIER_KEY_HEADER);
        expect(hex(versioned.rawVk)).toBe(hex(keys[circuit].slice(MIDNIGHT_VERIFIER_KEY_HEADER.length)));
        expect(midnightVerifierKeySha256(versioned.rawVk)).toBe(build.circuits[circuit].verifierKey.sha256);
      }
    }
  });

  it('builds the same body and signed data every time (the carrier bytes themselves carry fresh binding randomness)', async () => {
    const spec = { network: 'preprod' as const, contract: CONTRACT, counter: '1', committee: owners(KEYS, 2) };
    const [a, b] = [await buildMidnightMaintenanceUpdate(spec), await buildMidnightMaintenanceUpdate(spec)];
    expect(hex(a.dataToSign)).toBe(hex(b.dataToSign));
    expect(a.body).toEqual(b.body);
  });
});

describe('building refuses anything outside the narrow cases', () => {
  const base = { network: 'preprod' as const, contract: CONTRACT, counter: '1', committee: owners(KEYS, 2) };

  it('refuses closed networks, bad contracts and counters', async () => {
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, network: 'mainnet' }))).toBe('NETWORK_CLOSED');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, network: 'preview' }))).toBe('NETWORK_CLOSED');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, contract: 'AA'.repeat(32) }))).toBe('INVALID_CONTRACT');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, contract: '22'.repeat(31) }))).toBe('INVALID_CONTRACT');
    for (const counter of ['-1', '01', '1.0', '', (MIDNIGHT_MAINTENANCE_MAX_COUNTER + 1n).toString()]) {
      expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, counter }))).toBe('INVALID_COUNTER');
    }
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, counter: MIDNIGHT_MAINTENANCE_MAX_COUNTER.toString() }))).toBe('COUNTER_EXHAUSTED');
  });

  it('refuses keys from no pinned build, and unknown or repeated circuits', async () => {
    const insert = { network: 'preprod' as const, contract: CONTRACT, counter: '1', inserts: ['execute'] as MidnightVaultCircuit[] };
    expect(await refusal(buildMidnightMaintenanceUpdate(insert))).toBe('UNKNOWN_BUILD');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...insert, build: 'gvmn-test-0000000000000000' }))).toBe('UNKNOWN_BUILD');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...insert, inserts: ['transfer' as MidnightVaultCircuit], build: TEST.buildId }))).toBe('UNKNOWN_CIRCUIT');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...insert, removals: ['transfer' as MidnightVaultCircuit] }))).toBe('UNKNOWN_CIRCUIT');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...insert, inserts: ['execute', 'execute'], build: TEST.buildId }))).toBe('DUPLICATE_CIRCUIT');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...insert, inserts: [], removals: ['deposit', 'deposit'] }))).toBe('DUPLICATE_CIRCUIT');
    expect(await refusal(buildMidnightCompletionUpdate({ network: 'preprod', contract: CONTRACT, counter: '0', build: 'nope', owners: owners(KEYS, 2) }))).toBe('UNKNOWN_BUILD');
  });

  it('refuses a committee that is not a valid owner set', async () => {
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, committee: owners(KEYS, 0) }))).toBe('INVALID_OWNERS');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, committee: owners(KEYS, 4) }))).toBe('INVALID_OWNERS');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, committee: owners([KEYS[0], KEYS[0]], 1) }))).toBe('INVALID_OWNERS');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, committee: owners([], 1) }))).toBe('INVALID_OWNERS');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, committee: owners(['ff'.repeat(32)], 1) }))).toBe('INVALID_OWNERS');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, committee: owners([KEYS[0].toUpperCase()], 1) }))).toBe('INVALID_OWNERS');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, committee: { owners: [{ approvalKey: '01'.repeat(64), upgradeKey: KEYS[0] }], threshold: 1.5 } }))).toBe('INVALID_OWNERS');
  });

  it('refuses an update that changes nothing', async () => {
    expect(await refusal(buildMidnightMaintenanceUpdate({ network: 'preprod', contract: CONTRACT, counter: '1' }))).toBe('EMPTY_UPDATE');
    expect(await refusal(buildMidnightMaintenanceUpdate({ ...base, committee: null }))).toBe('EMPTY_UPDATE');
  });
});

describe('reading refuses what is not a canonical carrier of the network', () => {
  it('reads a carrier made with the ledger directly in canonical form', async () => {
    const decoded = decodeMidnightMaintenanceUpdate(carrier([remove('deposit'), new ledger.VerifierKeyInsert('deposit', await verifierKey('deposit')), authority(KEYS, 2, 2n)]), 'preprod');
    expect(decoded?.body).toEqual({
      inserts: [{ circuit: 'deposit', verifierKeySha256: TEST.circuits.deposit.verifierKey.sha256 }],
      removals: ['deposit'],
      authority: { keys: KEYS, threshold: 2 },
    });
  });

  it('passes unknown circuit names and unpinned keys through for the review to refuse', async () => {
    const decoded = decodeMidnightMaintenanceUpdate(carrier([remove('transfer'), new ledger.VerifierKeyInsert('mint', await verifierKey('execute'))]), 'preprod');
    expect(decoded?.body).toEqual({ inserts: [{ circuit: 'mint', verifierKeySha256: TEST.circuits.execute.verifierKey.sha256 }], removals: ['transfer'], authority: null });
    // The ledger accepts committees the vault never makes; the review refuses them (MAINTENANCE_AUTHORITY_INVALID).
    expect(decodeMidnightMaintenanceUpdate(carrier([authority([KEYS[0], KEYS[0]], 0, 2n)]), 'preprod')?.body.authority).toEqual({ keys: [KEYS[0], KEYS[0]], threshold: 0 });
  });

  it('refuses another network, the wrong time-to-live, a signed update, a second action, and bytes that are not a carrier', async () => {
    const good = carrier([authority(KEYS, 2, 2n)]);
    expect(decodeMidnightMaintenanceUpdate(good, 'preprod')).toBeDefined();
    expect(decodeMidnightMaintenanceUpdate(good, 'preview')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(good, 'Preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([authority(KEYS, 2, 2n)], { ttl: new Date(1_800_000_000_000) }), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([authority(KEYS, 2, 2n)], { signed: true }), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([authority(KEYS, 2, 2n)], { extra: true }), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(hex(ledger.Transaction.fromParts('preprod').serialize()), 'preprod')).toBeUndefined();
    for (const bad of ['', 'beef', good.toUpperCase(), `${good}00`, good.slice(0, -2), `0x${good}`, 42, null]) {
      expect(decodeMidnightMaintenanceUpdate(bad, 'preprod')).toBeUndefined();
    }
    expect(decodeMidnightMaintenanceUpdate('00'.repeat(128 * 1024 + 1), 'preprod')).toBeUndefined();
  });

  it('refuses a committee change at any counter but the update\'s plus one (the ledger\'s normal form)', () => {
    for (const counter of [0n, 1n, 3n]) expect(decodeMidnightMaintenanceUpdate(carrier([authority(KEYS, 2, counter)]), 'preprod')).toBeUndefined();
  });

  it('refuses what the body cannot say: IR changes, other key versions, ECDSA committee keys, an empty update', async () => {
    expect(decodeMidnightMaintenanceUpdate(carrier([new ledger.IrInsert('deposit', new Uint8Array([1, 2, 3]))]), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([new ledger.IrRemove('deposit')]), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([remove('deposit', 'v3')]), 'preprod')).toBeUndefined();
    const ecdsa = ledger.signatureVerifyingKey(ledger.sampleSigningKey('ecdsa'));
    const mixed = new ledger.ReplaceAuthority(new ledger.ContractMaintenanceAuthority([{ tag: 'schnorr', value: KEYS[0] }, ecdsa], 1, 2n));
    expect(decodeMidnightMaintenanceUpdate(carrier([mixed]), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([]), 'preprod')).toBeUndefined();
  });

  it('refuses another order or a repeat: an insert before a removal, a removal after the committee change, two committee changes, a circuit twice', async () => {
    const insert = new ledger.VerifierKeyInsert('deposit', await verifierKey('deposit'));
    expect(decodeMidnightMaintenanceUpdate(carrier([insert, remove('execute')]), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([authority(KEYS, 2, 2n), remove('execute')]), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([authority(KEYS, 2, 2n), insert]), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([authority(KEYS, 2, 2n), authority(KEYS, 1, 2n)]), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([remove('deposit'), remove('deposit')]), 'preprod')).toBeUndefined();
    expect(decodeMidnightMaintenanceUpdate(carrier([insert, insert]), 'preprod')).toBeUndefined();
  });
});

describe('attaching the committee\'s signatures', () => {
  const committee = { keys: KEYS, threshold: 2, counter: '1' };
  const sign = (fill: number, data: Uint8Array) => ({ key: KEYS[fill - 1], signature: signUpgrade(secret(fill), data, secret(8)) });

  it('adds each valid member signature at its committee position, in order', async () => {
    const built = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '1', owners: owners([OUTSIDER], 1) });
    const signed = signedMidnightMaintenanceUpdate(built.update, 'preprod', committee, [sign(3, built.dataToSign), sign(1, built.dataToSign)]);
    expect(signed.signatures.map(([index]) => index)).toEqual([0n, 2n]);
    expect(hex(signed.dataToSign)).toBe(hex(built.dataToSign));
    for (const [index, signature] of signed.signatures) {
      expect(ledger.verifySignature({ tag: 'schnorr', value: KEYS[Number(index)] }, built.dataToSign, signature)).toBe(true);
    }
  });

  it('refuses outsiders, repeats, bad signatures, too few, another counter, and an unusable committee', async () => {
    const built = await buildMidnightCommitteeHandover({ network: 'preprod', contract: CONTRACT, counter: '1', owners: owners([OUTSIDER], 1) });
    const data = built.dataToSign;
    const attach = (approvals: { key: string; signature: string }[], c: typeof committee = committee) => () => signedMidnightMaintenanceUpdate(built.update, 'preprod', c, approvals);
    expect(await refusal(attach([sign(1, data), { key: OUTSIDER, signature: signUpgrade(secret(9), data) }]))).toBe('NOT_A_MEMBER');
    expect(await refusal(attach([sign(1, data), sign(1, data)]))).toBe('DUPLICATE_SIGNER');
    expect(await refusal(attach([sign(1, data), sign(2, new TextEncoder().encode('other'))]))).toBe('SIGNATURE_INVALID');
    expect(await refusal(attach([sign(1, data), { key: KEYS[1], signature: 'zz' }]))).toBe('SIGNATURE_INVALID');
    expect(await refusal(attach([sign(1, data)]))).toBe('BELOW_THRESHOLD');
    expect(await refusal(attach([sign(1, data), sign(2, data)], { ...committee, counter: '2' }))).toBe('COUNTER_MISMATCH');
    expect(await refusal(attach([sign(1, data), sign(2, data)], { ...committee, threshold: 0 }))).toBe('INVALID_COMMITTEE');
    expect(await refusal(attach([sign(1, data), sign(2, data)], { ...committee, keys: [KEYS[0], KEYS[0]] }))).toBe('INVALID_COMMITTEE');
    expect(await refusal(() => signedMidnightMaintenanceUpdate('beef', 'preprod', committee, []))).toBe('MALFORMED_UPDATE');
  });
});
