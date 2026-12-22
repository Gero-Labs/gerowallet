import { mockGlobalProperties } from '@test/helpers/globalProperties';
// The Governance section of the drawer, as rendered.
//
// It used to be one expandable row with a submenu, and that submenu is the bug
// these tests were written for: collapsed on /governance/dreps, Actions was not
// gated — it was not in the DOM at all, and nothing inside the group could
// bring it back. The pages are a SECTION now, so the property to hold is
// simpler and stronger: every governance page is a row, on every page, always.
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
import { GOVERNANCE_ITEMS } from './governanceNav';
import blockchainApi from '@/api/blockchain-api';
import { resetOwnDRepForTests, useOwnDRep } from '@/modules/governance/composables/useOwnDRep';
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

/** The section headings the drawer renders, in order. */
function sectionHeadings(w: VueWrapper): string[] {
  return w.findAll('v-list-subheader').map(node => node.text().trim());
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
  it('renders every governance page as a row, on every governance page', () => {
    // The property the submenu could not hold: no page in the section is ever
    // one that hides its siblings.
    for (const path of GOVERNANCE_PAGES) {
      wrapper = mountDrawer(path);
      expect(visibleGovernanceLinks(wrapper), path).toEqual(GOVERNANCE_ITEMS.map(item => item.link));
      wrapper.unmount();
      wrapper = null;
    }
  });

  it('renders them from outside the section too, with nothing to expand', () => {
    // The old row had to be opened first; standing on /staking, the governance
    // pages simply were not there.
    wrapper = mountDrawer('/staking');
    expect(visibleGovernanceLinks(wrapper)).toEqual(GOVERNANCE_ITEMS.map(item => item.link));
  });

  it('reaches Actions from the DReps screen, which is the bug this replaced', () => {
    wrapper = mountDrawer('/governance/dreps');
    expect(governanceLinks(wrapper)).toContain('/governance/actions');
  });

  it('gives every governance row the drawer own active treatment', () => {
    wrapper = mountDrawer('/governance/dreps');
    const rows = wrapper
      .findAll('.menuItem')
      .filter(row => linkOf(row).startsWith('/governance'));
    expect(rows.length).toBe(GOVERNANCE_ITEMS.length);
    for (const row of rows) {
      expect(row.attributes('active-class')).toBe('activePageDark');
    }
  });

  it('groups Cashback with financial links and keeps Governance above Tools & Support', () => {
    wrapper = mountDrawer('/governance/me');
    expect(sectionHeadings(wrapper)).toEqual(['navigation.financialHub', 'navigation.governance']);
    const links = rowLinks(wrapper);
    expect(links).toContain('/cashback');
    expect(links.indexOf('/cashback')).toBeLessThan(links.indexOf('/governance/me'));
    expect(links.indexOf('/governance/actions')).toBeLessThan(links.indexOf('/nexus'));
    expect(wrapper.get('.tools-list').find('[to="/governance/actions"]').exists()).toBe(false);
    expect(wrapper.get('.tools-toggle').attributes('aria-expanded')).toBe('false');
  });

  // The Gero DAO row was retired along with its route (see router.ts — a direct
  // #/dao visit now falls through to the catch-all redirect). Kept as a negative
  // assertion rather than deleted so the row cannot quietly return.
  it('carries no Gero DAO row — the section was retired', () => {
    wrapper = mountDrawer('/governance/me');
    expect(rowLinks(wrapper)).not.toContain('/dao');
  });

  it('drops registration when the voting sub-flag is off', () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(false);
    wrapper = mountDrawer('/governance/dreps');
    const links = visibleGovernanceLinks(wrapper);
    expect(links).not.toContain('/governance/register');
    expect(links).toContain('/governance/actions');
  });

  it('shows no governance rows, and no heading, when the master flag is off', () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(false);
    wrapper = mountDrawer('/staking');

    expect(visibleGovernanceLinks(wrapper)).toEqual([]);
    // And no orphaned heading above the nothing. Matched on the heading element
    // rather than the drawer's text, because "navigation.governance" is also a
    // PREFIX of every row key ("navigation.governanceMe") and a text search
    // would pass while the label was still on screen.
    expect(sectionHeadings(wrapper)).not.toContain('navigation.governance');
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

  it('shows Vaults under Financial hub, after Staking, once the flag is on', () => {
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
    expect(rowLinks(wrapper)).toEqual(expect.arrayContaining(['/vaults', '/midnight-swap', '/realfi', '/thorchain', '/pool-operator']));
    expect(marked).toEqual([]);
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

describe('NavigationDrawer: the registration row for a wallet that is a DRep', () => {
  const OWN_HEX = 'ab'.repeat(28);
  const OWN_ID = 'drep1ytestkeyhashtestkeyhashtestkeyhashtestkeyhashtestkey';
  /** The label key of the row that leads to `link` (the stubbed icon prints its own name before it). */
  const labelOf = (w: VueWrapper, link: string): string =>
    w.findAll('.menuItem').find(row => linkOf(row) === link)?.text().match(/(navigation|governance|common)\.[A-Za-z]+/)?.[0] ?? '';
  const registration = {
    id: '1'.repeat(64), pending: false, isValid: true, block_height: 10, tx_timestamp: 1,
    body: { certificates: [{
      __typename: 'RegisterDelegateRepresentativeCertificate', dRepCredential: { type: 0, hash: OWN_HEX }, anchor: null,
    }] },
  };

  beforeEach(() => {
    resetOwnDRepForTests();
    walletStore.keys = { drep129: [{ cred: OWN_HEX, address: OWN_ID }] } as never;
    walletStore.transactions = [] as never;
  });
  afterEach(() => {
    walletStore.keys = null as never;
    walletStore.transactions = [] as never;
    resetOwnDRepForTests();
  });

  it('reads "Become a DRep" for a wallet that is not one', () => {
    wrapper = mountDrawer('/staking');
    expect(labelOf(wrapper, '/governance/register')).toBe('navigation.becomeDRep');
  });

  it('reads "My DRep" once the wallet’s own history shows its registration, at the same route', () => {
    walletStore.transactions = [registration] as never;
    wrapper = mountDrawer('/staking');
    expect(labelOf(wrapper, '/governance/register')).toBe('navigation.myDRep');
    expect(visibleGovernanceLinks(wrapper)).toEqual(GOVERNANCE_ITEMS.map(item => item.link));
    // Every other row keeps its own label.
    expect(labelOf(wrapper, '/governance/me')).toBe('navigation.governanceMe');
  });

  it('reads "My DRep" from what a governance page learned, and never asks the directory itself', async () => {
    const lookup = vi.spyOn(blockchainApi, 'getDRepById').mockResolvedValue({ registered: true, drep_id: OWN_ID } as never);
    wrapper = mountDrawer('/staking');
    await Vue.nextTick();
    expect(lookup).not.toHaveBeenCalled();
    expect(labelOf(wrapper, '/governance/register')).toBe('navigation.becomeDRep');

    // A governance page asks; the menu follows without a request of its own.
    await useOwnDRep().refresh();
    await Vue.nextTick();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(labelOf(wrapper, '/governance/register')).toBe('navigation.myDRep');
  });

  it('stays behind the voting gate, registered or not', () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceVotingEnabled').mockReturnValue(false);
    walletStore.transactions = [registration] as never;
    wrapper = mountDrawer('/staking');
    expect(visibleGovernanceLinks(wrapper)).not.toContain('/governance/register');
  });
});
