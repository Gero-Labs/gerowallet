// What a Trezor owner can sign (GV-107): every vault transaction the extension builds maps to a
// Connect request in multisig mode with only the vault's own paths asked, and the firmware's own
// rewrite of that request (the fake device, read from `sign_tx/signer.py`) is the body byte for byte,
// so the device's transaction id is the bundle's. What it cannot (a DRep action, a vote, a combined
// certificate, a body in another encoding, a key credential) is said before any device call.
import { blake2b } from '@noble/hashes/blake2.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Bip32PrivateKey, Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import * as PROTO from '@trezor/protobuf/lib/definitions';
import { DREP_ROLE } from '@/shared/gerovault';
import { toCip129 } from '@/shared/utils/drepId';
import { bytesToHex } from '@/shared/gerovault/cbor';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { planClaim } from '@/modules/gerovault/backup/claim';
import { buildVaultSweep } from '@/modules/gerovault/closeout/sweep';
import { buildVaultSpend } from '@/modules/gerovault/spend/buildSpend';
import { buildVaultStake, type VaultStakeAction } from '@/modules/gerovault/spend/buildStake';
import { drepWitnessNeeded, stakeWitnessNeeded } from '@/modules/gerovault/spend/stakeWitness';
import { backupSpendContextOf, spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testOwner, testReader, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { firmwareBody } from './__fixtures__/fakeTrezor';
import { governanceProblem, isTrezorSignable, multisigRequestProblem, trezorVaultSignRequest, trezorWitnessPath, type TrezorWitnessRole } from './trezorVaultTx';

const TIP = 60_000_000;
const H = 0x80000000;
const POOL = Cardano.PoolId.fromKeyHash(Ed25519KeyHashHex('ab'.repeat(28)));
const POLICY = 'c1'.repeat(28);
const TOKEN = Cardano.AssetId(`${POLICY}474f4c44`);
const DREP = toCip129('cd'.repeat(28), 'keyHash') as string;

let owners: TestOwner[];
let plain: VaultSpendContext;
let withDRep: VaultSpendContext;

beforeAll(async () => {
  owners = [await testOwner(1), await testOwner(2), await testOwner(5)];
  plain = await spendContextOf(await testVaultRecord(owners, 2, 0));
  const drepKey = (o: TestOwner) => Bip32PrivateKey.fromBytes(o.rootKey).derive([H + 1854, H + 1815, H, DREP_ROLE, o.index]).toPublic().toRawKey().hex();
  const record: VaultRecord = { ...(await testVaultRecord(owners, 2, 0)), drep: { keys: Object.fromEntries(owners.map(o => [o.credential, drepKey(o)])) } };
  withDRep = await spendContextOf(record);
});

function rolesFor(bodyCbor: string, context: VaultSpendContext): TrezorWitnessRole[] {
  return ['payment', ...(stakeWitnessNeeded(bodyCbor, context) ? ['stake' as const] : []), ...(drepWitnessNeeded(bodyCbor, context) ? ['drep' as const] : [])];
}

async function stakeBody(action: VaultStakeAction, context: VaultSpendContext): Promise<string> {
  const funding = fundingTransaction([lovelaceOutput(context.baseAddress, 600_000_000n), lovelaceOutput(context.baseAddress, 4_000_000n)]);
  const built = await buildVaultStake({ context, utxos: funding.utxos, action, protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3) });
  return built.bodyCbor;
}

const txIdOf = (bodyCbor: string): string => bytesToHex(blake2b(Buffer.from(bodyCbor, 'hex'), { dkLen: 32 }));

/** Signable, and the firmware's rewrite of the request is the body itself: the device signs this transaction id. */
async function expectSignable(bodyCbor: string, context: VaultSpendContext, roles: TrezorWitnessRole[]): Promise<void> {
  expect(rolesFor(bodyCbor, context)).toEqual(roles);
  const vault = { network: context.network, ownIndex: context.ownIndex, roles };
  expect(await isTrezorSignable(bodyCbor, vault)).toEqual({ ok: true });
  const request = await trezorVaultSignRequest(bodyCbor, vault);
  expect(multisigRequestProblem(request)).toBeNull();
  expect(Buffer.from(firmwareBody(request)).toString('hex')).toBe(bodyCbor);
  expect(bytesToHex(blake2b(firmwareBody(request), { dkLen: 32 }))).toBe(txIdOf(bodyCbor));
}

describe('the bodies the vault builders make', () => {
  it('preserves the auxiliary data hash when a vault payment has a public message', async () => {
    const funding = fundingTransaction([lovelaceOutput(plain.baseAddress, 40_000_000n)]);
    const built = await buildVaultSpend({
      context: plain, utxos: funding.utxos, recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }],
      publicMessage: 'December funding', protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3),
    });
    await expectSignable(built.bodyCbor, plain, ['payment']);
  });

  it('an ADA send and a token send', async () => {
    const funding = fundingTransaction([
      lovelaceOutput(plain.baseAddress, 40_000_000n),
      lovelaceOutput(plain.baseAddress, 5_000_000n, new Map([[TOKEN, 900n]])),
    ]);
    const ada = await buildVaultSpend({ context: plain, utxos: funding.utxos, recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }], protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3) });
    await expectSignable(ada.bodyCbor, plain, ['payment']);
    const token = await buildVaultSpend({ context: plain, utxos: funding.utxos, recipients: [{ address: payeeAddress(), lovelace: 2_000_000n, assets: new Map([[TOKEN, 400n]]) }], protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3) });
    await expectSignable(token.bodyCbor, plain, ['payment']);
  });

  it.each([
    ['register and delegate (two certificates)', { kind: 'register_delegate', poolId: POOL, depositLovelace: 2_000_000n }],
    ['delegate', { kind: 'delegate', poolId: POOL }],
    ['withdraw', { kind: 'withdraw', rewardsLovelace: 3_000_000n }],
    ['deregister', { kind: 'deregister', depositLovelace: 2_000_000n, rewardsLovelace: 1_000_000n }],
    ['delegate the vote to a DRep', { kind: 'vote_delegate', drep: DREP }],
    ['delegate the vote to Always abstain', { kind: 'vote_delegate', drep: 'drep_always_abstain' }],
    ['register and delegate the vote (two certificates)', { kind: 'register_vote', drep: 'drep_always_no_confidence', depositLovelace: 2_000_000n }],
  ] as const)('a stake action: %s', async (_name, action) => {
    await expectSignable(await stakeBody(action as VaultStakeAction, plain), plain, ['payment', 'stake']);
  });

  it('a close-out that ends staking', async () => {
    const funding = fundingTransaction([lovelaceOutput(plain.baseAddress, 40_000_000n), lovelaceOutput(plain.baseAddress, 9_000_000n, new Map([[TOKEN, 5n]]))]);
    const sweep = await buildVaultSweep({
      context: plain,
      utxos: funding.utxos,
      destination: payeeAddress(),
      protocolParameters: TEST_PARAMS,
      currentSlot: TIP,
      endStaking: { depositLovelace: 2_000_000n, rewardsLovelace: 700_000n },
    });
    await expectSignable(sweep.bodyCbor, plain, ['payment', 'stake']);
  });

  it('a backup holder\'s claim, valid from its date', async () => {
    const holders = [await testOwner(4), await testOwner(6)];
    const record = await testVaultRecord(owners, 2, owners.length, { backup: { holders, threshold: 1, afterSlot: TIP - 10_000 }, status: 'candidate' });
    const holder = await backupSpendContextOf(record);
    const funding = fundingTransaction([lovelaceOutput(holder.baseAddress, 20_000_000n)]);
    const { reader } = testReader([funding]);
    const plan = await planClaim({ context: holder, utxos: await reader.utxos(holder.baseAddress), destination: payeeAddress(), protocolParameters: TEST_PARAMS, currentSlot: TIP, stake: null, txCbor: reader.txCbor });
    if (plan.ok !== true) throw new Error(plan.reason);
    const body = plan.batches[0].bundle.bodyCbor;
    expect(Serialization.TransactionBody.fromCbor(HexBlob(body)).toCore().validityInterval?.invalidBefore).toBeDefined();
    await expectSignable(body, holder, ['payment']);
  });
});

describe('the device request', () => {
  it('is in multisig mode, asks for the vault paths only, and names no key of the wallet anywhere', async () => {
    const body = await stakeBody({ kind: 'register_delegate', poolId: POOL, depositLovelace: 2_000_000n }, plain);
    const request = await trezorVaultSignRequest(body, { network: 'preprod', ownIndex: 7, roles: ['payment', 'stake'] });
    expect(request.signingMode).toBe(PROTO.CardanoTxSigningMode.MULTISIG_TRANSACTION);
    expect(request.additionalWitnessRequests).toEqual(["m/1854'/1815'/0'/0/7", "m/1854'/1815'/0'/2/7"]);
    expect(request.derivationType).toBe(PROTO.CardanoDerivationType.ICARUS_TREZOR);
    expect(request.protocolMagic).toBe(1);
    expect(request.inputs.every(i => !i.path)).toBe(true);
    expect(request.outputs.every(o => 'address' in o && !!o.address)).toBe(true);
    expect(request.certificates?.map(c => c.type)).toEqual([PROTO.CardanoCertificateType.STAKE_REGISTRATION_CONWAY, PROTO.CardanoCertificateType.STAKE_DELEGATION]);
    expect(request.certificates?.every(c => c.scriptHash === plain.stakeScriptHash && !c.path && !c.keyHash)).toBe(true);
  });

  it('is never made with a DRep witness', async () => {
    const body = await stakeBody({ kind: 'delegate', poolId: POOL }, plain);
    await expect(trezorVaultSignRequest(body, { network: 'preprod', ownIndex: 0, roles: ['payment', 'drep'] })).rejects.toThrow(/DRep/);
    expect(trezorWitnessPath('drep', 2)).toEqual([H + 1854, H + 1815, H, DREP_ROLE, 2]);
  });
});

describe('what a Trezor cannot sign, said before the device is asked', () => {
  it.each([
    ['register as a DRep', { kind: 'drep_register', depositLovelace: 500_000_000n, anchor: { url: 'https://ops.example/drep.jsonld', dataHash: 'ef'.repeat(32) } }],
    ['update the DRep', { kind: 'drep_update' }],
    ['retire as a DRep', { kind: 'drep_retire', depositLovelace: 500_000_000n }],
    ['vote as the DRep', { kind: 'vote', actionTxId: 'ab'.repeat(32), actionIndex: 0, vote: 'yes' }],
  ] as const)('a DRep action: %s', async (_name, action) => {
    const body = await stakeBody(action as VaultStakeAction, withDRep);
    const roles = rolesFor(body, withDRep);
    expect(roles).toContain('drep');
    expect(await isTrezorSignable(body, { network: 'preprod', ownIndex: withDRep.ownIndex, roles })).toMatchObject({ ok: false, reason: 'GOVERNANCE' });
    // Even asked without the DRep witness, the body itself is refused.
    expect(await isTrezorSignable(body, { network: 'preprod', ownIndex: withDRep.ownIndex, roles: ['payment'] })).toMatchObject({ ok: false, reason: 'GOVERNANCE' });
    expect(governanceProblem(Serialization.TransactionBody.fromCbor(HexBlob(body)).toCore())).not.toBeNull();
  });

  it('a combined certificate, which the firmware has no form for', async () => {
    const base = Serialization.TransactionBody.fromCbor(HexBlob(await stakeBody({ kind: 'delegate', poolId: POOL }, plain))).toCore();
    const stakeCredential = { type: Cardano.CredentialType.ScriptHash, hash: plain.stakeScriptHash as never };
    const combined = Serialization.TransactionBody.fromCore({
      ...base,
      certificates: [{ __typename: Cardano.CertificateType.StakeRegistrationDelegation, stakeCredential, poolId: POOL, deposit: 2_000_000n }],
    }).toCbor();
    expect(await isTrezorSignable(combined, { network: 'preprod', ownIndex: 0, roles: ['payment', 'stake'] })).toMatchObject({ ok: false, reason: 'UNMAPPABLE' });
  });

  it('a body in another encoding than the canonical one', async () => {
    const body = await stakeBody({ kind: 'delegate', poolId: POOL }, plain);
    const bytes = Buffer.from(body, 'hex');
    const indefinite = Buffer.concat([Buffer.from([0xbf]), bytes.subarray(1), Buffer.from([0xff])]).toString('hex');
    expect(await isTrezorSignable(indefinite, { network: 'preprod', ownIndex: 0, roles: ['payment', 'stake'] })).toMatchObject({ ok: false, reason: 'NOT_CANONICAL' });
  });

  it('a certificate on a key credential, which multisig mode refuses', async () => {
    const base = Serialization.TransactionBody.fromCbor(HexBlob(await stakeBody({ kind: 'delegate', poolId: POOL }, plain))).toCore();
    const withKeyCert = Serialization.TransactionBody.fromCore({
      ...base,
      certificates: [{ __typename: Cardano.CertificateType.StakeDelegation, stakeCredential: { type: Cardano.CredentialType.KeyHash, hash: 'aa'.repeat(28) as never }, poolId: POOL }],
    }).toCbor();
    expect(await isTrezorSignable(withKeyCert, { network: 'preprod', ownIndex: 0, roles: ['payment'] })).toMatchObject({ ok: false, reason: 'NOT_SCRIPT_ONLY' });
  });

  it('a request that names a wallet key, collateral, or minting', async () => {
    const body = await stakeBody({ kind: 'withdraw', rewardsLovelace: 3_000_000n }, plain);
    const request = await trezorVaultSignRequest(body, { network: 'preprod', ownIndex: 0, roles: ['payment', 'stake'] });
    expect(multisigRequestProblem({ ...request, inputs: [{ ...request.inputs[0], path: "m/1852'/1815'/0'/0/0" }] })).toBe('an input by path');
    expect(multisigRequestProblem({ ...request, withdrawals: [{ amount: '1', keyHash: 'aa'.repeat(28) }] })).toBe('a withdrawal not from a script');
    expect(multisigRequestProblem({ ...request, collateralInputs: request.inputs })).toBe('collateral');
    expect(multisigRequestProblem({ ...request, referenceInputs: request.inputs })).toBe('reference inputs');
    expect(multisigRequestProblem({ ...request, mint: [{ policyId: POLICY, tokenAmounts: [{ assetNameBytes: '47', mintAmount: '1' }] }] })).toBe('minting');
  });
});
