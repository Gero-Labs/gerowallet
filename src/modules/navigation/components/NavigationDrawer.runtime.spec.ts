import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, nextTick, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { VApp, VNavigationDrawer } from 'vuetify/components';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';

vi.mock('@/chrome/messaging', () => ({
  Messaging: { sendToBackgroundFromOptions: vi.fn(), sendToBackground: vi.fn() },
}));
vi.mock('@/plugins/vuetify', () => ({ updateVuetifyTheme: vi.fn() }));
vi.mock('@/plugins/changeLog', () => ({ default: { setEnabled: vi.fn() } }));
vi.mock('@/db/wallet-db', () => ({ getDb: vi.fn() }));
vi.mock('@/shared/composables/useFeatureNotifications', () => ({ hasNewFeaturesInPath: () => false }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import NavigationDrawer from './NavigationDrawer.vue';
import { walletStore } from '@/stores/walletStore';
import { musicStore } from '@/stores/musicStore';
import featureFlagsStore from '@/stores/featureFlagsStore';

enableAutoUnmount(afterEach);

beforeEach(() => {
  localStorage.removeItem('gero.navigation.toolsOpen');
  vi.stubGlobal('APP_VERSION', '0.0.0-test');
  vi.stubGlobal('innerWidth', 1440);
  vi.stubGlobal('innerHeight', 900);
  // Vuetify 4.3 decides `mobile` with matchMedia('(min-width: …px)'), which
  // the test DOM never matches; answer it from the stubbed width, as a browser would.
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /\(min-width:\s*(\d+(?:\.\d+)?)px\)/.exec(query);
    return {
      matches: min ? globalThis.innerWidth >= Number(min[1]) : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    };
  });
  walletStore.loggedWallet = {
    chain: 'Cardano', network: 'Mainnet', baseAddress: null,
    name: 'Runtime test wallet', icon: 'gero',
  } as never;
});
afterEach(() => {
  musicStore.musicPlaylist = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountNativeDrawer(initialPath = '/') {
  const vuetify = createTestVuetify();
  vuetify.theme.change('dark');
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<main />' } }],
  });
  await router.push(initialPath);
  await router.isReady();
  const open = ref(false);
  const wrapper = mount(defineComponent({
    setup: () => () => h(VApp, null, { default: () => h(NavigationDrawer, {
      modelValue: open.value,
      'onUpdate:modelValue': (value: boolean) => { open.value = value; },
    }) }),
  }), {
    attachTo: document.body,
    global: {
      plugins: [vuetify, router],
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
    },
  });
  await flushPromises();
  return { wrapper, vuetify, router, open };
}

describe('NavigationDrawer with native Vuetify injections', () => {
  it('mounts the drawer before options mixins install $vuetify and preserves live theme/router behavior', async () => {
    const { wrapper, vuetify, router } = await mountNativeDrawer();
    const drawer = wrapper.findComponent(VNavigationDrawer);
    expect(drawer.exists()).toBe(true);
    expect(drawer.props('temporary')).toBe(false);
    expect(drawer.props('modelValue')).toBe(true);
    expect(wrapper.text()).toContain('Runtime test wallet');
    const dashboard = wrapper.get('a[href="/"]');
    expect(dashboard.classes()).toContain('activePageDark');
    vuetify.theme.change('light');
    await nextTick();
    expect(dashboard.classes()).toContain('activePage');
    expect(dashboard.classes()).not.toContain('activePageDark');
    await wrapper.get('.tools-toggle').trigger('click');
    await wrapper.get('a[href="/nexus"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/nexus');
  });

  it('highlights the Governance entry on a direct action link and clears it on exit', async () => {
    vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(true);
    const { wrapper, router } = await mountNativeDrawer('/governance/actions/abc/0');
    const entry = wrapper.get('a[href="/governance/me"]');
    expect(entry.classes()).toContain('activePageDark');
    await entry.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/governance/me');
    await router.push('/');
    await flushPromises();
    expect(entry.classes()).not.toContain('activePageDark');
    expect(entry.attributes('aria-current')).toBeUndefined();
  });

  it('separates visible groups and drops empty groups when the wallet changes', async () => {
    vi.spyOn(featureFlagsStore, 'isCopilotEnabled').mockReturnValue(false);
    vi.spyOn(featureFlagsStore, 'isGovernanceEnabled').mockReturnValue(true);
    vi.spyOn(featureFlagsStore, 'isRealFiEnabled').mockReturnValue(true);
    vi.spyOn(featureFlagsStore, 'isVaultsEnabled').mockReturnValue(true);
    vi.spyOn(featureFlagsStore, 'isAgentAccessEnabled').mockReturnValue(true);
    const { wrapper } = await mountNativeDrawer();
    const layout = () => wrapper.get('.drawer-links').findAll('.menuItem, .drawer-divider, .tools-toggle')
      .filter(row => row.isVisible())
      .map(row => row.classes().includes('drawer-divider') ? '|' : row.attributes('href') ?? 'tools');

    // No transactions or staking address. Earn is the first visible item in its group.
    expect(layout()).toEqual([
      '/', '|', '/realfi', '|', '/vaults', '/agentic-wallet', '|', '/card', '/cashback', '|', '/governance/me', '|', 'tools',
    ]);

    walletStore.loggedWallet = { ...walletStore.loggedWallet, chain: 'Solana', network: 'Devnet' } as never;
    await nextTick();
    expect(layout()).toEqual(['/', '|', 'tools']);
  });

  it('remembers explicit expansion and restores the collapsed state after Escape', async () => {
    const { wrapper } = await mountNativeDrawer();
    const trigger = wrapper.get('.tools-toggle');
    expect(trigger.attributes('aria-expanded')).toBe('false');
    expect(trigger.attributes('aria-controls')).toBe(wrapper.get('.tools-list').attributes('id'));
    expect(wrapper.get('a[href="/nexus"]').isVisible()).toBe(false);
    await trigger.trigger('click');
    expect(wrapper.get('a[href="/nexus"]').isVisible()).toBe(true);
    await flushPromises();
    wrapper.unmount();
    const reopened = await mountNativeDrawer();
    expect(reopened.wrapper.get('.tools-toggle').attributes('aria-expanded')).toBe('true');
    await reopened.wrapper.get('a[href="/nexus"]').trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(reopened.wrapper.get('.tools-toggle').attributes('aria-expanded')).toBe('false');
    expect(localStorage.getItem('gero.navigation.toolsOpen')).toBe('false');
  });

  it('keeps Help Center first and Nexus last when all tools are available', async () => {
    vi.spyOn(featureFlagsStore, 'isHelpCenterEnabled').mockReturnValue(true);
    vi.spyOn(featureFlagsStore, 'isPoolOperatorEnabled').mockReturnValue(true);
    vi.spyOn(featureFlagsStore, 'isDeveloperToolsEnabled').mockReturnValue(true);
    musicStore.musicPlaylist = [{} as never];
    const { wrapper } = await mountNativeDrawer();
    await wrapper.get('.tools-toggle').trigger('click');
    const links = wrapper.findAll('.tools-list a').filter(link => link.isVisible());
    expect(links.map(link => link.attributes('href'))).toEqual(['/help', '/media-player', '/pool-operator', '/dev-tools', '/nexus']);
  });

  it('leaves the developer tools out of the list while their flag is off', async () => {
    vi.spyOn(featureFlagsStore, 'isHelpCenterEnabled').mockReturnValue(true);
    vi.spyOn(featureFlagsStore, 'isPoolOperatorEnabled').mockReturnValue(true);
    vi.spyOn(featureFlagsStore, 'isDeveloperToolsEnabled').mockReturnValue(false);
    musicStore.musicPlaylist = [{} as never];
    const { wrapper } = await mountNativeDrawer();
    await wrapper.get('.tools-toggle').trigger('click');
    const links = wrapper.findAll('.tools-list a').filter(link => link.isVisible());
    expect(links.map(link => link.attributes('href'))).toEqual(['/help', '/media-player', '/pool-operator', '/nexus']);
  });

  it('reveals a nested Help page without changing the saved preference', async () => {
    vi.spyOn(featureFlagsStore, 'isHelpCenterEnabled').mockReturnValue(true);
    const { wrapper, router } = await mountNativeDrawer('/help/articles/backup');
    const trigger = wrapper.get('.tools-toggle');
    expect(trigger.attributes('aria-expanded')).toBe('true');
    expect(wrapper.get('a[href="/help"]').attributes('aria-current')).toBe('page');
    await trigger.trigger('click');
    expect(trigger.classes()).toContain('tools-current');
    await router.push('/nexus');
    await flushPromises();
    expect(trigger.attributes('aria-expanded')).toBe('true');
    expect(wrapper.get('a[href="/nexus"]').attributes('aria-current')).toBe('page');
    await router.push('/');
    await flushPromises();
    expect(trigger.attributes('aria-expanded')).toBe('false');
    expect(localStorage.getItem('gero.navigation.toolsOpen')).not.toBe('true');
  });

  it('preserves Blog fallback, operator gates and the playlist-dependent mini player', async () => {
    vi.spyOn(featureFlagsStore, 'isHelpCenterEnabled').mockReturnValue(false);
    vi.spyOn(featureFlagsStore, 'isPoolOperatorEnabled').mockReturnValue(true);
    const { wrapper } = await mountNativeDrawer('/blog/news');
    const tools = wrapper.get('.tools-list');
    expect(tools.get('a[href="/blog"]').isVisible()).toBe(true);
    expect(tools.get('a[href="/pool-operator"]').isVisible()).toBe(true);
    expect(tools.get('a[href="/media-player"]').isVisible()).toBe(false);
    musicStore.musicPlaylist = [{} as never];
    await nextTick();
    expect(tools.get('a[href="/media-player"]').isVisible()).toBe(true);
    expect(tools.get('[aria-label="navigation.miniPlayer"]').isVisible()).toBe(true);
    walletStore.loggedWallet = { ...walletStore.loggedWallet, chain: 'Bitcoin' } as never;
    await nextTick();
    expect(tools.get('a[href="/media-player"]').isVisible()).toBe(false);
    expect(tools.get('a[href="/pool-operator"]').isVisible()).toBe(false);
    expect(tools.get('a[href="/dev-tools"]').isVisible()).toBe(false);
  });

  it('updates the reserved width when resizing between laptop and desktop', async () => {
    const { wrapper } = await mountNativeDrawer();
    const drawer = wrapper.findComponent(VNavigationDrawer);
    expect(drawer.props('width')).toBe(270);
    vi.stubGlobal('innerWidth', 1366);
    window.dispatchEvent(new Event('resize'));
    await flushPromises();
    expect(drawer.props('width')).toBe(240);
    expect(drawer.props('temporary')).toBe(false);
  });

  it('names the network under the wallet and shows the chain as a badge on its avatar', async () => {
    const { wrapper } = await mountNativeDrawer();
    const header = wrapper.get('.account-header');
    expect(header.findAll('.v-list-item-subtitle').map((line) => line.text())).toEqual(['Mainnet']);
    expect(header.get('.account-avatar .account-chain').attributes('aria-label')).toBe('Cardano');
  });

  it('closes on the mobile breakpoint and returns to a persistent desktop drawer', async () => {
    const { wrapper, open } = await mountNativeDrawer();
    const drawer = wrapper.findComponent(VNavigationDrawer);
    open.value = true;
    await nextTick();
    vi.stubGlobal('innerWidth', 375);
    window.dispatchEvent(new Event('resize'));
    await flushPromises();
    expect(drawer.props('temporary')).toBe(true);
    expect(open.value).toBe(false);
    expect(drawer.props('modelValue')).toBe(false);
    open.value = true;
    await nextTick();
    expect(drawer.props('modelValue')).toBe(true);
    vi.stubGlobal('innerWidth', 1440);
    window.dispatchEvent(new Event('resize'));
    await flushPromises();
    expect(drawer.props('temporary')).toBe(false);
    expect(drawer.props('modelValue')).toBe(true);
  });
});
