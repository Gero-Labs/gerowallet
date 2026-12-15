// The vault's own staking (GV-17, GV-31): register and delegate, withdraw, deregister. Each is
// built, read by a co-owner's approval sheet, signed by two owners with both their payment and
// stake keys, and assembled with both scripts in the witness set.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex, Ed25519PublicKey, Ed25519Signature, ready } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { ROLE } from '@/shared/gerovault';
import { buildVaultSpend } from './buildSpend';
import { buildVaultStake, readDRep, vaultRewardAccount, type VaultStakeAction } from './buildStake';
import { toCip129 } from '@/shared/utils/drepId';
import type { UnsignedTxBundle } from '@/modules/gerovault/contracts';
import { createUnsignedBundle } from './bundle';
import { reviewBundle } from './review';
import { signWithRootKey } from './signer';
import { stakeWitnessNeeded } from './stakeWitness';
import { spendContextOf, type VaultSpendContext } from './vaultSpendContext';
import { addSignature, assembleTransaction, createWitnessFile, emptyCollection, verifyWitnessFile, witnessKeyHashes } from './witnesses';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testOwner, testReader, testVaultRecord, type TestOwner } from './__fixtures__/testVault';

const TIP = 60_000_000;
const POOL = Cardano.PoolId.fromKeyHash(Ed25519KeyHashHex('ab'.repeat(28)));
const DEPOSIT = 2_000_000n;

let owners: TestOwner[];
let alice: VaultSpendContext;
let bob: VaultSpendContext;

beforeAll(async () => {
  owners = [await testOwner(1), await testOwner(2), await testOwner(5)];
  [alice, bob] = await Promise.all([0, 1].map(async i => spendContextOf(await testVaultRecord(owners, 2, i))));
});

const bodyOf = (cbor: string): Cardano.TxBody => Serialization.TransactionBody.fromCbor(HexBlob(cbor)).toCore();

async function propose(action: VaultStakeAction, context = alice): Promise<{ bundle: UnsignedTxBundle; fee: bigint }> {
  const funding = fundingTransaction([lovelaceOutput(alice.baseAddress, 20_000_000n), lovelaceOutput(alice.baseAddress, 4_000_000n)]);
  const { reader } = testReader([funding]);
  const built = await buildVaultStake({
    context,
    utxos: await reader.utxos(alice.baseAddress),
    action,
    protocolParameters: TEST_PARAMS,
    currentSlot: TIP,
    random: seededRandom(3),
  });
  return { bundle: await createUnsignedBundle(alice, built, reader.txCbor), fee: built.fee };
}

/** One owner's file for `bundle`: the payment witness, and the stake one unless `paymentOnly`. */
async function ownerFile(bundle: UnsignedTxBundle, context: VaultSpendContext, owner: TestOwner, paymentOnly = false) {
  const witnesses = [await signWithRootKey(owner.rootKey, context.ownIndex, context.self.credential, bundle.txId)];
  if (!paymentOnly) witnesses.push(await signWithRootKey(owner.rootKey, context.ownIndex, context.self.stakeKeyHash, bundle.txId, ROLE.STAKE));
  return createWitnessFile(bundle, context.self, witnesses);
}

async function assembled(bundle: UnsignedTxBundle): Promise<string> {
  let collection = emptyCollection(bundle);
  for (const [context, owner] of [[alice, owners[0]], [bob, owners[1]]] as const) {
    collection = addSignature(collection, await verifyWitnessFile(await ownerFile(bundle, context, owner), bundle, alice)).collection;
  }
  return assembleTransaction(bundle, alice, collection);
}

describe('a vault staking action', () => {
  it('registers the stake script and delegates, and is assembled with both keys of each owner and both scripts', async () => {
    const { bundle, fee } = await propose({ kind: 'register_delegate', poolId: POOL, depositLovelace: DEPOSIT });
    const body = bodyOf(bundle.bodyCbor);
    const stakeCredential = { type: Cardano.CredentialType.ScriptHash, hash: alice.stakeScriptHash };
    // Two certificates, never the combined one: a Trezor owner could not sign that (GV-107).
    expect(body.certificates).toEqual([
      { __typename: Cardano.CertificateType.Registration, stakeCredential, deposit: DEPOSIT },
      { __typename: Cardano.CertificateType.StakeDelegation, stakeCredential, poolId: POOL },
    ]);
    expect(body.withdrawals).toBeUndefined();
    expect(body.outputs.every(o => o.address === alice.baseAddress)).toBe(true);
    expect(stakeWitnessNeeded(bundle.bodyCbor, alice)).toBe(true);

    // The co-owner's sheet: the registration with its pool and deposit, and the deposit leaving with the fee.
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    if (review.status !== 'ready') throw new Error(JSON.stringify(review.refusals));
    expect(review.stake.certificates).toHaveLength(2);
    expect(review.stake.certificates[0]).toMatchObject({ kind: 'stake_registration', form: 'conway', deposit: { lovelace: DEPOSIT } });
    expect(review.stake.certificates[1]).toMatchObject({ kind: 'stake_delegation', pool: { poolId: POOL } });
    expect(review.stake.depositPaidLovelace).toBe(DEPOSIT);
    expect(review.leaves.lovelace).toBe(fee + DEPOSIT);

    const txCbor = await assembled(bundle);
    const tx = Serialization.Transaction.fromCbor(txCbor as Serialization.TxCBOR);
    expect(tx.body().toCbor()).toBe(bundle.bodyCbor);
    expect((await witnessKeyHashes(txCbor)).sort()).toEqual([owners[0].credential, owners[1].credential, owners[0].stakeKeyHash, owners[1].stakeKeyHash].sort());
    const scripts = (tx.witnessSet().nativeScripts()?.toCore() ?? []).map(s => Serialization.NativeScript.fromCore(s).hash());
    expect(scripts).toEqual([alice.paymentScriptHash, alice.stakeScriptHash]);
    await ready();
    for (const [vkey, signature] of tx.witnessSet().vkeys()!.toCore()) {
      expect(Ed25519PublicKey.fromHex(vkey).verify(Ed25519Signature.fromHex(signature), HexBlob(bundle.txId))).toBe(true);
    }
    // The fee covers the transaction at the size it has with four witnesses and two scripts.
    const minimum = BigInt(Math.ceil((txCbor.length / 2) * TEST_PARAMS.minFeeCoefficient + TEST_PARAMS.minFeeConstant));
    expect(tx.body().fee()).toBeGreaterThanOrEqual(minimum);
  });

  it('moves the delegation of a registered vault', async () => {
    const { bundle, fee } = await propose({ kind: 'delegate', poolId: POOL });
    expect(bodyOf(bundle.bodyCbor).certificates?.map(c => c.__typename)).toEqual([Cardano.CertificateType.StakeDelegation]);
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    if (review.status !== 'ready') throw new Error(JSON.stringify(review.refusals));
    expect(review.stake.certificates[0]).toMatchObject({ kind: 'stake_delegation', pool: { poolId: POOL } });
    expect(review.leaves.lovelace).toBe(fee);
    await expect(assembled(bundle)).resolves.toMatch(/^[0-9a-f]+$/);
  });

  it('withdraws the rewards into the vault: only the fee leaves', async () => {
    const { bundle, fee } = await propose({ kind: 'withdraw', rewardsLovelace: 3_500_000n });
    const body = bodyOf(bundle.bodyCbor);
    expect(body.withdrawals).toEqual([{ stakeAddress: vaultRewardAccount(alice), quantity: 3_500_000n }]);
    expect(body.certificates).toBeUndefined();
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    if (review.status !== 'ready') throw new Error(JSON.stringify(review.refusals));
    expect(review.stake.withdrawnLovelace).toBe(3_500_000n);
    expect(review.leaves.lovelace).toBe(fee);
    await expect(assembled(bundle)).resolves.toMatch(/^[0-9a-f]+$/);
  });

  it('deregisters with the rewards withdrawn and the deposit returned', async () => {
    const { bundle, fee } = await propose({ kind: 'deregister', depositLovelace: DEPOSIT, rewardsLovelace: 700_000n });
    const body = bodyOf(bundle.bodyCbor);
    expect(body.certificates?.map(c => c.__typename)).toEqual([Cardano.CertificateType.Unregistration]);
    expect(body.withdrawals?.map(w => w.quantity)).toEqual([700_000n]);
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    if (review.status !== 'ready') throw new Error(JSON.stringify(review.refusals));
    expect(review.stake.certificates[0]).toMatchObject({ kind: 'stake_deregistration', refund: { lovelace: DEPOSIT } });
    expect(review.stake.depositRefundedLovelace).toBe(DEPOSIT);
    expect(review.leaves.lovelace).toBe(fee);
    await expect(assembled(bundle)).resolves.toMatch(/^[0-9a-f]+$/);
  });

  it('refuses an owner file without the stake witness', async () => {
    const { bundle } = await propose({ kind: 'delegate', poolId: POOL });
    await expect(verifyWitnessFile(await ownerFile(bundle, bob, owners[1], true), bundle, alice))
      .rejects.toMatchObject({ code: 'WITNESS_INVALID', detail: 'stake_missing' });
  });

  it('refuses a stake witness on a plain spend', async () => {
    const funding = fundingTransaction([lovelaceOutput(alice.baseAddress, 20_000_000n)]);
    const { reader } = testReader([funding]);
    const built = await buildVaultSpend({
      context: alice,
      utxos: await reader.utxos(alice.baseAddress),
      recipients: [{ address: payeeAddress(), lovelace: 2_000_000n }],
      protocolParameters: TEST_PARAMS,
      currentSlot: TIP,
    });
    const bundle = await createUnsignedBundle(alice, built, reader.txCbor);
    expect(stakeWitnessNeeded(bundle.bodyCbor, alice)).toBe(false);
    await expect(verifyWitnessFile(await ownerFile(bundle, bob, owners[1]), bundle, alice))
      .rejects.toMatchObject({ code: 'WITNESS_INVALID', detail: 'not_needed' });
  });

  it('is refused by the sheet when it acts on another stake credential', async () => {
    const other: VaultSpendContext = { ...alice, stakeScriptHash: 'ee'.repeat(28) };
    const { bundle } = await propose({ kind: 'delegate', poolId: POOL }, other);
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    expect(review.status).toBe('refused');
    if (review.status !== 'refused') return;
    expect(review.refusals.map(r => r.code)).toContain('stake_other_credential');
  });

  it('refuses a pool id or an amount that cannot be right', async () => {
    await expect(propose({ kind: 'delegate', poolId: 'pool1nope' })).rejects.toMatchObject({ code: 'INVALID_STAKE_ACTION', detail: 'pool' });
    await expect(propose({ kind: 'register_delegate', poolId: POOL, depositLovelace: 0n })).rejects.toMatchObject({ code: 'INVALID_STAKE_ACTION', detail: 'deposit' });
    await expect(propose({ kind: 'withdraw', rewardsLovelace: 0n })).rejects.toMatchObject({ code: 'INVALID_STAKE_ACTION', detail: 'rewards' });
    await expect(propose({ kind: 'deregister', depositLovelace: DEPOSIT, rewardsLovelace: -1n })).rejects.toMatchObject({ code: 'INVALID_STAKE_ACTION', detail: 'rewards' });
  });
});

// GV-92: the vault's vote delegate, its own proposal.
describe('a vault vote delegation', () => {
  const DREP_KEY = 'cd'.repeat(28);

  it('delegates a registered vault\u2019s vote to Always abstain, signed with both keys of each owner', async () => {
    const { bundle, fee } = await propose({ kind: 'vote_delegate', drep: 'drep_always_abstain' });
    const body = bodyOf(bundle.bodyCbor);
    expect(body.certificates).toEqual([{
      __typename: Cardano.CertificateType.VoteDelegation,
      stakeCredential: { type: Cardano.CredentialType.ScriptHash, hash: alice.stakeScriptHash },
      dRep: { __typename: 'AlwaysAbstain' },
    }]);
    expect(stakeWitnessNeeded(bundle.bodyCbor, alice)).toBe(true);
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    if (review.status !== 'ready') throw new Error(JSON.stringify(review.refusals));
    expect(review.stake.certificates[0]).toMatchObject({ kind: 'vote_delegation', drep: { kind: 'always_abstain' } });
    expect(review.leaves.lovelace).toBe(fee);
    const txCbor = await assembled(bundle);
    expect((await witnessKeyHashes(txCbor)).sort()).toEqual([owners[0].credential, owners[1].credential, owners[0].stakeKeyHash, owners[1].stakeKeyHash].sort());
  });

  it('names a DRep by its id, and the sheet shows the same id', async () => {
    const drepId = toCip129(DREP_KEY, 'keyHash') as string;
    const { bundle } = await propose({ kind: 'vote_delegate', drep: drepId });
    expect(bodyOf(bundle.bodyCbor).certificates?.[0]).toMatchObject({ dRep: { type: Cardano.CredentialType.KeyHash, hash: DREP_KEY } });
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    if (review.status !== 'ready') throw new Error(JSON.stringify(review.refusals));
    expect(review.stake.certificates[0]).toMatchObject({ drep: { kind: 'key', hash: DREP_KEY, drepId } });
  });

  it('registers an unregistered vault with its vote delegation, paying the deposit', async () => {
    const { bundle, fee } = await propose({ kind: 'register_vote', drep: 'drep_always_no_confidence', depositLovelace: DEPOSIT });
    expect(bodyOf(bundle.bodyCbor).certificates?.map(c => c.__typename)).toEqual([Cardano.CertificateType.Registration, Cardano.CertificateType.VoteDelegation]);
    const review = await reviewBundle(bundle, bob, { currentSlot: TIP });
    if (review.status !== 'ready') throw new Error(JSON.stringify(review.refusals));
    expect(review.stake.certificates[0]).toMatchObject({ kind: 'stake_registration', form: 'conway', deposit: { lovelace: DEPOSIT } });
    expect(review.stake.certificates[1]).toMatchObject({ kind: 'vote_delegation', drep: { kind: 'always_no_confidence' } });
    expect(review.leaves.lovelace).toBe(fee + DEPOSIT);
    await expect(assembled(bundle)).resolves.toMatch(/^[0-9a-f]+$/);
  });

  it.each([
    ['text that is no DRep id', 'not a drep'],
    ['a bare credential in hex, which does not say key or script', DREP_KEY],
    ['nothing', ''],
  ])('refuses %s', async (_, drep) => {
    await expect(propose({ kind: 'vote_delegate', drep })).rejects.toMatchObject({ code: 'INVALID_STAKE_ACTION', detail: 'drep' });
  });

  it('reads the two predefined options and both DRep id forms', () => {
    expect(readDRep('drep_always_abstain')).toEqual({ __typename: 'AlwaysAbstain' });
    expect(readDRep(' drep_always_no_confidence ')).toEqual({ __typename: 'AlwaysNoConfidence' });
    expect(readDRep(toCip129(DREP_KEY, 'scriptHash') as string)).toEqual({ type: Cardano.CredentialType.ScriptHash, hash: DREP_KEY });
  });
});
