// The stat tiles under the vault header: "Your sync" (fresh or stale, and how long ago the vault was
// last read) and the balance tile's count of native assets. No tile shows a figure nobody read.
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import VaultBalancePanel from './components/VaultBalancePanel.vue';
import VaultSyncTile from './components/VaultSyncTile.vue';
import type { VaultBalance } from './balance';
import { secondsText } from '@/modules/gerovault/proposals/proposalDisplay';
import { SYNC_STALE_MS, vaultSyncState } from './vaultSync';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const global = { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } };

/** The translator of these tests: the unit letters as English writes them. */
const UNITS: Record<string, string> = { 'gerovault.time.days': 'd', 'gerovault.time.hours': 'h', 'gerovault.time.minutes': 'm', 'gerovault.time.seconds': 's' };
const t = (key: string, values?: Record<string, unknown>): string => {
  if (key === 'gerovault.time.underMinute') return '<1m';
  if (key === 'notify.inbox.justNow') return 'now';
  return `${String(values?.['n'])}${UNITS[key] ?? key}`;
};

describe('your sync', () => {
  it('is fresh while the last read answered recently, stale once it is old or failed', () => {
    const NOW = 1_000_000;
    expect(vaultSyncState({ lastReadMs: NOW - 40_000, failed: false, nowMs: NOW })).toEqual({ state: 'fresh', agoSeconds: 40 });
    expect(vaultSyncState({ lastReadMs: NOW - SYNC_STALE_MS, failed: false, nowMs: NOW })).toEqual({ state: 'fresh', agoSeconds: 180 });
    expect(vaultSyncState({ lastReadMs: NOW - SYNC_STALE_MS - 1000, failed: false, nowMs: NOW })).toEqual({ state: 'stale', agoSeconds: 181 });
    expect(vaultSyncState({ lastReadMs: NOW - 5000, failed: true, nowMs: NOW })).toEqual({ state: 'stale', agoSeconds: 5 });
  });

  it('claims nothing before the first read', () => {
    expect(vaultSyncState({ lastReadMs: undefined, failed: false, nowMs: 1 })).toEqual({ state: 'reading' });
    expect(vaultSyncState({ lastReadMs: undefined, failed: true, nowMs: 1 })).toEqual({ state: 'stale' });
  });

  it('writes how long ago in one unit', () => {
    expect([0, 40, 60, 179, 3600, 7300].map(seconds => secondsText(seconds, t))).toEqual(['0s', '40s', '1m', '2m', '1h', '2h']);
  });

  it('shows Fresh with the time of the last read, and Stale when a later read fails', async () => {
    let clock = 5_000_000;
    const wrapper = mount(VaultSyncTile, { props: { state: 'loading', readMark: [], now: () => clock }, global });
    expect(wrapper.get('[data-test="vault-sync-state"]').text()).toBe('gerovault.detail.sync.reading');
    expect(wrapper.get('[data-test="vault-sync-ago"]').text()).toBe('gerovault.detail.sync.never');

    await wrapper.setProps({ state: 'ready', readMark: [1] });
    expect(wrapper.get('[data-test="vault-sync-state"]').text()).toBe('gerovault.detail.sync.fresh');
    expect(wrapper.get('[data-test="vault-sync-ago"]').text()).toContain('"time":"0s"');

    // A new block: the vault is read again, and the time starts over.
    clock += 40_000;
    await wrapper.setProps({ readMark: [2] });
    expect(wrapper.get('[data-test="vault-sync-ago"]').text()).toContain('"time":"0s"');

    // The next read fails: what is shown is stale, and says since when.
    clock += 30_000;
    await wrapper.setProps({ state: 'error' });
    await nextTick();
    expect(wrapper.get('[data-test="vault-sync-state"]').text()).toBe('gerovault.detail.sync.stale');
    expect(wrapper.get('[data-test="vault-sync-state"]').classes()).toContain('vault-sync__state--stale');
  });
});

describe('the balance tile', () => {
  const balance = (assets: number): VaultBalance => ({
    lovelace: 184_220_510_000n,
    utxoCount: 4,
    assets: Array.from({ length: assets }, (_, i) => ({ assetId: `${'ab'.repeat(28)}0${i}`, policyId: 'ab'.repeat(28), assetName: `0${i}`, quantity: 5n })),
    locked: [],
  }) as unknown as VaultBalance;

  it('says how many native assets the vault holds beside its ADA, and nothing made up when it holds none', () => {
    const three = mount(VaultBalancePanel, { props: { state: 'ready', balance: balance(3), detailsVisible: false }, global });
    expect(three.get('[data-test="vault-balance-asset-count"]').text()).toContain('"count":3');
    const none = mount(VaultBalancePanel, { props: { state: 'ready', balance: balance(0), detailsVisible: false }, global });
    expect(none.find('[data-test="vault-balance-asset-count"]').exists()).toBe(false);
    expect(none.find('[data-test="vault-balance-ada-only"]').exists()).toBe(true);
  });
});
