// Signing a vault transaction on the Ledger, page side (GV-106), with the worker and the device
// mocked: the device is reached only for a body it can sign, only after the wallet's own keys and
// the worker's allowance, in multisig mode; its transaction id and witness paths are checked before
// anything goes back, and a refusal anywhere keeps nothing.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Bip32PublicKey, Bip32PublicKeyHex, ready } from '@cardano-sdk/crypto';
import { TransactionSigningMode } from '@cardano-foundation/ledgerjs-hw-app-cardano';
import { MessageTypes } from '@/models/MessageTypes';
import { buildVaultSpend } from '@/modules/gerovault/spend/buildSpend';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, testOwner, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { UnsignedTxBundle } from '@/modules/gerovault/contracts';
import { fakeLedger, type FakeLedger } from './__fixtures__/fakeLedger';
import { ledgerPrompt } from './ledgerPrompt';
import { signVaultBundleOnLedger, type LedgerSignPlan } from './ledgerVaultSign';
import { vaultWitnessPath } from './ledgerVaultTx';
import { withLedgerVaultDevice, type LedgerVaultDevice } from './ledgerVaultDevice';

// The real device wrapper (`withLedgerVaultDevice`) runs, over a stand-in transport and device: what
// it does with an error thrown inside it is part of what is tested.
const hoisted = vi.hoisted(() => ({ fake: null as unknown, previewThrows: false }));
vi.mock('./devicePreview', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./devicePreview')>();
  return {
    ...actual,
    devicePreview: (...args: Parameters<typeof actual.devicePreview>) => {
      if (hoisted.previewThrows) throw new TypeError('no preview');
      return actual.devicePreview(...args);
    },
  };
});
vi.mock('@/shared/utils/ledger', () => ({
  default: {
    whileInUse: <T>(run: () => Promise<T>) => run(),
    connectViaUSB: async () => ({ transport: true }),
    releaseTransport: async () => undefined,
  },
}));
vi.mock('@cardano-foundation/ledgerjs-hw-app-cardano', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cardano-foundation/ledgerjs-hw-app-cardano')>()),
  Ada: vi.fn(function Ada() { return hoisted.fake; }),
}));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));

const H = 0x80000000;
let device: FakeLedger;
let other: FakeLedger;
let vault: VaultSpendContext;
let plan: LedgerSignPlan;
let bundle: UnsignedTxBundle;

beforeAll(async () => {
  device = await fakeLedger(1);
  other = await fakeLedger(2);
  const owners = [await testOwner(1), await testOwner(2)];
  vault = await spendContextOf(await testVaultRecord(owners, 2, 0));
  const funding = fundingTransaction([lovelaceOutput(vault.baseAddress, 40_000_000n)]);
  const built = await buildVaultSpend({ context: vault, utxos: funding.utxos, recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }], protocolParameters: TEST_PARAMS, currentSlot: 60_000_000 });
  plan = { txId: built.txId, bodyCbor: built.bodyCbor, network: 'preprod', ownIndex: 3, roles: ['payment'], vaultAddress: vault.baseAddress };
  bundle = { txId: built.txId, bodyCbor: built.bodyCbor } as UnsignedTxBundle;
});

const keyPair = (hex: string) => ({ publicKeyHex: hex.slice(0, 64), chainCodeHex: hex.slice(64) });

function harness(opts: { ledger?: FakeLedger; plan?: Partial<LedgerSignPlan>; begin?: unknown; hash?: string; paths?: number[][]; reject?: number } = {}) {
  const calls: string[] = [];
  const send = vi.fn(async ({ method, data }: { method: string; data: unknown }) => {
    calls.push(method);
    if (method === MessageTypes.GEROVAULT_LEDGER_SIGN_PREPARE) return { data: { success: true, result: { ...plan, ...opts.plan } } };
    if (method === MessageTypes.GEROVAULT_LEDGER_SIGN_BEGIN) return opts.begin === 'silent' ? {} : { data: opts.begin ?? { success: true, result: { begun: true } } };
    if (method === MessageTypes.GEROVAULT_LEDGER_SIGN_FINISH) return { data: { success: true, result: { finished: data } } };
    return { data: { success: false } };
  });
  const ledger = opts.ledger ?? device;
  const fake = {
    getVersion: vi.fn(async () => ({ version: { major: 8, minor: 0, patch: 11, flags: { isDebug: false } }, compatibility: {} })),
    getExtendedPublicKeys: vi.fn(async () => { calls.push('export'); return [keyPair(ledger.cardanoAccountKey), keyPair(ledger.multisigAccountKey)]; }),
    signMessage: vi.fn(),
    deriveNativeScriptHash: vi.fn(),
    signTransaction: vi.fn(async (request: { signingMode: unknown; additionalWitnessPaths?: unknown }) => {
      calls.push('sign');
      if (opts.reject) throw Object.assign(new Error('denied'), { statusCode: opts.reject });
      return {
        txHashHex: opts.hash ?? plan.txId,
        witnesses: (opts.paths ?? [vaultWitnessPath('payment', 3)]).map(path => ({ path, witnessSignatureHex: 'ab'.repeat(64) })),
        auxiliaryDataSupplement: null,
        _request: request,
      };
    }),
  };
  hoisted.fake = fake;
  const deviceRun = vi.fn(<T>(use: (d: LedgerVaultDevice) => Promise<T>) => withLedgerVaultDevice(use));
  return { calls, send, fake, deps: { send, device: deviceRun }, deviceRun };
}

const run = (h: ReturnType<typeof harness>) => signVaultBundleOnLedger({ walletId: 9, vaultId: 'ab'.repeat(32), bundle, wallet: { publicKey: device.walletPublicKey } }, h.deps as never);
const ledgerCode = async (promise: Promise<unknown>) => promise.then(() => 'signed', (e: unknown) => (e instanceof VaultSpendError ? (e.code === 'LEDGER' ? e.detail : e.code) : 'OTHER'));

describe('signing a vault transaction on the Ledger, page side', () => {
  it('exports the keys, asks the worker, signs in multisig mode with the vault path, and hands the witness back', async () => {
    const h = harness();
    await expect(run(h)).rejects.toThrow(); // the mocked FINISH answers no real witness file
    expect(h.calls).toEqual([MessageTypes.GEROVAULT_LEDGER_SIGN_PREPARE, 'export', MessageTypes.GEROVAULT_LEDGER_SIGN_BEGIN, 'sign', MessageTypes.GEROVAULT_LEDGER_SIGN_FINISH]);
    const request = h.fake.signTransaction.mock.calls[0][0];
    expect(request.signingMode).toBe(TransactionSigningMode.MULTISIG_TRANSACTION);
    expect(request.additionalWitnessPaths).toEqual([[H + 1854, H + 1815, H, 0, 3]]);
    await ready();
    const vkey = Bip32PublicKey.fromHex(Bip32PublicKeyHex(device.multisigAccountKey)).derive([0, 3]).toRawKey().hex();
    const finish = h.send.mock.calls.find(([r]) => r.method === MessageTypes.GEROVAULT_LEDGER_SIGN_FINISH)![0];
    expect(finish.data).toMatchObject({ txId: plan.txId, witnesses: [{ role: 'payment', vkey, signature: 'ab'.repeat(64) }] });
    expect(ledgerPrompt.current).toBeNull();
  });

  it('never reaches the device for a body it cannot sign', async () => {
    const indefinite = `bf${plan.bodyCbor.slice(2)}ff`;
    const h = harness({ plan: { bodyCbor: indefinite } });
    expect(await ledgerCode(signVaultBundleOnLedger({ walletId: 9, vaultId: 'ab'.repeat(32), bundle: { ...bundle, bodyCbor: indefinite }, wallet: { publicKey: device.walletPublicKey } }, h.deps as never))).toBe('LEDGER_UNSIGNABLE');
    expect(h.deviceRun).not.toHaveBeenCalled();
  });

  it('says a body it cannot preview is unsignable, before the device or the worker’s allowance', async () => {
    const h = harness();
    hoisted.previewThrows = true;
    try {
      expect(await ledgerCode(run(h))).toBe('LEDGER_UNSIGNABLE');
    } finally {
      hoisted.previewThrows = false;
    }
    expect(h.deviceRun).not.toHaveBeenCalled();
    expect(h.calls).toEqual([MessageTypes.GEROVAULT_LEDGER_SIGN_PREPARE]);
    expect(ledgerPrompt.current).toBeNull();
  });

  it('refuses another Ledger before the worker allows anything', async () => {
    const h = harness({ ledger: other });
    expect(await ledgerCode(run(h))).toBe('LEDGER_WRONG_DEVICE');
    expect(h.calls).not.toContain(MessageTypes.GEROVAULT_LEDGER_SIGN_BEGIN);
  });

  it('keeps nothing when the device hashes another transaction, or signs at a path not asked', async () => {
    const mismatch = harness({ hash: 'cd'.repeat(32) });
    expect(await ledgerCode(run(mismatch))).toBe('LEDGER_HASH_MISMATCH');
    expect(mismatch.calls).not.toContain(MessageTypes.GEROVAULT_LEDGER_SIGN_FINISH);
    const wrongPath = harness({ paths: [vaultWitnessPath('stake', 3)] });
    expect(await ledgerCode(run(wrongPath))).toBe('LEDGER_WRONG_PATH');
    expect(wrongPath.calls).not.toContain(MessageTypes.GEROVAULT_LEDGER_SIGN_FINISH);
  });

  it('does not ask the device once the worker refuses, and says why rather than "unreachable"', async () => {
    const refused = harness({ begin: { success: false, error: 'not-authorized' } });
    expect(await ledgerCode(run(refused))).toBe('LEDGER_EXPIRED');
    expect(refused.fake.signTransaction).not.toHaveBeenCalled();
    // No answer from the worker at all: its own code, not a device failure.
    const silent = harness({ begin: 'silent' });
    const thrown = await run(silent).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ code: 'UNSUPPORTED_WALLET', detail: 'unavailable' });
    expect(await ledgerCode(run(harness({ reject: 0x6985 })))).toBe('LEDGER_REJECTED');
    expect(await ledgerCode(run(harness({ reject: 0x6e09 })))).toBe('LEDGER_REJECTED');
  });
});
