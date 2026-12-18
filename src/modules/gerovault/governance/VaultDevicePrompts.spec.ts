// The device prompts on the governance pages (GV-62): a vault signature made there on a Ledger,
// Trezor or Keystone gets the same on-screen list of what the device should show as the vault
// screens give, so the signer can compare the addresses; a software wallet gets none.
import { afterEach, describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { walletStore } from '@/stores/walletStore';
import { WalletType } from '@/models/types';
import VaultDevicePrompts from './VaultDevicePrompts.vue';

const before = walletStore.loggedWallet;
afterEach(() => {
  walletStore.loggedWallet = before;
});

function mountAs(wallet: Record<string, unknown> | null) {
  walletStore.loggedWallet = wallet as never;
  return mount(VaultDevicePrompts, {
    global: {
      stubs: {
        LedgerPromptSheet: { template: '<div data-test="ledger-sheet" />' },
        KeystonePromptSheet: { template: '<div data-test="keystone-sheet" />' },
        TrezorPromptSheet: { template: '<div data-test="trezor-sheet" />' },
      },
    },
  });
}

const sheets = (wrapper: ReturnType<typeof mountAs>) => ['ledger', 'keystone', 'trezor'].filter(d => wrapper.find(`[data-test="${d}-sheet"]`).exists());

describe('the device prompts on the governance pages', () => {
  it.each([
    [WalletType.Ledger, 'ledger'],
    [WalletType.Keystone, 'keystone'],
    [WalletType.Trezor, 'trezor'],
  ])('hosts the %s prompt for that device only', (type, device) => {
    expect(sheets(mountAs({ id: 1, type }))).toEqual([device]);
  });

  it('hosts none for a software wallet, or with no wallet logged in', () => {
    expect(sheets(mountAs({ id: 1, type: WalletType.Normal, encryptedPrivateKey: 'x' }))).toEqual([]);
    expect(sheets(mountAs(null))).toEqual([]);
  });
});
