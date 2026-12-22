// Paying a card order's delivery fee: the details are read as the modal opens and the payment is
// confirmed in the sign section, which a password wallet slides ("Slide to pay").
import * as Vue from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  signSection: null as null | { label: string; slideLabel?: string; disabled: boolean },
}));

vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => ({ default: { render(this: { $slots: { default?: () => Vue.VNode[] } }) { return Vue.h('div', this.$slots.default?.()); } } }));
vi.mock('@/shared/components/iso/IsoScene.vue', () => ({ default: { render: () => Vue.h('div') } }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({ default: { render(this: { $slots: { default?: () => Vue.VNode[] } }) { return Vue.h('button', this.$slots.default?.()); } } }));
vi.mock('./card-order-steps/DeliveryFeePanel.vue', () => ({ default: { render: () => Vue.h('div') } }));
vi.mock('./card-order-steps/PaymentConfirmationStep.vue', () => ({ default: { render: () => Vue.h('div') } }));
vi.mock('../ui/CardSignSection.vue', () => ({ default: {
  props: ['label', 'slideLabel', 'prepare', 'disabled'],
  setup(props: { label: string; slideLabel?: string; disabled: boolean }, { expose }: { expose: (exposed: Record<string, unknown>) => void }) {
    state.signSection = props;
    expose({ reset: vi.fn() });
    return () => Vue.h('div', { 'data-sign-section': '' });
  },
} }));
vi.mock('@/stores/modules/card', () => ({ default: {
  getDeliveryPayment: vi.fn(async () => ({
    status: 'pending', deposit_address: 'card-address', amount_ada: '30', amount_eur: '12', expires_at: null,
  })),
  rememberFeePayment: vi.fn(async () => undefined),
} }));
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { baseAddress: 'own', network: 'Mainnet' }, utxos: [] } }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn() } }));
vi.mock('@/api/nexus-tx-api', () => ({
  nexusTxApi: {}, walletUtxosToNexusInputs: vi.fn(), txOutToNexusOutput: vi.fn(), requiredAssetsFromOutputs: vi.fn(),
}));
vi.mock('@/modules/wallet/utils/cardDepositAddress', () => ({ isCardDepositAddress: () => true, networkIdOfAddress: () => 1 }));

import PayOrderModalSfc from './PayOrderModal.vue';

const PayOrderModal = PayOrderModalSfc as unknown as Parameters<typeof mount>[0];

afterEach(() => {
  state.signSection = null;
});

describe('PayOrderModal sign section', () => {
  it('opts in to slide to confirm with "Slide to pay", the button label kept for the other signers', async () => {
    const wrapper = mount(PayOrderModal, { props: { open: true, orderUuid: 'order-1' } });
    await flushPromises();
    expect(wrapper.find('[data-sign-section]').exists()).toBe(true);
    expect(state.signSection?.label).toBe('card.confirmPayment');
    expect(state.signSection?.slideLabel).toBe('slideConfirm.pay');
    expect(state.signSection?.disabled).toBe(false);
    wrapper.unmount();
  });
});
