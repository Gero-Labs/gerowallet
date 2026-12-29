import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, type VueWrapper, type DOMWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { createVuetify } from 'vuetify';

const h = vi.hoisted(() => ({
  route: { path: '/governance/dreps', query: {} as Record<string, unknown>, meta: { public: false } },
  push: vi.fn(),
  replace: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/chrome/messaging', () => ({
  Messaging: { sendToBackgroundFromOptions: vi.fn(), sendToBackground: vi.fn() },
}));
vi.mock('@/plugins/vuetify', () => ({ updateVuetifyTheme: vi.fn() }));
vi.mock('@/plugins/changeLog', () => ({ default: { setEnabled: vi.fn() } }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), setSuccess: vi.fn() } }));
vi.mock('@/db/wallet-db', () => ({ getDb: async () => ({ table: () => ({ where: () => ({ first: async () => ({ value: 'password' }) }) }) }) }));
// Relies on the build's auto-import plugin for `ref`, which the test runner does
// not load. Nothing here is about feature badges.
vi.mock('@/shared/composables/useFeatureNotifications', () => ({
  hasNewFeaturesInPath: () => false,
  isFeatureNew: () => false,
  markFeatureAsSeen: vi.fn(),
}));

const $t = (key: string): string => key;
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: $t }) }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import NavigationDrawer from './NavigationDrawer.vue';
import { walletStore } from '@/stores/walletStore';
import featureFlagsStore from '@/stores/featureFlagsStore';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import cardStore from '@/stores/modules/card';
import assets from '@/utils/assets';

function mountDrawer(path: string): VueWrapper {
  h.route.path = path;
  return mount(NavigationDrawer, { props: { modelValue: true }, global: { plugins: [createVuetify({ theme: { defaultTheme: 'dark' } })], config: { globalProperties: mockGlobalProperties({
      $t,
      $route: h.route,
      $router: { push: h.push, replace: h.replace, currentRoute: Vue.ref(h.route) },
    }) }, stubs: {
      // The drawer itself renders its content through named slots.
      'v-navigation-drawer': {
        template: '<div><slot name="prepend" /><slot /><slot name="append" /></div>',
      },
      'v-list-item': {
        template: '<div><slot name="prepend" /><slot /><slot name="append" /></div>',
      },
      'router-link': { props: ['to'], template: '<a :href="to"><slot /></a>' },
      'v-img': true,
      'v-icon': true,
      'v-badge': { template: '<span><slot /></span>' },
      'v-tooltip': { template: '<span><slot name="activator" :props="{}" /></span>' },
      'v-chip': true,
      'v-progress-circular': true,
      'v-divider': true,
      'v-btn': {
        inheritAttrs: false,
        template: '<button v-bind="$attrs" ><slot /></button>',
      },
    } } });
}

/**
 * Every drawer row's target, in render order. Only Vuetify's injections are
 * installed here, so the list-item stub preserves its `to` as a plain
 * attribute — which is exactly the binding under test. The separate
 * runtime spec mounts the native drawer, list items and router together.
 */
function rowLinks(w: VueWrapper): string[] {
  return w.findAll('.menuItem').map(linkOf);
}

/** `attributes()` is typed `string | void`; narrow once rather than at each use. */
function linkOf(row: DOMWrapper<Element>): string {
  const to = row.attributes('to');
  return typeof to === 'string' ? to : '';
}

/** Only the governance rows, in render order. */
function governanceLinks(w: VueWrapper): string[] {
  return rowLinks(w).filter(link => link.startsWith('/governance'));
}

/**
 * Governance rows a person can actually SEE. Gated rows are `v-show`n, so they
 * stay in the DOM with `display: none` rather than being removed — asserting on
 * presence alone would pass for a row nobody can click.
 */
function visibleGovernanceLinks(w: VueWrapper): string[] {
  return w
    .findAll('.menuItem')
    .filter(row => (row.element as HTMLElement).style.display !== 'none')
    .map(linkOf)
    .filter(link => link.startsWith('/governance'));
}

let wrapper: VueWrapper | null = null;

/** Every concrete governance page a user can be standing on. */
const GOVERNANCE_PAGES = [
  '/governance/me',
  '/governance/dreps',
  '/governance/dreps/drep1ytjyvm958ywjkp57f8wm3havj72lc653tp7ajttxxt6ftgcmcmdk2',
  '/governance/actions',
  '/governance/actions/9f8e7d6c/0',
  '/governance/register',
];

// Injected by vite's `define` at build time; the runner has no such define.
vi.stubGlobal('APP_VERSION', '0.0.0-test');

beforeEach(() => {
  vi.clearAllMocks();
  h.replace.mockResolvedValue(undefined);
  h.route.meta.public = false;
  // The drawer's footer card reads name/icon off the logged wallet.
  walletStore.loggedWallet = {
    chain: 'Cardano',
    network: 'Mainnet',
    baseAddress: null,
    name: 'Test wallet',
    icon: 'gero',
  } as never;
  vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(true);
  vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(true);
});

describe('NavigationDrawer: public Help session actions', () => {
  it('keeps a public article visible after locking', async () => {
    h.route.meta.public = true;
    walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 1 } as never;
    vi.mocked(Messaging.sendToBackgroundFromOptions).mockResolvedValue(undefined);
    wrapper = mountDrawer('/help/articles/backup');
    for (let i = 0; i < 8; i++) await Vue.nextTick();
    await vi.waitFor(() => expect(wrapper!.find('[aria-label="security.lock"]').exists()).toBe(true));
    await wrapper.find('[aria-label="security.lock"]').trigger('click');
    for (let i = 0; i < 8; i++) await Vue.nextTick();
    expect(Messaging.sendToBackgroundFromOptions).toHaveBeenCalledWith({ method: MessageTypes.LOCK, data: {} });
    expect(h.replace).not.toHaveBeenCalled();
  });

  describe.each(['success', 'background error'])('explicit logout: %s', outcome => {
    it.each(['/help', '/help/articles/backup', '/help/updates', '/blog/security', '/governance'])('returns from %s to the wallet list', async path => {
      h.route.meta.public = path !== '/governance';
      walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 1 } as never;
      vi.spyOn(cardStore, 'logout').mockResolvedValue(undefined);
      vi.mocked(Messaging.sendToBackgroundFromOptions).mockImplementation(async () => {
        if (outcome === 'background error') throw new Error('background unavailable');
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      wrapper = mountDrawer(path);
      for (let i = 0; i < 8; i++) await Vue.nextTick();
      await wrapper.find('[aria-label="wallet.logout"]').trigger('click');
      for (let i = 0; i < 8; i++) await Vue.nextTick();
      expect(Messaging.sendToBackgroundFromOptions).toHaveBeenCalledWith({ method: MessageTypes.LOGOUT, data: {} });
      expect(h.replace).toHaveBeenCalledWith('/welcome');
    });
  });
  it('still leaves private wallet pages after locking', async () => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, id: 1 } as never;
    vi.mocked(Messaging.sendToBackgroundFromOptions).mockResolvedValue(undefined);
    wrapper = mountDrawer('/governance');
    for (let i = 0; i < 8; i++) await Vue.nextTick();
    await vi.waitFor(() => expect(wrapper!.find('[aria-label="security.lock"]').exists()).toBe(true));
    await wrapper.find('[aria-label="security.lock"]').trigger('click');
    for (let i = 0; i < 8; i++) await Vue.nextTick();
    expect(h.replace).toHaveBeenCalledWith('/welcome');
  });
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.restoreAllMocks();
});

describe('NavigationDrawer: the Governance section', () => {
  it.each(GOVERNANCE_PAGES)('keeps just Governance selected on %s', path => {
    wrapper = mountDrawer(path);
    expect(governanceLinks(wrapper)).toEqual(['/governance/me']);
    expect(visibleGovernanceLinks(wrapper)).toEqual(['/governance/me']);
    const row = wrapper.get('[to="/governance/me"]');
    expect(row.text()).toContain('navigation.governance');
    expect(row.attributes('active-class')).toBe('activePageDark');
    expect(row.attributes('aria-current')).toBe('page');
  });

  it('offers one direct, unselected entry from other wallet pages', () => {
    wrapper = mountDrawer('/staking');
    expect(visibleGovernanceLinks(wrapper)).toEqual(['/governance/me']);
    expect(wrapper.get('[to="/governance/me"]').attributes('aria-current')).toBeUndefined();
  });

  it('keeps Earn before Governance and Tools & Support, and gives Staking and Cashback no row of their own', () => {
    wrapper = mountDrawer('/governance/me');
    expect(wrapper.get('.drawer-links').find('v-list-subheader').exists()).toBe(false);
    const links = rowLinks(wrapper);
    expect(links).toContain('/realfi');
    expect(links).not.toContain('/staking');
    expect(links).not.toContain('/cashback');
    expect(links.indexOf('/realfi')).toBeLessThan(links.indexOf('/governance/me'));
    expect(links.indexOf('/governance/me')).toBeLessThan(links.indexOf('/nexus'));
    expect(wrapper.get('.tools-list').find('[to^="/governance/"]').exists()).toBe(false);
    expect(wrapper.get('.tools-toggle').attributes('aria-expanded')).toBe('false');
  });

  // The Gero DAO row was retired along with its route (see router.ts — a direct
  // #/dao visit now falls through to the catch-all redirect). Kept as a negative
  // assertion rather than deleted so the row cannot quietly return.
  it('carries no Gero DAO row — the section was retired', () => {
    wrapper = mountDrawer('/governance/me');
    expect(rowLinks(wrapper)).not.toContain('/dao');
  });

  it('keeps the hub available for read-only governance', () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(false);
    wrapper = mountDrawer('/governance/dreps');
    expect(visibleGovernanceLinks(wrapper)).toEqual(['/governance/me']);
  });

  it('shows no governance rows when the master flag is off', () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(false);
    wrapper = mountDrawer('/staking');

    expect(visibleGovernanceLinks(wrapper)).toEqual([]);
  });
});

describe('NavigationDrawer: Agentic Wallet', () => {
  it.each([
    ['Cardano', false, false],
    ['Midnight', true, false],
    ['Cardano', true, true],
  ] as const)('chain %s, flag %s', (chain, flag, shown) => {
    vi.spyOn(featureFlagsStore, 'isAgentAccessEnabled').mockReturnValue(flag);
    walletStore.loggedWallet = { ...walletStore.loggedWallet, chain } as never;
    wrapper = mountDrawer('/');
    const row = wrapper.findAll('.menuItem').find(item => linkOf(item) === '/agentic-wallet');
    expect(!!row && (row.element as HTMLElement).style.display !== 'none').toBe(shown);
  });
});

describe('NavigationDrawer: the GeroVault item', () => {
  const vaultsRow = (w: VueWrapper) => w.findAll('.menuItem').find(row => linkOf(row) === '/vaults');
  const visible = (row: DOMWrapper<Element> | undefined) => !!row && (row.element as HTMLElement).style.display !== 'none';

  it('shows no Vaults row while the flag is off', () => {
    vi.spyOn(featureFlagsStore, 'isVaultsEnabled').mockReturnValue(false);
    wrapper = mountDrawer('/');
    expect(visible(vaultsRow(wrapper))).toBe(false);
  });

  it('shows Vaults after Staking and before the card once the flag is on', () => {
    vi.spyOn(featureFlagsStore, 'isVaultsEnabled').mockReturnValue(true);
    wrapper = mountDrawer('/');
    const row = vaultsRow(wrapper);
    expect(visible(row)).toBe(true);
    expect(row!.text()).toContain('gerovault.title');
    const links = rowLinks(wrapper);
    expect(links.indexOf('/vaults')).toBeGreaterThan(links.indexOf('/staking'));
    expect(links.indexOf('/vaults')).toBeLessThan(links.indexOf('/card'));
  });

  // Rows a wallet cannot use are hidden, not removed, so this reads every row of the drawer:
  // Multisig, Midnight Swap, Earn, the Bitcoin pages and Pool Operator shipped in earlier
  // releases. A release that marks a row lists its link here, and the next one empties it.
  it('carries the NEW badge on no row', () => {
    vi.spyOn(featureFlagsStore, 'isVaultsEnabled').mockReturnValue(true);
    wrapper = mountDrawer('/');
    const marked = wrapper.findAll('.menuItem')
      .filter(row => row.find('v-chip-stub[color="primary"]').exists())
      .map(linkOf);
    expect(rowLinks(wrapper)).toEqual(expect.arrayContaining(['/vaults', '/midnight-swap', '/realfi', '/ordinals', '/pool-operator']));
    expect(marked).toEqual([]);
  });

  it('has no row for the removed Bitcoin pages', () => {
    wrapper = mountDrawer('/');
    expect(rowLinks(wrapper)).not.toContain('/gomining');
    expect(rowLinks(wrapper)).not.toContain('/thorchain');
    expect(rowLinks(wrapper)).not.toContain('/lightning');
    expect(rowLinks(wrapper)).not.toContain('/sign-message');
  });

  it('keeps Vaults to Cardano wallets, as the route guard does', () => {
    vi.spyOn(featureFlagsStore, 'isVaultsEnabled').mockReturnValue(true);
    walletStore.loggedWallet = { ...walletStore.loggedWallet, chain: 'Midnight', network: 'Preprod' } as never;
    wrapper = mountDrawer('/');
    expect(visible(vaultsRow(wrapper))).toBe(false);
  });
});

describe('NavigationDrawer: the Gero mark', () => {
  const logo = (w: VueWrapper) => w.find('img[alt="logo"]').attributes('src');

  it('is the Bitcoin-orange mark on a Bitcoin wallet', () => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, chain: 'Bitcoin', network: 'Testnet' } as never;
    wrapper = mountDrawer('/dashboard');

    expect(logo(wrapper)).toBe(assets.geroNoTextBitcoin);
  });

  it('is the Solana purple-green mark on a Solana wallet', () => {
    walletStore.loggedWallet = { ...walletStore.loggedWallet, chain: 'Solana', network: 'Devnet' } as never;
    wrapper = mountDrawer('/dashboard');

    expect(logo(wrapper)).toBe(assets.geroNoTextSolana);
  });

  it('stays the default mark on a Cardano wallet', () => {
    wrapper = mountDrawer('/dashboard');

    expect(logo(wrapper)).toBe(assets.geroNoText);
  });
});
