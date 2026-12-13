// The approval sheet holds a stake or DUST operation to exactly the shapes the wallet builds. Each
// case changes one thing in a body the builder wrote and checks the sheet refuses it by name.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519KeyHashHex, Hash28ByteBase16, Hash32ByteBase16 } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { reviewBundle, type SpendReview } from '@/modules/gerovault/spend/review';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { fundingTransaction, lovelaceOutput, payeeAddress, testOwner, testReader, testVaultRecord, type FundingTx } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { buildVaultOperation, type OperationRequest } from './buildOperation';
import { operationRedeemers, type VaultOperation } from './operations';
import { redeemersCbor, scriptDataHashOf } from './scriptData';
import { CREATE_REDEEMER_CBOR, dustAddressOf, mappingValidatorFor } from './mappingValidator';
import { COLLATERAL_PERCENTAGE, COST_MODEL_V3, OPERATION_PARAMS, TEST_DUST_HEX, collateralWallet, measuredEvaluator, registrationFunding, type CollateralWallet } from './__fixtures__/dustVault';

const TIP = 80_000_000;
const validator = mappingValidatorFor('preprod')!;
const TOKEN = Cardano.AssetId(validator.scriptHash);
const OTHER_HASH = 'ab'.repeat(28);

let vault: VaultSpendContext;
let wallet: CollateralWallet;
let funding: FundingTx;
let walletFunding: FundingTx;
let registration: FundingTx;

beforeAll(async () => {
  const owners = [await testOwner(1), await testOwner(2), await testOwner(3)];
  vault = await spendContextOf(await testVaultRecord(owners, 2, 0));
  wallet = await collateralWallet();
  funding = fundingTransaction([lovelaceOutput(vault.baseAddress, 30_000_000n)]);
  walletFunding = fundingTransaction([lovelaceOutput(wallet.address, 10_000_000n)], 2);
  registration = registrationFunding(vault.stakeScriptHash);
});

async function built(request: OperationRequest, registered = true) {
  return buildVaultOperation({
    context: vault,
    utxos: funding.utxos,
    request,
    chain: { stakeRegistered: registered, rewards: 0n, registrations: request.kind === 'dust_deregister' ? registration.utxos : [] },
    protocolParameters: OPERATION_PARAMS,
    currentSlot: TIP,
    collateral: { address: wallet.address, utxos: walletFunding.utxos },
    evaluate: measuredEvaluator,
  });
}

/**
 * The sheet of `body` after `change` edits its core and, optionally, its outputs. The change output
 * (the last output at the vault's address) is then set to what balances the body again, so each
 * case is refused for its own reason and not for the balance.
 */
async function sheetOf(
  bodyCbor: string,
  change: (core: Cardano.TxBody, outputs: Serialization.TransactionOutput[]) => Serialization.TransactionOutput[] | void,
  extra: FundingTx[] = [],
): Promise<SpendReview> {
  const body = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor));
  const core = body.toCore();
  const outputs = [...body.outputs()];
  const changed = change(core, outputs);
  const nextOutputs = [...(changed || outputs)];
  const known = [funding, walletFunding, registration, ...extra].flatMap(f => f.utxos);
  let lovelace = 0n;
  const tokens = new Map<Cardano.AssetId, bigint>();
  const add = (value: Cardano.Value, sign: bigint) => {
    lovelace += sign * BigInt(value.coins);
    for (const [id, q] of value.assets ?? []) tokens.set(id, (tokens.get(id) ?? 0n) + sign * BigInt(q));
  };
  for (const input of core.inputs) {
    const utxo = known.find(([ref]) => ref.txId === input.txId && ref.index === input.index);
    if (utxo) add(utxo[1].value, 1n);
  }
  for (const w of core.withdrawals ?? []) lovelace += w.quantity;
  for (const [id, q] of core.mint ?? []) tokens.set(id, (tokens.get(id) ?? 0n) + q);
  for (const cert of core.certificates ?? []) {
    if (cert.__typename === Cardano.CertificateType.Registration) lovelace -= cert.deposit;
    if (cert.__typename === Cardano.CertificateType.Unregistration) lovelace += cert.deposit;
  }
  lovelace -= core.fee;
  const changeAt = nextOutputs.map(o => o.address().toBech32()).lastIndexOf(vault.baseAddress);
  nextOutputs.forEach((output, i) => { if (i !== changeAt) add(output.toCore().value, -1n); });
  if (changeAt >= 0) {
    nextOutputs[changeAt] = Serialization.TransactionOutput.fromCore({
      address: Cardano.PaymentAddress(vault.baseAddress),
      value: { coins: lovelace, assets: new Map([...tokens].filter(([, q]) => q !== 0n)) },
    });
  }
  const next = Serialization.TransactionBody.fromCore(core);
  next.setOutputs(nextOutputs);
  const cbor = next.toCbor();
  const { reader } = testReader([funding, walletFunding, registration, ...extra]);
  const bundle = await createUnsignedBundle(vault, { bodyCbor: cbor, txId: Serialization.TransactionBody.fromCbor(HexBlob(cbor)).hash() }, reader.txCbor);
  return reviewBundle(bundle, vault, { currentSlot: TIP, collateralPercentage: COLLATERAL_PERCENTAGE, plutusV3CostModel: COST_MODEL_V3 });
}

const codes = (review: SpendReview) => (review.status === 'refused' ? review.refusals.map(r => r.code) : ['ready']);

function registrationOutput(datumCbor: string): Serialization.TransactionOutput {
  const output = Serialization.TransactionOutput.fromCore({
    address: Cardano.PaymentAddress(validator.address),
    value: { coins: 1_400_000n, assets: new Map([[TOKEN, 1n]]) },
  });
  output.setDatum(Serialization.Datum.newInlineData(Serialization.PlutusData.fromCbor(HexBlob(datumCbor))));
  return output;
}

describe('the sheet of a DUST registration refuses', () => {
  let body: string;
  beforeAll(async () => {
    body = (await built({ kind: 'dust_register', dustAddress: dustAddressOf('preprod', TEST_DUST_HEX) })).bodyCbor;
  });

  it('nothing in the body as built', async () => {
    expect(codes(await sheetOf(body, () => undefined))).toEqual(['ready']);
  });

  it('a datum naming another stake credential', async () => {
    const review = await sheetOf(body, (_, outputs) => [registrationOutput(`d8799fd87a9f581c${OTHER_HASH}ff5821${TEST_DUST_HEX}ff`), outputs[1]]);
    expect(codes(review)).toContain('operation_other_credential');
  });

  it('a key credential datum, or a registration output under a stake part', async () => {
    const key = await sheetOf(body, (_, outputs) => [registrationOutput(`d8799fd8799f581c${vault.stakeScriptHash}ff5821${TEST_DUST_HEX}ff`), outputs[1]]);
    expect(codes(key)).toContain('registration_output_invalid');
    // The validator finds its output by payment credential; the wallet writes only its enterprise address.
    const staked = Cardano.BaseAddress.fromCredentials(
      Cardano.NetworkId.Testnet,
      { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(validator.scriptHash) },
      { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(vault.stakeScriptHash) },
    ).toAddress().toBech32();
    const elsewhere = await sheetOf(body, (_, outputs) => {
      const moved = registrationOutput(`d8799fd87a9f581c${vault.stakeScriptHash}ff5821${TEST_DUST_HEX}ff`);
      const core = moved.toCore();
      const out = Serialization.TransactionOutput.fromCore({ ...core, datum: undefined, address: Cardano.PaymentAddress(staked) });
      out.setDatum(moved.datum()!);
      return [out, outputs[1]];
    });
    expect(codes(elsewhere)).toContain('registration_output_invalid');
  });

  it('an output that pays anyone but the vault', async () => {
    const review = await sheetOf(body, (_, outputs) => {
      const change = outputs[1].toCore();
      return [outputs[0], Serialization.TransactionOutput.fromCore({ ...change, value: { coins: change.value.coins - 2_000_000n } }),
        Serialization.TransactionOutput.fromCore(lovelaceOutput(payeeAddress(), 2_000_000n))];
    });
    expect(codes(review)).toEqual(['operation_output']);
  });

  it('no withdrawal, or a withdrawal from another reward account', async () => {
    expect(codes(await sheetOf(body, core => { delete core.withdrawals; }))).toContain('operation_unknown');
    const other = Cardano.RewardAddress.fromCredentials(Cardano.NetworkId.Testnet, { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(OTHER_HASH) }).toAddress().toBech32();
    expect(codes(await sheetOf(body, core => { core.withdrawals = [{ stakeAddress: Cardano.RewardAccount(other), quantity: 0n }]; })))
      .toContain('operation_other_credential');
  });

  it('a mint of another policy, or of more than one token', async () => {
    expect(codes(await sheetOf(body, core => { core.mint = new Map([[TOKEN, 1n], [Cardano.AssetId(OTHER_HASH), 1n]]); }))).toContain('mint_unsupported');
    expect(codes(await sheetOf(body, core => { core.mint = new Map([[TOKEN, 2n]]); }))).toContain('operation_unknown');
  });

  it('no collateral, and no script data hash', async () => {
    expect(codes(await sheetOf(body, core => {
      delete core.collaterals;
      delete core.collateralReturn;
      delete core.totalCollateral;
    }))).toContain('collateral_shape');
    expect(codes(await sheetOf(body, core => { delete core.scriptIntegrityHash; }))).toContain('script_data_hash_shape');
  });

  it('collateral at a vault address', async () => {
    // The vault's own UTxO as collateral: a script address can never give it.
    const review = await sheetOf(body, core => {
      core.collaterals = [{ txId: funding.utxos[0][0].txId, index: funding.utxos[0][0].index }];
      core.collateralReturn = { address: Cardano.PaymentAddress(vault.baseAddress), value: { coins: 30_000_000n - core.totalCollateral! } };
    });
    expect(codes(review)).toContain('collateral_input_script_locked');
  });

  it('tokens in the collateral', async () => {
    const token = Cardano.AssetId(`${'cd'.repeat(28)}`);
    const tokenFunding = fundingTransaction([lovelaceOutput(wallet.address, 9_000_000n, new Map([[token, 5n]]))], 31);
    const review = await sheetOf(body, core => {
      core.collaterals = [{ txId: tokenFunding.utxos[0][0].txId, index: 0 }];
      // The tokens come back with the return, so only ADA could be lost: still refused.
      core.collateralReturn = { address: Cardano.PaymentAddress(wallet.address), value: { coins: 9_000_000n - core.totalCollateral!, assets: new Map([[token, 5n]]) } };
    }, [tokenFunding]);
    expect(codes(review)).toEqual(['collateral_not_ada']);
  });

  it('no total collateral, and a total above the ledger minimum plus 1 ADA', async () => {
    expect(codes(await sheetOf(body, core => { delete core.totalCollateral; }))).toEqual(['collateral_total_missing']);
    const review = await sheetOf(body, core => {
      const total = (core.fee * 150n + 99n) / 100n + 1_000_001n;
      core.totalCollateral = total;
      core.collateralReturn = { ...core.collateralReturn!, value: { coins: 10_000_000n - total } };
    });
    expect(codes(review)).toEqual(['collateral_total_too_high']);
    // At the bound itself it is fine.
    const atBound = await sheetOf(body, core => {
      const total = (core.fee * 150n + 99n) / 100n + 1_000_000n;
      core.totalCollateral = total;
      core.collateralReturn = { ...core.collateralReturn!, value: { coins: 10_000_000n - total } };
    });
    expect(codes(atBound)).toEqual(['ready']);
  });

  it('a collateral return to another address, even of the same wallet', async () => {
    expect(codes(await sheetOf(body, core => { core.collateralReturn = { ...core.collateralReturn!, address: Cardano.PaymentAddress(payeeAddress()) }; })))
      .toEqual(['collateral_return_elsewhere']);
    // Same payment key, no stake part: not the collateral input's own address.
    const enterprise = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, {
      type: Cardano.CredentialType.KeyHash,
      hash: Hash28ByteBase16(wallet.paymentKeyHash),
    }).toAddress().toBech32();
    expect(codes(await sheetOf(body, core => { core.collateralReturn = { ...core.collateralReturn!, address: Cardano.PaymentAddress(enterprise) }; })))
      .toEqual(['collateral_return_elsewhere']);
  });

  it('a second Plutus script', async () => {
    // An input at another script's address runs that script too.
    const otherScript = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, {
      type: Cardano.CredentialType.ScriptHash,
      hash: Hash28ByteBase16(OTHER_HASH),
    }).toAddress().toBech32();
    const elsewhere = fundingTransaction([lovelaceOutput(otherScript, 3_000_000n)], 41);
    const review = await sheetOf(body, core => { core.inputs = [...core.inputs, { txId: elsewhere.utxos[0][0].txId, index: 0 }]; }, [elsewhere]);
    expect(codes(review)).toContain('operation_other_script');
  });

  it('a script data hash over other redeemers than this device rebuilds, or none to check it with', async () => {
    // Redeemers that would fail on chain and cost the collateral: the body commits to ex units {1, 1}.
    const starved = redeemersCbor([{ purpose: 'mint', index: 0, dataCbor: CREATE_REDEEMER_CBOR, exUnits: { memory: 1, steps: 1 } }]);
    const review = await sheetOf(body, core => { core.scriptIntegrityHash = Hash32ByteBase16(scriptDataHashOf(starved, COST_MODEL_V3)); });
    expect(review.status === 'refused' && review.refusals.map(r => `${r.code}:${r.detail}`)).toEqual(['script_data_hash_shape:mismatch']);
    const { reader } = testReader([funding, walletFunding, registration]);
    const bundle = await createUnsignedBundle(vault, { bodyCbor: body, txId: Serialization.TransactionBody.fromCbor(HexBlob(body)).hash() }, reader.txCbor);
    const unchecked = await reviewBundle(bundle, vault, { currentSlot: TIP, collateralPercentage: COLLATERAL_PERCENTAGE });
    expect(unchecked.status === 'refused' && unchecked.refusals.map(r => `${r.code}:${r.detail}`)).toEqual(['script_data_hash_shape:cost_model_unknown']);
  });

  it('this wallet\'s own ADA as collateral, on a device that did not build the transaction', async () => {
    const own = Cardano.Address.fromBech32(wallet.address).toBytes();
    const { reader } = testReader([funding, walletFunding, registration]);
    const bundle = await createUnsignedBundle(vault, { bodyCbor: body, txId: Serialization.TransactionBody.fromCbor(HexBlob(body)).hash() }, reader.txCbor);
    const options = { currentSlot: TIP, collateralPercentage: COLLATERAL_PERCENTAGE, plutusV3CostModel: COST_MODEL_V3, ownCollateralAddressHex: own };
    expect(codes(await reviewBundle(bundle, vault, { ...options, builtHere: false }))).toEqual(['collateral_not_built_here']);
    expect(codes(await reviewBundle(bundle, vault, options))).toEqual(['collateral_not_built_here']);
    expect(codes(await reviewBundle(bundle, vault, { ...options, builtHere: true }))).toEqual(['ready']);
    // Another wallet's device has no stake in it: its own address is not the collateral.
    expect(codes(await reviewBundle(bundle, vault, { ...options, ownCollateralAddressHex: Cardano.Address.fromBech32(payeeAddress()).toBytes() }))).toEqual(['ready']);
  });

  it('two collateral inputs', async () => {
    const second = fundingTransaction([lovelaceOutput(wallet.address, 7_000_000n)], 61);
    const review = await sheetOf(body, core => {
      core.collaterals = [...core.collaterals!, { txId: second.utxos[0][0].txId, index: 0 }];
      core.collateralReturn = { ...core.collateralReturn!, value: { coins: 10_000_000n + 7_000_000n - core.totalCollateral! } };
    }, [second]);
    expect(review.status === 'refused' && review.refusals.map(r => `${r.code}:${r.detail}`)).toEqual(['collateral_shape:inputs']);
  });

  it('a registration output that locks more than about the minimum', async () => {
    const review = await sheetOf(body, (_, outputs) => {
      const fat = Serialization.TransactionOutput.fromCore({ ...outputs[0].toCore(), datum: undefined, value: { coins: 2_000_001n, assets: new Map([[TOKEN, 1n]]) } });
      fat.setDatum(outputs[0].datum()!);
      return [fat, outputs[1]];
    });
    expect(review.status === 'refused' && review.refusals.map(r => `${r.code}:${r.detail}`)).toEqual(['registration_output_invalid:lovelace']);
  });

  it('a DUST operation checked without the collateral percentage', async () => {
    const built2 = Serialization.TransactionBody.fromCbor(HexBlob(body)).toCbor();
    const { reader } = testReader([funding, walletFunding, registration]);
    const bundle = await createUnsignedBundle(vault, { bodyCbor: built2, txId: Serialization.TransactionBody.fromCbor(HexBlob(built2)).hash() }, reader.txCbor);
    const review = await reviewBundle(bundle, vault, { currentSlot: TIP, plutusV3CostModel: COST_MODEL_V3 });
    expect(review.status === 'refused' && review.refusals.map(r => `${r.code}:${r.detail}`)).toEqual(['collateral_shape:parameters_unknown']);
  });

  it('more inputs than the declared script budgets are sized for', async () => {
    const many = fundingTransaction(Array.from({ length: 9 }, () => lovelaceOutput(vault.baseAddress, 2_000_000n)), 21);
    const review = await sheetOf(body, core => {
      core.inputs = [...core.inputs, ...many.utxos.map(([input]) => ({ txId: input.txId, index: input.index }))];
    }, [many]);
    expect(review.status === 'refused' && review.refusals.find(r => r.code === 'operation_unknown')?.detail).toBe('too_many_inputs');
  });

  it('a certificate beside the registration, and required signers', async () => {
    const stakeCredential = { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(vault.stakeScriptHash) };
    expect(codes(await sheetOf(body, core => {
      core.certificates = [{ __typename: Cardano.CertificateType.Unregistration, stakeCredential, deposit: 2_000_000n }];
    }))).toContain('operation_unknown');
    expect(codes(await sheetOf(body, core => { core.requiredExtraSignatures = [vault.owners[0] as Ed25519KeyHashHex]; }))).toContain('not_a_plain_spend');
  });
});

describe('the sheet of a stake operation refuses', () => {
  let body: string;
  beforeAll(async () => {
    body = (await built({ kind: 'stake_register' }, false)).bodyCbor;
  });

  it('rejects another credential and a deposit-free registration, but preserves normal delegation', async () => {
    const other = { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(OTHER_HASH) };
    expect(codes(await sheetOf(body, core => { core.certificates = [{ __typename: Cardano.CertificateType.Registration, stakeCredential: other, deposit: 2_000_000n }]; })))
      .toContain('operation_other_credential');
    const own = { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(vault.stakeScriptHash) };
    // The Shelley form states no deposit; without the protocol's, the decoder already refuses it.
    expect(codes(await sheetOf(body, core => { core.certificates = [{ __typename: Cardano.CertificateType.StakeRegistration, stakeCredential: own }]; })))
      .not.toEqual(['ready']);
    expect(codes(await sheetOf(body, core => {
      core.certificates = [{ __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: own, poolId: Cardano.PoolId.fromKeyHash(OTHER_HASH as Ed25519KeyHashHex) }];
    }))).toEqual(['ready']);
  });

  it('explains why registration and a withdrawal cannot be combined', async () => {
    const review = await sheetOf(body, core => {
      core.withdrawals = [{ stakeAddress: Cardano.RewardAccount(vault.rewardAccount), quantity: 0n }];
    });
    expect(codes(review)).toEqual(['operation_registration_withdrawal']);
  });

  it('collateral or a script data hash where no script runs', async () => {
    expect(codes(await sheetOf(body, core => { core.scriptIntegrityHash = Hash32ByteBase16('cd'.repeat(32)); }))).not.toEqual(['ready']);
  });
});

describe('the sheet of a DUST deregistration refuses', () => {
  it('spending a registration that names another credential', async () => {
    const other = registrationFunding(OTHER_HASH, TEST_DUST_HEX, 1_353_340n, 11);
    const body = (await built({ kind: 'dust_deregister', deregisterStake: false })).bodyCbor;
    const review = await sheetOf(body, core => {
      core.inputs = core.inputs.map(input => (input.txId === registration.id ? { txId: Cardano.TransactionId(other.id), index: 0 } : input));
    }, [other]);
    expect(codes(review)).toContain('operation_other_credential');
  });
});


describe('DUST input limits', () => {
  it.each([
    ['dust_register', 8, true],
    ['dust_register', 9, false],
    ['dust_deregister', 8, true],
    ['dust_deregister', 9, false],
  ] as const)('%s with %i vault inputs', async (kind, count, allowed) => {
    const request: OperationRequest = kind === 'dust_register'
      ? { kind, dustAddress: dustAddressOf('preprod', TEST_DUST_HEX) }
      : { kind, deregisterStake: false };
    const extra = fundingTransaction(Array.from({ length: count - 1 }, () => lovelaceOutput(vault.baseAddress, 2_000_000n)), 22);
    const review = await sheetOf((await built(request)).bodyCbor, core => {
      core.inputs = [...core.inputs, ...extra.utxos.map(([input]) => input)];
      expect(core.inputs).toHaveLength(count + (kind === 'dust_deregister' ? 1 : 0));
      if (kind === 'dust_deregister') {
        // Changing canonical input order also changes the spending redeemer index.
        const operation = { kind, registration: { txId: registration.id, index: 0 } } as VaultOperation;
        const redeemers = redeemersCbor(operationRedeemers(operation, core.inputs));
        core.scriptIntegrityHash = Hash32ByteBase16(scriptDataHashOf(redeemers, COST_MODEL_V3));
      }
    }, [extra]);
    if (allowed) expect(codes(review)).toEqual(['ready']);
    else expect(review).toMatchObject({ status: 'refused', refusals: expect.arrayContaining([{ code: 'operation_unknown', path: 'body.0', detail: 'too_many_inputs' }]) });
  });
});
