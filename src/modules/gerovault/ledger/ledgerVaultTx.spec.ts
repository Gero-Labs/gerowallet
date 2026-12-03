// Every vault transaction the extension builds is one a Ledger can sign in multisig mode (GV-106):
// canonical CBOR, mapped by ledgerjs, accepted by its request checks with the vault's witness paths.
// And what is not (a non-canonical body, a key-path certificate) is said so before any device call.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Bip32PrivateKey, Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { CertificateType, CredentialParamsType, TransactionSigningMode } from '@cardano-foundation/ledgerjs-hw-app-cardano';
import { DREP_ROLE } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { buildVaultSpend } from '@/modules/gerovault/spend/buildSpend';
import { buildVaultStake, type VaultStakeAction } from '@/modules/gerovault/spend/buildStake';
import { drepWitnessNeeded, stakeWitnessNeeded } from '@/modules/gerovault/spend/stakeWitness';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testOwner, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { canonicalProblem, isLedgerSignable, ledgerVaultSignRequest, vaultWitnessPath, vaultWitnessRoleOf, type VaultWitnessRole } from './ledgerVaultTx';

const TIP = 60_000_000;
const H = 0x80000000;
const POOL = Cardano.PoolId.fromKeyHash(Ed25519KeyHashHex('ab'.repeat(28)));
const POLICY = 'c1'.repeat(28);
const TOKEN = Cardano.AssetId(`${POLICY}474f4c44`);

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

function rolesFor(bodyCbor: string, context: VaultSpendContext): VaultWitnessRole[] {
  return ['payment', ...(stakeWitnessNeeded(bodyCbor, context) ? ['stake' as const] : []), ...(drepWitnessNeeded(bodyCbor, context) ? ['drep' as const] : [])];
}

async function stakeBody(action: VaultStakeAction, context: VaultSpendContext): Promise<string> {
  const funding = fundingTransaction([lovelaceOutput(context.baseAddress, 600_000_000n), lovelaceOutput(context.baseAddress, 4_000_000n)]);
  const built = await buildVaultStake({ context, utxos: funding.utxos, action, protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3) });
  return built.bodyCbor;
}

async function expectSignable(bodyCbor: string, context: VaultSpendContext, roles: VaultWitnessRole[]): Promise<void> {
  expect(rolesFor(bodyCbor, context)).toEqual(roles);
  expect(await isLedgerSignable(bodyCbor, { network: context.network, ownIndex: context.ownIndex, roles })).toEqual({ ok: true });
}

describe('the bodies the vault builders make', () => {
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
    ['register and delegate', { kind: 'register_delegate', poolId: POOL, depositLovelace: 2_000_000n }],
    ['delegate', { kind: 'delegate', poolId: POOL }],
    ['withdraw', { kind: 'withdraw', rewardsLovelace: 3_000_000n }],
    ['deregister', { kind: 'deregister', depositLovelace: 2_000_000n, rewardsLovelace: 1_000_000n }],
    ['delegate the vote', { kind: 'vote_delegate', drep: 'drep_always_abstain' }],
  ] as const)('a stake action: %s', async (_name, action) => {
    await expectSignable(await stakeBody(action as VaultStakeAction, plain), plain, ['payment', 'stake']);
  });

  it.each([
    ['register as a DRep', { kind: 'drep_register', depositLovelace: 500_000_000n, anchor: { url: 'https://ops.example/drep.jsonld', dataHash: 'ef'.repeat(32) } }],
    ['update the DRep', { kind: 'drep_update' }],
    ['retire as a DRep', { kind: 'drep_retire', depositLovelace: 500_000_000n }],
    ['vote as the DRep', { kind: 'vote', actionTxId: 'ab'.repeat(32), actionIndex: 0, vote: 'yes' }],
  ] as const)('a DRep action: %s', async (_name, action) => {
    await expectSignable(await stakeBody(action as VaultStakeAction, withDRep), withDRep, ['payment', 'drep']);
  });
});

describe('the device request', () => {
  it('is in multisig mode with only the vault paths asked, the tag form kept', async () => {
    const funding = fundingTransaction([lovelaceOutput(plain.baseAddress, 40_000_000n)]);
    const built = await buildVaultSpend({ context: plain, utxos: funding.utxos, recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }], protocolParameters: TEST_PARAMS, currentSlot: TIP });
    const request = await ledgerVaultSignRequest(built.bodyCbor, { network: 'preprod', ownIndex: 7, roles: ['payment', 'stake'] });
    expect(request.signingMode).toBe(TransactionSigningMode.MULTISIG_TRANSACTION);
    expect(request.additionalWitnessPaths).toEqual([[H + 1854, H + 1815, H, 0, 7], [H + 1854, H + 1815, H, 2, 7]]);
    expect(request.tx.includeNetworkId).toBe(Serialization.TransactionBody.fromCbor(HexBlob(built.bodyCbor)).toCore().networkId !== undefined);
  });

  it('maps a DRep registration on the vault DRep script as a script credential, anchor kept', async () => {
    const anchor = { url: 'https://ops.example/drep.jsonld', dataHash: 'ef'.repeat(32) };
    const body = await stakeBody({ kind: 'drep_register', depositLovelace: 500_000_000n, anchor }, withDRep);
    const request = await ledgerVaultSignRequest(body, { network: 'preprod', ownIndex: withDRep.ownIndex, roles: ['payment', 'drep'] });
    expect(request.tx.certificates).toEqual([{
      type: CertificateType.DREP_REGISTRATION,
      params: { dRepCredential: { type: CredentialParamsType.SCRIPT_HASH, scriptHashHex: withDRep.drep!.hash }, deposit: 500_000_000n, anchor: { url: anchor.url, hashHex: anchor.dataHash } },
    }]);
  });

  it('names the role of a returned path, and nothing for any other path', () => {
    expect(vaultWitnessRoleOf(vaultWitnessPath('drep', 4), 4)).toBe('drep');
    expect(vaultWitnessRoleOf(vaultWitnessPath('payment', 4), 5)).toBeNull();
    expect(vaultWitnessRoleOf([H + 1852, H + 1815, H, 0, 4], 4)).toBeNull();
  });
});

describe('what a Ledger cannot sign', () => {
  it('is a body in another encoding than the canonical one', async () => {
    const funding = fundingTransaction([lovelaceOutput(plain.baseAddress, 40_000_000n)]);
    const built = await buildVaultSpend({ context: plain, utxos: funding.utxos, recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }], protocolParameters: TEST_PARAMS, currentSlot: TIP });
    // The same body map, written with an indefinite length.
    const bytes = Buffer.from(built.bodyCbor, 'hex');
    const count = bytes[0] & 0x1f;
    const indefinite = Buffer.concat([Buffer.from([0xbf]), bytes.subarray(1), Buffer.from([0xff])]).toString('hex');
    expect(count).toBeGreaterThan(0);
    expect(await isLedgerSignable(indefinite, { network: 'preprod', ownIndex: 0, roles: ['payment'] })).toMatchObject({ ok: false, reason: 'NOT_CANONICAL' });
  });

  it('refuses non-canonical CBOR of every kind', () => {
    expect(canonicalProblem(Uint8Array.from([0x18, 0x05]))).toBe('non-minimal head');
    expect(canonicalProblem(Uint8Array.from([0xa2, 0x02, 0x00, 0x01, 0x00]))).toBe('map keys out of order or repeated');
    expect(canonicalProblem(Uint8Array.from([0xa2, 0x01, 0x00, 0x01, 0x00]))).toBe('map keys out of order or repeated');
    expect(canonicalProblem(Uint8Array.from([0xc1, 0x00]))).toBe('tag 1');
    expect(canonicalProblem(Uint8Array.from([0xf5]))).toBe('float or simple value');
    expect(canonicalProblem(Uint8Array.from([0x00, 0x00]))).toBe('trailing bytes');
    expect(canonicalProblem(Uint8Array.from([0xd9, 0x01, 0x02, 0x81, 0x00]))).toBeNull();
  });

  it('is a certificate on a key credential, which multisig mode refuses', async () => {
    const funding = fundingTransaction([lovelaceOutput(plain.baseAddress, 40_000_000n)]);
    const built = await buildVaultSpend({ context: plain, utxos: funding.utxos, recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }], protocolParameters: TEST_PARAMS, currentSlot: TIP });
    const body = Serialization.TransactionBody.fromCbor(HexBlob(built.bodyCbor)).toCore();
    const withKeyCert = Serialization.TransactionBody.fromCore({
      ...body,
      certificates: [{ __typename: Cardano.CertificateType.StakeRegistration, stakeCredential: { type: Cardano.CredentialType.KeyHash, hash: 'aa'.repeat(28) as never } }],
    }).toCbor();
    const result = await isLedgerSignable(withKeyCert, { network: 'preprod', ownIndex: 0, roles: ['payment'] });
    expect(result.ok).toBe(false);
  });
});
