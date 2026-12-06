// A vault as a DRep (GV-93): register, vote, update and retire, each built, read by a co-owner's
// approval sheet, signed by two owners with their payment and DRep (role 3) keys, and assembled with
// the payment and DRep scripts in the witness set. And everything that is not the vault's own DRep
// is refused.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Bip32PrivateKey } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { DREP_ROLE } from '@/shared/gerovault';
import type { UnsignedTxBundle, VaultRecord } from '@/modules/gerovault/contracts';
import { buildVaultStake, type VaultStakeAction } from './buildStake';
import { createUnsignedBundle } from './bundle';
import { reviewBundle } from './review';
import { signWithRootKey } from './signer';
import { actsAsScriptDRep, drepWitnessNeeded, stakeWitnessNeeded } from './stakeWitness';
import { spendContextOf, type VaultSpendContext } from './vaultSpendContext';
import { addSignature, assembleTransaction, createWitnessFile, emptyCollection, verifyWitnessFile, witnessKeyHashes } from './witnesses';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, seededRandom, testOwner, testReader, testVaultRecord, type TestOwner } from './__fixtures__/testVault';

const TIP = 60_000_000;
const DEPOSIT = 500_000_000n;
const ACTION = 'ab'.repeat(32);
const ANCHOR = { url: 'https://ops.example/drep.jsonld', dataHash: 'ef'.repeat(32) };
const HARDENED = 0x80000000;

let owners: TestOwner[];
let drepKeys: string[];
let records: VaultRecord[];
let alice: VaultSpendContext;
let bob: VaultSpendContext;

/** An owner's DRep key at `m/1854'/1815'/0'/3/i`, as the DRep key exchange would carry it. */
const drepKeyOf = (owner: TestOwner): string =>
  Bip32PrivateKey.fromBytes(owner.rootKey).derive([HARDENED + 1854, HARDENED + 1815, HARDENED + 0, DREP_ROLE, owner.index]).toPublic().toRawKey().hex();

const withDRep = (record: VaultRecord, keys: Record<string, string>): VaultRecord => ({ ...record, drep: { keys } });

beforeAll(async () => {
  owners = [await testOwner(1), await testOwner(2), await testOwner(5)];
  drepKeys = owners.map(drepKeyOf);
  const keys = Object.fromEntries(owners.map((o, i) => [o.credential, drepKeys[i]]));
  records = await Promise.all([0, 1, 2].map(async i => withDRep(await testVaultRecord(owners, 2, i), keys)));
  [alice, bob] = await Promise.all(records.slice(0, 2).map(spendContextOf));
});

const bodyOf = (cbor: string): Cardano.TxBody => Serialization.TransactionBody.fromCbor(HexBlob(cbor)).toCore();

async function propose(action: VaultStakeAction, context = alice): Promise<{ bundle: UnsignedTxBundle; fee: bigint }> {
  const funding = fundingTransaction([lovelaceOutput(alice.baseAddress, 600_000_000n), lovelaceOutput(alice.baseAddress, 4_000_000n)]);
  const { reader } = testReader([funding]);
  const built = await buildVaultStake({ context, utxos: await reader.utxos(alice.baseAddress), action, protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3) });
  return { bundle: await createUnsignedBundle(alice, built, reader.txCbor), fee: built.fee };
}

async function ownerFile(bundle: UnsignedTxBundle, context: VaultSpendContext, owner: TestOwner, withDRepWitness = true) {
  const witnesses = [await signWithRootKey(owner.rootKey, context.ownIndex, context.self.credential, bundle.txId)];
  if (withDRepWitness) witnesses.push(await signWithRootKey(owner.rootKey, context.ownIndex, context.self.drepKeyHash as string, bundle.txId, DREP_ROLE));
  return createWitnessFile(bundle, context.self, witnesses);
}

async function assembled(bundle: UnsignedTxBundle): Promise<string> {
  let collection = emptyCollection(bundle);
  for (const [context, owner] of [[alice, owners[0]], [bob, owners[1]]] as const) {
    collection = addSignature(collection, await verifyWitnessFile(await ownerFile(bundle, context, owner), bundle, alice)).collection;
  }
  return assembleTransaction(bundle, alice, collection);
}

async function readyReview(bundle: UnsignedTxBundle) {
  const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
  if (review.status !== 'ready') throw new Error(JSON.stringify(review.refusals));
  return review;
}

describe('the vault DRep script', () => {
  it('is 2 of the DRep keys of the three owners, with a CIP-129 script id, once every key is known', () => {
    expect(alice.drep?.drepId).toMatch(/^drep1/);
    expect(alice.drep?.script).toMatchObject({ kind: Cardano.NativeScriptKind.RequireNOf, required: 2 });
    expect(alice.drep?.hash).toBe(bob.drep?.hash);
    expect(alice.drep?.hash).not.toBe(alice.stakeScriptHash);
  });

  it('does not exist while the DRep key of an owner is missing', async () => {
    const partial = await spendContextOf(withDRep(records[0], { [owners[0].credential]: drepKeys[0], [owners[1].credential]: drepKeys[1] }));
    expect(partial.drep).toBeUndefined();
    await expect(propose({ kind: 'drep_register', depositLovelace: DEPOSIT }, partial)).rejects.toMatchObject({ code: 'INVALID_STAKE_ACTION', detail: 'drep' });
  });

  it('refuses a record that names a DRep key for anyone but an owner', async () => {
    await expect(spendContextOf(withDRep(records[0], { ['cc'.repeat(28)]: drepKeys[0] }))).rejects.toMatchObject({ code: 'VAULT_INVALID' });
  });
});

describe('a vault acting as a DRep', () => {
  it('registers, paying the DRep deposit, with its anchor, signed with the DRep keys', async () => {
    const { bundle, fee } = await propose({ kind: 'drep_register', depositLovelace: DEPOSIT, anchor: ANCHOR });
    expect(bodyOf(bundle.bodyCbor).certificates).toEqual([{
      __typename: Cardano.CertificateType.RegisterDelegateRepresentative,
      dRepCredential: { type: Cardano.CredentialType.ScriptHash, hash: alice.drep?.hash },
      deposit: DEPOSIT,
      anchor: ANCHOR,
    }]);
    expect(drepWitnessNeeded(bundle.bodyCbor, alice)).toBe(true);
    expect(stakeWitnessNeeded(bundle.bodyCbor, alice)).toBe(false);
    const review = await readyReview(bundle);
    expect(review.stake.certificates[0]).toMatchObject({ kind: 'drep_registration', deposit: { lovelace: DEPOSIT }, anchor: { url: ANCHOR.url, dataHash: ANCHOR.dataHash } });
    expect(review.leaves.lovelace).toBe(fee + DEPOSIT);

    const txCbor = await assembled(bundle);
    const tx = Serialization.Transaction.fromCbor(txCbor as Serialization.TxCBOR);
    const drepHashes = [alice.self.drepKeyHash, bob.self.drepKeyHash] as string[];
    expect((await witnessKeyHashes(txCbor)).sort()).toEqual([owners[0].credential, owners[1].credential, ...drepHashes].sort());
    const scripts = (tx.witnessSet().nativeScripts()?.toCore() ?? []).map(s => Serialization.NativeScript.fromCore(s).hash());
    expect(scripts).toEqual([alice.paymentScriptHash, alice.drep?.hash]);
    const minimum = BigInt(Math.ceil((txCbor.length / 2) * TEST_PARAMS.minFeeCoefficient + TEST_PARAMS.minFeeConstant));
    expect(tx.body().fee()).toBeGreaterThanOrEqual(minimum);
  });

  it('votes Yes on a governance action, with a rationale anchor; only the fee leaves', async () => {
    const { bundle, fee } = await propose({ kind: 'vote', actionTxId: ACTION, actionIndex: 2, vote: 'yes', anchor: ANCHOR });
    expect(bodyOf(bundle.bodyCbor).votingProcedures).toEqual([{
      voter: { __typename: Cardano.VoterType.dRepScriptHash, credential: { type: Cardano.CredentialType.ScriptHash, hash: alice.drep?.hash } },
      votes: [{ actionId: { id: ACTION, actionIndex: 2 }, votingProcedure: { vote: Cardano.Vote.yes, anchor: ANCHOR } }],
    }]);
    const review = await readyReview(bundle);
    expect(review.votes).toEqual([{ voter: { kind: 'drep_script', hash: alice.drep?.hash }, actionTxId: ACTION, actionIndex: 2, vote: 'yes', anchor: { url: ANCHOR.url, dataHash: ANCHOR.dataHash } }]);
    expect(review.leaves.lovelace).toBe(fee);
    await expect(assembled(bundle)).resolves.toMatch(/^[0-9a-f]+$/);
    // A keyless proposer (GV-153) can tell it acts as a script DRep without knowing the vault's DRep script.
    expect(actsAsScriptDRep(bundle.bodyCbor)).toBe(true);
  });

  it('tells a DRep certificate without the vault’s DRep script, and refuses an unreadable body (GV-153)', async () => {
    const { bundle } = await propose({ kind: 'drep_register', depositLovelace: DEPOSIT, anchor: ANCHOR });
    expect(actsAsScriptDRep(bundle.bodyCbor)).toBe(true);
    expect(actsAsScriptDRep('zz')).toBe(true);
  });

  it('updates its anchor, and retires with the deposit returned', async () => {
    const update = await propose({ kind: 'drep_update', anchor: ANCHOR });
    expect((await readyReview(update.bundle)).stake.certificates[0]).toMatchObject({ kind: 'drep_update', anchor: { url: ANCHOR.url } });
    const retire = await propose({ kind: 'drep_retire', depositLovelace: DEPOSIT });
    const review = await readyReview(retire.bundle);
    expect(review.stake.certificates[0]).toMatchObject({ kind: 'drep_retirement', refund: { lovelace: DEPOSIT } });
    expect(review.leaves.lovelace).toBe(retire.fee);
    await expect(assembled(retire.bundle)).resolves.toMatch(/^[0-9a-f]+$/);
  });
});

describe('what is not the own DRep of the vault', () => {
  // A vault with other DRep keys: its script is another DRep.
  const otherContext = async () => spendContextOf(withDRep(records[0], Object.fromEntries(owners.map(o => [o.credential, drepKeyOf({ ...o, index: o.index + 10 })]))));

  it('refuses a vote cast as another DRep', async () => {
    const { bundle } = await propose({ kind: 'vote', actionTxId: ACTION, actionIndex: 0, vote: 'no' }, await otherContext());
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    expect(review.status === 'refused' && review.refusals.map(r => r.code)).toEqual(['vote_other_voter']);
  });

  it('refuses a DRep certificate of another DRep', async () => {
    const { bundle } = await propose({ kind: 'drep_retire', depositLovelace: DEPOSIT }, await otherContext());
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    expect(review.status === 'refused' && review.refusals.map(r => r.code)).toEqual(['drep_other_credential']);
  });

  it('refuses an owner file without the DRep witness', async () => {
    const { bundle } = await propose({ kind: 'vote', actionTxId: ACTION, actionIndex: 0, vote: 'abstain' });
    await expect(verifyWitnessFile(await ownerFile(bundle, bob, owners[1], false), bundle, alice)).rejects.toMatchObject({ code: 'WITNESS_INVALID', detail: 'drep_missing' });
  });

  it.each([
    ['an action id that is not 32 bytes', { kind: 'vote', actionTxId: 'ab', actionIndex: 0, vote: 'yes' }, 'action'],
    ['a vote that is not yes, no or abstain', { kind: 'vote', actionTxId: ACTION, actionIndex: 0, vote: 'maybe' }, 'vote'],
    ['an anchor that is not https', { kind: 'drep_update', anchor: { url: 'http://ops.example', dataHash: 'ef'.repeat(32) } }, 'anchor'],
    ['an anchor hash that is not 32 bytes', { kind: 'drep_update', anchor: { url: 'https://ops.example', dataHash: 'ef' } }, 'anchor'],
  ])('refuses to build %s', async (_, action, detail) => {
    await expect(propose(action as VaultStakeAction)).rejects.toMatchObject({ code: 'INVALID_STAKE_ACTION', detail });
  });
});

describe('the worker signing a DRep vote', () => {
  it('adds the owner DRep witness at its own index, which the proposer accepts', async () => {
    const { signVaultBundleFlow } = await import('./signBundleFlow');
    const { WalletType } = await import('@/models/types');
    const { bundle } = await propose({ kind: 'vote', actionTxId: ACTION, actionIndex: 1, vote: 'yes' });
    const wallet = { id: 21, network: 'Preprod', type: WalletType.Normal, encryptionMethod: 'password' as const, encryptedPrivateKey: 'sealed' };
    const file = await signVaultBundleFlow({ walletId: 21, vaultId: records[1].vaultId, bundle, password: 'right' }, {
      wallet: () => wallet,
      verifyPassword: async (password: string) => password === 'right',
      decryptRootKey: () => Uint8Array.from(owners[1].rootKey),
      getVault: async () => records[1],
      acceptedVaults: async () => [records[1]],
      currentSlot: () => TIP + 30,
      now: () => 1_700_000_005_000,
    });
    expect(file.vkeyWitnesses.map(w => w.vkey)).toEqual([owners[1].keys.payment, drepKeys[1]]);
    const verified = await verifyWitnessFile(file, bundle, alice);
    expect(verified.drepWitness?.vkey).toBe(drepKeys[1]);
  });
});
