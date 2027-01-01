// Shown on a Bitcoin wallet while the maintenance flag is on, and mounted on both homes.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

const env = vi.hoisted(() => ({ maintenance: true, wallet: { chain: 'Bitcoin' } as { chain: string } | null }));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isBitcoinUnderMaintenance: () => env.maintenance } }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { get loggedWallet() { return env.wallet; } } }));

import BitcoinMaintenanceNotice from './BitcoinMaintenanceNotice.vue';

const shown = () => mount(BitcoinMaintenanceNotice, {
  global: { stubs: { 'v-icon': true }, config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) } },
}).find('[data-test="bitcoin-maintenance"]').exists();

beforeEach(() => Object.assign(env, { maintenance: true, wallet: { chain: 'Bitcoin' } }));

describe('BitcoinMaintenanceNotice', () => {
  it('shows on a Bitcoin wallet under maintenance, and never otherwise', () => {
    expect(shown()).toBe(true);
    env.maintenance = false;
    expect(shown()).toBe(false);
    env.maintenance = true;
    for (const wallet of [{ chain: 'Cardano' }, null]) {
      env.wallet = wallet;
      expect(shown()).toBe(false);
    }
  });

  it.each(['modules/navigation/layouts/ContentLayout.vue', 'sidepanel/pages/HomePage.vue'])('is on %s', (file) => {
    expect(readFileSync(resolve(__dirname, '../..', file), 'utf8')).toContain('<BitcoinMaintenanceNotice');
  });
});
