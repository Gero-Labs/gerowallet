// Removing a connected dApp's access asks first, as an alert (ConfirmDialog), and removes only
// on the confirming answer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { reactive } from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { i18nPlugin } from '@/plugins/i18n';

const h = vi.hoisted(() => ({
  disconnectDapp: vi.fn(),
  push: vi.fn(),
  agentEnabled: false,
  wcEnabled: false,
  cip45Enabled: false,
  cip45: null as unknown as { session: { dappName: string; dappUrl: string } | null },
  // The chains the network registry says the AI assistant connector serves.
  servedChains: ['Cardano'],
  store: null as unknown as { loggedWallet: { id: number; chain: string }; connectedDapps: { id: string; domain: string }[] },
}));

vi.mock('@/stores/walletStore', async () => {
  const { reactive: r } = await import('vue');
  h.store = r({ loggedWallet: { id: 7, chain: 'Cardano' }, connectedDapps: [{ id: 'd1', domain: 'https://app.example' }] });
  return { default: { disconnectDapp: h.disconnectDapp }, walletStore: h.store };
});
vi.mock('@/stores/walletConnectStore', () => ({ walletConnectState: reactive({ activeSessions: [] }) }));
vi.mock('@/stores/cip45Store', async () => {
  const { reactive: r } = await import('vue');
  h.cip45 = r({ session: null });
  return { cip45State: h.cip45 };
});
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isWalletConnectEnabled: () => h.wcEnabled, isCip45Enabled: () => h.cip45Enabled, isAgentAccessEnabled: () => h.agentEnabled } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/services/cip45/cip45.service', () => ({ cip45Service: { disconnect: vi.fn(), removePairing: vi.fn() } }));
vi.mock('@/modules/walletconnect/dialogs/WalletConnectPairDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('@/modules/cip45/dialogs/Cip45PairDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('@/utils/assets', () => ({ default: { walletConnectLogo: '' } }));

vi.mock('vue-router', () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock('@/utils/networks', () => ({ default: { resolveAgentAccessChain: (chain: string) => h.servedChains.includes(chain) } }));
vi.mock('@/modules/dashboard/agentAccess/AgentAccessSettingsRow.vue', () => ({
  default: { name: 'AgentAccessSettingsRow', props: ['offer'], emits: ['manage'], render: () => null },
}));

import ConnectedDappsTab from './ConnectedDappsTab.vue';

const mounted: VueWrapper[] = [];
afterEach(() => {
  mounted.splice(0).forEach(w => w.unmount());
  document.body.innerHTML = '';
  h.disconnectDapp.mockClear();
  h.push.mockClear();
  h.agentEnabled = false;
  h.servedChains = ['Cardano'];
  h.store.loggedWallet.chain = 'Cardano';
  h.store.connectedDapps = [{ id: 'd1', domain: 'https://app.example' }];
  h.wcEnabled = false;
  h.cip45Enabled = false;
  h.cip45.session = null;
});

function mountTab() {
  const wrapper = mount(ConnectedDappsTab, {
    attachTo: document.body,
    global: {
      plugins: [createTestVuetify(), i18nPlugin],
      stubs: { 'v-window-item': { template: '<div><slot /></div>' }, 'v-img': true, transition: false },
    },
  });
  mounted.push(wrapper);
  return wrapper;
}

const confirmButton = (name: 'cancel' | 'confirm') => document.querySelector<HTMLButtonElement>(`[data-test="confirm-dialog-${name}"]`);

async function askToRemove(wrapper: VueWrapper) {
  await flushPromises();
  await wrapper.find('.v-data-table .v-btn').trigger('click');
  await vi.waitFor(() => expect(document.activeElement).toBe(confirmButton('cancel')));
}

describe('ConnectedDappsTab: removing a dApp\'s access', () => {
  it('asks with an alert that names the dApp, Cancel first and Remove as the destructive answer', async () => {
    const wrapper = mountTab();
    await askToRemove(wrapper);
    const dialog = document.querySelector<HTMLElement>('.v-dialog.v-overlay--active')!;
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(dialog.textContent).toContain('Remove Dapp Access');
    expect(document.querySelector('[data-test="confirm-dialog-message"]')?.textContent)
      .toBe('Are you sure you want to remove Dapp access for https://app.example? This action cannot be undone.');
    expect(confirmButton('cancel')!.textContent?.trim()).toBe('Cancel');
    expect(confirmButton('confirm')!.textContent?.trim()).toBe('Remove');
    expect(confirmButton('confirm')!.classList).toContain('g-btn--destructive');
    expect(h.disconnectDapp).not.toHaveBeenCalled();
  });

  it('removes the dApp on Remove', async () => {
    const wrapper = mountTab();
    await askToRemove(wrapper);
    confirmButton('confirm')!.click();
    await vi.waitFor(() => expect(h.disconnectDapp).toHaveBeenCalledWith(7, 'd1'));
  });

  it('keeps it on Cancel and on Escape', async () => {
    const wrapper = mountTab();
    await askToRemove(wrapper);
    confirmButton('cancel')!.click();
    await vi.waitFor(() => expect(document.querySelector('.v-dialog.v-overlay--active')).toBeNull());

    await askToRemove(wrapper);
    confirmButton('cancel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector('.v-dialog.v-overlay--active')).toBeNull());
    await flushPromises();
    expect(h.disconnectDapp).not.toHaveBeenCalled();
  });
});

describe('ConnectedDappsTab: AI assistant access', () => {
  // From a review: the row asked for Cardano by name while its Manage handler asked the registry.
  it.each([
    ['a chain the registry serves, whatever its name', 'Bitcoin', ['Bitcoin'], true],
    ['Cardano, while the registry serves it', 'Cardano', ['Cardano'], true],
    ['Cardano, once the registry no longer serves it', 'Cardano', [], false],
    ['a chain the registry does not serve', 'Bitcoin', ['Cardano'], false],
  ])('offers the row and its Manage shortcut for %s', (_what, chain, served, offered) => {
    h.servedChains = served;
    h.agentEnabled = true;
    h.store.loggedWallet.chain = chain;
    const row = mountTab().getComponent({ name: 'AgentAccessSettingsRow' });
    expect(row.props('offer')).toBe(offered);
    row.vm.$emit('manage');
    expect(h.push).toHaveBeenCalledTimes(offered ? 1 : 0);
  });

  it('closes Settings and opens Agentic Wallet only while the flag allows it', () => {
    const wrapper = mountTab();
    const row = wrapper.getComponent({ name: 'AgentAccessSettingsRow' });
    row.vm.$emit('manage');
    expect(h.push).not.toHaveBeenCalled();
    expect(wrapper.emitted('close')).toBeUndefined();
    h.agentEnabled = true;
    row.vm.$emit('manage');
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(h.push).toHaveBeenCalledWith('/agentic-wallet');
  });
});

describe('ConnectedDappsTab: what each chain is offered', () => {
  const DAPPS = 'Connected DApps';
  const WC = 'WalletConnect Sessions';
  const CIP45 = 'CIP-45 Connections';
  const session = { dappName: 'Example', dappUrl: 'https://app.example' };
  const titles = () => mountTab().findAll('h3').map(title => title.text());

  it.each([
    ['Cardano: everything, an empty dApp list too', { chain: 'Cardano', dapps: 0, wc: true, session: null }, [DAPPS, WC, CIP45]],
    ['Bitcoin: WalletConnect alone', { chain: 'Bitcoin', dapps: 0, wc: true, session: null }, [WC]],
    ['Bitcoin: a connected dApp stays removable', { chain: 'Bitcoin', dapps: 1, wc: true, session: null }, [DAPPS, WC]],
    ['Bitcoin: an open CIP-45 session stays removable', { chain: 'Bitcoin', dapps: 0, wc: true, session }, [WC, CIP45]],
    ['Bitcoin without WalletConnect: never a blank tab', { chain: 'Bitcoin', dapps: 0, wc: false, session: null }, [DAPPS]],
    ['Midnight: its dApps, not Cardano\'s CIP-45', { chain: 'Midnight', dapps: 0, wc: true, session: null }, [DAPPS, WC]],
  ])('%s', (_what, given, expected) => {
    h.cip45Enabled = true;
    h.wcEnabled = given.wc;
    h.cip45.session = given.session;
    h.store.loggedWallet.chain = given.chain;
    h.store.connectedDapps = given.dapps ? [{ id: 'd1', domain: 'https://app.example' }] : [];
    expect(titles()).toEqual(expected);
  });
});
