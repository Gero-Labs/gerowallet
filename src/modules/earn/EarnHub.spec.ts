import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

const wallet = { network: 'Mainnet', chain: 'Cardano' };
vi.mock('@/stores/walletStore', () => ({
  walletStore: { get loggedWallet() { return wallet; } },
  default: { state: { get loggedWallet() { return wallet; } } },
}));
vi.mock('./earnAvailability', () => ({
  realFiAvailable: () => true,
  fluidLendingAvailable: () => false,
  dripDropzAvailable: () => false,
  geroDropsAvailable: () => false,
}));
vi.mock('@/modules/fluidLending/fluidLendingClient', () => ({ FLUID_LENDING_SAMPLE_MODE: false }));

import EarnHubSfc from './EarnHub.vue';

const EarnHub = EarnHubSfc as unknown as Parameters<typeof mount>[0];

function mountHub() {
  return mount(EarnHub, {
    global: {
      config: { globalProperties: mockGlobalProperties({
        $t: (key: string, values?: Record<string, unknown>) => (values ? `${key}${JSON.stringify(values)}` : key),
      }) },
      stubs: {
        'v-icon': true,
        'v-btn': { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' },
      },
    },
  });
}

describe('EarnHub', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows a card with a logo and description for each product', () => {
    const hub = mountHub();
    for (const id of ['realfi', 'fluid', 'drip', 'drops']) {
      const card = hub.find(`[data-test="earn-hub-${id}"]`);
      expect(card.exists()).toBe(true);
      expect(card.find('img').exists()).toBe(true);
      expect(card.text()).toContain(`earn.hub.${id}.body`);
    }
  });

  it('shows Gero Drops as unavailable on a network it does not run on, with no button', () => {
    const card = mountHub().find('[data-test="earn-hub-drops"]');
    expect(card.find('button').exists()).toBe(false);
    expect(card.text()).toContain('earn.hub.unavailable.network');
  });

  it('opens RealFi inside Gero', async () => {
    const hub = mountHub();
    await hub.find('[data-test="earn-hub-open-realfi"]').trigger('click');
    expect(hub.emitted('open')).toEqual([['realfi']]);
  });

  it('shows FluidTokens as coming soon with no button', () => {
    const card = mountHub().find('[data-test="earn-hub-fluid"]');
    expect(card.find('button').exists()).toBe(false);
    expect(card.text()).toContain('common.comingSoon');
  });

  it('opens DripDropz in a new tab with no opener', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const hub = mountHub();
    await hub.find('[data-test="earn-hub-open-drip"]').trigger('click');
    expect(open).toHaveBeenCalledWith('https://dripdropz.io', '_blank', 'noopener,noreferrer');
  });
});
