// The release cap (GV-37) over what a vault pays into another vault of this wallet: a vault Send,
// a payout list, a close-out and a migration. Real transactions, built by the same builders the
// screens use, read by the same review; the cap is mainnet's current stage (CAP per vault).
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
import { GEROVAULT_CAP_INPUTS, GEROVAULT_FUNDING_VERIFIER, GEROVAULT_STORE, GEROVAULT_WALLET } from '@/modules/gerovault/detail/contextKeys';
import type { FundingVerifier } from '@/modules/gerovault/detail/verification';
import { outputsLeavingVault, useVaultSpendCap, vaultSpendCapBlock } from './vaultSpendCap';
import { releaseCapUsd } from './releaseCaps';

const SLOT = 70_000_000;
const ADA = 1_000_000n;
const addressOf = (v: VaultRecord) => vaultBaseAddress(v.network, v.paymentScriptHash, v.stakeScriptHash).bech32;
/** A key address on mainnet (a key hash made up for the test). */
const payeeAddress = (byte: number) => Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Mainnet, {
  type: Cardano.CredentialType.KeyHash,
  hash: byte.toString(16).padStart(2, '0').repeat(28) as unknown as Cardano.Credential['hash'],
}).toAddress().toBech32();

const CAP = releaseCapUsd('mainnet')!;
/** This device verified every vault it is asked about (the funding gate is open). */
const VERIFIED: FundingVerifier = async () => true;
/** A stored manifest: the funding gate asks the verifier only for a vault that has one. */
const MANIFEST = { cbor: 'a0' } as unknown as VaultRecord['manifest'];
/** ADA priced so the mainnet cap is 2,000 ADA. The destination vault holds `heldAda`. */
const inputs = (heldAda: bigint | null, adaUsd: number | null = CAP / 2_000): GerovaultCapInputs & { held: ReturnType<typeof vi.fn> } => ({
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
  const to = { ...await testVaultRecord([a, b, d], 2, 0, { network, name: 'Ops treasury 2027' }), manifest: MANIFEST };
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

const check = (n: Network, reviews: SpendReview[], capInputs: GerovaultCapInputs, verify: FundingVerifier = VERIFIED, records = n.records) =>
  vaultSpendCapBlock(n.from.vaultId, n.from.network, reviews, records, capInputs, verify);

describe('a vault Send into another vault of this wallet', () => {
  it('is refused past the destination\'s cap, and says how much more fits', async () => {
    // The other vault holds 1,480 ADA (74% of the cap); 1,000 ADA more would take it to 124%.
    const reviews = await mainnet.send(addressOf(mainnet.to), 1_000n);
    expect(reviews[0].status).toBe('ready');
    expect(await check(mainnet, reviews, inputs(1_480n))).toMatchObject({
      blocked: true, reason: 'OVER_CAP', vaultId: mainnet.to.vaultId, vaultName: 'Ops treasury 2027', capUsd: CAP, afterUsd: 1.24 * CAP, roomUsd: 0.26 * CAP,
    });
  });

  it('passes within the cap', async () => {
    expect(await check(mainnet, await mainnet.send(addressOf(mainnet.to), 500n), inputs(1_480n))).toBeNull();
  });

  it('refuses while the destination\'s value is unknown: no ADA price, or its holdings unreadable', async () => {
    const reviews = await mainnet.send(addressOf(mainnet.to), 10n);
    expect(await check(mainnet, reviews, inputs(0n, null))).toMatchObject({ reason: 'VALUE_UNKNOWN', capUsd: CAP });
    expect(await check(mainnet, reviews, inputs(null))).toMatchObject({ reason: 'VALUE_UNKNOWN', capUsd: CAP });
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
    expect(await vaultSpendCapBlock(mainnet.from.vaultId, 'mainnet', reviews, unreadable, inputs(0n), VERIFIED)).toEqual({ blocked: true, reason: 'STORE_UNAVAILABLE' });
  });

  it('is uncapped on preprod: no holding is read for a cap', async () => {
    const capInputs = inputs(1_000_000n);
    const reviews = await preprod.send(addressOf(preprod.to), 1_000n);
    expect(await vaultSpendCapBlock(preprod.from.vaultId, 'preprod', reviews, preprod.records, capInputs, VERIFIED)).toBeNull();
    expect(capInputs.held).not.toHaveBeenCalled();
  });
});

describe('a vault paying into another vault that has not spent yet (GV-21, a suggestion only)', () => {
  it('is allowed on every network: only the cap applies', async () => {
    for (const n of [preprod, mainnet]) {
      expect(await check(n, await n.send(addressOf(n.to), 10n), inputs(0n))).toBeNull();
    }
  });
});

describe('a vault paying another vault meets the destination checks of the wallet\'s Send', () => {
  it('is refused into a candidate, a vault with no manifest, or one this device has not verified, on every network', async () => {
    for (const n of [preprod, mainnet]) {
      const reviews = await n.send(addressOf(n.to), 10n);
      const only = (to: VaultRecord) => async () => [n.from, to];
      expect(await check(n, reviews, inputs(0n), VERIFIED, only({ ...n.to, status: 'candidate' } as VaultRecord))).toMatchObject({ blocked: true, reason: 'CANDIDATE', vaultId: n.to.vaultId });
      expect(await check(n, reviews, inputs(0n), VERIFIED, only({ ...n.to, manifest: null } as VaultRecord))).toMatchObject({ blocked: true, reason: 'NO_MANIFEST', vaultId: n.to.vaultId });
      expect(await check(n, reviews, inputs(0n), async () => false)).toMatchObject({ blocked: true, reason: 'NOT_VERIFIED', vaultId: n.to.vaultId });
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
});

describe('a migration into the new vault of a change of owners, held by another wallet on this device (GV-110)', () => {
  it('is held to that vault\'s cap as one of this wallet\'s would be', async () => {
    const app = createApp({});
    // This wallet holds only the vault that moves; the new vault is the other wallet's.
    app.provide(GEROVAULT_STORE, { list: async () => [mainnet.from] } as unknown as VaultStore);
    app.provide(GEROVAULT_WALLET, () => ({ walletId: 1, network: 'mainnet' }));
    app.provide(GEROVAULT_CAP_INPUTS, inputs(0n));
    // The new vault's funding gate is answered for the wallet that holds it (7), not this one.
    const verifier = vi.fn<FundingVerifier>(async (_record, walletId) => walletId === 7);
    app.provide(GEROVAULT_FUNDING_VERIFIER, verifier);
    const cap = app.runWithContext(() => useVaultSpendCap());
    const reviews = await mainnet.sweep(addressOf(mainnet.to), 2_500n);
    expect(await cap.check(mainnet.from, reviews, [mainnet.to], 7)).toMatchObject({ reason: 'OVER_CAP', vaultId: mainnet.to.vaultId, capUsd: CAP });
    expect(await cap.check(mainnet.from, await mainnet.sweep(addressOf(mainnet.to), 1_500n), [mainnet.to], 7)).toBeNull();
    expect(verifier).toHaveBeenCalledWith(mainnet.to, 7);
    // Without the holding wallet named, the new vault is not verified for this wallet: refused.
    expect(await cap.check(mainnet.from, await mainnet.sweep(addressOf(mainnet.to), 1_500n), [mainnet.to])).toMatchObject({ reason: 'NOT_VERIFIED', vaultId: mainnet.to.vaultId });
    // A vault of another network is never added.
    expect(await cap.check(mainnet.from, reviews, [preprod.to], 7)).toBeNull();
  });
});

describe('a close-out and a migration into another vault', () => {
  it('are refused when everything the vault holds would take the new vault past its cap', async () => {
    // Migrating 2,500 ADA (125% of the cap) into an empty vault.
    const reviews = await mainnet.sweep(addressOf(mainnet.to), 2_500n);
    expect(reviews.every(r => r.status === 'ready')).toBe(true);
    const block = await check(mainnet, reviews, inputs(0n));
    expect(block).toMatchObject({ reason: 'OVER_CAP', vaultId: mainnet.to.vaultId, capUsd: CAP, roomUsd: CAP });
  });

  it('pass when the new vault has room for it', async () => {
    expect(await check(mainnet, await mainnet.sweep(addressOf(mainnet.to), 1_500n), inputs(0n))).toBeNull();
  });

  it('count every batch of the sweep together against the one destination', async () => {
    // Two transactions of 1,200 ADA each fit alone (60% of the cap) and not together (120%).
    const first = await mainnet.sweep(addressOf(mainnet.to), 1_200n);
    const second = await mainnet.sweep(addressOf(mainnet.to), 1_200n);
    expect(await check(mainnet, first, inputs(0n))).toBeNull();
    expect(await check(mainnet, [...first, ...second], inputs(0n))).toMatchObject({ reason: 'OVER_CAP' });
  });

  it('are never capped to a wallet address: the way out of a vault has no limit', async () => {
    const capInputs = inputs(0n);
    expect(await check(mainnet, await mainnet.sweep(payeeAddress(9), 50_000n), capInputs)).toBeNull();
    expect(capInputs.held).not.toHaveBeenCalled();
  });
});

describe('a payout list that pays another vault of this wallet', () => {
  it('is refused past that vault\'s cap, whoever else is on the list', async () => {
    const rows = [[payeeAddress(8), 10n * ADA], [addressOf(mainnet.to), 2_100n * ADA]] as const;
    const reviews = await mainnet.payout(rows, 3_000n);
    expect(reviews.every(r => r.status === 'ready')).toBe(true);
    expect(await check(mainnet, reviews, inputs(0n))).toMatchObject({ reason: 'OVER_CAP', vaultId: mainnet.to.vaultId });
  });

  it('passes when its rows to the vault fit, summed', async () => {
    const rows = [[addressOf(mainnet.to), 400n * ADA], [payeeAddress(8), 10n * ADA], [addressOf(mainnet.to), 500n * ADA]] as const;
    const reviews = await mainnet.payout(rows, 3_000n);
    expect(await check(mainnet, reviews, inputs(1_000n))).toBeNull();
    expect(await check(mainnet, reviews, inputs(1_200n))).toMatchObject({ reason: 'OVER_CAP' });
  });
});
