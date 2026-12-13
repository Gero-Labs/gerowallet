import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount, RouterLinkStub } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { Blockchain, WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import type { Cardano } from '@cardano-sdk/core';
import DelegateDialog from './DelegateDialog.vue';
import UnstakeDialog from './UnstakeDialog.vue';

enableAutoUnmount(afterEach);
const signing = vi.hoisted(() => ({ passkey: false, submitted: false, handleSign: vi.fn() }));
vi.mock('@/shared/composables/useTransactionSigning', () => ({
  useTransactionSigning: () => ({
    isPrfWallet: signing.passkey,
    isSubmit: signing.submitted,
    valid: true,
    loading: false,
    overlay: false,
    keystoneType: '',
    keystoneCbor: '',
    handleSign: signing.handleSign,
  }),
}));
vi.mock('@/services/usageCounters/trackUsage', () => ({ trackUsage: vi.fn() }));
vi.mock('vue-router', async original => ({ ...await original<typeof import('vue-router')>(), useRouter: () => ({ push: vi.fn() }) }));

const tx = { body: { fee: 180000n } } as Cardano.Tx;
const pool = { name: 'Pool', ticker: 'TEST', pool_id_bech32: 'pool1example' };
const options = () => ({
  plugins: [createTestVuetify()],
  config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) },
  stubs: {
    BaseDialog: { template: '<div><slot /></div>' },
    TransactionAuthSection: true,
    KeystoneSignDialog: true,
    CopyButton: true,
    ExplorerLink: true,
    RouterLink: RouterLinkStub,
  },
});

describe('staking receipts', () => {
  beforeEach(() => {
    signing.passkey = false;
    signing.submitted = false;
    signing.handleSign.mockClear();
    Object.assign(walletStore, {
      loggedWallet: { type: WalletType.Normal, chain: Blockchain.CARDANO, network: 'preprod' },
      account: { controlled_amount: '12480520000', withdrawable_amount: '0' },
    });
  });

  it('keeps the delegation action out of the form until the transaction exists', async () => {
    const wrapper = mount(DelegateDialog, { props: { isOpen: true, pool }, global: options() });
    expect(wrapper.find('form').exists()).toBe(false);
    await wrapper.setProps({ tx });
    const action = wrapper.get('form button');
    expect(action.text()).toBe('staking.signAndDelegate');
    await action.trigger('click');
    expect(signing.handleSign).toHaveBeenCalledTimes(1);
  });

  it('keeps the single submit action for a signed unstake', () => {
    signing.submitted = true;
    const wrapper = mount(UnstakeDialog, { props: { isOpen: true, tx }, global: options() });
    expect(wrapper.findAll('form button')).toHaveLength(1);
    expect(wrapper.get('form button').text()).toBe('staking.submitTransaction');
  });

  it('leaves passkey actions to the authentication section', () => {
    signing.passkey = true;
    const wrapper = mount(DelegateDialog, { props: { isOpen: true, pool, tx }, global: options() });
    expect(wrapper.find('transaction-auth-section-stub').exists()).toBe(true);
    expect(wrapper.find('form button').exists()).toBe(false);
  });

  it('only offers governance when pending rewards block unstaking', () => {
    Object.assign(walletStore.account!, { withdrawable_amount: '4000000', drep_id: null });
    const wrapper = mount(UnstakeDialog, { props: { isOpen: true, tx }, global: options() });
    expect(wrapper.get('[aria-current="step"]').text()).toContain('staking.voteSet');
    expect(wrapper.find('form').exists()).toBe(false);
    expect(wrapper.get('button').text()).toBe('staking.voteSet');
  });
});
