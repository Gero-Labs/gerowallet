// The Ledger's own entry for a vault signature (GV-106), in the worker: the same checks as the
// software signer, then one allowance for the checked transaction id, used up by one device call,
// and only witnesses at the asked roles with the record's keys turn into a witness file. Keys are
// generated here; the "device" signs with the owner's test root key.
import { beforeAll, describe, expect, it } from 'vitest';
import { DREP_ROLE, ROLE } from '@/shared/gerovault';
import type { UnsignedTxBundle, VaultRecord } from '@/modules/gerovault/contracts';
import { WalletType } from '@/models/types';
import { buildVaultSpend } from './buildSpend';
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
});
