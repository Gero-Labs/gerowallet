// The Send screens' deposit guard with the release cap (GV-37): a built transaction's outputs to a
// capped vault are checked against what it holds at this wallet's price; past the cap, or with its
// value unknown, the send is refused with a message that says so; addresses alone never cap.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_CAP_INPUTS, GEROVAULT_DRILL_INPUTS, GEROVAULT_FUNDING_VERIFIER, GEROVAULT_NETWORK_GATE, GEROVAULT_STORE, GEROVAULT_WALLET, type GerovaultCapInputs } from '@/modules/gerovault/detail/contextKeys';
import { depositBlockMessage, useDepositGuard } from '@/modules/gerovault/detail/useDepositGuard';
import type { DrillInputs, DrillState } from '@/modules/gerovault/release/firstSpendDrill';
import { releaseCapUsd, usdText } from '@/modules/gerovault/release/releaseCaps';

enableAutoUnmount(afterEach);

const ADA = 1_000_000n;
const CAP = releaseCapUsd('mainnet')!;
/** The ADA price at which 2,000 ADA is exactly the mainnet cap. */
const PRICE = CAP / 2_000;
let address: string;
let record: VaultRecord;

beforeAll(() => {
  const script = (hash: string) => ({ type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16(hash) });
  address = Cardano.BaseAddress.fromCredentials(Cardano.NetworkId.Mainnet, script('a1'.repeat(28)), script('a2'.repeat(28))).toAddress().toBech32();
  record = {
    vaultId: 'ab'.repeat(32), network: 'mainnet', status: 'accepted', name: 'Ops treasury',
    paymentScriptHash: 'a1'.repeat(28), stakeScriptHash: 'a2'.repeat(28), manifest: { cbor: '', hash: '', version: 1 },
  } as unknown as VaultRecord;
});

/** The vault has spent once already (the first-spend drill is over): only the cap is left. */
const DRILL_DONE: DrillState = { kind: 'done', txId: 'cd'.repeat(32) };
const drillOf = (state: DrillState, heldLovelace = 0n): DrillInputs => ({ state: async () => state, held: async () => ({ lovelace: heldLovelace, assets: 0 }) });

function guard(inputs: GerovaultCapInputs, mainnetOpen = true, drill: DrillInputs = drillOf(DRILL_DONE), vault: VaultRecord = record) {
  let api!: ReturnType<typeof useDepositGuard>;
  const Host = defineComponent({ setup() { api = useDepositGuard(() => []); return () => h('div'); } });
  mount(Host, {
    global: {
      provide: {
        [GEROVAULT_STORE as symbol]: { list: async () => [vault] } as unknown as VaultStore,
        [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'mainnet' }),
        [GEROVAULT_FUNDING_VERIFIER as symbol]: async () => true,
        [GEROVAULT_CAP_INPUTS as symbol]: inputs,
        // Stage 0: the mainnet flag is on (the cap binds only then; off, nothing is sent at all).
        [GEROVAULT_NETWORK_GATE as symbol]: () => mainnetOpen,
        [GEROVAULT_DRILL_INPUTS as symbol]: drill,
      },
    },
  });
  return api;
}

const out = (lovelace: bigint, assets = 0) => ({ address, value: { coins: lovelace, assets: new Map(Array.from({ length: assets }, (_, i) => [`t${i}`, 1n])) } });
const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe('the deposit guard with the release cap', () => {
  it('refuses a send that takes a vault past its cap, and says how much more fits', async () => {
    const api = guard({ held: async () => ({ lovelace: 1_480n * ADA, assets: 0 }), adaUsd: () => PRICE });
    const block = await api.check([address], [out(1_000n * ADA)]);
    await flushPromises();
    expect(block).toMatchObject({ reason: 'OVER_CAP', capUsd: CAP, afterUsd: 1.24 * CAP, roomUsd: 0.26 * CAP });
    expect(depositBlockMessage(block!, t)).toBe(`gerovault.release.overCap {"name":"⁨Ops treasury⁩","after":"${usdText(1.24 * CAP)}","cap":"${usdText(CAP)}","room":"${usdText(0.26 * CAP)}"}`);
    expect(api.block.value).toEqual(block);
  });

  it('lets a send within the cap through, and counts the tokens it carries', async () => {
    const api = guard({ held: async () => ({ lovelace: 100n * ADA, assets: 0 }), adaUsd: () => PRICE });
    expect(await api.check([address], [out(200n * ADA, 2)])).toBeNull();
    expect(api.unpricedAssets.value).toBe(2);
  });

  it('refuses while ADA has no price, and never caps on addresses alone', async () => {
    const api = guard({ held: async () => ({ lovelace: 0n, assets: 0 }), adaUsd: () => null });
    expect(await api.check([address], [out(ADA)])).toMatchObject({ reason: 'VALUE_UNKNOWN', capUsd: CAP });
    expect(await api.check([address])).toBeNull();
  });

  it('with the mainnet flag off sends nothing to the vault at all, before any cap is read', async () => {
    let read = 0;
    const api = guard({ held: async () => { read++; return { lovelace: 0n, assets: 0 }; }, adaUsd: () => PRICE }, false);
    const block = await api.check([address], [out(ADA)]);
    expect(block).toMatchObject({ reason: 'RELEASE_CLOSED', vaultId: record.vaultId });
    expect(depositBlockMessage(block!, t)).toBe('gerovault.release.depositsClosed {"name":"⁨Ops treasury⁩"}');
    expect(await api.check([address])).toMatchObject({ reason: 'RELEASE_CLOSED' });
    expect(read).toBe(0);
  });
});

describe('the deposit guard with the first-spend drill (GV-21)', () => {
  const cap = { held: async () => ({ lovelace: 0n, assets: 0 }), adaUsd: () => PRICE };
  // This wallet's own entry is an owner, or a backup holder.
  const as = (role: 'owner' | 'backupHolder') => ({ ...record, participants: [{ role, self: true }] } as unknown as VaultRecord);

  it('takes at most 100 ADA in all from an owner\'s own wallet, and says how much more fits', async () => {
    const api = guard(cap, true, drillOf({ kind: 'in_force' }, 60n * ADA), as('owner'));
    expect(await api.check([address], [out(40n * ADA)])).toBeNull();
    const block = await api.check([address], [out(30n * ADA), out(20n * ADA)]);
    expect(block).toMatchObject({ reason: 'DRILL_OVER', vaultId: record.vaultId, roomLovelace: 40n * ADA });
    expect(depositBlockMessage(block!, t)).toBe('gerovault.drill.over {"name":"⁨Ops treasury⁩","room":"40"}');
  });

  it('refuses tokens, another wallet than an owner\'s, and a drill it cannot read', async () => {
    expect(await guard(cap, true, drillOf({ kind: 'in_force' }), as('owner')).check([address], [out(2n * ADA, 1)])).toMatchObject({ reason: 'DRILL_ASSETS' });
    expect(await guard(cap, true, drillOf({ kind: 'in_force' }), as('backupHolder')).check([address], [out(2n * ADA)])).toMatchObject({ reason: 'DRILL_NOT_OWNER' });
    expect(await guard(cap, true, drillOf({ kind: 'unknown' }), as('owner')).check([address], [out(2n * ADA)])).toMatchObject({ reason: 'DRILL_UNKNOWN' });
    const failing: DrillInputs = { state: async () => { throw new Error('offline'); }, held: async () => ({ lovelace: 0n, assets: 0 }) };
    expect(await guard(cap, true, failing, as('owner')).check([address], [out(2n * ADA)])).toMatchObject({ reason: 'DRILL_UNKNOWN' });
  });

  it('holds nothing to it once the vault has spent, and never reads it for addresses alone', async () => {
    let reads = 0;
    const counting: DrillInputs = { state: async () => { reads++; return DRILL_DONE; }, held: async () => ({ lovelace: 0n, assets: 0 }) };
    const api = guard(cap, true, counting, as('backupHolder'));
    expect(await api.check([address], [out(500n * ADA, 2)])).toBeNull();
    expect(await api.check([address])).toBeNull();
    expect(reads).toBe(1);
  });
});
