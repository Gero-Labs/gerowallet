// After a close-out (GV-91): the bell finds the closed vaults that hold something again, and the
// vault page's notice offers to sweep a later deposit, or, with nothing left, to remove the vault.
// Text set in the script renders in English, template text as keys.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { testOwner, testVaultRecord } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { vaultBaseAddress } from '@/modules/gerovault/spend/vaultSpendContext';
import VaultClosedBanner from './VaultClosedBanner.vue';
import { readClosedVaultDeposits } from './useClosedVaultDeposits';

enableAutoUnmount(afterEach);

let closed: VaultRecord;
let closing: VaultRecord;
let open: VaultRecord;
const DEST = 'addr_test1vzs0vqxnxn6w5tyezsrj0gs3lgl3l9z3v8g4fq9xr3q8t8c4hd5yq';

beforeAll(async () => {
  const [a, b, c] = [await testOwner(1), await testOwner(2), await testOwner(3)];
  const base = await testVaultRecord([a, b], 2, 0, { name: 'Ops treasury' });
  closed = { ...base, closeOut: { destination: DEST, startedAt: 1, closedAt: 2 } };
  const second = await testVaultRecord([a, c], 2, 0, { name: 'Payroll' });
  closing = { ...second, closeOut: { destination: DEST, startedAt: 1 } };
  open = await testVaultRecord([b, c], 2, 0);
});

describe('funds at a closed vault, for the bell', () => {
  it('names the closed vaults that hold something again, and only those', async () => {
    const holding = new Set([vaultBaseAddress(closed.network, closed.paymentScriptHash, closed.stakeScriptHash).bech32]);
    const reader = { utxos: vi.fn(async (address: string) => (holding.has(address) ? [{}] : [])) };
    const found = await readClosedVaultDeposits(7, {
      store: { list: async () => [closed, closing, open] },
      reader: () => reader as never,
    });
    expect(found).toEqual([{ vaultId: closed.vaultId, name: 'Ops treasury' }]);
    // A vault still being closed out, or never closed, is not read.
    expect(reader.utxos).toHaveBeenCalledTimes(1);
  });

  it('keeps going when one vault cannot be read', async () => {
    const found = await readClosedVaultDeposits(7, {
      store: { list: async () => [closed] },
      reader: () => ({ utxos: async () => { throw new Error('offline'); } }) as never,
    });
    expect(found).toEqual([]);
  });
});

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

async function mountBanner(record: VaultRecord, balance?: { lovelace: bigint; utxoCount: number }) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/:vaultId/settings', name: GEROVAULT_TAB_ROUTES.settings, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const wrapper = mount(VaultClosedBanner, {
    props: { record, balance: balance ? { ...balance, assets: [] } : undefined, balanceKnown: !!balance },
    global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  return { wrapper, router };
}

describe('the closed vault’s notice', () => {
  it('offers to sweep a deposit made after the close-out', async () => {
    const { wrapper, router } = await mountBanner(closed, { lovelace: 25_000_000n, utxoCount: 1 });
    expect(wrapper.get('[data-test="vault-closed-deposit"]').text()).toContain('gerovault.closed.deposit');
    await wrapper.get('[data-test="vault-closed-sweep"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(GEROVAULT_TAB_ROUTES.settings);
    expect(router.currentRoute.value.query).toEqual({ closeOut: '1' });
  });

  it('offers to remove a closed vault with nothing left', async () => {
    const { wrapper, router } = await mountBanner(closed, { lovelace: 0n, utxoCount: 0 });
    expect(wrapper.find('[data-test="vault-closed-sweep"]').exists()).toBe(false);
    await wrapper.get('[data-test="vault-closed-remove"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({ remove: '1' });
  });

  it('leads back to a close-out still under way', async () => {
    const { wrapper } = await mountBanner(closing, { lovelace: 1_840_000n, utxoCount: 1 });
    expect(wrapper.text()).toContain('This vault is being closed out');
    expect(wrapper.find('[data-test="vault-closed-continue"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="vault-closed-deposit"]').exists()).toBe(false);
  });
});
