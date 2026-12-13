// The wallet's own vault indexes found in registered scripts (onChainIndexes.ts): key hashes read
// from a transaction only when its body hashes to the id asked for, and the index scan with its gap.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import { testAccounts } from './__fixtures__/manifest';
import { Bip32PublicKey } from '@cardano-sdk/crypto';
import { deriveRoleKeys, deriveVaultKey, multisigAccountPublicKey } from './keys';
import { chainScanProblem, nativeScriptKeyHashes, ownIndexesOnChain, RegistrationScanError, transactionKeyHashes } from './onChainIndexes';
import type { MultisigAccountPublicKey, RoleKeys } from './types';

const sig = (keyHash: string): Cardano.NativeScript => ({
  __type: Cardano.ScriptType.Native,
  kind: Cardano.NativeScriptKind.RequireSignature,
  keyHash: Ed25519KeyHashHex(keyHash),
});
const atLeast = (required: number, scripts: Cardano.NativeScript[]): Cardano.NativeScript => ({
  __type: Cardano.ScriptType.Native,
  kind: Cardano.NativeScriptKind.RequireNOf,
  required,
  scripts,
});

/** A transaction carrying `aux` in its auxiliary data and `witness` in its witness set. */
function txCbor(aux: Cardano.NativeScript[], witness: Cardano.NativeScript[] = [], fee = 200_000n): { cbor: string; id: string } {
  const TX = '0'.repeat(64);
  const core = {
    id: TX,
    body: { inputs: [{ txId: TX, index: 0 }], outputs: [], fee },
    witness: { signatures: new Map(), ...(witness.length > 0 ? { scripts: witness } : {}) },
    ...(aux.length > 0 ? { auxiliaryData: { scripts: aux } } : {}),
  } as unknown as Cardano.Tx;
  const tx = Serialization.Transaction.fromCore(core);
  return { cbor: tx.toCbor(), id: String(tx.getId()) };
}

const A = 'a'.repeat(56);
const B = 'b'.repeat(56);
const C = 'c'.repeat(56);

describe('nativeScriptKeyHashes', () => {
  it('finds every key at any depth, and none in time locks', () => {
    const script: Cardano.NativeScript = {
      __type: Cardano.ScriptType.Native,
      kind: Cardano.NativeScriptKind.RequireAnyOf,
      scripts: [
        atLeast(1, [sig(A), sig(B)]),
        {
          __type: Cardano.ScriptType.Native,
          kind: Cardano.NativeScriptKind.RequireAllOf,
          scripts: [sig(C), { __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireTimeAfter, slot: Cardano.Slot(10) }],
        },
      ],
    };
    expect(nativeScriptKeyHashes(script).sort()).toEqual([A, B, C]);
  });

  it('finds the key of a guard script, and walks scripts deeper than any wallet writes', () => {
    const guard = { __type: Cardano.ScriptType.Native, kind: Cardano.NativeScriptKind.RequireGuard, credential: { type: Cardano.CredentialType.KeyHash, hash: A } } as unknown as Cardano.NativeScript;
    expect(nativeScriptKeyHashes(guard)).toEqual([A]);
    let deep: Cardano.NativeScript = sig(B);
    for (let i = 0; i < 40; i++) deep = atLeast(1, [deep]);
    expect(nativeScriptKeyHashes(deep)).toEqual([B]);
  });
});

describe('chainScanProblem', () => {
  it('tells a failure trying again may clear from one it cannot', () => {
    expect(chainScanProblem(new RegistrationScanError('UNREADABLE', 'x'))).toBe('CHAIN_UNREADABLE');
    expect(chainScanProblem(new RegistrationScanError('TOO_MANY', 'x'))).toBe('CHAIN_UNSUPPORTED');
    expect(chainScanProblem(new RegistrationScanError('UNDECODABLE', 'x'))).toBe('CHAIN_UNSUPPORTED');
    expect(chainScanProblem(Object.assign(new Error('x'), { code: 'TOO_MANY' }))).toBe('CHAIN_UNREADABLE');
    expect(chainScanProblem(undefined)).toBe('CHAIN_UNREADABLE');
  });
});

describe('transactionKeyHashes', () => {
  it('reads reference scripts of outputs and the keys of the participants map', () => {
    const TX = '0'.repeat(64);
    const label = new Map<Cardano.Metadatum, Cardano.Metadatum>([
      ['types', [0n]],
      ['participants', new Map<Cardano.Metadatum, Cardano.Metadatum>([[C, new Map([['name', 'Dana']])], [Uint8Array.from(Buffer.from('d'.repeat(56), 'hex')), new Map([['name', 'Yuval']])]])],
    ]);
    const core = {
      id: TX,
      body: {
        inputs: [{ txId: TX, index: 0 }],
        outputs: [{ address: Cardano.PaymentAddress('addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz'), value: { coins: 2_000_000n }, scriptReference: sig(A) }],
        fee: 200_000n,
      },
      witness: { signatures: new Map() },
      auxiliaryData: { blob: new Map([[1854n, label]]), scripts: [sig(B)] },
    } as unknown as Cardano.Tx;
    const tx = Serialization.Transaction.fromCore(core);
    const read = transactionKeyHashes(tx.toCbor(), String(tx.getId()));
    expect(read.ok && [...read.keyHashes].sort()).toEqual([A, B, C, 'd'.repeat(56)]);
  });


  it('reads the scripts of the auxiliary data and of the witness set', () => {
    const { cbor, id } = txCbor([atLeast(2, [sig(A), sig(B)])], [sig(C)]);
    const read = transactionKeyHashes(cbor, id);
    expect(read.ok).toBe(true);
    expect(read.ok && [...read.keyHashes].sort()).toEqual([A, B, C]);
  });

  it('reads nothing from bytes that are not the transaction asked for', () => {
    const { cbor } = txCbor([sig(A)]);
    expect(transactionKeyHashes(cbor, 'f'.repeat(64))).toEqual({ ok: false, reason: 'wrong-transaction' });
    expect(transactionKeyHashes('zz', 'f'.repeat(64))).toEqual({ ok: false, reason: 'undecodable' });
    expect(transactionKeyHashes(cbor, 'not a hash')).toEqual({ ok: false, reason: 'wrong-transaction' });
  });

  it('answers no keys for a transaction without native scripts', () => {
    const { cbor, id } = txCbor([]);
    expect(transactionKeyHashes(cbor, id)).toEqual({ ok: true, keyHashes: [] });
  });
});

describe('ownIndexesOnChain', () => {
  let account: MultisigAccountPublicKey;
  let roles: RoleKeys;
  const paymentAt = async (i: number) => (await deriveVaultKey(roles.payment, i)).keyHash;
  const stakeAt = async (i: number) => (await deriveVaultKey(roles.stake, i)).keyHash;
  const drepAt = (i: number) => Bip32PublicKey.fromHex(account.hex).derive([3, i]).toRawKey().hash().hex();

  beforeAll(async () => {
    const [root] = await testAccounts();
    account = multisigAccountPublicKey(root.toPublic().hex());
    roles = await deriveRoleKeys(account);
  });

  it('finds an index by its payment, stake or DRep key', async () => {
    const registered = new Set([await paymentAt(1), await stakeAt(3), drepAt(5), A]);
    expect(await ownIndexesOnChain(account, registered, { held: [], released: [] })).toEqual([1, 3, 5]);
  });

  it('reports index 0 when another wallet used it', async () => {
    expect(await ownIndexesOnChain(account, new Set([await paymentAt(0)]), { held: [], released: [] })).toEqual([0]);
  });

  it('stops after 20 quiet indexes, and held or released ones restart the count', async () => {
    const registered = new Set([await paymentAt(25)]);
    expect(await ownIndexesOnChain(account, registered, { held: [], released: [] })).toEqual([]);
    // A vault this device holds at 10 keeps the scan going past 25.
    expect(await ownIndexesOnChain(account, registered, { held: [{ index: 10, kind: 'vault' }], released: [] })).toEqual([25]);
    // A registered index restarts it too: 15, then 25 within the next 20.
    const chained = new Set([await paymentAt(15), await paymentAt(25)]);
    expect(await ownIndexesOnChain(account, chained, { held: [], released: [{ index: 3 }] })).toEqual([15, 25]);
  });
});
