// Receive into a vault (GV-98): what the address takes, and the newest payments in with their
// assets and how far they are from final.
import { afterEach, describe, expect, it, vi } from 'vitest';
// No network has a dollar cap (decided 8 Dec 2026); the meter is kept for a cap set later, and is
// drawn here against a $1,000 cap on mainnet.
vi.mock('@/modules/gerovault/release/releaseCaps', async (original) => ({
  ...(await original<typeof import('@/modules/gerovault/release/releaseCaps')>()),
  releaseCapUsd: (network: string) => (network === 'mainnet' ? 1_000 : null),
}));
import { h } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { LedgerEntry } from '@/modules/gerovault/history/ledger';
import { arrivalStatus, recentArrivals } from './receiveArrivals';

vi.mock('./vaultAssetMeta', async () => {
  const { ref } = await import('vue');
  return { useVaultAssetMeta: () => ({ meta: ref(new Map([[`${'aa'.repeat(28)}534e454b`, { name: 'SNEK', ticker: 'SNEK', decimals: 0, registry: true, isScam: false }]])), resolving: ref(false) }) };
});
vi.mock('@/modules/market/composables/useMarketData', () => ({
  useMarketData: () => ({
    getTokenByUnit: (unit: string) => [{ unit: `${'aa'.repeat(28)}534e454b`, verified: true }].find(token => token.unit === unit),
  }),
}));

import VaultReceiveDialog from './VaultReceiveDialog.vue';
import VaultAddressPanel from '@/modules/gerovault/detail/components/VaultAddressPanel.vue';
import VaultCapMeter from '@/modules/gerovault/release/VaultCapMeter.vue';
import { releaseCapUsd, releaseStage, usdText } from '@/modules/gerovault/release/releaseCaps';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const global = { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } };

const entry = (txHash: string, kind: LedgerEntry['kind'], tokens = false): LedgerEntry => ({
  txHash, kind, more: 0, fee: 0n, feeFromVault: kind !== 'received', inputs: [], outputs: [],
  left: { lovelace: 0n, tokens: [] }, arrived: { lovelace: 0n, tokens: [] },
  amount: { lovelace: 1_240_000n, tokens: tokens ? [{ policyId: 'aa'.repeat(28), assetNameHex: '534e454b', quantity: 250_000n }] : [] },
  counterparty: { address: 'addr_test1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw', party: 'external' },
});

describe('recentArrivals', () => {
  it('keeps only incoming payments, newest first, with their count state', () => {
    const history = [
      { txHash: 'a', blockHeight: 100, blockTime: 1 },
      { txHash: 'b', blockHeight: 90, blockTime: 1 },
      { txHash: 'c', blockHeight: null, blockTime: null },
    ];
    const ledger = new Map([['a', entry('a', 'sent')], ['b', entry('b', 'received', true)], ['c', entry('c', 'received')]]);
    const arrivals = recentArrivals(history, ledger, 104);
    expect(arrivals.map(a => a.txHash)).toEqual(['b', 'c']);
    expect(arrivals[0].status).toEqual({ key: 'received', depth: 15 });
    expect(arrivals[1].status).toEqual({ key: 'pending' });
  });

  it('is counting under 15 blocks, received from 15, final from 2,160', () => {
    expect(arrivalStatus(100, 110)).toEqual({ key: 'counting', depth: 11 });
    expect(arrivalStatus(100, 114)).toEqual({ key: 'received', depth: 15 });
    expect(arrivalStatus(100, 2259)).toEqual({ key: 'final', depth: 2160 });
  });
});

describe('the Receive dialog', () => {
  it('says the address takes tokens and NFTs and lists what arrived, with its tokens', () => {
    const history = [{ txHash: 'b', blockHeight: 100, blockTime: 1_700_000_000 }];
    const arrivals = recentArrivals(history, new Map([['b', entry('b', 'received', true)]]), 105);
    const wrapper = mount(VaultReceiveDialog, {
      props: { isOpen: true, address: 'addr_test1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw', arrivals, threshold: { threshold: 2, owners: 3 } },
      global,
      attachTo: document.body,
    });
    const text = document.body.textContent ?? '';
    expect(text).toContain('gerovault.receive.takes');
    expect(text).toContain('gerovault.receive.signatures');
    expect(document.querySelectorAll('[data-test="vault-receive-arrival"]')).toHaveLength(1);
    expect(document.querySelector('[data-test="vault-receive-status"]')?.textContent).toContain('Counting');
    expect(text).toContain('+250,000');
    expect(text).toContain('"amount":"+1.24"');
    wrapper.unmount();
  });

  it('shows the limited-release meter the vault page gives it, and no empty box without one', () => {
    const props = { isOpen: true, address: 'addr_test1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw' };
    const without = mount(VaultReceiveDialog, { props, global, attachTo: document.body });
    expect(document.querySelector('[data-test="vault-receive-limit"]')).toBeNull();
    without.unmount();
    const withMeter = mount(VaultReceiveDialog, { props, slots: { limit: '<div data-test="cap">cap meter</div>' }, global, attachTo: document.body });
    expect(document.querySelector('[data-test="vault-receive-limit"] [data-test="cap"]')).not.toBeNull();
    withMeter.unmount();
  });

  // The vault page hands the release cap's meter (GV-37) to the address panel, which puts it in Receive.
  it('shows the cap meter in Receive for a mainnet vault, and none on an uncapped network', async () => {
    const meter = (network: 'mainnet' | 'preprod') => h(VaultCapMeter, { network, lovelace: 1_480_000_000n, assets: 2, adaUsd: 0.5 });
    const panel = (network: 'mainnet' | 'preprod') => mount(VaultAddressPanel, {
      props: { address: 'addr1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw', receiving: true },
      slots: { limit: () => meter(network) },
      global,
      attachTo: document.body,
    });

    const mainnet = panel('mainnet');
    expect(document.querySelector('[data-test="vault-receive-limit"]')).toBeNull();
    await mainnet.get('[data-test="vault-address-qr-toggle"]').trigger('click');
    const shown = document.querySelector('[data-test="vault-receive-limit"] [data-test="vault-cap-meter"]');
    expect(shown).not.toBeNull();
    expect(shown?.querySelector('[data-test="vault-cap-stage"]')?.textContent).toBe(`gerovault.release.stage${releaseStage('mainnet')}`);
    expect(shown?.querySelector('[data-test="vault-cap-value"]')?.textContent).toBe('$740');
    expect(shown?.textContent).toContain(`gerovault.release.of {"cap":"${usdText(releaseCapUsd('mainnet')!)}"}`);
    expect(shown?.textContent).toContain('gerovault.release.unpriced {"n":2}');
    mainnet.unmount();

    const preprod = panel('preprod');
    await preprod.get('[data-test="vault-address-qr-toggle"]').trigger('click');
    expect(document.querySelector('[data-test="vault-cap-meter"]')).toBeNull();
    preprod.unmount();
  });
});
