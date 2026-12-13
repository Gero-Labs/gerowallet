// The Ledger's own entry for a vault signature (GV-106), in the worker: the same checks as the
// software signer, then one allowance for the checked transaction id, used up by one device call,
// and only witnesses at the asked roles with the record's keys turn into a witness file. Keys are
// generated here; the "device" signs with the owner's test root key.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { Bip32PrivateKey, Ed25519KeyHashHex } from '@cardano-sdk/crypto';
import { DREP_ROLE, ROLE } from '@/shared/gerovault';
import type { UnsignedTxBundle, VaultRecord } from '@/modules/gerovault/contracts';
import { WalletType } from '@/models/types';
import { buildVaultSpend } from './buildSpend';
import { buildVaultStake, type VaultStakeAction } from './buildStake';
import { createUnsignedBundle } from './bundle';
import {
  LEDGER_VAULT_ALLOWANCE_TTL_MS,
  beginLedgerVaultSign,
  createLedgerVaultAllowances,
  finishLedgerVaultSign,
  prepareLedgerVaultSign,
  type LedgerVaultSignDeps,
} from './ledgerSignFlow';
import { signWithRootKey } from './signer';
import { spendContextOf } from './vaultSpendContext';
import { verifyWitnessFile } from './witnesses';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testOwner, testReader, testVaultRecord, type TestOwner } from './__fixtures__/testVault';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

// A Trezor is listed here, as a device-test build lists it (`vaultHardware.ts` leaves it out until its device test passes).
vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));
vaultHardwareList.types = ['Ledger', 'Trezor'];

const TIP = 80_000_000;
const LEDGER = { id: 31, network: 'Preprod', type: WalletType.Ledger, accountIndex: 0 };

let owners: TestOwner[];
let records: VaultRecord[];
let bundle: UnsignedTxBundle;

beforeAll(async () => {
  owners = [await testOwner(1), await testOwner(2), await testOwner(3)];
  records = await Promise.all(owners.map((_, i) => testVaultRecord(owners, 2, i)));
  const proposer = await spendContextOf(records[0]);
  const funding = fundingTransaction([lovelaceOutput(proposer.baseAddress, 40_000_000n)]);
  const { reader } = testReader([funding]);
  const built = await buildVaultSpend({
    context: proposer,
    utxos: await reader.utxos(proposer.baseAddress),
    recipients: [{ address: payeeAddress(), lovelace: 10_000_000n }],
    protocolParameters: TEST_PARAMS,
    currentSlot: TIP,
    random: seededRandom(3),
  });
  bundle = await createUnsignedBundle(proposer, built, reader.txCbor, 1_700_000_000_000);
});

function worker(who: number, wallet: Record<string, unknown> = LEDGER) {
  let now = 1_700_000_005_000;
  const deps: LedgerVaultSignDeps = {
    wallet: () => wallet as never,
    getVault: async (walletId, vaultId) => (walletId === LEDGER.id && vaultId === records[who].vaultId ? records[who] : undefined),
    acceptedVaults: async () => [records[who]],
    currentSlot: () => TIP + 30,
    now: () => now,
    allowances: createLedgerVaultAllowances(),
  };
  return { deps, advance: (ms: number) => { now += ms; } };
}

const ids = (who: number) => ({ walletId: LEDGER.id, vaultId: records[who].vaultId });
const code = async (promise: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof promise === 'function' ? promise() : promise);
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

/** What the device returns for owner `who`: their payment witness, as role and key. */
async function deviceWitness(who: number, role: 'payment' | 'stake' | 'drep' = 'payment', signer = who) {
  const context = await spendContextOf(records[who]);
  const roleNumber = role === 'payment' ? ROLE.PAYMENT : role === 'stake' ? ROLE.STAKE : DREP_ROLE;
  const expected = role === 'payment' ? context.self.credential : context.self.stakeKeyHash;
  const signed = await signWithRootKey(owners[signer].rootKey, owners[signer].index, signer === who ? expected : (await spendContextOf(records[signer])).self.credential, bundle.txId, roleNumber);
  return { role, vkey: signed.vkey, signature: signed.signature };
}

describe('a vault signature on the Ledger, worker side', () => {
  it('prepares the checked transaction, is used up by one device call, and makes the witness file', async () => {
    const { deps } = worker(1);
    const plan = await prepareLedgerVaultSign({ ...ids(1), bundle }, deps);
    expect(plan).toMatchObject({ txId: bundle.txId, bodyCbor: bundle.bodyCbor, network: 'preprod', ownIndex: owners[1].index, roles: ['payment'] });
    expect(plan.vaultAddress).toBe((await spendContextOf(records[1])).baseAddress);

    expect(beginLedgerVaultSign({ ...ids(1), txId: bundle.txId }, deps)).toEqual({ begun: true });
    // A second device call for the same transaction is refused.
    expect(await code(() => beginLedgerVaultSign({ ...ids(1), txId: bundle.txId }, deps))).toBe('not-authorized');

    const file = await finishLedgerVaultSign({ ...ids(1), txId: bundle.txId, witnesses: [await deviceWitness(1)] }, deps);
    expect(file.signerKeyHash).toBe(owners[1].credential);
    expect((await verifyWitnessFile(file, bundle, await spendContextOf(records[0]))).signer.credential).toBe(owners[1].credential);
    // One set of witnesses per device call.
    expect(await code(finishLedgerVaultSign({ ...ids(1), txId: bundle.txId, witnesses: [await deviceWitness(1)] }, deps))).toBe('not-authorized');
  });

  it('refuses a device call for another transaction, or one never prepared', async () => {
    const { deps } = worker(1);
    expect(await code(() => beginLedgerVaultSign({ ...ids(1), txId: bundle.txId }, deps))).toBe('not-authorized');
    await prepareLedgerVaultSign({ ...ids(1), bundle }, deps);
    expect(await code(() => beginLedgerVaultSign({ ...ids(1), txId: 'ab'.repeat(32) }, deps))).toBe('not-authorized');
    expect(await code(() => beginLedgerVaultSign({ ...ids(1), vaultId: 'cd'.repeat(32), txId: bundle.txId }, deps))).toBe('not-authorized');
  });

  it('discards a witness for a role not asked, or by a key that is not this owner\'s', async () => {
    for (const witnesses of [
      async () => [await deviceWitness(1, 'stake')],
      async () => [await deviceWitness(1), await deviceWitness(1)],
      async () => [await deviceWitness(1, 'payment', 2)],
      async () => [],
    ]) {
      const { deps } = worker(1);
      await prepareLedgerVaultSign({ ...ids(1), bundle }, deps);
      beginLedgerVaultSign({ ...ids(1), txId: bundle.txId }, deps);
      expect(await code(finishLedgerVaultSign({ ...ids(1), txId: bundle.txId, witnesses: await witnesses() }, deps))).toBe('key-mismatch');
    }
  });

  it('gives the device five minutes', async () => {
    const { deps, advance } = worker(1);
    await prepareLedgerVaultSign({ ...ids(1), bundle }, deps);
    advance(LEDGER_VAULT_ALLOWANCE_TTL_MS + 1);
    expect(await code(() => beginLedgerVaultSign({ ...ids(1), txId: bundle.txId }, deps))).toBe('not-authorized');
  });

  it('is a Ledger wallet\'s only, on account #0, with the same vault checks as any signer', async () => {
    expect(await code(prepareLedgerVaultSign({ ...ids(1), bundle }, worker(1, { ...LEDGER, type: WalletType.Normal }).deps))).toBe('not-supported');
    expect(await code(prepareLedgerVaultSign({ ...ids(1), bundle }, worker(1, { ...LEDGER, accountIndex: 1 }).deps))).toBe('not-supported');
    expect(await code(prepareLedgerVaultSign({ ...ids(1), bundle: { ...bundle, type: 'other' } }, worker(1).deps))).toBe('bundle-invalid');
    expect(await code(prepareLedgerVaultSign({ walletId: LEDGER.id, vaultId: 'ab'.repeat(32), bundle }, worker(1).deps))).toBe('not-found');
  });

  it('is a Trezor wallet\'s only under the Trezor entry, and a Ledger\'s only under the Ledger one (GV-107)', async () => {
    const trezor = { ...LEDGER, type: WalletType.Trezor };
    expect(await code(prepareLedgerVaultSign({ ...ids(1), bundle }, worker(1, trezor).deps))).toBe('not-supported');
    const underTrezor = worker(1);
    expect(await code(prepareLedgerVaultSign({ ...ids(1), bundle }, { ...underTrezor.deps, walletType: WalletType.Trezor }))).toBe('not-supported');
    const asTrezor = worker(1, trezor);
    const plan = await prepareLedgerVaultSign({ ...ids(1), bundle }, { ...asTrezor.deps, walletType: WalletType.Trezor });
    // The record's key hash for each role asked: a Trezor's witnesses come back by public key, not path.
    expect(plan.keyHashes).toEqual({ payment: owners[1].credential });
    expect(beginLedgerVaultSign({ ...ids(1), txId: bundle.txId }, { ...asTrezor.deps, walletType: WalletType.Trezor })).toEqual({ begun: true });
  });
});

describe('the keys a Ledger is asked for, and what it must sign', () => {
  const HARDENED = 0x80000000;
  const POOL = Cardano.PoolId.fromKeyHash(Ed25519KeyHashHex('ab'.repeat(28)));
  let drepRecords: VaultRecord[];

  beforeAll(async () => {
    // Every owner's DRep key at `m/1854'/1815'/0'/3/i`, as the DRep key exchange carries it.
    const keys = Object.fromEntries(owners.map(o => [o.credential, Bip32PrivateKey.fromBytes(o.rootKey).derive([HARDENED + 1854, HARDENED + 1815, HARDENED, DREP_ROLE, o.index]).toPublic().toRawKey().hex()]));
    drepRecords = records.map(r => ({ ...r, drep: { keys } }));
  });

  async function propose(action: VaultStakeAction): Promise<UnsignedTxBundle> {
    const proposer = await spendContextOf(drepRecords[0]);
    const funding = fundingTransaction([lovelaceOutput(proposer.baseAddress, 600_000_000n)]);
    const { reader } = testReader([funding]);
    const built = await buildVaultStake({ context: proposer, utxos: await reader.utxos(proposer.baseAddress), action, protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(3) });
    return createUnsignedBundle(proposer, built, reader.txCbor, 1_700_000_000_000);
  }

  function drepWorker() {
    const deps: LedgerVaultSignDeps = {
      wallet: () => LEDGER as never,
      getVault: async (walletId, vaultId) => (walletId === LEDGER.id && vaultId === drepRecords[1].vaultId ? drepRecords[1] : undefined),
      acceptedVaults: async () => [drepRecords[1]],
      currentSlot: () => TIP + 30,
      now: () => 1_700_000_005_000,
      allowances: createLedgerVaultAllowances(),
    };
    return deps;
  }

  async function witness(bundle: UnsignedTxBundle, role: 'payment' | 'stake' | 'drep', message = bundle.txId) {
    const context = await spendContextOf(drepRecords[1]);
    const [number, hash] = role === 'payment' ? [ROLE.PAYMENT, context.self.credential] : role === 'stake' ? [ROLE.STAKE, context.self.stakeKeyHash] : [DREP_ROLE, context.self.drepKeyHash as string];
    const signed = await signWithRootKey(owners[1].rootKey, owners[1].index, hash, message, number);
    return { role, vkey: signed.vkey, signature: signed.signature };
  }

  it('asks for the DRep key when the vault acts as a DRep, and takes its witness', async () => {
    const bundle = await propose({ kind: 'drep_register', depositLovelace: 500_000_000n });
    const deps = drepWorker();
    const target = { walletId: LEDGER.id, vaultId: drepRecords[1].vaultId };
    expect((await prepareLedgerVaultSign({ ...target, bundle }, deps)).roles).toEqual(['payment', 'drep']);
    beginLedgerVaultSign({ ...target, txId: bundle.txId }, deps);
    const file = await finishLedgerVaultSign({ ...target, txId: bundle.txId, witnesses: [await witness(bundle, 'payment'), await witness(bundle, 'drep')] }, deps);
    expect(file.signerKeyHash).toBe(owners[1].credential);
  });

  it('asks for the stake key when the vault delegates its stake, and refuses the transaction without it', async () => {
    const bundle = await propose({ kind: 'delegate', poolId: POOL });
    const target = { walletId: LEDGER.id, vaultId: drepRecords[1].vaultId };
    const deps = drepWorker();
    expect((await prepareLedgerVaultSign({ ...target, bundle }, deps)).roles).toEqual(['payment', 'stake']);
    beginLedgerVaultSign({ ...target, txId: bundle.txId }, deps);
    expect(await code(finishLedgerVaultSign({ ...target, txId: bundle.txId, witnesses: [await witness(bundle, 'payment')] }, deps))).toBe('key-mismatch');

    const again = drepWorker();
    await prepareLedgerVaultSign({ ...target, bundle }, again);
    beginLedgerVaultSign({ ...target, txId: bundle.txId }, again);
    const file = await finishLedgerVaultSign({ ...target, txId: bundle.txId, witnesses: [await witness(bundle, 'payment'), await witness(bundle, 'stake')] }, again);
    expect(file.signerKeyHash).toBe(owners[1].credential);
  });

  it('refuses a witness by the right key over another message', async () => {
    const bundle = await propose({ kind: 'delegate', poolId: POOL });
    const target = { walletId: LEDGER.id, vaultId: drepRecords[1].vaultId };
    const deps = drepWorker();
    await prepareLedgerVaultSign({ ...target, bundle }, deps);
    beginLedgerVaultSign({ ...target, txId: bundle.txId }, deps);
    const forged = [await witness(bundle, 'payment', 'ef'.repeat(32)), await witness(bundle, 'stake')];
    expect(await code(finishLedgerVaultSign({ ...target, txId: bundle.txId, witnesses: forged }, deps))).toBe('key-mismatch');
  });
});
