// A vault whose DRep keys this device does not hold (a restored vault) is still found to be a DRep:
// the registration is a vault transaction, read from its history and proven by its id.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { buildVaultStake } from '@/modules/gerovault/spend/buildStake';
import { unsignedTransaction } from '@/modules/gerovault/spend/bundle';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, seededRandom, testReader } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { drepVault } from './__fixtures__/govFixture';
import { vaultDRepFromHistory } from './drepFromHistory';

let context: VaultSpendContext;
let registration: { id: string; cbor: string };
let funding: { id: string; cbor: string };

beforeAll(async () => {
  context = await spendContextOf((await drepVault()).record);
  const fund = fundingTransaction([lovelaceOutput(context.baseAddress, 600_000_000n)]);
  funding = { id: fund.id, cbor: fund.cbor };
  const { reader } = testReader([fund]);
  const built = await buildVaultStake({
    context,
    utxos: await reader.utxos(context.baseAddress),
    action: { kind: 'drep_register', depositLovelace: 500_000_000n },
    protocolParameters: TEST_PARAMS,
    currentSlot: 70_000_000,
    random: seededRandom(3),
  });
  registration = { id: built.txId, cbor: unsignedTransaction(built.bodyCbor) };
});

function readerOf(pages: string[][], served: Map<string, string>) {
  return {
    history: vi.fn(async (_address: string, options?: { page?: number }) => (pages[(options?.page ?? 1) - 1] ?? []).map(txHash => ({ txHash, blockHeight: 1, blockTime: 1 }))),
    txCbor: vi.fn(async (ids: string[]) => new Map(ids.filter(id => served.has(id)).map(id => [id, served.get(id) as string]))),
  };
}

describe('the vault’s DRep from its history', () => {
  it('finds the DRep a vault transaction registered', async () => {
    const reader = readerOf([[funding.id, registration.id]], new Map([[funding.id, funding.cbor], [registration.id, registration.cbor]]));
    expect(await vaultDRepFromHistory(reader, context.baseAddress)).toEqual({ kind: 'found', drepId: context.drep?.drepId });
  });

  it('answers none for a whole history without one, and unchecked when the history is longer than it reads', async () => {
    expect(await vaultDRepFromHistory(readerOf([[funding.id]], new Map([[funding.id, funding.cbor]])), context.baseAddress)).toEqual({ kind: 'none' });
    const full = Array.from({ length: 100 }, () => funding.id);
    expect(await vaultDRepFromHistory(readerOf([full, full], new Map([[funding.id, funding.cbor]])), context.baseAddress, 2)).toEqual({ kind: 'unchecked' });
  });

  it('fails rather than answer from a transaction it could not read, or one that is not the one asked for', async () => {
    await expect(vaultDRepFromHistory(readerOf([[registration.id]], new Map()), context.baseAddress)).rejects.toThrow(/could not be read/);
    await expect(vaultDRepFromHistory(readerOf([[registration.id]], new Map([[registration.id, funding.cbor]])), context.baseAddress)).rejects.toThrow(/not the one/);
  });
});
