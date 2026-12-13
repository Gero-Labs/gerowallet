// A backup holder's claim on the dated backup path (GV-71): the holder's own spend context, the claim
// planned as sweeps valid from the date with the staking ended last, the review refusing anything that
// could be valid before the date, the backup holders' signatures counted (never an owner's), and the
// worker signing a restored candidate's claim on the network's clock, with no synced tip.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { WalletType } from '@/models/types';
import { buildVaultSweep } from '@/modules/gerovault/closeout/sweep';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { reviewBundle } from '@/modules/gerovault/spend/review';
import { signVaultBundleFlow, type SignVaultBundleDeps } from '@/modules/gerovault/spend/signBundleFlow';
import { backupSpendContextOf, spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { addSignature, assembleTransaction, emptyCollection, verifyWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testOwner, testReader, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { ownerWitnessFile } from '@/modules/gerovault/governance/__fixtures__/govFixture';
import { CLAIM_START_LAG_SLOTS, planClaim } from './claim';

const AFTER = 100_000_000;
const NOW_SLOT = AFTER + 3_600;
const WALLET = { id: 31, network: 'Preprod', type: WalletType.Normal, encryptionMethod: 'password' as const, encryptedPrivateKey: 'sealed' };

let owners: TestOwner[];
let holders: TestOwner[];
let ownerRecord: VaultRecord;
let holderRecord: VaultRecord;
let holder: VaultSpendContext;

beforeAll(async () => {
  owners = await Promise.all([1, 2, 3].map(testOwner));
  holders = await Promise.all([4, 5].map(testOwner));
  const backup = { holders, threshold: 1, afterSlot: AFTER };
  ownerRecord = await testVaultRecord(owners, 2, 0, { backup });
  // The first backup holder's wallet, from a restored package: a candidate.
  holderRecord = await testVaultRecord(owners, 2, owners.length, { backup, status: 'candidate' });
  holder = await backupSpendContextOf(holderRecord);
});

async function claimOf(stake: { registered: boolean } | null = null, utxoCount = 2) {
  const funding = fundingTransaction(Array.from({ length: utxoCount }, (_, i) => lovelaceOutput(holder.baseAddress, 20_000_000n + BigInt(i) * 1_000_000n)));
  const { reader } = testReader([funding]);
  const plan = await planClaim({
    context: holder,
    utxos: await reader.utxos(holder.baseAddress),
    destination: payeeAddress(),
    protocolParameters: TEST_PARAMS,
    currentSlot: NOW_SLOT,
    stake: stake ? { registered: stake.registered, rewardsLovelace: 5_000_000n, depositLovelace: 2_000_000n } : null,
    txCbor: reader.txCbor,
  });
  return { plan, reader };
}

describe('a backup holder’s spend context', () => {
  it('signs on the backup path: the backup threshold, the backup holders, the date’s slot', () => {
    expect(holder).toMatchObject({ signingPath: 'backup', threshold: 1, backupAfterSlot: AFTER, accepted: false });
    expect([...holder.owners].sort()).toEqual(holders.map(h => h.credential).sort());
    expect(holder.self.credential).toBe(holders[0].credential);
  });

  it('is refused for an owner, and the owners’ path is refused for a backup holder', async () => {
    await expect(backupSpendContextOf(ownerRecord)).rejects.toMatchObject({ code: 'NOT_AN_OWNER' });
    await expect(spendContextOf(holderRecord)).rejects.toMatchObject({ code: 'NOT_AN_OWNER' });
  });
});

describe('planning a claim', () => {
  it('offers nothing to sign before the date, and refuses a script or the vault as the destination', async () => {
    const funding = fundingTransaction([lovelaceOutput(holder.baseAddress, 20_000_000n)]);
    const { reader } = testReader([funding]);
    const base = { context: holder, utxos: await reader.utxos(holder.baseAddress), protocolParameters: TEST_PARAMS, stake: null, txCbor: reader.txCbor };
    expect(await planClaim({ ...base, destination: payeeAddress(), currentSlot: AFTER - 1 })).toMatchObject({ ok: false, reason: 'before_date' });
    expect(await planClaim({ ...base, destination: holder.baseAddress, currentSlot: NOW_SLOT })).toMatchObject({ ok: false, reason: 'destination' });
    const owner = await spendContextOf(ownerRecord);
    expect(await planClaim({ ...base, context: owner, destination: payeeAddress(), currentSlot: NOW_SLOT })).toMatchObject({ ok: false, reason: 'not_backup_holder' });
  });

  it('sweeps every UTxO to the claimant, valid from the date’s slot (never from the clock, which the ledger trails), and ends staking in the last transaction', async () => {
    const { plan } = await claimOf({ registered: true });
    if (plan.ok !== true) throw new Error(plan.reason);
    expect(plan.invalidBefore).toBe(AFTER);
    expect(plan.endsStaking).toBe(true);
    const last = plan.batches[plan.batches.length - 1];
    expect(last.endsStaking).toBe(true);
    const body = Serialization.TransactionBody.fromCbor(HexBlob(last.built.bodyCbor)).toCore();
    expect(Number(body.validityInterval?.invalidBefore)).toBe(AFTER);
    expect(body.certificates?.map(c => c.__typename)).toEqual([Cardano.CertificateType.Unregistration]);
    expect(body.withdrawals?.[0].quantity).toBe(5_000_000n);
    expect(body.outputs).toHaveLength(1);
    expect(body.outputs[0].address).toBe(payeeAddress());
  });

  it('stays signable days and months after the date: the start follows the clock, an hour behind, never before the date', async () => {
    const DAY = 24 * 3600;
    const funding = fundingTransaction([lovelaceOutput(holder.baseAddress, 20_000_000n)]);
    const { reader } = testReader([funding]);
    const utxos = await reader.utxos(holder.baseAddress);
    for (const days of [1, 7, 8, 180]) {
      const currentSlot = AFTER + days * DAY;
      const plan = await planClaim({ context: holder, utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot, stake: null, txCbor: reader.txCbor });
      if (plan.ok !== true) throw new Error(`day ${days}: ${plan.reason}`);
      expect(plan.invalidBefore).toBe(currentSlot - CLAIM_START_LAG_SLOTS);
      const review = await reviewBundle(plan.batches[0].bundle, holder, { currentSlot });
      expect(review.status === 'refused' ? review.refusals.map(r => r.code) : review.status).toBe('ready');
    }
  });
});

describe('the review and the signatures', () => {
  it('reviews the claim as ready for the backup holder, and refuses one that could be valid before the date', async () => {
    const { plan, reader } = await claimOf();
    if (plan.ok !== true) throw new Error(plan.reason);
    expect((await reviewBundle(plan.batches[0].bundle, holder, { currentSlot: NOW_SLOT })).status).toBe('ready');

    const utxos = await reader.utxos(holder.baseAddress);
    const early = buildVaultSweep({ context: holder, utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: NOW_SLOT, invalidBefore: AFTER - 1 });
    const earlyBundle = await createUnsignedBundle(holder, early, reader.txCbor);
    const review = await reviewBundle(earlyBundle, holder, { currentSlot: NOW_SLOT });
    expect(review.status === 'refused' && review.refusals.map(r => r.code)).toContain('claim_before_date');
    // No validity start at all is refused too.
    const open = buildVaultSweep({ context: holder, utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: NOW_SLOT });
    const openReview = await reviewBundle(await createUnsignedBundle(holder, open, reader.txCbor), holder, { currentSlot: NOW_SLOT });
    expect(openReview.status === 'refused' && openReview.refusals.map(r => r.code)).toContain('claim_before_date');
  });

  it('counts the backup holders’ signatures, never an owner’s, and assembles with both scripts when staking ends', async () => {
    const { plan } = await claimOf({ registered: true }, 1);
    if (plan.ok !== true) throw new Error(plan.reason);
    const bundle = plan.batches[0].bundle;
    await expect(verifyWitnessFile(ownerWitnessFile(owners[0], holder, bundle), bundle, holder)).rejects.toMatchObject({ code: 'WITNESS_INVALID' });
    const signed = await verifyWitnessFile(ownerWitnessFile(holders[1], holder, bundle), bundle, holder);
    const { collection } = addSignature(emptyCollection(bundle), signed);
    const tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(assembleTransaction(bundle, holder, collection))).toCore();
    expect(tx.witness.scripts).toHaveLength(2);
    expect(tx.witness.signatures.size).toBe(2);
  });
});

describe('the worker signing a claim', () => {
  async function background(clockSlot: number) {
    const deps: SignVaultBundleDeps = {
      wallet: () => WALLET,
      verifyPassword: vi.fn(async (password: string) => password === 'right'),
      decryptRootKey: vi.fn(() => Uint8Array.from(holders[0].rootKey)),
      getVault: vi.fn(async () => holderRecord),
      acceptedVaults: vi.fn(async () => []),
      // No synced tip: a claim never needs one.
      currentSlot: () => null,
      clockSlot: () => clockSlot,
    };
    return deps;
  }

  it('signs a restored candidate’s claim with the backup key at its index, by the network’s clock', async () => {
    const { plan } = await claimOf({ registered: true }, 1);
    if (plan.ok !== true) throw new Error(plan.reason);
    const bundle = plan.batches[0].bundle;
    const file = await signVaultBundleFlow({ walletId: WALLET.id, vaultId: holderRecord.vaultId, bundle, password: 'right' }, await background(NOW_SLOT + 10));
    expect(file.signerKeyHash).toBe(holders[0].credential);
    // The payment and stake keys both sign: the claim ends staking.
    expect(file.vkeyWitnesses.map(w => w.vkey).sort()).toEqual([holders[0].keys.payment, holders[0].keys.stake].sort());
  });

  it('refuses before the date, whatever the bundle says', async () => {
    const { plan } = await claimOf();
    if (plan.ok !== true) throw new Error(plan.reason);
    // A clock days before the bundle's start: the start is in the future, and before the date the script refuses anyway.
    await expect(signVaultBundleFlow({ walletId: WALLET.id, vaultId: holderRecord.vaultId, bundle: plan.batches[0].bundle, password: 'right' }, await background(AFTER - 86_400)))
      .rejects.toMatchObject({ code: 'bundle-refused' });
  });
});
