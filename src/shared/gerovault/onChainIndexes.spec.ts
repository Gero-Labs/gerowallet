// The wallet's own vault indexes found in registered scripts (onChainIndexes.ts): key hashes read
// from a transaction only when its body hashes to the id asked for, and the index scan with its gap.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import { testAccounts } from './__fixtures__/manifest';
import { deriveRoleKeys, deriveVaultKey, multisigAccountPublicKey } from './keys';
import { nativeScriptKeyHashes, ownIndexesOnChain, transactionKeyHashes } from './onChainIndexes';
import type { RoleKeys } from './types';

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
});

describe('transactionKeyHashes', () => {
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
  let roles: RoleKeys;
  const paymentAt = async (i: number) => (await deriveVaultKey(roles.payment, i)).keyHash;
  const stakeAt = async (i: number) => (await deriveVaultKey(roles.stake, i)).keyHash;

  beforeAll(async () => {
    const [account] = await testAccounts();
    roles = await deriveRoleKeys(multisigAccountPublicKey(account.toPublic().hex()));
  });

  it('finds an index by its payment key or by its stake key', async () => {
    const registered = new Set([await paymentAt(1), await stakeAt(3), A]);
    expect(await ownIndexesOnChain(roles, registered, { held: [], released: [] })).toEqual([1, 3]);
  });

  it('reports index 0 when another wallet used it', async () => {
    expect(await ownIndexesOnChain(roles, new Set([await paymentAt(0)]), { held: [], released: [] })).toEqual([0]);
  });

  it('stops after 20 quiet indexes, and held or released ones restart the count', async () => {
    const registered = new Set([await paymentAt(25)]);
    expect(await ownIndexesOnChain(roles, registered, { held: [], released: [] })).toEqual([]);
    // A vault this device holds at 10 keeps the scan going past 25.
    expect(await ownIndexesOnChain(roles, registered, { held: [{ index: 10, kind: 'vault' }], released: [] })).toEqual([25]);
    // A registered index restarts it too: 15, then 25 within the next 20.
    const chained = new Set([await paymentAt(15), await paymentAt(25)]);
    expect(await ownIndexesOnChain(roles, chained, { held: [], released: [{ index: 3 }] })).toEqual([15, 25]);
  });
});
