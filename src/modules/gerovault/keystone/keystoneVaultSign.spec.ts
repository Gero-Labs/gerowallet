// Signing a vault transaction on the Keystone (GV-108), end to end: the page and the worker's real
// Keystone steps (`ledgerSignFlow.ts` with walletType Keystone), with a fake device from test entropy
// holding one owner's vault key. The device is shown the full transaction only after the worker's
// allowance, signs for the vault keys asked alone (payment, and stake for a delegation), and its
// witnesses become a file the proposer accepts. A closed sheet, another seed, a used allowance, an
// unasked witness or a build that does not list the Keystone for vault keys keeps nothing. (A body too large for the
// firmware is refused before the QR code: keystoneVaultDevice.spec.)
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { CardanoSignRequest } from '@keystonehq/bc-ur-registry-cardano';
import { Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import { MessageTypes } from '@/models/MessageTypes';
import { WalletType } from '@/models/types';
import { deriveRoleKeys, deriveVaultPublicKeys, multisigAccountPublicKey, vaultKeyHashes } from '@/shared/gerovault';
import type { UnsignedTxBundle, VaultRecord } from '@/modules/gerovault/contracts';
import { buildVaultSpend, vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { buildVaultStake } from '@/modules/gerovault/spend/buildStake';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import {
  beginLedgerVaultSign,
  createLedgerVaultAllowances,
  finishLedgerVaultSign,
  prepareLedgerVaultSign,
  type LedgerVaultSignDeps,
} from '@/modules/gerovault/spend/ledgerSignFlow';
import { spendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';
import { verifyWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testOwner, testReader, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { NativeBuffer, fakeKeystone, type FakeKeystone } from './__fixtures__/fakeKeystone';
import { keystoneWire } from './keystoneVaultDevice';
import { signVaultBundleOnKeystone, type KeystoneVaultSignDeps } from './keystoneVaultSign';
import type { KeystonePrompt } from './keystonePrompt';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));

const TIP = 80_000_000;
const KEYSTONE = { id: 41, network: 'Preprod', type: WalletType.Keystone, accountIndex: 0 };
const INDEX = 3;
const POOL = Cardano.PoolId.fromKeyHash(Ed25519KeyHashHex('ab'.repeat(28)));

let device: FakeKeystone;
let twin: FakeKeystone;
let records: VaultRecord[];
let bundle: UnsignedTxBundle;
let delegation: UnsignedTxBundle;

/** A vault owner whose keys are the fake Keystone's at `index`: it holds no root key here. */
async function keystoneOwner(k: FakeKeystone, index: number): Promise<TestOwner> {
  const keys = await deriveVaultPublicKeys(await deriveRoleKeys(multisigAccountPublicKey(k.multisigAccountKey)), index);
  const hashes = await vaultKeyHashes(keys);
  return { rootKey: new Uint8Array(0), index, keys, credential: hashes.payment, stakeKeyHash: hashes.stake };
}

beforeAll(async () => {
  // The path runs before the device is listed (VAULT_KEY_HARDWARE_WALLET_TYPES): listed here.
  vaultHardwareList.types = [WalletType.Ledger, WalletType.Keystone];
  keystoneWire.bytes = data => (typeof data === 'string' ? NativeBuffer.from(data, 'hex') : NativeBuffer.from(data));
  device = await fakeKeystone(1);
  // Another seed behind the same fingerprint.
  twin = await fakeKeystone(5);
  const owners = [await keystoneOwner(device, INDEX), await testOwner(2)];
  records = await Promise.all(owners.map((_, i) => testVaultRecord(owners, 2, i)));
  const proposer = await spendContextOf(records[1]);
  const funding = fundingTransaction([lovelaceOutput(proposer.baseAddress, 40_000_000n)]);
  const { reader } = testReader([funding]);
  const built = await buildVaultSpend({
    context: proposer,
    utxos: await reader.utxos(proposer.baseAddress),
    recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }],
    publicMessage: 'December funding',
    protocolParameters: TEST_PARAMS,
    currentSlot: TIP,
    random: seededRandom(4),
  });
  bundle = await createUnsignedBundle(proposer, built, reader.txCbor, 1_700_000_000_000);
  const staked = await buildVaultStake({
    context: proposer,
    utxos: vaultUtxos(await reader.utxos(proposer.baseAddress), proposer),
    action: { kind: 'delegate', poolId: POOL },
    protocolParameters: TEST_PARAMS,
    currentSlot: TIP,
    random: seededRandom(5),
  });
  delegation = await createUnsignedBundle(proposer, staked, reader.txCbor, 1_700_000_000_000);
});

function worker(wallet: Record<string, unknown> = KEYSTONE): LedgerVaultSignDeps {
  return {
    wallet: () => wallet as never,
    getVault: async (walletId, vaultId) => (walletId === KEYSTONE.id && vaultId === records[0].vaultId ? records[0] : undefined),
    acceptedVaults: async () => [records[0]],
    currentSlot: () => TIP + 30,
    now: () => 1_700_000_005_000,
    allowances: createLedgerVaultAllowances(),
    walletType: WalletType.Keystone,
  };
}

function harness(opts: { signer?: FakeKeystone; cancel?: boolean; begin?: unknown; worker?: LedgerVaultSignDeps } = {}) {
  const deps = opts.worker ?? worker();
  const calls: string[] = [];
  const shown: KeystonePrompt[] = [];
  const steps: Record<string, (data: never) => unknown> = {
    [MessageTypes.GEROVAULT_KEYSTONE_SIGN_PREPARE]: data => prepareLedgerVaultSign(data, deps),
    [MessageTypes.GEROVAULT_KEYSTONE_SIGN_BEGIN]: data => beginLedgerVaultSign(data, deps),
    [MessageTypes.GEROVAULT_KEYSTONE_SIGN_FINISH]: data => finishLedgerVaultSign(data, deps),
  };
  const send = vi.fn(async ({ method, data }: { method: string; data: unknown }) => {
    calls.push(method);
    if (method === MessageTypes.GEROVAULT_KEYSTONE_SIGN_BEGIN && opts.begin) return { data: opts.begin };
    try {
      return { data: { success: true, result: await steps[method](data as never) } };
    } catch (error) {
      return { data: { success: false, error: (error as { code?: string }).code } };
    }
  });
  const ask = vi.fn(async (prompt: KeystonePrompt) => {
    calls.push('qr');
    shown.push(prompt);
    if (opts.cancel) throw Object.assign(new Error('closed'), { code: 'KEYSTONE_CANCELLED' });
    return (opts.signer ?? device).answer(prompt.request);
  });
  const sign = (b: UnsignedTxBundle = bundle, xfp: string | undefined = device.xfp) =>
    signVaultBundleOnKeystone({ walletId: KEYSTONE.id, vaultId: records[0].vaultId, bundle: b, wallet: { xfp } }, { send, ask } as KeystoneVaultSignDeps);
  return { calls, shown, sign, deps };
}

const keystoneCode = async (promise: Promise<unknown>) =>
  promise.then(() => 'signed', (e: unknown) => (e instanceof VaultSpendError ? (e.code === 'KEYSTONE' ? e.detail : e.code) : 'OTHER'));

describe('signing a vault transaction on the Keystone', () => {
  it('shows the full transaction after the worker\'s allowance, and the device\'s witness becomes the owner\'s file', async () => {
    const h = harness();
    const file = await h.sign();
    expect(h.calls).toEqual([
      MessageTypes.GEROVAULT_KEYSTONE_SIGN_PREPARE,
      MessageTypes.GEROVAULT_KEYSTONE_SIGN_BEGIN,
      'qr',
      MessageTypes.GEROVAULT_KEYSTONE_SIGN_FINISH,
    ]);
    expect(device.lastSigned()).toEqual([`1854'/1815'/0'/0/${INDEX}`]);
    expect(h.shown[0]).toMatchObject({ step: 'sign', request: { type: 'cardano-sign-request' }, answerTypes: ['cardano-signature'] });
    expect(h.shown[0].sign?.outputs.some(o => o.change)).toBe(true);
    const request = CardanoSignRequest.fromCBOR(NativeBuffer.from(h.shown[0].request.cbor, 'hex'));
    expect(request.getSignData().toString('hex')).toBe(`84${bundle.bodyCbor}a0f5${bundle.auxiliaryDataCbor}`);
    expect(h.shown[0].sign?.outputs.some(o => o.address === payeeAddress())).toBe(true);
    const proposer = await spendContextOf(records[1]);
    expect((await verifyWitnessFile(file, bundle, proposer)).signer.credential).toBe((await spendContextOf(records[0])).self.credential);
  });

  it('keeps nothing when the sheet is closed, or another seed answered', async () => {
    const closed = harness({ cancel: true });
    expect(await keystoneCode(closed.sign())).toBe('KEYSTONE_CANCELLED');
    expect(closed.calls).not.toContain(MessageTypes.GEROVAULT_KEYSTONE_SIGN_FINISH);
    const swapped = harness({ signer: twin });
    expect(await keystoneCode(swapped.sign())).toBe('KEYSTONE_WRONG_KEY');
    expect(swapped.calls).not.toContain(MessageTypes.GEROVAULT_KEYSTONE_SIGN_FINISH);
  });

  it('never shows the QR code once the worker refuses, and needs the record\'s fingerprint first', async () => {
    const used = harness({ begin: { success: false, error: 'not-authorized' } });
    expect(await keystoneCode(used.sign())).toBe('KEYSTONE_EXPIRED');
    expect(used.calls).not.toContain('qr');
    const noXfp = harness();
    expect(await keystoneCode(noXfp.sign(bundle, ''))).toBe('KEYSTONE_NO_FINGERPRINT');
    expect(noXfp.calls).toEqual([]);
  });

  it('is the Keystone\'s entry only: the worker refuses a Ledger wallet on it, and a Keystone on the Ledger\'s', async () => {
    const onKeystoneSteps = harness({ worker: worker({ ...KEYSTONE, type: WalletType.Ledger }) });
    expect(await keystoneCode(onKeystoneSteps.sign())).toBe('UNSUPPORTED_WALLET');
    expect(onKeystoneSteps.calls).not.toContain('qr');
    const ledgerSteps = { ...worker(), walletType: undefined };
    await expect(prepareLedgerVaultSign({ walletId: KEYSTONE.id, vaultId: records[0].vaultId, bundle }, ledgerSteps)).rejects.toMatchObject({ code: 'not-supported' });
    // The plan names the key hash the device's request lists, for each role asked.
    const plan = await prepareLedgerVaultSign({ walletId: KEYSTONE.id, vaultId: records[0].vaultId, bundle }, worker());
    expect(plan.keyHashes).toEqual({ payment: (await spendContextOf(records[0])).self.credential });
  });

  it('signs a delegation with the payment and stake keys, each mapped to its role', async () => {
    const h = harness();
    const file = await h.sign(delegation);
    expect([...device.lastSigned()].sort()).toEqual([`1854'/1815'/0'/0/${INDEX}`, `1854'/1815'/0'/2/${INDEX}`]);
    expect(h.shown[0].sign?.certificates.map(c => c.kind)).toEqual(['stakeDelegate']);
    const proposer = await spendContextOf(records[1]);
    expect((await verifyWitnessFile(file, delegation, proposer)).signer.credential).toBe((await spendContextOf(records[0])).self.credential);
  });

  it('keeps nothing when the answer carries a witness the request did not ask for', async () => {
    device.alsoSign = [`1854'/1815'/0'/0/${INDEX + 1}`];
    try {
      const h = harness();
      expect(await keystoneCode(h.sign())).toBe('KEYSTONE_WRONG_KEY');
      expect(h.calls).not.toContain(MessageTypes.GEROVAULT_KEYSTONE_SIGN_FINISH);
    } finally {
      device.alsoSign = [];
    }
  });

  it('signs nothing in a build that does not list the Keystone for vault keys: the worker refuses before the QR code', async () => {
    vaultHardwareList.types = [WalletType.Ledger];
    try {
      const h = harness();
      expect(await keystoneCode(h.sign())).toBe('UNSUPPORTED_WALLET');
      expect(h.calls).toEqual([MessageTypes.GEROVAULT_KEYSTONE_SIGN_PREPARE]);
    } finally {
      vaultHardwareList.types = [WalletType.Ledger, WalletType.Keystone];
    }
  });
});
