// Signing a vault transaction on a Trezor (GV-107), end to end on this machine: the page signer, the
// worker's own Trezor entry (`ledgerSignFlow.ts` with `walletType` Trezor) and a fake device whose
// keys are a vault owner's. The device is asked only after the worker's allowance, in multisig mode,
// for the vault paths only; its transaction id is the bundle's because it writes the body back from
// the request as the firmware does; and a DRep action, a witness for a key not asked, or another
// transaction id keeps nothing.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Bip32PrivateKey, Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import { DREP_ROLE, deriveRoleKeys, deriveVaultPublicKeys, multisigAccountPublicKey, vaultKeyHashes } from '@/shared/gerovault';
import { WalletType } from '@/models/types';
import { MessageTypes } from '@/models/MessageTypes';
import type { UnsignedTxBundle, VaultRecord } from '@/modules/gerovault/contracts';
import { buildVaultSpend } from '@/modules/gerovault/spend/buildSpend';
import { buildVaultStake, type VaultStakeAction } from '@/modules/gerovault/spend/buildStake';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { beginLedgerVaultSign, createLedgerVaultAllowances, finishLedgerVaultSign, prepareLedgerVaultSign, type LedgerVaultSignDeps } from '@/modules/gerovault/spend/ledgerSignFlow';
import { spendContextOf } from '@/modules/gerovault/spend/vaultSpendContext';
import { verifyWitnessFile } from '@/modules/gerovault/spend/witnesses';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testOwner, testReader, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { fakeTrezor, type FakeTrezor } from './__fixtures__/fakeTrezor';
import { trezorPrompt } from './trezorPrompt';
import { signVaultBundleOnTrezor } from './trezorVaultSign';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

// A Trezor is listed here, as a device-test build lists it (`vaultHardware.ts` leaves it out until its device test passes).
vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));
vaultHardwareList.types = ['Ledger', 'Trezor'];

vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));

const TIP = 80_000_000;
const H = 0x80000000;
const WALLET = { id: 44, network: 'Preprod', type: WalletType.Trezor, accountIndex: 0 };
const POOL = Cardano.PoolId.fromKeyHash(Ed25519KeyHashHex('ab'.repeat(28)));

let device: FakeTrezor;
let owners: TestOwner[];
let record: VaultRecord;
let drepRecord: VaultRecord;

/** The fake Trezor as a vault owner at `index`: its keys, derived from its own 1854' account key. */
async function trezorOwner(trezor: FakeTrezor, index: number): Promise<TestOwner> {
  const keys = await deriveVaultPublicKeys(await deriveRoleKeys(multisigAccountPublicKey(trezor.multisigAccountKey)), index);
  const hashes = await vaultKeyHashes(keys);
  return { rootKey: new Uint8Array(0), index, keys, credential: hashes.payment, stakeKeyHash: hashes.stake };
}

beforeAll(async () => {
  device = await fakeTrezor(7);
  owners = [await testOwner(1), await trezorOwner(device, 2)];
  // The record the Trezor wallet holds: it is owner #1.
  record = await testVaultRecord(owners, 2, 1);
  const drepKey = (o: TestOwner, i: number) => (i === 1
    ? device.publicKeyAt([H + 1854, H + 1815, H, DREP_ROLE, o.index])
    : Bip32PrivateKey.fromBytes(o.rootKey).derive([H + 1854, H + 1815, H, DREP_ROLE, o.index]).toPublic().toRawKey().hex());
  drepRecord = { ...record, drep: { keys: Object.fromEntries(owners.map((o, i) => [o.credential, drepKey(o, i)])) } };
});

beforeEach(() => {
  device.calls.length = 0;
  device.failNext = null;
  device.extraWitness = null;
});

async function sendBundle(): Promise<UnsignedTxBundle> {
  const proposer = await spendContextOf(record);
  const funding = fundingTransaction([lovelaceOutput(proposer.baseAddress, 40_000_000n)]);
  const { reader } = testReader([funding]);
  const built = await buildVaultSpend({ context: proposer, utxos: await reader.utxos(proposer.baseAddress), recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }], protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3) });
  return createUnsignedBundle(proposer, built, reader.txCbor, 1_700_000_000_000);
}

async function stakeBundle(action: VaultStakeAction, vault: VaultRecord = record): Promise<UnsignedTxBundle> {
  const context = await spendContextOf(vault);
  const funding = fundingTransaction([lovelaceOutput(context.baseAddress, 600_000_000n)]);
  const { reader } = testReader([funding]);
  const built = await buildVaultStake({ context, utxos: await reader.utxos(context.baseAddress), action, protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3) });
  return createUnsignedBundle(context, built, reader.txCbor, 1_700_000_000_000);
}

/** The page's send, wired to the worker's real Trezor entry over `vault`. */
function worker(vault: VaultRecord = record, opts: { begin?: 'refuse' } = {}) {
  const calls: string[] = [];
  const deps: LedgerVaultSignDeps = {
    wallet: () => WALLET as never,
    getVault: async (walletId, vaultId) => (walletId === WALLET.id && vaultId === vault.vaultId ? vault : undefined),
    acceptedVaults: async () => [vault],
    currentSlot: () => TIP + 30,
    now: () => 1_700_000_005_000,
    allowances: createLedgerVaultAllowances(),
    walletType: WalletType.Trezor,
  };
  const reply = async (step: () => Promise<unknown> | unknown) => {
    try {
      return { data: { success: true, result: await step() } };
    } catch (error) {
      const e = error as { code?: string; detail?: string };
      return { data: { success: false, error: e.code, ...(e.detail ? { detail: e.detail } : {}) } };
    }
  };
  const send = vi.fn(async ({ method, data }: { method: string; data: unknown }) => {
    calls.push(method);
    const d = data as Record<string, unknown>;
    if (method === MessageTypes.GEROVAULT_TREZOR_SIGN_PREPARE) return reply(() => prepareLedgerVaultSign(d, deps));
    if (method === MessageTypes.GEROVAULT_TREZOR_SIGN_BEGIN) {
      if (opts.begin === 'refuse') return { data: { success: false, error: 'not-authorized' } };
      return reply(() => beginLedgerVaultSign(d, deps));
    }
    if (method === MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH) return reply(() => finishLedgerVaultSign(d, deps));
    return { data: { success: false } };
  });
  return { send, calls, device: <T>(use: (d: FakeTrezor) => Promise<T>) => use(device) };
}

async function codeOf(p: Promise<unknown>): Promise<{ code?: string; detail?: string }> {
  try {
    await p;
    return {};
  } catch (error) {
    const e = error as { code?: string; detail?: string };
    return { code: e.code, detail: e.detail };
  }
}

describe('a vault signature on a Trezor', () => {
  it('signs a send: PREPARE, the firmware check, BEGIN, the device, FINISH; the witness counts for the vault', async () => {
    const bundle = await sendBundle();
    const w = worker();
    let seenPrompt: unknown = null;
    const file = await signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle }, {
      send: w.send,
      device: async (use) => {
        seenPrompt = trezorPrompt.current;
        return use(device);
      },
    });
    expect(w.calls).toEqual([MessageTypes.GEROVAULT_TREZOR_SIGN_PREPARE, MessageTypes.GEROVAULT_TREZOR_SIGN_BEGIN, MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH]);
    expect(device.calls).toEqual(['getFeatures', 'cardanoSignTransaction']);
    expect(seenPrompt).toMatchObject({ step: 'sign', sign: { paths: [[H + 1854, H + 1815, H, 0, 2]] } });
    expect(trezorPrompt.current).toBeNull();
    const context = await spendContextOf(record);
    await expect(verifyWitnessFile(file, bundle, context)).resolves.toBeDefined();
  });

  it('signs a first stake registration (two certificates) with the payment and stake keys only', async () => {
    const bundle = await stakeBundle({ kind: 'register_delegate', poolId: POOL, depositLovelace: 2_000_000n });
    const w = worker();
    const asked: unknown[] = [];
    const file = await signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle }, {
      send: w.send,
      device: use => use({ ...device, cardanoSignTransaction: async (request) => { asked.push(request.additionalWitnessRequests); return device.cardanoSignTransaction(request); } }),
    });
    expect(asked).toEqual([["m/1854'/1815'/0'/0/2", "m/1854'/1815'/0'/2/2"]]);
    await expect(verifyWitnessFile(file, bundle, await spendContextOf(record))).resolves.toBeDefined();
  });

  it('says a DRep action or a vote is not available on Trezor before the worker or the device is asked', async () => {
    for (const action of [
      { kind: 'vote', actionTxId: 'ab'.repeat(32), actionIndex: 0, vote: 'yes' },
      { kind: 'drep_retire', depositLovelace: 500_000_000n },
    ] as VaultStakeAction[]) {
      const bundle = await stakeBundle(action, drepRecord);
      const w = worker(drepRecord);
      expect(await codeOf(signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: drepRecord.vaultId, bundle }, { send: w.send, device: w.device }))).toEqual({ code: 'TREZOR', detail: 'TREZOR_GOVERNANCE' });
      expect(w.calls).toEqual([]);
      expect(device.calls).toEqual([]);
    }
  });

  it('is never given a DRep witness by the worker, even when the page does not refuse first', async () => {
    const bundle = await stakeBundle({ kind: 'drep_update' }, drepRecord);
    const w = worker(drepRecord);
    expect(await codeOf(prepareLedgerVaultSign({ walletId: WALLET.id, vaultId: drepRecord.vaultId, bundle }, {
      wallet: () => WALLET as never,
      getVault: async () => drepRecord,
      acceptedVaults: async () => [drepRecord],
      currentSlot: () => TIP + 30,
      allowances: createLedgerVaultAllowances(),
      walletType: WalletType.Trezor,
    }))).toEqual({ code: 'not-supported', detail: 'governance' });
    expect(w.calls).toEqual([]);
  });

  it('discards a witness for a key that was not asked, and sends nothing back', async () => {
    const bundle = await sendBundle();
    const w = worker();
    device.extraWitness = [H + 1854, H + 1815, H, 2, 2];
    expect(await codeOf(signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle }, { send: w.send, device: w.device }))).toEqual({ code: 'TREZOR', detail: 'TREZOR_WRONG_PATH' });
    expect(w.calls).not.toContain(MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH);
  });

  it('says another wallet is on the device when no witness is the record\'s key (another Trezor, another passphrase)', async () => {
    const bundle = await sendBundle();
    const w = worker();
    const stranger = await fakeTrezor(8);
    expect(await codeOf(signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle }, { send: w.send, device: use => use(stranger) }))).toEqual({ code: 'TREZOR', detail: 'TREZOR_WRONG_DEVICE' });
    expect(w.calls).not.toContain(MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH);
  });

  it('discards the same key twice, and a witness set without a key it asked for', async () => {
    const send = await sendBundle();
    const twice = worker();
    device.extraWitness = [H + 1854, H + 1815, H, 0, 2];
    expect(await codeOf(signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle: send }, { send: twice.send, device: twice.device }))).toEqual({ code: 'TREZOR', detail: 'TREZOR_WRONG_PATH' });
    expect(twice.calls).not.toContain(MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH);
    device.extraWitness = null;

    const stake = await stakeBundle({ kind: 'delegate', poolId: POOL });
    const missing = worker();
    const paymentOnly = { ...device, cardanoSignTransaction: async (request: Parameters<FakeTrezor['cardanoSignTransaction']>[0]) => {
      const answer = await device.cardanoSignTransaction(request);
      return answer.success ? { ...answer, payload: { ...answer.payload, witnesses: answer.payload.witnesses?.slice(0, 1) } } : answer;
    } };
    expect(await codeOf(signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle: stake }, { send: missing.send, device: use => use(paymentOnly) }))).toEqual({ code: 'TREZOR', detail: 'TREZOR_WRONG_PATH' });
    expect(missing.calls).not.toContain(MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH);
  });

  it('keeps nothing when the device computed another transaction', async () => {
    const bundle = await sendBundle();
    const w = worker();
    const lying = { ...device, cardanoSignTransaction: async (request: Parameters<FakeTrezor['cardanoSignTransaction']>[0]) => {
      const answer = await device.cardanoSignTransaction(request);
      return answer.success ? { ...answer, payload: { ...answer.payload, hash: '00'.repeat(32) } } : answer;
    } };
    expect(await codeOf(signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle }, { send: w.send, device: use => use(lying) }))).toEqual({ code: 'TREZOR', detail: 'TREZOR_HASH_MISMATCH' });
    expect(w.calls).not.toContain(MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH);
  });

  it('asks the device nothing when the worker\'s allowance is gone, and says the owner declined when they did', async () => {
    const bundle = await sendBundle();
    const refused = worker(record, { begin: 'refuse' });
    expect(await codeOf(signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle }, { send: refused.send, device: refused.device }))).toEqual({ code: 'TREZOR', detail: 'TREZOR_EXPIRED' });
    expect(device.calls).toEqual(['getFeatures']);

    device.calls.length = 0;
    device.failNext = 'Failure_ActionCancelled';
    const w = worker();
    expect(await codeOf(signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle }, { send: w.send, device: w.device }))).toEqual({ code: 'TREZOR', detail: 'TREZOR_REJECTED' });
    expect(w.calls).not.toContain(MessageTypes.GEROVAULT_TREZOR_SIGN_FINISH);
  });

  it('asks a device with old firmware nothing, and says which firmware is needed', async () => {
    const bundle = await sendBundle();
    const w = worker();
    device.version = { major: 2, minor: 8, patch: 9 };
    try {
      expect(await codeOf(signVaultBundleOnTrezor({ walletId: WALLET.id, vaultId: record.vaultId, bundle }, { send: w.send, device: w.device }))).toEqual({ code: 'TREZOR', detail: 'TREZOR_FIRMWARE_OUTDATED' });
      expect(device.calls).toEqual(['getFeatures']);
      expect(w.calls).not.toContain(MessageTypes.GEROVAULT_TREZOR_SIGN_BEGIN);
    } finally {
      device.version = { major: 2, minor: 13, patch: 1 };
    }
  });
});
