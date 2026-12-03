// The optional CIP-0146 registration dialog: a wallet with no field to fill (a Ledger) can sign
// straight away, with the USB / Bluetooth choice the other signing dialogs offer.
import { describe, expect, it, vi } from 'vitest';
import { computed, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { createVuetify } from 'vuetify';
import { WalletType } from '@/models/types';

const mocks = vi.hoisted(() => ({ handleSign: vi.fn(async () => undefined) }));

vi.mock('@/shared/composables/useTransactionSigning', () => ({
  useTransactionSigning: () => ({
    loading: ref(false),
    spendingPassword: ref(''),
    isSubmit: ref(false),
    passwordRules: [],
    isPrfWallet: ref(false),
    valid: ref(true),
    isBT: ref(false),
    isBTSupported: computed(() => true),
    handleSign: mocks.handleSign,
    resetState: vi.fn(),
    handlePassKeySuccess: vi.fn(),
    handlePassKeyError: vi.fn(),
    handlePassKeyAuthSuccess: vi.fn(),
    handlePassKeyAuthError: vi.fn(),
    setPasswordFieldRef: vi.fn(),
  }),
}));
vi.mock('@/stores/walletStore', async () => ({
  walletStore: (await import('vue')).reactive({
    loggedWallet: { id: 9, type: 'Ledger', btSupported: true },
    keys: { payment: [{ address: 'addr_test1qtest' }] },
    utxos: [],
  }),
}));
vi.mock('@/stores/networkStore', () => ({ networkStore: { epochParams: {}, tip: {} } }));
vi.mock('./registrationTx', () => ({ buildRegistrationTx: vi.fn(async () => ({ body: { fee: 180_000n } })) }));

import RegistrationDialog from './RegistrationDialog.vue';

const vuetify = createVuetify();

function render() {
  return mount(RegistrationDialog, {
    props: { isOpen: true, scripts: { payment: {}, stake: {} } as never },
    global: {
      plugins: [vuetify],
      mocks: { $t: (key: string) => key },
      stubs: { BaseDialog: { template: '<div><slot /></div>' } },
    },
  });
}

describe('the registration dialog', () => {
  it('lets a Ledger wallet sign at once, with the USB / Bluetooth choice', async () => {
    expect(WalletType.Ledger).toBe('Ledger');
    const wrapper = render();
    await flushPromises();
    const sign = wrapper.find('[data-test="create-registration-sign"]');
    expect(sign.exists()).toBe(true);
    // Enabled is no attribute, or "false" (GButton passes its prop through).
    expect([undefined, 'false']).toContain(sign.attributes('disabled'));
    expect(wrapper.text()).toContain('wallet.usb');
    expect(wrapper.text()).toContain('wallet.bluetooth');
    await sign.trigger('click');
    expect(mocks.handleSign).toHaveBeenCalledTimes(1);
  });
});
