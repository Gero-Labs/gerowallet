import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { I18nTStub } from '@test/helpers/i18nT';
import { createTestVuetify } from '@test/helpers/vuetify';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import StepCreateConfirm from './StepCreateConfirm.vue';
import networks, { type NetworkInfo } from '@/utils/networks';
import { Blockchain, Network, WalletType } from '@/models/types';
import { deriveAccountXpubsFromMnemonic } from '@/shared/utils/softwareAccounts';

const { createNewWallet, addAccounts, sendToBackground, setOwnershipEnabled, registerPrf } = vi.hoisted(() => ({
  createNewWallet: vi.fn(),
  addAccounts: vi.fn(async () => []),
  sendToBackground: vi.fn(async () => ({})),
  setOwnershipEnabled: vi.fn(async () => {}),
  registerPrf: vi.fn(async () => ({
    credentialId: 'synthetic-credential', prfEnabled: true,
    prfOutput: new Uint8Array(32).fill(7).buffer, transports: ['internal'],
  })),
}));

vi.mock('@/db/gero-db', () => ({ getNextWalletId: async () => 7 }));
vi.mock('@/shared/utils/webauthn-prf', () => ({
  registerWebAuthnCredentialWithPrf: registerPrf,
  PrfUnsupportedError: class extends Error {},
}));
vi.mock('@/chains/cardano/ownership/preference', () => ({ setOwnershipEnabled }));
vi.mock('@/stores/geroStore', () => ({ default: { createNewWallet, addAccounts } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: sendToBackground } }));
vi.mock('@/plugins/i18n', () => ({ default: { t: (key: string) => key, tc: (key: string, count: number) => `${key}:${count}` } }));

const cardano = networks.resolveNetwork(Blockchain.CARDANO, Network.PREPROD);
const bitcoin = networks.resolveNetwork(Blockchain.BITCOIN, Network.TESTNET);
const setError = vi.fn();

/** The wallet gero-db would store: account #0 of the phrase it was given, or of its own. */
const storedWallet = (publicKey?: string) => async (...args: unknown[]) => {
  const [mnemonic, chain, network] = [args[3] as string | null, args[5] as string, args[6] as string];
  const options = args[8] as { usePrf?: boolean; bip39Passphrase?: string };
  const passphrase = options?.bip39Passphrase;
  const own = mnemonic ? (await deriveAccountXpubsFromMnemonic(mnemonic, [0], { chain, network, ...(passphrase ? { passphrase } : {}) }))[0].publicKey : 'xpub-generated-inside';
  return { id: 7, publicKey: publicKey ?? own, chain, type: WalletType.Normal, encryptionMethod: options.usePrf ? 'prf' : 'password' };
};

type CreateProps = { network: NetworkInfo; accountCount?: number };
const render = (props: CreateProps, securityMethod: 'password' | 'prf' = 'password') =>
  mount(StepCreateConfirm, {
    props: { securityMethod, name: 'Daily', ...props },
    global: {
      plugins: [createTestVuetify()],
      components: { 'i18n-t': I18nTStub },
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key, $router: { push: vi.fn(async () => {}) }, $snackbar: { setError } }) },
    },
  });

const create = async (props: CreateProps, method: 'password' | 'prf' = 'password') => {
  const wrapper = render(props, method);
  for (const input of wrapper.findAll('input[type=password]')) await input.setValue('Valid-Pass-123!');
  for (const box of wrapper.findAll('form input[type=checkbox]')) await box.setValue(true);
  const button = wrapper.find('button.step-next');
  await vi.waitFor(() => expect(button.attributes('disabled')).toBeUndefined());
  await button.trigger('click');
  await vi.waitFor(() => expect(sendToBackground).toHaveBeenCalled());
  await flushPromises();
  return wrapper;
};

beforeEach(() => {
  vi.clearAllMocks();
  createNewWallet.mockImplementation(storedWallet());
});

describe('wallet creation is independent of ownership proofs', () => {
  it.each(['password', 'prf'] as const)('keeps proof setup out of a new %s wallet', async (method) => {
    const wrapper = await create({ network: cardano }, method);
    try {
      expect(wrapper.find('[role=switch]').exists()).toBe(false);
      expect(wrapper.text()).toContain(method === 'prf' ? 'welcome.understandPrfRecovery' : 'welcome.understandPasswordRecovery');
      if (method === 'prf') expect(wrapper.text()).not.toContain('welcome.understandPasswordRecovery');
      expect(wrapper.text()).not.toContain('settings.ownership.title');
      expect(setOwnershipEnabled).not.toHaveBeenCalled();
      expect(wrapper.emitted('created')).toHaveLength(1);
    } finally { wrapper.unmount(); }
  });

  it.each(['password', 'prf'] as const)('never enables proofs when creating multiple %s accounts', async (method) => {
    const wrapper = await create({ network: cardano, accountCount: 2 }, method);
    try {
      expect(setOwnershipEnabled).not.toHaveBeenCalled();
      expect(sendToBackground).toHaveBeenCalledTimes(1);
      expect(addAccounts).toHaveBeenCalledOnce();
      if (method === 'prf') {
        expect(registerPrf).toHaveBeenCalledExactlyOnceWith('7', 'Daily');
        const { prfOutput } = await registerPrf.mock.results[0]!.value;
        expect(new Uint8Array(prfOutput).every(byte => byte === 0)).toBe(true);
      }
    } finally { wrapper.unmount(); }
  });

  it('does not save a preference when PassKey registration is cancelled', async () => {
    registerPrf.mockRejectedValueOnce(new DOMException('cancelled', 'NotAllowedError'));
    const wrapper = render({ network: cardano }, 'prf');
    try {
      for (const box of wrapper.findAll('form input[type=checkbox]')) await box.setValue(true);
      const button = wrapper.get('button.step-next');
      await vi.waitFor(() => expect(button.attributes('disabled')).toBeUndefined());
      await button.trigger('click');
      await vi.waitFor(() => expect(registerPrf).toHaveBeenCalledOnce());
      await flushPromises();
      expect(createNewWallet).not.toHaveBeenCalled();
      expect(setOwnershipEnabled).not.toHaveBeenCalled();
      expect(sendToBackground).not.toHaveBeenCalled();
    } finally { wrapper.unmount(); }
  });

  it.each(['password', 'prf'] as const)('hides the switch for non-Cardano %s wallets', (method) => {
    const wrapper = render({ network: bitcoin }, method);
    try {
      expect(wrapper.find('[role=switch]').exists()).toBe(false);
      expect(wrapper.text()).not.toContain('settings.ownership.title');
    } finally { wrapper.unmount(); }
  });
});

describe('creating a wallet with several accounts', () => {
  it('reads every account from the phrase it hands gero-db, as a new phrase, and adds the others before login', async () => {
    const wrapper = await create({ network: cardano, accountCount: 3 });
    try {
      const [, , , mnemonic, , , , , options] = createNewWallet.mock.calls[0];
      expect((mnemonic as string).split(' ')).toHaveLength(24);
      expect(options).toMatchObject({ generatedMnemonic: true });

      const [, one, two] = await deriveAccountXpubsFromMnemonic(mnemonic as string, [0, 1, 2]);
      expect(addAccounts).toHaveBeenCalledWith(7, [
        { name: 'accounts.label', publicKey: one.publicKey, accountIndex: 1 },
        { name: 'accounts.label', publicKey: two.publicKey, accountIndex: 2 },
      ]);
      expect(addAccounts.mock.invocationCallOrder[0]).toBeLessThan(sendToBackground.mock.invocationCallOrder[0]);
      expect(setError).not.toHaveBeenCalled();
    } finally { wrapper.unmount(); }
  });

  it('reads Bitcoin accounts as Bitcoin xpubs', async () => {
    const wrapper = await create({ network: bitcoin, accountCount: 2 });
    try {
      const mnemonic = createNewWallet.mock.calls[0][3] as string;
      const [, one] = await deriveAccountXpubsFromMnemonic(mnemonic, [0, 1], { chain: Blockchain.BITCOIN, network: Network.TESTNET });
      expect(addAccounts).toHaveBeenCalledWith(7, [{ name: 'accounts.label', publicKey: one.publicKey, accountIndex: 1 }]);
    } finally { wrapper.unmount(); }
  });

  it('makes a Bitcoin wallet with the passphrase typed under Advanced, and reads its accounts with it', async () => {
    const wrapper = render({ network: bitcoin, accountCount: 2 });
    try {
      await wrapper.get('[data-test="passphrase-toggle"]').trigger('click');
      await wrapper.get('[data-test="passphrase-input"] input').setValue('TREZOR');
      await flushPromises();
      await wrapper.get('[data-test="passphrase-repeat"] input').setValue('TREZOR');
      await wrapper.get('[data-test="passphrase-ack"] input').setValue(true);
      for (const input of wrapper.findAll('form input[type=password]')) await input.setValue('Valid-Pass-123!');
      for (const box of wrapper.findAll('form input[type=checkbox]')) await box.setValue(true);
      const button = wrapper.get('button.step-next');
      await vi.waitFor(() => expect(button.attributes('disabled')).toBeUndefined());
      await button.trigger('click');
      await vi.waitFor(() => expect(sendToBackground).toHaveBeenCalled());
      await flushPromises();

      const [, , , mnemonic, , , , , options] = createNewWallet.mock.calls[0];
      expect(options).toMatchObject({ bip39Passphrase: 'TREZOR', generatedMnemonic: true });
      const chain = { chain: Blockchain.BITCOIN, network: Network.TESTNET };
      const [, one] = await deriveAccountXpubsFromMnemonic(mnemonic as string, [0, 1], { ...chain, passphrase: 'TREZOR' });
      const [, plain] = await deriveAccountXpubsFromMnemonic(mnemonic as string, [0, 1], chain);
      expect(addAccounts).toHaveBeenCalledWith(7, [{ name: 'accounts.label', publicKey: one.publicKey, accountIndex: 1 }]);
      expect(one.publicKey).not.toBe(plain.publicKey);
    } finally { wrapper.unmount(); }
  });

  it('keeps Create off until the passphrase is typed twice and its loss acknowledged', async () => {
    const wrapper = render({ network: bitcoin });
    try {
      for (const input of wrapper.findAll('form input[type=password]')) await input.setValue('Valid-Pass-123!');
      for (const box of wrapper.findAll('form input[type=checkbox]')) await box.setValue(true);
      const button = wrapper.get('button.step-next');
      await vi.waitFor(() => expect(button.attributes('disabled')).toBeUndefined());

      await wrapper.get('[data-test="passphrase-toggle"]').trigger('click');
      await wrapper.get('[data-test="passphrase-input"] input').setValue('TREZOR');
      await flushPromises();
      expect(button.attributes('disabled')).toBeDefined();
    } finally { wrapper.unmount(); }
  });

  it.each(['password', 'prf'] as const)('offers no passphrase on a Cardano %s wallet, and passes none', async (method) => {
    const wrapper = await create({ network: cardano }, method);
    try {
      expect(wrapper.find('[data-test="passphrase-toggle"]').exists()).toBe(false);
      expect((createNewWallet.mock.calls[0][8] as { bip39Passphrase?: string } | undefined)?.bip39Passphrase).toBeUndefined();
    } finally { wrapper.unmount(); }
  });

  it('leaves one account exactly as before: gero-db makes the phrase, nothing else is added', async () => {
    const wrapper = await create({ network: cardano });
    try {
      const [, , , mnemonic, , , , , options] = createNewWallet.mock.calls[0];
      expect(mnemonic).toBeNull();
      expect((options as { generatedMnemonic?: boolean } | undefined)?.generatedMnemonic).toBeUndefined();
      expect(addAccounts).not.toHaveBeenCalled();
    } finally { wrapper.unmount(); }
  });

  it('adds nothing when the stored account #0 is not the one read from the phrase, and still logs in', async () => {
    createNewWallet.mockImplementation(storedWallet('xpub-someone-else'));
    const wrapper = await create({ network: cardano, accountCount: 3 });
    try {
      expect(addAccounts).not.toHaveBeenCalled();
      expect(setError).toHaveBeenCalledWith('accounts.addLaterCreate');
      expect(sendToBackground).toHaveBeenCalled();
    } finally { wrapper.unmount(); }
  });
});
