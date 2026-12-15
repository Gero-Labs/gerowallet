// Closing out a native vault (GV-91): the sweep sends everything to one address with no change, ends
// staking in the same transaction when asked, splits a large vault into batches within 80% of the
// limits, keeps one UTxO while staking runs, refuses the vault's own script and other scripts as a
// destination, and says where the close-out stands.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testOwner, testReader, testVaultRecord, type FundingTx } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { knownVaultsOf, reviewBundle } from '@/modules/gerovault/spend/review';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { closeOutStage, endStakingFrom, EPOCH_MS } from './closeOutModel';
import { readCloseOutDestination } from './destination';
import { SWEEP_LIMIT_SHARE, buildVaultSweep, keptForStaking, planSweep, withinBatchLimits } from './sweep';

const SLOT = 70_000_000;
const token = (n: number) => Cardano.AssetId(`${'cd'.repeat(28)}${n.toString(16).padStart(2, '0')}`);

let record: VaultRecord;
let other: VaultRecord;
let context: VaultSpendContext;

beforeAll(async () => {
  const owners = [await testOwner(1), await testOwner(2), await testOwner(3)];
  record = await testVaultRecord(owners, 2, 0, { name: 'Ops treasury' });
  other = await testVaultRecord([await testOwner(4), owners[0]], 2, 1, { name: 'Payroll' });
  context = await spendContextOf(record);
});

function outputsOf(bodyCbor: string): Cardano.TxOut[] {
  return Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor)).toCore().outputs;
}

describe('a close-out sweep', () => {
  it('sends everything the inputs hold to one address, with no change, and the sheet labels it', async () => {
    const funding = fundingTransaction([
      lovelaceOutput(context.baseAddress, 40_000_000n),
      lovelaceOutput(context.baseAddress, 3_000_000n, new Map([[token(1), 500n], [token(2), 7n]])),
      lovelaceOutput(context.baseAddress, 1_500_000n),
    ]);
    const { reader } = testReader([funding]);
    const plan = await planSweep({ context, utxos: funding.utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: SLOT, txCbor: reader.txCbor });
    if (plan.ok === false) throw new Error(plan.reason);
    expect(plan.batches).toHaveLength(1);
    const [batch] = plan.batches;
    const [out] = outputsOf(batch.built.bodyCbor);
    expect(outputsOf(batch.built.bodyCbor)).toHaveLength(1);
    expect(out.address).toBe(payeeAddress());
    expect(out.value.coins).toBe(44_500_000n - batch.built.fee);
    expect(out.value.assets).toEqual(new Map([[token(1), 500n], [token(2), 7n]]));

    const review = await reviewBundle(batch.bundle, context, { currentSlot: SLOT, knownVaults: [] });
    if (review.status !== 'ready') throw new Error('refused');
    expect(review.sweep).toBe(true);
    expect(review.change.lovelace).toBe(0n);
    expect(review.leaves.lovelace).toBe(44_500_000n);
  });

  it('ends staking in the same transaction: the rewards and the refund go to the destination too', async () => {
    const funding = fundingTransaction([lovelaceOutput(context.baseAddress, 1_840_000n)]);
    const { reader } = testReader([funding]);
    const plan = await planSweep({
      context, utxos: funding.utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: SLOT, txCbor: reader.txCbor,
      endStaking: { depositLovelace: 2_000_000n, rewardsLovelace: 412_800_000n },
    });
    if (plan.ok === false) throw new Error(plan.reason);
    const [batch] = plan.batches;
    expect(batch.endsStaking).toBe(true);
    expect(outputsOf(batch.built.bodyCbor)[0].value.coins).toBe(1_840_000n + 2_000_000n + 412_800_000n - batch.built.fee);
    const review = await reviewBundle(batch.bundle, context, { currentSlot: SLOT, knownVaults: [] });
    if (review.status !== 'ready') throw new Error('refused');
    expect(review.sweep).toBe(true);
    expect(review.stake.withdrawnLovelace).toBe(412_800_000n);
    expect(review.stake.depositRefundedLovelace).toBe(2_000_000n);
  });

  it('splits a vault with more UTxOs than one transaction takes into batches within 80% of the limits', async () => {
    const funding: FundingTx[] = [];
    for (let f = 0; f < 4; f++) funding.push(fundingTransaction(Array.from({ length: 100 }, (_, i) => lovelaceOutput(context.baseAddress, 2_000_000n + BigInt(f * 100 + i))), f + 1));
    const utxos = funding.flatMap(f => f.utxos);
    const { reader } = testReader(funding);
    const plan = await planSweep({ context, utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: SLOT, txCbor: reader.txCbor });
    if (plan.ok === false) throw new Error(plan.reason);
    expect(plan.batches.length).toBeGreaterThan(1);
    const spent = plan.batches.flatMap(b => b.built.inputs.map(i => `${i.txId}#${i.index}`));
    expect(new Set(spent).size).toBe(400);
    for (const batch of plan.batches) {
      expect(withinBatchLimits(batch.built, TEST_PARAMS)).toBe(true);
      expect(batch.built.txSize).toBeLessThanOrEqual(TEST_PARAMS.maxTxSize * SWEEP_LIMIT_SHARE);
      const review = await reviewBundle(batch.bundle, context, { currentSlot: SLOT, knownVaults: [] });
      expect(review.status === 'ready' && review.sweep).toBe(true);
    }
  }, 60_000);

  it('leaves room in every batch for what only the last one carries: ending staking, or the 2 ADA returned', async () => {
    // Batches are filled to the limit; ending staking (a certificate, a withdrawal, the stake script and
    // witness) or the output returned to the vault is added to the last one only. Sized without it, a
    // full last batch went over and the whole close-out (and a backup claim) failed as `fee`.
    const funding = fundingTransaction(Array.from({ length: 10 }, (_, i) => lovelaceOutput(context.baseAddress, 20_000_000n + BigInt(i))), 9);
    const { reader } = testReader([funding]);
    // From the smallest limit one UTxO with staking ended fits in, to one that takes all ten at once.
    const one = buildVaultSweep({ context, utxos: [funding.utxos[0]], destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: SLOT, endStaking: { depositLovelace: 2_000_000n, rewardsLovelace: 7_000_000n } });
    const smallest = Math.ceil(one.txSize / SWEEP_LIMIT_SHARE) + 1;
    for (let maxTxSize = smallest; maxTxSize <= smallest + 600; maxTxSize += 10) {
      const params = { ...TEST_PARAMS, maxTxSize };
      const base = { context, utxos: funding.utxos, destination: payeeAddress(), protocolParameters: params, currentSlot: SLOT, txCbor: reader.txCbor };
      for (const extra of [{ endStaking: { depositLovelace: 2_000_000n, rewardsLovelace: 7_000_000n } }, { keepForStaking: true }]) {
        const plan = await planSweep({ ...base, ...extra });
        if (plan.ok === false) throw new Error(`${maxTxSize} ${Object.keys(extra)[0]}: ${plan.reason}`);
        expect(plan.batches.at(-1)?.endsStaking).toBe('endStaking' in extra);
        for (const batch of plan.batches) expect(withinBatchLimits(batch.built, params)).toBe(true);
      }
    }
  }, 60_000);

  it('keeps the smallest UTxO without tokens for ending staking, and sweeps the rest', async () => {
    const funding = fundingTransaction([
      lovelaceOutput(context.baseAddress, 1_000_000n, new Map([[token(3), 1n]])),
      lovelaceOutput(context.baseAddress, 1_840_000n),
      lovelaceOutput(context.baseAddress, 90_000_000n),
    ]);
    const { reader } = testReader([funding]);
    expect(keptForStaking(funding.utxos)).toBe(funding.utxos[1]);
    const plan = await planSweep({ context, utxos: funding.utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: SLOT, txCbor: reader.txCbor, keepForStaking: true });
    if (plan.ok === false) throw new Error(plan.reason);
    expect(plan.kept).toBe(funding.utxos[1]);
    expect(plan.batches.flatMap(b => b.built.inputs).map(i => i.index).sort()).toEqual([0, 2]);
  });

  it('returns 2 ADA to the vault when no small UTxO can be kept for ending staking, and the sheet says so', async () => {
    const funding = fundingTransaction([lovelaceOutput(context.baseAddress, 2_111_423_240n), lovelaceOutput(context.baseAddress, 2_898_346_548n)]);
    const { reader } = testReader([funding]);
    const plan = await planSweep({ context, utxos: funding.utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: SLOT, txCbor: reader.txCbor, keepForStaking: true });
    if (plan.ok === false) throw new Error(plan.reason);
    expect(plan.kept).toBeUndefined();
    expect(plan.keptLovelace).toBe(2_000_000n);
    const outs = outputsOf(plan.batches[0].built.bodyCbor);
    expect(outs.map(o => o.value.coins)).toEqual([2_111_423_240n + 2_898_346_548n - 2_000_000n - plan.batches[0].built.fee, 2_000_000n]);
    const review = await reviewBundle(plan.batches[0].bundle, context, { currentSlot: SLOT, knownVaults: [] });
    if (review.status !== 'ready') throw new Error('refused');
    expect(review).toMatchObject({ sweep: true, sweepKeeps: 2_000_000n });
  });

  it('labels nothing a close-out that returns more than a little to the vault', async () => {
    const funding = fundingTransaction([lovelaceOutput(context.baseAddress, 90_000_000n)]);
    const { reader } = testReader([funding]);
    const plan = await planSweep({ context, utxos: funding.utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: SLOT, txCbor: reader.txCbor });
    if (plan.ok === false) throw new Error(plan.reason);
    expect(plan.keptLovelace).toBe(0n);
    const review = await reviewBundle(plan.batches[0].bundle, context, { currentSlot: SLOT, knownVaults: [] });
    expect(review.status === 'ready' && review.sweepKeeps).toBeFalsy();
  });

  it('builds nothing over UTxOs that are not the vault’s', () => {
    const funding = fundingTransaction([lovelaceOutput(payeeAddress('b2'), 9_000_000n)]);
    expect(() => buildVaultSweep({ context, utxos: funding.utxos, destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: SLOT })).toThrow();
  });
});

describe('a close-out destination', () => {
  const scriptAddress = (hash: string, stake = 'ee'.repeat(28)) => Cardano.BaseAddress.fromCredentials(
    Cardano.NetworkId.Testnet,
    { type: Cardano.CredentialType.ScriptHash, hash: hash as Cardano.Credential['hash'] },
    { type: Cardano.CredentialType.KeyHash, hash: stake as Cardano.Credential['hash'] },
  ).toAddress().toBech32();

  it('takes a key address, or another vault of this wallet', async () => {
    expect(readCloseOutDestination(payeeAddress(), context, [])).toMatchObject({ ok: true, kind: 'key' });
    const otherContext = await spendContextOf(other);
    const known = knownVaultsOf([record, other], record.vaultId);
    expect(readCloseOutDestination(otherContext.baseAddress, context, known)).toMatchObject({ ok: true, kind: 'other_vault' });
  });

  it('refuses the vault’s own payment script, under any stake part', () => {
    expect(readCloseOutDestination(context.baseAddress, context, [])).toEqual({ ok: false, problem: 'own_vault' });
    expect(readCloseOutDestination(scriptAddress(context.paymentScriptHash), context, [])).toEqual({ ok: false, problem: 'own_vault' });
  });

  it('refuses any other script address, which could be a Plutus script', () => {
    expect(readCloseOutDestination(scriptAddress('ab'.repeat(28)), context, [])).toEqual({ ok: false, problem: 'script' });
  });

  it('refuses another network and what is not an address', () => {
    const mainnet = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Mainnet, { type: Cardano.CredentialType.KeyHash, hash: 'a1'.repeat(28) as Cardano.Credential['hash'] }).toAddress().toBech32();
    expect(readCloseOutDestination(mainnet, context, [])).toEqual({ ok: false, problem: 'wrong_network' });
    expect(readCloseOutDestination('not an address', context, [])).toEqual({ ok: false, problem: 'invalid' });
  });
});

describe('where a close-out stands', () => {
  const at = 1_800_000_000_000;
  const base = { network: 'preprod' as const, now: at };

  it('sweeps, then waits, then ends staking, then is closed', () => {
    expect(closeOutStage({ ...base, utxoCount: 5, stakeRegistered: true, startedAt: at })).toBe('sweep');
    expect(closeOutStage({ ...base, utxoCount: 1, onlyKept: true, stakeRegistered: true, startedAt: at })).toBe('waiting');
    // One large UTxO is swept, not left waiting.
    expect(closeOutStage({ ...base, utxoCount: 1, onlyKept: false, stakeRegistered: true, startedAt: at })).toBe('sweep');
    const later = endStakingFrom(at, 'preprod');
    expect(later - at).toBe(3 * EPOCH_MS.preprod);
    expect(closeOutStage({ ...base, now: later, utxoCount: 1, stakeRegistered: true, startedAt: at })).toBe('end_staking');
    expect(closeOutStage({ ...base, utxoCount: 0, stakeRegistered: false, startedAt: at })).toBe('closed');
  });

  it('retires a registered DRep before anything else, and is never closed while it is one', () => {
    expect(closeOutStage({ ...base, utxoCount: 3, stakeRegistered: false, drepRegistered: true })).toBe('retire_drep');
    expect(closeOutStage({ ...base, utxoCount: 1, onlyKept: true, stakeRegistered: true, drepRegistered: true })).toBe('retire_drep');
    // Nothing left to pay the retirement with: a deposit is needed first.
    expect(closeOutStage({ ...base, utxoCount: 0, stakeRegistered: false, drepRegistered: true })).toBe('needs_input');
  });

  it('sweeps a vault that does not stake at once, and a later deposit again', () => {
    expect(closeOutStage({ ...base, utxoCount: 3, stakeRegistered: false })).toBe('sweep');
  });

  it('asks for a little ADA when the stake is registered and nothing is left to pay with', () => {
    expect(closeOutStage({ ...base, utxoCount: 0, stakeRegistered: true, startedAt: at })).toBe('needs_input');
  });
});
