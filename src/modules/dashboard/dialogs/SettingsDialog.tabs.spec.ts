// Settings shows a chain its own tabs: Collateral belongs to Cardano only. A tab and its page
// are matched by name, so a hidden tab never makes a later one open the wrong page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';

const h = vi.hoisted(() => ({
  store: null as unknown as { loggedWallet: { id: number; chain: string } | null },
  page: (name: string, props: string[] = []) => ({
    default: { props, template: `<v-window-item><div data-page="${name}" :data-active="String($props.active)" /></v-window-item>` },
  }),
}));

vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  h.store = reactive({ loggedWallet: { id: 1, chain: 'Cardano' } });
  return { default: { hasBackup: () => false, getBackup: () => true }, walletStore: h.store };
});
vi.mock('@/shared/composables/useFeatureNotifications', () => ({ hasNewFeaturesInPath: () => false, markFeatureAsSeen: vi.fn() }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { template: '<div><slot /></div>' } }));
vi.mock('@/modules/dashboard/components/ProfileTab.vue', () => h.page('profile'));
vi.mock('@/modules/dashboard/components/CollateralTab.vue', () => h.page('collateral'));
vi.mock('@/modules/dashboard/components/ContactsTab.vue', () => h.page('contacts'));
vi.mock('@/modules/dashboard/components/ConnectedDappsTab.vue', () => h.page('connectedDapps'));
vi.mock('@/modules/dashboard/components/SecurityTab.vue', () => h.page('security', ['active']));
vi.mock('@/modules/dashboard/components/NotificationsTab.vue', () => h.page('notifications', ['active']));
vi.mock('@/modules/dashboard/components/AdvancedSettingsTab.vue', () => h.page('advanced'));

import SettingsDialog from './SettingsDialog.vue';

const SHARED = [['Profile', 'profile'], ['Contacts', 'contacts'], ['Connections', 'connectedDapps'], ['Security', 'security'], ['Notifications', 'notifications'], ['Advanced', 'advanced']];
const CARDANO = [SHARED[0], ['Collateral', 'collateral'], ...SHARED.slice(1)];

let wrapper: VueWrapper;
beforeEach(() => { h.store.loggedWallet = { id: 1, chain: 'Cardano' }; });
afterEach(() => wrapper.unmount());

function open(chain: string, initialTab?: string) {
  h.store.loggedWallet = { id: 1, chain };
  wrapper = mount(SettingsDialog, {
    props: { isOpen: false, initialTab },
    global: { plugins: [createTestVuetify(), i18nPlugin], stubs: { transition: false } },
  });
  return wrapper.setProps({ isOpen: true }).then(flushPromises);
}
const labels = () => wrapper.findAll('.v-tab').map(tab => tab.text());
const shownPage = () => wrapper.find('.v-window-item--active [data-page]').attributes('data-page');

describe('SettingsDialog tabs', () => {
  it.each([
    ['Cardano', CARDANO],
    ['Bitcoin', SHARED],
    ['Midnight', SHARED],
  ])('on %s every tab opens its own page', async (chain, expected) => {
    await open(chain);
    expect(labels()).toEqual(expected.map(([label]) => label));
    for (const [i, [, page]] of expected.entries()) {
      await wrapper.findAll('.v-tab')[i].trigger('click');
      await flushPromises();
      expect(shownPage()).toBe(page);
    }
  });

  it.each(['security', 'notifications'])('opens straight on %s for a Bitcoin wallet and tells only that page it is active', async (page) => {
    await open('Bitcoin', page);
    expect(shownPage()).toBe(page);
    expect(wrapper.find(`[data-page="${page}"]`).attributes('data-active')).toBe('true');
  });

  it('stays on Profile when asked for Collateral on a Bitcoin wallet', async () => {
    await open('Bitcoin', 'collateral');
    expect(shownPage()).toBe('profile');
  });

  it('falls back to Profile when the open Collateral tab goes away with the wallet', async () => {
    await open('Cardano', 'collateral');
    expect(shownPage()).toBe('collateral');
    h.store.loggedWallet = { id: 2, chain: 'Bitcoin' };
    await nextTick();
    await flushPromises();
    expect(shownPage()).toBe('profile');
  });

  // The pages above are stand-ins. `value` reaches the real window item only as an attribute
  // passed down to the page's root, so every real page must keep a window item as its root.
  it.each(['ProfileTab', 'CollateralTab', 'ContactsTab', 'ConnectedDappsTab', 'SecurityTab', 'NotificationsTab', 'AdvancedSettingsTab'])('%s has a window item as its root', (name) => {
    const source = readFileSync(join(__dirname, `../components/${name}.vue`), 'utf8');
    expect(source).toMatch(/^<template>\s*<v-window-item\b/);
    expect(source).not.toMatch(/inheritAttrs:\s*false/);
  });
});
