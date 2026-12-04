// A vault whose DRep keys this device does not hold (a restored vault) is still found to be a DRep:
// the registration is a vault transaction, read from its history, proven by its id and signed by the
// vault's own owners.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { drepScriptId } from '@/shared/gerovault/drep';
import { buildVaultStake } from '@/modules/gerovault/spend/buildStake';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, seededRandom, testOwner, testReader, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { drepVault, signedByOwners } from './__fixtures__/govFixture';
import { historyDRepVault, vaultDRepFromHistory, type HistoryDRepVault } from './drepFromHistory';

let owners: TestOwner[];
let context: VaultSpendContext;
let record: VaultRecord;
let vault: HistoryDRepVault;
let built: { txId: string; bodyCbor: string };
let funding: { id: string; cbor: string };

beforeAll(async () => {
  const made = await drepVault();
  record = made.record;
  owners = made.owners;
  context = await spendContextOf(made.record);
  vault = historyDRepVault(context);
  const fund = fundingTransaction([lovelaceOutput(context.baseAddress, 600_000_000n)]);
  funding = { id: fund.id, cbor: fund.cbor };
  const { reader } = testReader([fund]);
  built = await buildVaultStake({
    context,
    utxos: await reader.utxos(context.baseAddress),
    action: { kind: 'drep_register', depositLovelace: 500_000_000n },
    protocolParameters: TEST_PARAMS,
    currentSlot: 70_000_000,
    random: seededRandom(3),
  });
});

/** A reader whose pages hold `pages[i]` rows: one row per transaction id listed, repeats included. */
function readerOf(pages: string[][], served: Map<string, string>) {
  return {
    history: vi.fn(async (_address: string, options?: { page?: number; onPage?: (rows: number) => void }) => {
      const rows = pages[(options?.page ?? 1) - 1] ?? [];
      options?.onPage?.(rows.length);
      return [...new Set(rows)].map(txHash => ({ txHash, blockHeight: 1, blockTime: 1 }));
    }),
    txCbor: vi.fn(async (ids: string[]) => new Map(ids.filter(id => served.has(id)).map(id => [id, served.get(id) as string]))),
  };
}

describe('the vault’s DRep from its history', () => {
  it('names the DRep a registration the owners signed made, as a candidate', async () => {
    const signed = signedByOwners(owners.slice(0, 2), context, built.txId, built.bodyCbor);
    const reader = readerOf([[funding.id, built.txId]], new Map([[funding.id, funding.cbor], [built.txId, signed]]));
    expect(await vaultDRepFromHistory(reader, context.baseAddress, vault)).toEqual({ kind: 'candidate', drepId: context.drep?.drepId });
  });

  it('keeps a registration whose DRep script came by reference, which it cannot read, as a candidate', async () => {
    // Signed by the owners, with no DRep script in the witness set (CIP-33 reference input).
    const noScript = await spendContextOf({ ...record, drep: undefined });
    const byReference = signedByOwners(owners.slice(0, 2), noScript, built.txId, built.bodyCbor);
    const reader = readerOf([[built.txId]], new Map([[built.txId, byReference]]));
    expect(await vaultDRepFromHistory(reader, context.baseAddress, vault)).toEqual({ kind: 'candidate', drepId: context.drep?.drepId });
  });

  it('rules out a registration whose embedded DRep script is a Plutus script: the vault’s DRep is a native script', async () => {
    const plutus: Cardano.Script = { __type: Cardano.ScriptType.Plutus, bytes: HexBlob('4d01000033222220051200120011'), version: Cardano.PlutusLanguageVersion.V2 };
    const hash = String(Serialization.Script.fromCore(plutus).hash());
    // The owners sign a registration of that Plutus script, embedded in the witness set.
    const asPlutus = { ...context, drep: { ...(context.drep as NonNullable<VaultSpendContext['drep']>), hash, drepId: drepScriptId(hash) } };
    const { reader: utxoReader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 600_000_000n)])]);
    const other = await buildVaultStake({
      context: asPlutus,
      utxos: await utxoReader.utxos(context.baseAddress),
      action: { kind: 'drep_register', depositLovelace: 500_000_000n },
      protocolParameters: TEST_PARAMS,
      currentSlot: 70_000_000,
      random: seededRandom(4),
    });
    const noScript = await spendContextOf({ ...record, drep: undefined });
    const signed = signedByOwners(owners.slice(0, 2), noScript, other.txId, other.bodyCbor, [plutus]);
    const reader = readerOf([[other.txId]], new Map([[other.txId, signed]]));
    expect(await vaultDRepFromHistory(reader, context.baseAddress, vault)).toEqual({ kind: 'none' });
  });

  it('never takes a registration the vault’s owners did not sign, or signed below their threshold', async () => {
    // The same body, signed by one owner only: the vault cannot have made it.
    const short = signedByOwners(owners.slice(0, 1), context, built.txId, built.bodyCbor);
    expect(await vaultDRepFromHistory(readerOf([[built.txId]], new Map([[built.txId, short]])), context.baseAddress, vault)).toEqual({ kind: 'none' });
    // The vault's scripts in the witness set, but signed by other keys: not the vault's owners.
    const others = [await testOwner(7), await testOwner(8)];
    const foreign = signedByOwners(others, context, built.txId, built.bodyCbor);
    expect(await vaultDRepFromHistory(readerOf([[built.txId]], new Map([[built.txId, foreign]])), context.baseAddress, vault)).toEqual({ kind: 'none' });
  });

  it('pages by the rows the provider served: a full page naming fewer transactions goes on to the next', async () => {
    const signed = signedByOwners(owners.slice(0, 2), context, built.txId, built.bodyCbor);
    // 100 rows, one transaction: the registration is on page 2.
    const full = Array.from({ length: 100 }, () => funding.id);
    const reader = readerOf([full, [built.txId]], new Map([[funding.id, funding.cbor], [built.txId, signed]]));
    expect(await vaultDRepFromHistory(reader, context.baseAddress, vault)).toEqual({ kind: 'candidate', drepId: context.drep?.drepId });
    expect(reader.history).toHaveBeenCalledTimes(2);
  });

  it('answers none for a whole history without one, and unchecked when the history is longer than it reads', async () => {
    expect(await vaultDRepFromHistory(readerOf([[funding.id]], new Map([[funding.id, funding.cbor]])), context.baseAddress, vault)).toEqual({ kind: 'none' });
    const full = Array.from({ length: 100 }, () => funding.id);
    expect(await vaultDRepFromHistory(readerOf([full, full], new Map([[funding.id, funding.cbor]])), context.baseAddress, vault, 2)).toEqual({ kind: 'unchecked' });
  });

  it('fails rather than answer from a transaction it could not read, or one that is not the one asked for', async () => {
    await expect(vaultDRepFromHistory(readerOf([[built.txId]], new Map()), context.baseAddress, vault)).rejects.toThrow(/could not be read/);
    await expect(vaultDRepFromHistory(readerOf([[built.txId]], new Map([[built.txId, funding.cbor]])), context.baseAddress, vault)).rejects.toThrow(/not the one/);
  });
});
