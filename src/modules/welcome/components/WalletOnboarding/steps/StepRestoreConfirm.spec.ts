import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { I18nTStub } from '@test/helpers/i18nT';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import StepRestoreConfirm from './StepRestoreConfirm.vue';
import networks, { type NetworkInfo } from '@/utils/networks';
import { Blockchain, Network } from '@/models/types';
import { bitcoinSeedFingerprint } from '@/chains/bitcoin/bitcoinKeyManager';

vi.mock('@/stores/geroStore', () => ({ default: { createNewWallet: vi.fn(), addAccounts: vi.fn() } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn(async () => ({})) } }));
vi.mock('@/plugins/i18n', () => ({ default: { t: (key: string) => key, tc: (key: string) => key } }));

// Public BIP-39 test vector, never wallet data.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const bitcoin = networks.resolveNetwork(Blockchain.BITCOIN, Network.TESTNET);
const cardano = networks.resolveNetwork(Blockchain.CARDANO, Network.PREPROD);

const render = (network: NetworkInfo, passphrase?: string, securityMethod: 'password' | 'prf' = 'password') =>
  mount(StepRestoreConfirm, {
    props: { network, securityMethod, name: 'Daily', mnemonic: PHRASE.split(' '), ...(passphrase === undefined ? {} : { passphrase }) },
    global: {
      plugins: [createTestVuetify()],
      components: { 'i18n-t': I18nTStub },
      config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
    },
  });

describe('the passphrase fingerprint on the restore confirm step', () => {
  it.each(['password', 'prf'] as const)('shows the fingerprint the words and passphrase give (%s)', (method) => {
    const wrapper = render(bitcoin, 'TREZOR', method);
    try {
      const card = wrapper.get('[data-test="restore-fingerprint"]');
      expect(card.text()).toContain(bitcoinSeedFingerprint({ mnemonic: PHRASE, passphrase: 'TREZOR' }));
      expect(card.text()).toContain('welcome.passphraseFingerprintCheck');
    } finally { wrapper.unmount(); }
  });

  it('shows another fingerprint for a mistyped passphrase', () => {
    const wrapper = render(bitcoin, 'TREZRO');
    try {
      expect(wrapper.get('[data-test="restore-fingerprint"]').text())
        .not.toContain(bitcoinSeedFingerprint({ mnemonic: PHRASE, passphrase: 'TREZOR' }));
    } finally { wrapper.unmount(); }
  });

  it.each([
    ['a Bitcoin wallet with no passphrase', bitcoin, ''],
    ['a Bitcoin wallet with no passphrase prop', bitcoin, undefined],
    ['another chain, which never takes one', cardano, 'TREZOR'],
  ])('shows nothing for %s', (_label, network, passphrase) => {
    const wrapper = render(network, passphrase);
    try {
      expect(wrapper.find('[data-test="restore-fingerprint"]').exists()).toBe(false);
    } finally { wrapper.unmount(); }
  });
});
