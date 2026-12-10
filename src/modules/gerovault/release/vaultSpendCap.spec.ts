// The release cap (GV-37) over what a vault pays into another vault of this wallet: a vault Send,
// a payout list, a close-out and a migration. Real transactions, built by the same builders the
// screens use, read by the same review. No network has a dollar cap (decided 8 Dec 2026): what binds
// is the destination check of the wallet's Send.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import type { GerovaultCapInputs } from '@/modules/gerovault/detail/contextKeys';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, testOwner, testReader, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { buildVaultSpend } from '@/modules/gerovault/spend/buildSpend';
import { createUnsignedBundle } from '@/modules/gerovault/spend/bundle';
import { knownVaultsOf, reviewBundle, type SpendReview } from '@/modules/gerovault/spend/review';
import { spendContextOf, vaultBaseAddress, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { planSweep } from '@/modules/gerovault/closeout/sweep';
import { splitPayout } from '@/modules/gerovault/payouts/payoutSplit';
import { createApp } from 'vue';
import { GEROVAULT_CAP_INPUTS, GEROVAULT_STORE, GEROVAULT_WALLET } from '@/modules/gerovault/detail/contextKeys';
import { outputsLeavingVault, useVaultSpendCap, vaultSpendCapBlock } from './vaultSpendCap';

const SLOT = 70_000_000;
const ADA = 1_000_000n;
const addressOf = (v: VaultRecord) => vaultBaseAddress(v.network, v.paymentScriptHash, v.stakeScriptHash).bech32;
/** A key address on mainnet (a key hash made up for the test). */
const payeeAddress = (byte: number) => Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Mainnet, {
  type: Cardano.CredentialType.KeyHash,
  hash: byte.toString(16).padStart(2, '0').repeat(28) as unknown as Cardano.Credential['hash'],
}).toAddress().toBech32();

/** ADA at $0.50. The destination vault holds `heldAda`. */
const inputs = (heldAda: bigint | null, adaUsd: number | null = 0.5): GerovaultCapInputs & { held: ReturnType<typeof vi.fn> } => ({
  held: vi.fn(async () => {
    if (heldAda === null) throw new Error('unreadable');
    return { lovelace: heldAda * ADA, assets: 0 };
  }),
  adaUsd: () => adaUsd,
});

interface Network {
  from: VaultRecord;
  to: VaultRecord;
  context: VaultSpendContext;
  records: () => Promise<readonly VaultRecord[]>;
  /** The reviews of one vault Send of `ada` to `address`. */
  send(address: string, ada: bigint): Promise<SpendReview[]>;
  /** The reviews of a close-out (or a migration: the same sweep) of a vault holding `ada`, to `address`. */
  sweep(address: string, ada: bigint): Promise<SpendReview[]>;
  /** The reviews of a payout list. */
  payout(rows: readonly (readonly [string, bigint])[], ada: bigint): Promise<SpendReview[]>;
}

async function vaultsOn(network: 'mainnet' | 'preprod'): Promise<Network> {
  const [a, b, c, d] = [await testOwner(1), await testOwner(2), await testOwner(3), await testOwner(4)];
  const from = await testVaultRecord([a, b, c], 2, 0, { network, name: 'Ops treasury' });
  // Built from pasted keys, as a renewal or a change of owners' successor is: no manifest, never verified here.
  const to = await testVaultRecord([a, b, d], 2, 0, { network, name: 'Ops treasury 2027' });
  const context = await spendContextOf(from);
  const review = (bundle: Awaited<ReturnType<typeof createUnsignedBundle>>) =>
    reviewBundle(bundle, context, { currentSlot: SLOT, knownVaults: knownVaultsOf([from, to], from.vaultId) });
  return {
    from,
    to,
    context,
    records: async () => [from, to],
    async send(address, ada) {
      const funding = fundingTransaction([lovelaceOutput(context.baseAddress, (ada + 50n) * ADA)]);
      const { reader } = testReader([funding], network);
      const built = await buildVaultSpend({ context, utxos: funding.utxos, recipients: [{ address, lovelace: ada * ADA }], protocolParameters: TEST_PARAMS, currentSlot: SLOT });
      return [await review(await createUnsignedBundle(context, built, reader.txCbor))];
    },
    async sweep(address, ada) {
      const funding = fundingTransaction([lovelaceOutput(context.baseAddress, ada * ADA)]);
      const { reader } = testReader([funding], network);
      const plan = await planSweep({ context, utxos: funding.utxos, destination: address, protocolParameters: TEST_PARAMS, currentSlot: SLOT, txCbor: reader.txCbor });
      if (plan.ok === false) throw new Error(plan.reason);
      return Promise.all(plan.batches.map(batch => review(batch.bundle)));
    },
    async payout(rows, ada) {
      const funding = fundingTransaction([lovelaceOutput(context.baseAddress, ada * ADA)]);
      const { reader } = testReader([funding], network);
      const list = rows.map(([address, lovelace], i) => ({ line: i + 1, recipient: { address, lovelace } }));
      const split = await splitPayout(list, { context, utxos: funding.utxos, protocolParameters: TEST_PARAMS, currentSlot: SLOT, txCbor: reader.txCbor });
      if (split.ok === false) throw new Error(split.reason);
      return Promise.all(split.parts.map(part => review(part.bundle)));
    },
  };
}

let mainnet: Network;
let preprod: Network;

beforeAll(async () => {
  mainnet = await vaultsOn('mainnet');
  preprod = await vaultsOn('preprod');
});

const check = (n: Network, reviews: SpendReview[], capInputs: GerovaultCapInputs, records = n.records) =>
  vaultSpendCapBlock(n.from.vaultId, n.from.network, reviews, records, capInputs);

describe('a vault Send into another vault of this wallet', () => {
  it('is never capped: any amount into another vault, with no holding or price read', async () => {
    const capInputs = inputs(1_480n, null);
    expect(await check(mainnet, await mainnet.send(addressOf(mainnet.to), 50_000n), capInputs)).toBeNull();
    expect(capInputs.held).not.toHaveBeenCalled();
  });

  it('never counts what returns to the spending vault, and never caps a payment to a key address', async () => {
    // 5,000 ADA of change goes back to the spending vault: far past the cap, and not a deposit.
    const capInputs = inputs(0n);
    const reviews = await mainnet.send(payeeAddress(9), 5n);
    const ready = reviews[0];
    if (ready.status !== 'ready') throw new Error('refused');
    expect(ready.outputs.some(o => o.kind === 'change')).toBe(true);
    expect(outputsLeavingVault(reviews).every(o => o.address !== mainnet.context.baseAddress)).toBe(true);
    expect(await check(mainnet, reviews, capInputs)).toBeNull();
    expect(capInputs.held).not.toHaveBeenCalled();
  });

  it('refuses a payment to a script address when the wallet\'s vaults cannot be read', async () => {
    const reviews = await mainnet.send(addressOf(mainnet.to), 10n);
    const unreadable = async () => { throw new Error('db closed'); };
    expect(await vaultSpendCapBlock(mainnet.from.vaultId, 'mainnet', reviews, unreadable, inputs(0n))).toEqual({ blocked: true, reason: 'STORE_UNAVAILABLE' });
  });

  it('is uncapped on preprod: no holding is read for a cap', async () => {
    const capInputs = inputs(1_000_000n);
    const reviews = await preprod.send(addressOf(preprod.to), 1_000n);
    expect(await vaultSpendCapBlock(preprod.from.vaultId, 'preprod', reviews, preprod.records, capInputs)).toBeNull();
    expect(capInputs.held).not.toHaveBeenCalled();
  });
});

describe('a vault paying into another vault that has not spent yet (GV-21, a suggestion only)', () => {
  it('is allowed on every network', async () => {
    for (const n of [preprod, mainnet]) {
      expect(await check(n, await n.send(addressOf(n.to), 10n), inputs(0n))).toBeNull();
    }
  });
});

describe('a vault paying another vault: what is refused, and what is not', () => {
  it('is refused into a vault not accepted here, on every network', async () => {
    for (const n of [preprod, mainnet]) {
      const reviews = await n.send(addressOf(n.to), 10n);
      const candidate = async () => [n.from, { ...n.to, status: 'candidate' } as VaultRecord];
      expect(await check(n, reviews, inputs(0n), candidate)).toMatchObject({ blocked: true, reason: 'CANDIDATE', vaultId: n.to.vaultId });
    }
  });

  it('is refused into the vault\'s script under another stake part, which no vault screen reads', async () => {
    const enterprise = Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, {
      type: Cardano.CredentialType.ScriptHash,
      hash: preprod.to.paymentScriptHash as unknown as Cardano.Credential['hash'],
    }).toAddress().toBech32();
    const reviews = await preprod.send(enterprise, 10n);
    expect(await check(preprod, reviews, inputs(0n))).toMatchObject({ blocked: true, reason: 'OTHER_ADDRESS', vaultId: preprod.to.vaultId });
  });

  it('lets a backup-path renewal or a change of owners\' successor in: verification is never asked here', async () => {
    // The destination has no manifest and this device never verified it (pasted keys).
    expect(mainnet.to.manifest).toBeFalsy();
    expect(await check(mainnet, await mainnet.sweep(addressOf(mainnet.to), 2_500n), inputs(0n))).toBeNull();
  });
});

describe('a migration into the new vault of a change of owners, held by another wallet on this device (GV-110)', () => {
  it('is checked as one of this wallet\'s vaults would be', async () => {
    const app = createApp({});
    // This wallet holds only the vault that moves; the new vault is the other wallet's.
    app.provide(GEROVAULT_STORE, { list: async () => [mainnet.from] } as unknown as VaultStore);
    app.provide(GEROVAULT_WALLET, () => ({ walletId: 1, network: 'mainnet' }));
    app.provide(GEROVAULT_CAP_INPUTS, inputs(0n));
    const cap = app.runWithContext(() => useVaultSpendCap());
    const reviews = await mainnet.sweep(addressOf(mainnet.to), 2_500n);
    expect(await cap.check(mainnet.from, reviews, [mainnet.to])).toBeNull();
    expect(await cap.check(mainnet.from, reviews, [{ ...mainnet.to, status: 'candidate' } as VaultRecord])).toMatchObject({ reason: 'CANDIDATE', vaultId: mainnet.to.vaultId });
    // A vault of another network is never added.
    expect(await cap.check(mainnet.from, reviews, [preprod.to])).toBeNull();
  });
});

describe('a close-out and a migration into another vault', () => {
  it('are never capped into another vault: everything the vault holds, in every batch', async () => {
    const capInputs = inputs(0n);
    const first = await mainnet.sweep(addressOf(mainnet.to), 2_500n);
    const second = await mainnet.sweep(addressOf(mainnet.to), 2_500n);
    expect([...first, ...second].every(r => r.status === 'ready')).toBe(true);
    expect(await check(mainnet, [...first, ...second], capInputs)).toBeNull();
    expect(capInputs.held).not.toHaveBeenCalled();
  });

  it('are never capped to a wallet address: the way out of a vault has no limit', async () => {
    const capInputs = inputs(0n);
    expect(await check(mainnet, await mainnet.sweep(payeeAddress(9), 50_000n), capInputs)).toBeNull();
    expect(capInputs.held).not.toHaveBeenCalled();
  });
});

describe('a payout list that pays another vault of this wallet', () => {
  it('is never capped, whatever its rows to the vault add up to', async () => {
    const rows = [[payeeAddress(8), 10n * ADA], [addressOf(mainnet.to), 2_100n * ADA], [addressOf(mainnet.to), 500n * ADA]] as const;
    const reviews = await mainnet.payout(rows, 3_000n);
    expect(reviews.every(r => r.status === 'ready')).toBe(true);
    expect(await check(mainnet, reviews, inputs(1_200n))).toBeNull();
  });
});
