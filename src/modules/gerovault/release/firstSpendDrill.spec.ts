// The first-spend drill (GV-21): a vault is out of its drill once its own history holds a spend on
// the owners' path (its payment script in the witness set, the threshold of owners' signatures over
// the id). Until then the wallet's Send puts at most 100 ADA in all, no token, from an owner only,
// and no vault pays into it. Real transactions, signed with test keys.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { buildVaultSpend } from '@/modules/gerovault/spend/buildSpend';
import { unsignedTransaction } from '@/modules/gerovault/spend/bundle';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testOwner, type FundingTx, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { drepVault, signedByOwners } from '@/modules/gerovault/governance/__fixtures__/govFixture';
import {
  DRILL_MAX_LOVELACE,
  checkDrillDeposit,
  drillVaultOf,
  firstDrillDeposit,
  isOwnerWallet,
  recordDrillState,
  vaultDrillState,
  type DrillInputs,
  type DrillState,
} from './firstSpendDrill';

const ADA = 1_000_000n;
let owners: TestOwner[];
let record: VaultRecord;
let context: VaultSpendContext;
let funding: FundingTx;
let spend: { txId: string; bodyCbor: string };

beforeAll(async () => {
  ({ owners, record } = await drepVault());
  context = await spendContextOf(record);
  funding = fundingTransaction([lovelaceOutput(context.baseAddress, 50n * ADA)]);
  spend = await buildVaultSpend({
    context,
    utxos: funding.utxos,
    recipients: [{ address: payeeAddress(), lovelace: 5n * ADA }],
    protocolParameters: TEST_PARAMS,
    currentSlot: 70_000_000,
    random: seededRandom(5),
  });
});

/** A reader serving `ids` on one page, one row each, and the transactions in `served`. */
function readerOf(ids: string[], served: Map<string, string>) {
  return {
    history: vi.fn(async (_address: string, options?: { onPage?: (rows: number) => void }) => {
      options?.onPage?.(ids.length);
      return ids.map(txHash => ({ txHash, blockHeight: 1, blockTime: 1 }));
    }),
    txCbor: vi.fn(async (asked: string[]) => new Map(asked.filter(id => served.has(id)).map(id => [id, served.get(id) as string]))),
  };
}

describe('whether the vault has made its first spend', () => {
  it('is done once a spend signed by the owners\' threshold is in its history', async () => {
    const signed = signedByOwners(owners.slice(0, 2), context, spend.txId, spend.bodyCbor);
    const reader = readerOf([spend.txId, funding.id], new Map([[spend.txId, signed], [funding.id, funding.cbor]]));
    expect(await vaultDrillState(reader, context.baseAddress, drillVaultOf(context))).toEqual({ kind: 'done', txId: spend.txId });
  });

  it('is in force with only deposits, or a spend below the threshold, or signed by others', async () => {
    const vault = drillVaultOf(context);
    expect(await vaultDrillState(readerOf([funding.id], new Map([[funding.id, funding.cbor]])), context.baseAddress, vault)).toEqual({ kind: 'in_force' });
    const one = signedByOwners(owners.slice(0, 1), context, spend.txId, spend.bodyCbor);
    expect(await vaultDrillState(readerOf([spend.txId], new Map([[spend.txId, one]])), context.baseAddress, vault)).toEqual({ kind: 'in_force' });
    const strangers = signedByOwners([await testOwner(8), await testOwner(9)], context, spend.txId, spend.bodyCbor);
    expect(await vaultDrillState(readerOf([spend.txId], new Map([[spend.txId, strangers]])), context.baseAddress, vault)).toEqual({ kind: 'in_force' });
    // No witness at all: an unsigned transaction proves nothing.
    expect(await vaultDrillState(readerOf([spend.txId], new Map([[spend.txId, unsignedTransaction(spend.bodyCbor)]])), context.baseAddress, vault)).toEqual({ kind: 'in_force' });
    // The owners' threshold of signatures, but not the vault's payment script (another script in its place).
    const noPaymentScript = signedByOwners(owners.slice(0, 2), { ...context, paymentScript: context.stakeScript }, spend.txId, spend.bodyCbor);
    expect(await vaultDrillState(readerOf([spend.txId], new Map([[spend.txId, noPaymentScript]])), context.baseAddress, vault)).toEqual({ kind: 'in_force' });
  });

  it('is unknown when the history cannot be read, or is longer than it reads', async () => {
    const vault = drillVaultOf(context);
    expect(await vaultDrillState(readerOf([spend.txId], new Map()), context.baseAddress, vault)).toEqual({ kind: 'unknown' });
    const full = Array.from({ length: 100 }, () => funding.id);
    expect(await vaultDrillState(readerOf(full, new Map([[funding.id, funding.cbor]])), context.baseAddress, vault, 1)).toEqual({ kind: 'unknown' });
  });
});

describe('the drill of a stored vault, on any of its participants’ devices', () => {
  it('reads as over on a device that holds no owner key of the vault (a backup holder’s), as on an owner’s', async () => {
    const signed = signedByOwners(owners.slice(0, 2), context, spend.txId, spend.bodyCbor);
    const reader = () => readerOf([spend.txId], new Map([[spend.txId, signed]]));
    expect(await recordDrillState(record, reader())).toEqual({ kind: 'done', txId: spend.txId });
    // No participant is this wallet's: a spend context would refuse it (NOT_AN_OWNER); the drill does not need one.
    const notMine = { ...record, participants: record.participants.map(p => ({ ...p, self: false })) };
    expect(await recordDrillState(notMine, reader())).toEqual({ kind: 'done', txId: spend.txId });
  });

  it('is unknown for a record whose owner key does not give its stored hash', async () => {
    const swapped = { ...record, participants: record.participants.map((p, i) => (i === 0 ? { ...p, vaultKeys: record.participants[1].vaultKeys } : p)) };
    const signed = signedByOwners(owners.slice(0, 2), context, spend.txId, spend.bodyCbor);
    expect(await recordDrillState(swapped, readerOf([spend.txId], new Map([[spend.txId, signed]])))).toEqual({ kind: 'unknown' });
  });
});

describe('what a deposit may add during the drill', () => {
  const inForce: DrillState = { kind: 'in_force' };
  const held = (lovelace: bigint) => ({ lovelace, assets: 0 });

  it('takes up to 100 ADA in all from an owner, and says how much more fits past that', () => {
    expect(DRILL_MAX_LOVELACE).toBe(100n * ADA);
    expect(checkDrillDeposit(inForce, held(60n * ADA), held(40n * ADA), 'owner')).toEqual({ ok: true });
    expect(checkDrillDeposit(inForce, held(60n * ADA), held(41n * ADA), 'owner')).toEqual({ ok: false, reason: 'DRILL_OVER', roomLovelace: 40n * ADA });
    expect(checkDrillDeposit(inForce, held(120n * ADA), held(ADA), 'owner')).toEqual({ ok: false, reason: 'DRILL_OVER', roomLovelace: 0n });
  });

  it('refuses tokens, a wallet that is not an owner\'s, another vault, and an unread state or holding', () => {
    expect(checkDrillDeposit(inForce, held(0n), { lovelace: ADA, assets: 1 }, 'owner')).toMatchObject({ reason: 'DRILL_ASSETS' });
    expect(checkDrillDeposit(inForce, held(0n), held(ADA), 'other_wallet')).toMatchObject({ reason: 'DRILL_NOT_OWNER' });
    expect(checkDrillDeposit(inForce, held(0n), held(ADA), 'vault')).toMatchObject({ reason: 'DRILL_FROM_VAULT' });
    expect(checkDrillDeposit({ kind: 'unknown' }, held(0n), held(ADA), 'owner')).toMatchObject({ reason: 'DRILL_UNKNOWN' });
    expect(checkDrillDeposit(inForce, null, held(ADA), 'owner')).toMatchObject({ reason: 'DRILL_UNKNOWN' });
  });

  it('holds nothing once the vault has spent', () => {
    expect(checkDrillDeposit({ kind: 'done', txId: spend.txId }, null, { lovelace: 5_000n * ADA, assets: 3 }, 'vault')).toEqual({ ok: true });
  });

  it('sums a send\'s outputs per vault, decides the payer per vault and ignores other addresses', async () => {
    const inputs: DrillInputs = { state: async () => inForce, held: async () => held(30n * ADA) };
    const address = context.baseAddress;
    expect(isOwnerWallet(record)).toBe(true);
    const twoParts = [{ address, lovelace: 40n * ADA, assets: 0 }, { address: payeeAddress(), lovelace: 900n * ADA, assets: 2 }, { address, lovelace: 31n * ADA, assets: 0 }];
    expect(await firstDrillDeposit(twoParts, [record], 'wallet', inputs)).toMatchObject({ blocked: true, reason: 'DRILL_OVER', vaultId: record.vaultId, roomLovelace: 70n * ADA });
    expect(await firstDrillDeposit(twoParts.slice(0, 2), [record], 'wallet', inputs)).toEqual({ blocked: false });
    const backup = { ...record, participants: record.participants.map(p => (p.self ? { ...p, role: 'backupHolder' as const } : p)) };
    expect(await firstDrillDeposit(twoParts.slice(0, 1), [backup], 'wallet', inputs)).toMatchObject({ reason: 'DRILL_NOT_OWNER' });
    expect(await firstDrillDeposit(twoParts.slice(0, 1), [record], 'vault', inputs)).toMatchObject({ reason: 'DRILL_FROM_VAULT' });
    expect(await firstDrillDeposit(twoParts.slice(1, 2), [record], 'wallet', inputs)).toEqual({ blocked: false });
  });
});
