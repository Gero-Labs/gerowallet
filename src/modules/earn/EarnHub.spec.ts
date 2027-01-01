import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

const actions = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
const wallet = { network: 'Mainnet', chain: 'Cardano', stakeAddress: 'stake1test' };
// `on` is backed by a Vue ref (made in the earnAvailability mock), so flipping it is seen as the real flag store's change.
const drops = vi.hoisted(() => ({
  getDropBalances: vi.fn(),
  flag: null as { value: boolean } | null,
  get on(): boolean { return this.flag?.value ?? false; },
  set on(value: boolean) { if (this.flag) this.flag.value = value; },
}));
vi.mock('@/api/drops-api', () => ({ getDropBalances: drops.getDropBalances }));
vi.mock('@/stores/walletStore', () => ({
  walletStore: { get loggedWallet() { return wallet; } },
  default: { state: { get loggedWallet() { return wallet; } } },
}));
vi.mock('./earnAvailability', async () => {
  const { ref: vueRef } = await vi.importActual<typeof import('vue')>('vue');
  drops.flag = vueRef(false);
  return {
    stakingAvailable: () => true,
    cashbackAvailable: () => true,
    realFiAvailable: () => true,
    fluidLendingAvailable: () => false,
    dripDropzAvailable: () => false,
    geroDropsAvailable: () => drops.on,
    earnNetworkOpen: () => true,
  };
});
vi.mock('@/modules/fluidLending/fluidLendingClient', () => ({ FLUID_LENDING_SAMPLE_MODE: false }));
vi.mock('@/stores/featureFlagsStore', () => ({ default: { isGovernanceEnabled: () => true } }));
vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key}${JSON.stringify(values)}` : key) }),
}));
// The sources of the counts have their own spec; Gero Drops stays the real one.
vi.mock('./useEarnActions', async () => {
  const { useDropsClaimable } = await vi.importActual<typeof import('@/modules/drops/useDropsClaimable')>('@/modules/drops/useDropsClaimable');
  return {
    useEarnActions: () => {
      const { status, rows } = useDropsClaimable();
      return { dropsStatus: status, dropsRows: rows, ...actions.state };
    },
  };
});

import EarnHubSfc from './EarnHub.vue';

const EarnHub = EarnHubSfc as unknown as Parameters<typeof mount>[0];

const visit = { markSeen: vi.fn(), refreshIfOld: vi.fn() };
function setActions(over: { staking?: unknown; realFiReady?: boolean; cashback?: unknown[] } = {}) {
  actions.state = { staking: ref(over.staking ?? null), realFiReady: ref(over.realFiReady ?? false), cashback: ref(over.cashback ?? []), ...visit };
}
setActions();

function mountHub() {
  return mount(EarnHub, {
    global: {
      config: { globalProperties: mockGlobalProperties({
        $t: (key: string, values?: Record<string, unknown>) => (values ? `${key}${JSON.stringify(values)}` : key),
      }) },
      stubs: {
        'v-icon': true,
        'v-progress-circular': { template: '<span class="spinner" />' },
        'v-btn': { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' },
      },
    },
  });
}

describe('EarnHub', () => {
  // Each test's hub goes away before the next flips the flag, so only the current one reacts.
  enableAutoUnmount(afterEach);

  afterEach(() => {
    vi.restoreAllMocks();
    drops.on = false;
    drops.getDropBalances.mockReset();
    setActions();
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

  it('goes to the Staking and Cashback pages from their cards', async () => {
    const hub = mountHub();
    await hub.find('[data-test="earn-hub-open-staking"]').trigger('click');
    await hub.find('[data-test="earn-hub-open-cashback"]').trigger('click');
    expect(hub.emitted('navigate')).toEqual([['/staking'], ['/cashback']]);
    expect(hub.find('[data-test^="earn-hub-notice-"]').exists()).toBe(false);
    expect(visit.markSeen).toHaveBeenCalled();
    expect(visit.refreshIfOld).toHaveBeenCalled();
  });

  it('shows what can be withdrawn and claimed on the cards', () => {
    setActions({ staking: { kind: 'withdraw', lovelace: 12_400_000n }, cashback: [{ symbol: 'ADA', amount: 3.5 }], realFiReady: true });
    const hub = mountHub();
    expect(hub.find('[data-test="earn-hub-notice-staking"]').text()).toContain('"amount":"12.40"');
    expect(hub.find('[data-test="earn-hub-notice-cashback"]').text()).toContain('"name":"ADA"');
    expect(hub.find('[data-test="earn-hub-action-cashback"]').text()).toBe('earn.drops.claim');
    expect(hub.find('[data-test="earn-hub-notice-realfi"]').text()).toContain('realfi.claim.title');
    // The panel stands in for the description.
    expect(hub.find('[data-test="earn-hub-staking"]').text()).not.toContain('earn.hub.staking.body');
  });

  it('withdraws from the panel, and opens the staking page from the rest of the card', async () => {
    setActions({ staking: { kind: 'withdraw', lovelace: 12_400_000n } });
    const hub = mountHub();
    const withdraw = hub.find('[data-test="earn-hub-action-staking"]');
    expect(withdraw.text()).toBe('staking.withdraw');
    await withdraw.trigger('click');
    expect(hub.emitted('withdraw')).toHaveLength(1);
    expect(hub.emitted('navigate')).toBeUndefined();
    await hub.find('[data-test="earn-hub-open-staking"]').trigger('click');
    expect(hub.emitted('navigate')).toEqual([['/staking']]);
    expect(hub.emitted('withdraw')).toHaveLength(1);
  });

  it('claims cashback on the Cashback page', async () => {
    setActions({ cashback: [{ symbol: 'ADA', amount: 3.5 }] });
    const hub = mountHub();
    await hub.find('[data-test="earn-hub-action-cashback"]').trigger('click');
    expect(hub.emitted('navigate')).toEqual([['/cashback']]);
  });

  it('keeps the description, with a line under it, for a wallet that does not stake yet', () => {
    setActions({ staking: { kind: 'start' } });
    const card = mountHub().find('[data-test="earn-hub-staking"]');
    expect(card.text()).toContain('earn.hub.staking.body');
    expect(card.find('[data-test="earn-hub-notice-staking"]').text()).toBe('earn.hub.staking.start');
    expect(card.find('[data-test="earn-hub-action-staking"]').exists()).toBe(false);
  });

  it('highlights only a card with something waiting', () => {
    setActions({ staking: { kind: 'withdraw', lovelace: 12_400_000n } });
    const hub = mountHub();
    expect(hub.find('[data-test="earn-hub-staking"]').classes()).toContain('earn-hub__card--waiting');
    expect(hub.find('[data-test="earn-hub-realfi"]').classes()).not.toContain('earn-hub__card--waiting');
  });

  it('lists what can be opened before what is coming soon', () => {
    const order = mountHub().findAll('article').map((card) => card.attributes('data-test'));
    expect(order).toEqual(['staking', 'cashback', 'realfi', 'drip', 'fluid', 'drops'].map((id) => `earn-hub-${id}`));
  });

  it('sends rewards that wait for a vote delegate to My governance', async () => {
    setActions({ staking: { kind: 'locked', lovelace: 5_000_000n } });
    const hub = mountHub();
    expect(hub.find('[data-test="earn-hub-notice-staking"]').text()).toContain('earn.hub.staking.locked');
    const button = hub.find('[data-test="earn-hub-action-staking"]');
    expect(button.text()).toBe('staking.voteSet');
    await button.trigger('click');
    expect(hub.emitted('navigate')).toEqual([['/governance/me']]);
  });

  it('shows Gero Drops as coming soon on mainnet while it is off, with no button', () => {
    const card = mountHub().find('[data-test="earn-hub-drops"]');
    expect(card.find('button').exists()).toBe(false);
    expect(card.text()).toContain('earn.hub.comingSoon');
  });

  it('opens RealFi inside Gero', async () => {
    const hub = mountHub();
    await hub.find('[data-test="earn-hub-open-realfi"]').trigger('click');
    expect(hub.emitted('open')).toEqual([['realfi']]);
  });

  it('shows FluidTokens as coming soon with no button', () => {
    const card = mountHub().find('[data-test="earn-hub-fluid"]');
    expect(card.find('button').exists()).toBe(false);
    expect(card.text()).toContain('earn.hub.comingSoon');
  });

  it('opens DripDropz in a new tab with no opener', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const hub = mountHub();
    await hub.find('[data-test="earn-hub-open-drip"]').trigger('click');
    expect(open).toHaveBeenCalledWith('https://dripdropz.io', '_blank', 'noopener,noreferrer');
  });

  describe('Gero Drops claimable status', () => {
    const project = (total: bigint) => ({
      projectId: 2, name: 'tGERO', policyId: 'aa', assetNameHex: 'bb', decimals: 6, total, epochs: [],
    });

    it('asks nothing while Gero Drops is not available', async () => {
      const hub = mountHub();
      await flushPromises();
      expect(drops.getDropBalances).not.toHaveBeenCalled();
      expect(hub.find('[data-test="earn-hub-notice-drops"]').exists()).toBe(false);
    });

    it('shows a spinner by the name while it reads', async () => {
      drops.on = true;
      drops.getDropBalances.mockReturnValue(new Promise(() => {}));
      const hub = mountHub();
      await nextTick();
      const card = hub.find('[data-test="earn-hub-drops"]');
      expect(card.find('[data-test="earn-hub-drops-loading"]').exists()).toBe(true);
      expect(card.find('[data-test="earn-hub-notice-drops"]').exists()).toBe(false);
    });

    it('shows what is ready to claim and offers to claim it', async () => {
      drops.on = true;
      drops.getDropBalances.mockResolvedValue({ projects: [project(544_000_000n), project(0n)], claimFeeLovelace: 1_000_000 });
      const hub = mountHub();
      await flushPromises();
      expect(drops.getDropBalances).toHaveBeenCalledWith('stake1test', 'Mainnet');
      const status = hub.find('[data-test="earn-hub-notice-drops"]');
      expect(status.text()).toContain('earn.hub.drops.ready');
      expect(status.findAll('.earn-hub__amount')).toHaveLength(1);
      expect(status.text()).toContain('"name":"tGERO"');
      expect(hub.find('[data-test="earn-hub-action-drops"]').text()).toBe('earn.drops.claim');
      await hub.find('[data-test="earn-hub-action-drops"]').trigger('click');
      expect(hub.emitted('open')).toEqual([['drops']]);
    });

    it('says nothing is ready when every balance is zero', async () => {
      drops.on = true;
      drops.getDropBalances.mockResolvedValue({ projects: [], claimFeeLovelace: 0 });
      const hub = mountHub();
      await flushPromises();
      expect(hub.find('[data-test="earn-hub-notice-drops"]').text()).toBe('earn.drops.empty');
      expect(hub.find('[data-test="earn-hub-action-drops"]').exists()).toBe(false);
    });

    it('reads the balance when the flag arrives after the hub is shown', async () => {
      drops.getDropBalances.mockResolvedValue({ projects: [project(1_000_000n)], claimFeeLovelace: 1_000_000 });
      const hub = mountHub();
      await flushPromises();
      expect(drops.getDropBalances).not.toHaveBeenCalled();
      drops.on = true;
      await flushPromises();
      expect(drops.getDropBalances).toHaveBeenCalledTimes(1);
      expect(hub.find('[data-test="earn-hub-notice-drops"]').text()).toContain('earn.hub.drops.ready');
    });

    it('says the balance could not be read when the request fails, and still opens', async () => {
      drops.on = true;
      drops.getDropBalances.mockRejectedValue(new Error('down'));
      const hub = mountHub();
      await flushPromises();
      expect(hub.find('[data-test="earn-hub-notice-drops"]').text()).toBe('earn.hub.drops.unknown');
      expect(hub.find('[data-test="earn-hub-open-drops"]').exists()).toBe(true);
    });
  });
});
