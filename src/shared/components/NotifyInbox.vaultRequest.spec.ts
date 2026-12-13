// The bell's vault request rows (GV-30): a request waiting for this owner offers Sign and Reject
// (or Submit once enough owners signed), and every one of them opens the request's own approval
// sheet; nothing is signed or refused from the bell.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';

const hoisted = vi.hoisted(() => ({
  items: [] as Array<{ readAt: number | null; [key: string]: unknown }>,
}));

vi.mock('@/stores/notifyInboxStore', () => ({
  notifyInboxStore: {
    state: { get items() { return hoisted.items; } },
    init: vi.fn(),
    unread: () => hoisted.items.filter((i) => i.readAt === null).length,
    markRead: vi.fn(),
    clear: vi.fn(),
    // Opening the bell asks the worker to settle answered vault rows (GV-105 bell fix).
    settle: vi.fn(async () => undefined),
  },
}));
vi.mock('@/stores/notifySettingsStore', () => ({
  notifySettingsStore: { device: () => null, refresh: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: null } }));
vi.mock('@/shared/utils/openFullDashboard', () => ({ openFullDashboard: vi.fn() }));

import NotifyInbox from './NotifyInbox.vue';
import { i18nPlugin } from '@/plugins/i18n';
import { openFullDashboard } from '@/shared/utils/openFullDashboard';

const VAULT = 'c3'.repeat(32);
const PROPOSAL = 'b2'.repeat(16);
const SHEET = `/vaults/${VAULT}/proposal/${PROPOSAL}`;

function render(surface: 'dashboard' | 'sidepanel' = 'dashboard') {
  const push = vi.fn().mockResolvedValue(undefined);
  const view = mount(NotifyInbox, {
    props: { open: true, surface },
    global: {
      plugins: [i18nPlugin],
      stubs: { 'v-card': { template: '<div><slot /></div>' }, 'v-icon': true, NotifyAssetIcons: true },
      config: { globalProperties: { $router: { currentRoute: { value: { fullPath: '/' } }, push } } as never },
    },
  });
  return { view, push };
}

const request = (need?: string, needsYou = true) => ({
  e: 'cd'.repeat(16), t: 'vault_proposal', c: 'vault_proposal', d: 'vault', x: { vaultId: VAULT, proposalId: PROPOSAL, ...(need ? { need } : {}) },
  walletId: null, walletName: null, title: 'Vault signing request', body: 'Adam asks the owners to sign', ts: Date.now(), readAt: null, needsYou,
});

describe('NotifyInbox vault request actions', () => {
  beforeEach(() => { hoisted.items = []; vi.mocked(openFullDashboard).mockClear(); });

  it('offers Sign and Reject, both opening the request sheet, Reject with its reasons on top', async () => {
    hoisted.items = [request('sign')];
    const { view, push } = render();
    await view.find('[data-test="inbox-vault-sign"]').trigger('click');
    expect(push).toHaveBeenLastCalledWith(SHEET);
    await view.find('[data-test="inbox-vault-reject"]').trigger('click');
    expect(push).toHaveBeenLastCalledWith(`${SHEET}?decide=reject`);
  });

  it('offers Submit alone once enough owners signed', () => {
    hoisted.items = [request('submit')];
    const { view } = render();
    expect(view.find('[data-test="inbox-vault-submit"]').text()).toBe('Submit');
    expect(view.find('[data-test="inbox-vault-reject"]').exists()).toBe(false);
  });

  it('offers nothing on a row that asks nothing, or one in Activity', () => {
    hoisted.items = [request(), { ...request('sign', false), e: 'other' }];
    const { view } = render();
    expect(view.find('.notify-inbox__vault-actions').exists()).toBe(false);
  });

  it('hands the sheet over to the dashboard from the side panel', async () => {
    hoisted.items = [request('sign')];
    const { view } = render('sidepanel');
    await view.find('[data-test="inbox-vault-reject"]').trigger('click');
    // Forced: an open dashboard tab on another page goes to the sheet too.
    expect(openFullDashboard).toHaveBeenCalledWith(`#${SHEET}?decide=reject`, true);
  });
});
