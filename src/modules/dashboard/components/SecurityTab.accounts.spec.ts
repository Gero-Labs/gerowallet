import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { env, stub } = vi.hoisted(() => ({
  env: {
    send: vi.fn(),
    profile: vi.fn(),
    remoteSigning: false,
    // Each wallet's config rows, by wallet id: account #0's lock settings live under its own id.
    config: {} as Record<number, Record<string, unknown>>,
  },
  // A child dialog that renders nothing; the tab's own rows are what is checked.
  stub: () => ({ default: { render: () => null } }),
}));
vi.mock('@/modules/navigation/dialogs/BackupWalletDialog.vue', stub);
vi.mock('@/modules/dashboard/dialogs/ChangePasswordDialog.vue', stub);
vi.mock('@/modules/dashboard/dialogs/RemoteSigningDialog.vue', stub);
vi.mock('@/modules/dashboard/dialogs/ChangeRecoveryPasswordDialog.vue', stub);
vi.mock('@/modules/dashboard/dialogs/RevealRecoveryPhraseDialog.vue', stub);
vi.mock('@/modules/dashboard/dialogs/LockSettingsDialog.vue', stub);
vi.mock('@/modules/dashboard/dialogs/PinSetupDialog.vue', stub);
vi.mock('@/modules/dashboard/dialogs/PatternSetupDialog.vue', stub);
vi.mock('@/modules/dashboard/dialogs/LockPasswordSetupDialog.vue', stub);
vi.mock('@/modules/dashboard/dialogs/TwoFactorSetupDialog.vue', stub);
vi.mock('@/modules/dashboard/components/PatternLock.vue', stub);
vi.mock('@/shared/components/CopyButton.vue', stub);
vi.mock('qr-code-styling', () => ({ default: class { append() {} update() {} } }));
vi.mock('@/stores/geroStore', () => ({ geroStore: Vue.reactive({ wallets: {} as Record<number, unknown> }) }));
vi.mock('@/stores/walletStore', () => ({
  walletStore: Vue.reactive({ config: {}, loggedWallet: null as unknown }),
  default: { hasBackup: () => true, setWebsiteProtection: vi.fn() },
}));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isSolanaEnabled:()=>false, isBitcoinEnabled:()=>false, isBitcoinMainnetEnabled:()=>false, isCrossDeviceSigningEnabled: () => env.remoteSigning } }));
vi.mock('@/stores/remoteSigningStore', () => ({ remoteSigningStore: { state: { settings: { enabled: false } }, needsProof: () => false, ensureLoaded: async () => {} } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: env.send } }));
vi.mock('@/db/gero-db', () => ({ getAllWallets: env.profile }));
vi.mock('@/db/wallet-db', () => ({
  getDb: async (id: number) => ({
    table: () => ({ where: ({ key }: { key: string }) => ({ first: async () => (key in (env.config[id] ?? {}) ? { key, value: env.config[id][key] } : undefined) }) }),
  }),
}));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const seen = vi.hoisted(() => vi.fn());
vi.mock('@/shared/composables/useFeatureNotifications', () => ({
  isFeatureNew: () => false,
  markFeatureAsSeen: seen,
  BACKUP_WALLETS_FEATURE: 'settings.security.backupWallets',
}));
vi.mock('@/shared/utils/trezorDispatch', () => ({ dispatchTrezor: vi.fn() }));
vi.mock('@/utils/assets', () => ({ default: { geroLogo: '' } }));

import SecurityTab from './SecurityTab.vue';
import { geroStore } from '@/stores/geroStore';
import { walletStore } from '@/stores/walletStore';

const base = { chain: 'Cardano', network: 'Mainnet', type: 'Normal', encryptionMethod: 'password' };
const daily = { id: 1, name: 'Daily', ...base, publicKey: 'xpub-0', encryptedPrivateKey: 'sealed' };
const added = { id: 2, name: 'Account #1', ...base, publicKey: 'xpub-1', accountIndex: 1, parentWalletId: 1 };

function render(loggedWallet: Record<string, unknown>) {
  geroStore.wallets = { 1: daily, 2: added } as unknown as typeof geroStore.wallets;
  walletStore.loggedWallet = loggedWallet;
  return mount(SecurityTab, {
    global: {
      plugins: [createTestVuetify()],
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
      stubs: { 'v-window-item': { template: '<div><slot /></div>' }, NotificationDot: { template: '<div><slot /></div>' } },
    },
  });
}

afterEach(() => {
  vi.clearAllMocks();
  env.remoteSigning = false;
  env.config = {};
  walletStore.isLocked = false;
  env.profile.mockReset();
  document.body.innerHTML = '';
});

describe('security settings of an added account', () => {
  it('are its account #0’s, which a tap opens', async () => {
    const wrapper = render({ ...added, encryptedPrivateKey: 'sealed', secretsWalletId: 1 });
    await flushPromises();

    expect(wrapper.text()).toContain('accounts.managedBy');
    expect(wrapper.text()).toContain('accounts.accountPublicKey');
    for (const editor of ['security.lockSettings', 'settings.spendingSecuritySettings', 'settings.recoveryPhrase']) {
      expect(wrapper.text()).not.toContain(editor);
    }

    const row = wrapper.findAll('.v-list-item').find((item) => item.text().includes('accounts.managedBy'))!;
    await row.trigger('click');
    await flushPromises();
    expect(env.send).toHaveBeenCalledWith({ method: 'LOGIN', data: { wallet: daily } });
  });

  it('stay editable on account #0', async () => {
    const wrapper = render(daily);
    await flushPromises();

    expect(wrapper.text()).not.toContain('accounts.managedBy');
    expect(wrapper.text()).toContain('security.lockSettings');
    expect(wrapper.text()).toContain('settings.spendingSecuritySettings');
    expect(wrapper.text()).toContain('accounts.accountPublicKey');
  });
});

describe('the Remote Signing gate of an added account', () => {
  const openRemoteSigning = async (loggedWallet: Record<string, unknown>) => {
    env.remoteSigning = true;
    env.config = { 1: { unlockMethod: 'pin', pinLength: 6 } };
    const wrapper = render(loggedWallet);
    await flushPromises();
    const row = wrapper.findAll('.v-list-item').find((item) => item.text().includes('crossDevice.settings.title'))!;
    await row.trigger('click');
    await flushPromises();
    return wrapper;
  };

  it('asks for account #0’s PIN, as account #0 itself does', async () => {
    for (const loggedWallet of [daily, { ...added, encryptedPrivateKey: 'sealed', secretsWalletId: 1 }]) {
      const wrapper = await openRemoteSigning(loggedWallet);
      expect(document.querySelector('.verification-card')).not.toBeNull();
      expect(document.querySelector('.v-otp-input')).not.toBeNull();
      wrapper.unmount();
      document.body.innerHTML = '';
    }
  });
});

describe('wallet file export from Security', () => {
  const profile = {
    1: daily, 2: added,
    3: { ...daily, id: 3, name: 'Development', network: 'Preview' },
    4: { ...daily, id: 4, name: 'Staging', network: 'Preprod' },
    5: { ...daily, id: 5, name: 'Watch', type: 'Watch', network: 'Testnet', chain: 'Bitcoin' },
    6: { ...daily, id: 6, name: 'Solana dev', network: 'Devnet', chain: 'Solana' },
  };
  async function open() {
    env.profile.mockResolvedValue(profile);
    const wrapper = render({ ...added, secretsWalletId: 1 });
    await wrapper.setProps({ active: true });
    await flushPromises();
    await wrapper.findAll('.v-list-item').find(item => item.text().includes('walletBackup.title'))!.trigger('click');
    await flushPromises();
    return wrapper;
  }

  it('offers Back up wallets but no Import wallets row: importing starts from Add wallet', async () => {
    env.profile.mockResolvedValue(profile);
    const wrapper = render({ ...added, secretsWalletId: 1 });
    await flushPromises();
    expect(wrapper.find('[data-test="security-back-up-wallets"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="security-import-wallets"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('walletImport.title');
  });

  it('asks for the parent lock before reading the profile', async () => {
    env.config = { 1: { unlockMethod: 'pin', pinLength: 6 } };
    const wrapper = await open();
    expect(document.querySelector('.v-otp-input')).not.toBeNull();
    expect(env.profile).not.toHaveBeenCalled();
    // Opening the row is what ends its new-feature dot.
    expect(seen).toHaveBeenCalledWith('settings.security.backupWallets');
    wrapper.unmount();
  });

  it('uses a configured passkey even when there is no fallback lock', async () => {
    env.config = { 1: { passKeyForUnlock: true, webAuthnCredentialId: 'fixture' } };
    const wrapper = await open();
    expect(document.querySelector('.verification-card')?.textContent).toContain('security.usePassKey');
    expect(env.profile).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('keeps a missing configured passkey from granting access', async () => {
    env.config = { 1: { passKeyForUnlock: true } };
    const wrapper = await open();
    expect(wrapper.text()).toContain('walletBackup.failed');
    expect(env.profile).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('shows hidden networks, selects a subset and clears passwords on lock', async () => {
    const wrapper = await open();
    await vi.waitFor(() => expect(document.querySelectorAll('.wallet-choice')).toHaveLength(5));
    const networks = Array.from(document.querySelectorAll('.network-label'));
    expect(networks.map(row => row.textContent)).toEqual([
      expect.stringContaining('Mainnet'), expect.stringContaining('Devnet'), expect.stringContaining('Preprod'),
      expect.stringContaining('Preview'), expect.stringContaining('Testnet'),
    ]);
    for (const index of [0, 2, 4]) networks[index].querySelector('input')!.click();
    await Vue.nextTick();
    expect(document.querySelectorAll('.wallet-choice input:checked')).toHaveLength(3);
    expect(document.querySelector<HTMLInputElement>('.export-all')!.indeterminate).toBe(true);
    document.querySelector<HTMLButtonElement>('.review-wallets')!.click();
    await Vue.nextTick();
    expect(document.querySelectorAll('.review-item')).toHaveLength(3);
    const input = document.querySelector<HTMLInputElement>('.wallet-export input')!;
    input.value = 'public fixture value';
    walletStore.isLocked = true;
    await Vue.nextTick();
    expect(input.value).toBe('');
    expect(document.querySelector('.wallet-export')).toBeNull();
    wrapper.unmount();
  });

  it.each(['wallet', 'tab'])('drops the selection on %s change', async change => {
    const wrapper = await open();
    await vi.waitFor(() => expect(document.querySelector('.wallet-choice')).not.toBeNull());
    if (change === 'wallet') walletStore.loggedWallet = daily;
    else await wrapper.setProps({ active: false });
    await Vue.nextTick();
    expect(document.querySelector('.wallet-export')).toBeNull();
    wrapper.unmount();
  });
});

describe('the public key row', () => {
  it('calls a Cardano key Ed25519', async () => {
    const wrapper = render({ ...daily });
    await flushPromises();

    expect(wrapper.text()).toContain('settings.ed25519ExtendedKey');
  });

  it('calls a Bitcoin key an xpub, not Ed25519', async () => {
    const wrapper = render({ ...daily, chain: 'Bitcoin', addressType: 'segwit' });
    await flushPromises();

    expect(wrapper.text()).toContain('settings.bitcoinExtendedKey');
    expect(wrapper.text()).not.toContain('settings.ed25519ExtendedKey');
  });

  it('is not shown on Midnight, whose public key is a list of addresses', async () => {
    const wrapper = render({ ...daily, chain: 'Midnight', publicKey: '{"unshielded":"mn_addr_test1"}' });
    await flushPromises();

    expect(wrapper.text()).not.toContain('accounts.accountPublicKey');
    expect(wrapper.text()).not.toContain('settings.extendedPublicKey');
    expect(wrapper.text()).not.toContain('settings.ed25519ExtendedKey');
  });
});

describe('Website Protection', () => {
  const settings = async (chain: string) => {
    const wrapper = render({ ...daily, chain, addressType: 'segwit' });
    await flushPromises();
    return wrapper;
  };

  it('sits under the Cardano Shield title on a Cardano wallet', async () => {
    const text = (await settings('Cardano')).text();
    expect(text).toContain('Cardano Shield');
    expect(text).toContain('settings.websiteProtection');
  });

  // It guards every chain's wallets (scam sites, WalletConnect pairings), so its switch must stay.
  it.each(['Bitcoin', 'Midnight', 'Solana'])('keeps its switch but not the Cardano Shield title on a %s wallet', async (chain) => {
    const wrapper = await settings(chain);
    expect(wrapper.text()).not.toContain('Cardano Shield');
    const row = wrapper.findAll('.v-list-item').find(item => item.text().includes('settings.websiteProtection'))!;
    expect(row.find('input').exists()).toBe(true);
  });
});
