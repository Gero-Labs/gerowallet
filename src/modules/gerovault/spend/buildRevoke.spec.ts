// Revoking a proposal on chain (GV-27): one of its inputs back to the vault, only the fee leaving,
// read by the approval sheet like any vault spend.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { buildVaultRevoke } from './buildRevoke';
import { createUnsignedBundle } from './bundle';
import { reviewBundle } from './review';
import { spendContextOf, type VaultSpendContext } from './vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testOwner, testReader, testVaultRecord } from './__fixtures__/testVault';

const TIP = 50_000_000;
const TOKEN = Cardano.AssetId(`${'c1'.repeat(28)}474f4c44`);

let vault: VaultSpendContext;

beforeAll(async () => {
  const owners = [await testOwner(1), await testOwner(1), await testOwner(1)];
  vault = await spendContextOf(await testVaultRecord(owners, 2, 0));
});

const bodyOf = (cbor: string): Cardano.TxBody => Serialization.TransactionBody.fromCbor(HexBlob(cbor)).toCore();
const refOf = ([input]: Cardano.Utxo) => ({ txId: String(input.txId), index: input.index });

describe('a revoke', () => {
  it('spends one of the proposal\'s inputs back to the vault, plain, and only the fee leaves', async () => {
    const funding = fundingTransaction([
      lovelaceOutput(vault.baseAddress, 40_000_000n),
      lovelaceOutput(vault.baseAddress, 9_000_000n, new Map([[TOKEN, 5n]])),
      lovelaceOutput(vault.baseAddress, 3_000_000n),
    ]);
    const target = funding.utxos.slice(0, 2).map(refOf);
    const built = buildVaultRevoke({ context: vault, utxos: funding.utxos, target, protocolParameters: TEST_PARAMS, currentSlot: TIP });
    const body = bodyOf(built.bodyCbor);
    // The smaller of the proposal's two inputs, never the vault's other UTxO.
    expect(built.revokes).toEqual([target[1]]);
    expect(body.inputs).toHaveLength(1);
    expect(body.outputs).toHaveLength(1);
    const [output] = body.outputs;
    expect(output.address).toBe(vault.baseAddress);
    expect(output.datum ?? output.datumHash ?? output.scriptReference).toBeUndefined();
    expect(output.value.assets?.get(TOKEN)).toBe(5n);
    expect(output.value.coins + body.fee).toBe(9_000_000n);
    expect(body.fee).toBe(built.fee);
    expect(Number(body.validityInterval?.invalidHereafter)).toBe(TIP + 48 * 3600);
    expect(body.requiredExtraSignatures ?? body.certificates ?? body.withdrawals ?? body.collaterals).toBeUndefined();
    expect(built.txId).toBe(Serialization.TransactionBody.fromCbor(HexBlob(built.bodyCbor)).hash());

    // The approval sheet a co-owner sees: every output is change, and what leaves is the fee.
    const { reader } = testReader([funding]);
    const bundle = await createUnsignedBundle(vault, built, reader.txCbor);
    const review = await reviewBundle(bundle, vault, { currentSlot: TIP });
    expect(review.status).toBe('ready');
    if (review.status !== 'ready') return;
    expect(review.outputs.every(o => o.kind === 'change')).toBe(true);
    expect(review.leaves).toEqual({ lovelace: built.fee, tokens: [] });
  });

  it('sizes the fee for the threshold of witnesses and the payment script', () => {
    const funding = fundingTransaction([lovelaceOutput(vault.baseAddress, 10_000_000n)]);
    const built = buildVaultRevoke({ context: vault, utxos: funding.utxos, target: funding.utxos.map(refOf), protocolParameters: TEST_PARAMS, currentSlot: TIP });
    const signed = Serialization.Transaction.fromCore({
      id: Cardano.TransactionId(built.txId),
      body: bodyOf(built.bodyCbor),
      witness: {
        signatures: new Map([['11'.repeat(32), 'aa'.repeat(64)], ['22'.repeat(32), 'bb'.repeat(64)]] as never),
        scripts: [vault.paymentScript],
      },
    });
    const size = BigInt(signed.toCbor().length / 2);
    expect(built.fee).toBeGreaterThanOrEqual(size * 44n + 155_381n);
    expect(built.fee).toBeLessThan(size * 44n + 155_381n + 10_000n);
  });

  it('avoids an input another open proposal also spends, when another will do', () => {
    const funding = fundingTransaction([
      lovelaceOutput(vault.baseAddress, 5_000_000n),
      lovelaceOutput(vault.baseAddress, 20_000_000n),
    ]);
    const target = funding.utxos.map(refOf);
    const built = buildVaultRevoke({ context: vault, utxos: funding.utxos, target, others: [[target[0]]], protocolParameters: TEST_PARAMS, currentSlot: TIP });
    expect(built.revokes).toEqual([target[1]]);
  });

  it('merges the proposal\'s inputs when none can pay the fee alone', () => {
    const funding = fundingTransaction([
      lovelaceOutput(vault.baseAddress, 1_000_000n),
      lovelaceOutput(vault.baseAddress, 1_000_000n),
    ]);
    const target = funding.utxos.map(refOf);
    const built = buildVaultRevoke({ context: vault, utxos: funding.utxos, target, protocolParameters: TEST_PARAMS, currentSlot: TIP });
    expect(built.revokes).toHaveLength(2);
    const body = bodyOf(built.bodyCbor);
    expect(body.outputs).toHaveLength(1);
    expect(body.outputs[0].value.coins + body.fee).toBe(2_000_000n);
  });

  it('refuses what it cannot build', () => {
    const funding = fundingTransaction([lovelaceOutput(vault.baseAddress, 1_000_000n), lovelaceOutput(payeeAddress(), 50_000_000n)]);
    const base = { context: vault, utxos: funding.utxos, protocolParameters: TEST_PARAMS, currentSlot: TIP };
    // Its inputs are gone: the proposal can no longer go through, nothing to revoke.
    expect(() => buildVaultRevoke({ ...base, target: [{ txId: 'ab'.repeat(32), index: 0 }] })).toThrow(expect.objectContaining({ code: 'NOTHING_TO_REVOKE' }));
    // Not the vault's: the payee's UTxO is never spent.
    expect(() => buildVaultRevoke({ ...base, target: [refOf(funding.utxos[1])] })).toThrow(expect.objectContaining({ code: 'NOTHING_TO_REVOKE' }));
    expect(() => buildVaultRevoke({ ...base, target: [refOf(funding.utxos[0])] })).toThrow(expect.objectContaining({ code: 'INSUFFICIENT_FUNDS' }));
    expect(() => buildVaultRevoke({ ...base, target: [refOf(funding.utxos[0])], currentSlot: Number.NaN })).toThrow(expect.objectContaining({ code: 'PARAMS_UNAVAILABLE' }));
    expect(() => buildVaultRevoke({ ...base, target: [refOf(funding.utxos[0])], validitySlots: 8 * 24 * 3600 })).toThrow(expect.objectContaining({ code: 'PARAMS_UNAVAILABLE' }));
  });

  it('refuses a fee above the native vault bound', () => {
    const funding = fundingTransaction([lovelaceOutput(vault.baseAddress, 100_000_000n)]);
    expect(() => buildVaultRevoke({
      context: vault,
      utxos: funding.utxos,
      target: funding.utxos.map(refOf),
      protocolParameters: { ...TEST_PARAMS, minFeeConstant: 2_500_000 },
      currentSlot: TIP,
    })).toThrow(expect.objectContaining({ code: 'FEE_TOO_HIGH' }));
  });
});
