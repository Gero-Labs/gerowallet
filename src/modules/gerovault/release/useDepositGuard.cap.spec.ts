// The Send screens' deposit guard with the release cap (GV-37): a built transaction's outputs to a
// capped vault are checked against what it holds at this wallet's price; past the cap, or with its
// value unknown, the send is refused with a message that says so; addresses alone never cap.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { defineComponent, h } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { Cardano } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import type { VaultRecord, VaultStore } from '@/modules/gerovault/contracts';
import { GEROVAULT_CAP_INPUTS, GEROVAULT_FUNDING_VERIFIER, GEROVAULT_NETWORK_GATE, GEROVAULT_STORE, GEROVAULT_WALLET, type GerovaultCapInputs } from '@/modules/gerovault/detail/contextKeys';
import { depositBlockMessage, useDepositGuard } from '@/modules/gerovault/detail/useDepositGuard';

enableAutoUnmount(afterEach);

const ADA = 1_000_000n;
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

function guard(inputs: GerovaultCapInputs, mainnetOpen = true) {
  let api!: ReturnType<typeof useDepositGuard>;
  const Host = defineComponent({ setup() { api = useDepositGuard(() => []); return () => h('div'); } });
  mount(Host, {
    global: {
      provide: {
        [GEROVAULT_STORE as symbol]: { list: async () => [record] } as unknown as VaultStore,
        [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'mainnet' }),
        [GEROVAULT_FUNDING_VERIFIER as symbol]: async () => true,
        [GEROVAULT_CAP_INPUTS as symbol]: inputs,
        // Stage 0: the mainnet flag is on (the cap binds only then; off, nothing is sent at all).
        [GEROVAULT_NETWORK_GATE as symbol]: () => mainnetOpen,
      },
    },
  });
  return api;
}

const out = (lovelace: bigint, assets = 0) => ({ address, value: { coins: lovelace, assets: new Map(Array.from({ length: assets }, (_, i) => [`t${i}`, 1n])) } });
const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe('the deposit guard with the release cap', () => {
  it('refuses a send that takes a vault past its cap, and says how much more fits', async () => {
    const api = guard({ held: async () => ({ lovelace: 1_480n * ADA, assets: 0 }), adaUsd: () => 0.5 });
    const block = await api.check([address], [out(1_000n * ADA)]);
    await flushPromises();
    expect(block).toMatchObject({ reason: 'OVER_CAP', capUsd: 1_000, afterUsd: 1_240, roomUsd: 260 });
    expect(depositBlockMessage(block!, t)).toBe('gerovault.release.overCap {"name":"⁨Ops treasury⁩","after":"$1,240","cap":"$1,000","room":"$260"}');
    expect(api.block.value).toEqual(block);
  });

  it('lets a send within the cap through, and counts the tokens it carries', async () => {
    const api = guard({ held: async () => ({ lovelace: 100n * ADA, assets: 0 }), adaUsd: () => 0.5 });
    expect(await api.check([address], [out(200n * ADA, 2)])).toBeNull();
    expect(api.unpricedAssets.value).toBe(2);
  });

  it('refuses while ADA has no price, and never caps on addresses alone', async () => {
    const api = guard({ held: async () => ({ lovelace: 0n, assets: 0 }), adaUsd: () => null });
    expect(await api.check([address], [out(ADA)])).toMatchObject({ reason: 'VALUE_UNKNOWN', capUsd: 1_000 });
    expect(await api.check([address])).toBeNull();
  });

  it('with the mainnet flag off sends nothing to the vault at all, before any cap is read', async () => {
    let read = 0;
    const api = guard({ held: async () => { read++; return { lovelace: 0n, assets: 0 }; }, adaUsd: () => 0.5 }, false);
    const block = await api.check([address], [out(ADA)]);
    expect(block).toMatchObject({ reason: 'RELEASE_CLOSED', vaultId: record.vaultId });
    expect(depositBlockMessage(block!, t)).toBe('gerovault.release.depositsClosed {"name":"⁨Ops treasury⁩"}');
    expect(await api.check([address])).toMatchObject({ reason: 'RELEASE_CLOSED' });
    expect(read).toBe(0);
  });
});
