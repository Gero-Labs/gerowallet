import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, mount, RouterLinkStub } from '@vue/test-utils';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { Blockchain, WalletType } from '@/models/types';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import { governanceStore } from '@/stores/governanceStore';
import { Cardano } from '@cardano-sdk/core';
import DelegateDialog from './DelegateDialog.vue';
import UnstakeDialog from './UnstakeDialog.vue';

enableAutoUnmount(afterEach);
const signing = vi.hoisted(() => ({ passkey: false, submitted: false, handleSign: vi.fn(), onSuccess: undefined as (() => void) | undefined }));
vi.mock('@/shared/composables/useTransactionSigning', () => ({
  useTransactionSigning: (request: { onSuccess?: () => void }) => ({
    ...(signing.onSuccess = request.onSuccess, {}),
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

  // The pool counts the whole stake: locked UTxOs and unwithdrawn rewards, not only the spendable part.
  it('shows the stake-level total as the staked amount', () => {
    Object.assign(walletStore.account!, { controlled_amount_total: '12730520000' });
    const receipt = mount(DelegateDialog, { props: { isOpen: true, pool, tx }, global: options() }).get('[data-test="delegate-receipt"]');
    expect(receipt.text()).toContain('12.73K');
    expect(receipt.text()).not.toContain('12.48K');
  });

  it('names the DRep when the same transaction delegates the vote, instead of saying it is separate', () => {
    const show = (props: Record<string, unknown>) => mount(DelegateDialog, { props: { isOpen: true, pool, tx, ...props }, global: options() });
    const both = show({ vote: { id: 'drep1gero', name: 'Gero' } });
    expect(both.get('[data-test="delegate-vote-row"]').text()).toContain('Gero');
    expect(both.find('[data-test="delegate-vote-note"]').exists()).toBe(false);
    const alone = show({});
    expect(alone.find('[data-test="delegate-vote-row"]').exists()).toBe(false);
    expect(alone.find('[data-test="delegate-vote-note"]').exists()).toBe(true);
  });

  it('ends the donation promised to the previous DRep only when the vote moves too', () => {
    governanceStore.currentCompensationBps = 50;
    mount(DelegateDialog, { props: { isOpen: true, pool, tx }, global: options() });
    signing.onSuccess!();
    expect(governanceStore.currentCompensationBps).toBe(50);
    mount(DelegateDialog, { props: { isOpen: true, pool, tx, vote: { id: 'drep1gero' } }, global: options() });
    signing.onSuccess!();
    expect(governanceStore.currentCompensationBps).toBeNull();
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

  describe('the stake deposit of a delegation', () => {
    const stakeCredential = { type: Cardano.CredentialType.KeyHash, hash: 'a'.repeat(56) } as Cardano.Credential;
    const poolId = 'pool1pu5jlj4q9w9jlxeu370a3c9myx47md5j5m2str0naunn2q3lkdy' as Cardano.PoolId;
    const delegation: Cardano.Certificate = { __typename: Cardano.CertificateType.StakeDelegation, stakeCredential, poolId };
    const receiptOf = (certificates: Cardano.Certificate[]) => {
      const built = { body: { fee: 180000n, certificates } } as unknown as Cardano.Tx;
      return mount(DelegateDialog, { props: { isOpen: true, pool, tx: built }, global: options() }).get('[data-test="delegate-receipt"]');
    };

    beforeEach(() => {
      Object.assign(networkStore, { epochParams: { stakeKeyDeposit: 2_000_000 } });
    });

    // Nexus's pool-only route registers a new key with the legacy certificate, which names no deposit.
    it('counts the deposit of a legacy registration, from the protocol parameters', () => {
      const receipt = receiptOf([{ __typename: Cardano.CertificateType.StakeRegistration, stakeCredential }, delegation]);
      expect(receipt.text()).toContain('staking.depositFee');
      expect(receipt.get('.dlg-row--total').text()).toContain('2.18');
    });

    it('waits for the legacy deposit before showing the total or offering signing', async () => {
      Object.assign(networkStore, { epochParams: null });
      const certificates = [{ __typename: Cardano.CertificateType.StakeRegistration, stakeCredential }, delegation];
      const built = { body: { fee: 180000n, certificates } } as unknown as Cardano.Tx;
      const wrapper = mount(DelegateDialog, { props: { isOpen: true, pool, tx: built }, global: options() });
      expect(wrapper.get('.dlg-row--total').text()).toContain('common.loadingEllipsis');
      expect(wrapper.get('.dlg-row--total').text()).not.toContain('0.18');
      expect(wrapper.find('form').exists()).toBe(false);

      Object.assign(networkStore, { epochParams: { stakeKeyDeposit: 2_000_000 } });
      await nextTick();
      expect(wrapper.get('.dlg-row--total').text()).toContain('2.18');
      expect(wrapper.get('form button').text()).toBe('staking.signAndDelegate');
    });

    it('counts the deposit a Conway registration names', () => {
      const receipt = receiptOf([{ __typename: Cardano.CertificateType.StakeRegistrationDelegation, stakeCredential, poolId, deposit: 3_000_000n }]);
      expect(receipt.text()).toContain('staking.depositFee');
      expect(receipt.get('.dlg-row--total').text()).toContain('3.18');
    });

    it('shows no deposit when the transaction registers nothing', () => {
      const receipt = receiptOf([delegation]);
      expect(receipt.text()).not.toContain('staking.depositFee');
      expect(receipt.get('.dlg-row--total').text()).toContain('0.18');
    });
  });

  it('only offers governance when pending rewards block unstaking', () => {
    Object.assign(walletStore.account!, { withdrawable_amount: '4000000', drep_id: null });
    const wrapper = mount(UnstakeDialog, { props: { isOpen: true, tx }, global: options() });
    expect(wrapper.get('[aria-current="step"]').text()).toContain('staking.voteSet');
    expect(wrapper.find('form').exists()).toBe(false);
    expect(wrapper.get('button').text()).toBe('staking.voteSet');
  });
});
