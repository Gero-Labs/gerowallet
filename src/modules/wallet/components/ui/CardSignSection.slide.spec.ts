// A card payment's slide to confirm: a host opts in with `slideLabel` (the top-up and the
// delivery fee do; the swap's merge does not), and only a spending-password wallet gets the
// slide. Enter on it is the keyboard equivalent, and it runs the same confirm() the button runs:
// prepare, then sign. PassKey, Google and hardware wallets, and the Submit of a transaction
// already signed, keep the button.
import * as Vue from 'vue';
import { createTestVuetify } from '@test/helpers/vuetify';
import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const signing = vi.hoisted(() => ({
  options: null as null | { onSuccess?: (txId: string) => void },
  loading: null as null | { value: boolean },
  isSubmit: null as null | { value: boolean },
  isPrfWallet: false,
  /** What handleSign does, per test. */
  sign: (async () => undefined) as () => Promise<void>,
  handleSign: null as null | ReturnType<typeof vi.fn>,
}));

vi.mock('@/shared/composables/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${Object.values(params).join(',')}` : key) }),
}));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), fireSuccess: vi.fn() } }));
vi.mock('@/stores/walletStore', async () => {
  const { reactive } = await import('vue');
  return { walletStore: reactive({ loggedWallet: { type: 'Normal' } as Record<string, unknown> }) };
});
vi.mock('@/shared/composables/useTransactionSigning', async () => {
  const { ref, computed } = await import('vue');
  return {
    useTransactionSigning: (options: NonNullable<typeof signing.options>) => {
      signing.options = options;
      signing.loading = ref(false);
      signing.isSubmit = ref(false);
      signing.handleSign = vi.fn(() => signing.sign());
      return {
        loading: signing.loading, spendingPassword: ref(''), isSubmit: signing.isSubmit, isBT: ref(false),
        isPrfWallet: ref(signing.isPrfWallet), isBTSupported: ref(false), passwordRules: [], privateKeyBytes: ref(null),
        overlay: ref(false), keystoneType: ref(''), keystoneCbor: ref(''), requiresRemoteForSend: computed(() => false),
        handleSign: signing.handleSign, captureAuthorization: () => () => true, resetState: vi.fn(),
        handlePassKeyError: vi.fn(), handlePassKeyAuthError: vi.fn(), setPasswordFieldRef: vi.fn(),
        onKeystoneScan: vi.fn(), onKeystoneError: vi.fn(), onKeystoneProgress: vi.fn(),
      };
    },
  };
});
vi.mock('@/shared/components/TransactionAuthSection.vue', () => ({
  default: { name: 'TransactionAuthSection', props: ['isPrfWallet', 'isSigned'], render: () => Vue.h('div') },
}));
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => ({ default: { render: () => Vue.h('div') } }));
vi.mock('@/shared/components/GButton/GButton.vue', () => ({ default: {
  props: ['disabled', 'loading', 'tier', 'block'],
  emits: ['click'],
  render(this: { disabled?: boolean; $slots: { default?: () => Vue.VNode[] }; $emit: (event: string) => void }) {
    return Vue.h('button', { 'data-test': 'card-sign-button', disabled: this.disabled, onClick: () => this.$emit('click') }, this.$slots.default?.());
  },
} }));

import CardSignSectionSfc from './CardSignSection.vue';
import { walletStore } from '@/stores/walletStore';
import snackbar from '@/plugins/snackbar';

const CardSignSection = CardSignSectionSfc as unknown as Parameters<typeof mount>[0];
const TX = { id: 'tx' };

enableAutoUnmount(afterEach);

function render(props: Record<string, unknown> = {}, prepare = vi.fn().mockResolvedValue(TX)) {
  const wrapper = mount(CardSignSection, {
    props: { label: 'card.confirmPayment', slideLabel: 'slideConfirm.pay', prepare, ...props },
    global: { plugins: [createTestVuetify()] },
    attachTo: document.body,
  });
  return { wrapper, prepare };
}

const slide = (wrapper: VueWrapper) => wrapper.get('[data-test="card-sign-slide"]');
const button = (wrapper: VueWrapper) => wrapper.find('[data-test="card-sign-button"]');
async function typePassword(wrapper: VueWrapper, value = 'secret') {
  wrapper.findComponent({ name: 'TransactionAuthSection' }).vm.$emit('update:password', value);
  await flushPromises();
}
async function slideToPay(wrapper: VueWrapper) {
  await slide(wrapper).trigger('keydown', { key: 'Enter' });
  await flushPromises();
}

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('CardSignSection slide to pay', () => {
  beforeEach(() => {
    signing.isPrfWallet = false;
    signing.sign = async () => undefined;
    walletStore.loggedWallet = { type: 'Normal' } as never;
    vi.clearAllMocks();
  });

  it('is the confirm control of a password wallet, held until the password is typed', async () => {
    const { wrapper, prepare } = render();
    expect(button(wrapper).exists()).toBe(false);
    expect(slide(wrapper).attributes('role')).toBe('slider');
    expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.pay');
    expect(slide(wrapper).attributes('aria-disabled')).toBe('true');
    await slideToPay(wrapper);
    expect(prepare).not.toHaveBeenCalled();

    await typePassword(wrapper);
    expect(slide(wrapper).attributes('aria-disabled')).toBeUndefined();
    // A click is not a slide.
    await slide(wrapper).trigger('click');
    await flushPromises();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('Enter runs the same confirm as the button: prepare, then sign', async () => {
    const slid = render();
    await typePassword(slid.wrapper);
    await slideToPay(slid.wrapper);
    expect(slid.prepare).toHaveBeenCalledTimes(1);
    expect(signing.handleSign).toHaveBeenCalledTimes(1);

    // The same section without the opt-in (as SwapMergeDialog has it): the button, and the same calls.
    const tapped = render({ slideLabel: undefined });
    await typePassword(tapped.wrapper);
    expect(tapped.wrapper.find('[role="slider"]').exists()).toBe(false);
    expect(button(tapped.wrapper).text()).toBe('card.confirmPayment');
    await button(tapped.wrapper).trigger('click');
    await flushPromises();
    expect(tapped.prepare).toHaveBeenCalledTimes(1);
    expect(signing.handleSign).toHaveBeenCalledTimes(1);
  });

  it('is pending while it builds and signs, holds at its check once sent, and never pays twice', async () => {
    const build = deferred();
    const signed = deferred();
    const prepare = vi.fn(() => build.promise.then(() => TX));
    signing.sign = async () => {
      signing.loading!.value = true;
      await signed.promise;
      signing.options?.onSuccess?.('tx-id');
      signing.loading!.value = false;
    };
    const { wrapper } = render({}, prepare);
    await typePassword(wrapper);
    await slideToPay(wrapper);

    // Building: pending already, and a second press does nothing.
    expect(slide(wrapper).attributes('aria-busy')).toBe('true');
    expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.sending');
    await slideToPay(wrapper);
    build.resolve();
    await flushPromises();
    // Signing: still pending.
    expect(slide(wrapper).attributes('aria-busy')).toBe('true');
    await slideToPay(wrapper);

    signed.resolve();
    await flushPromises();
    expect(wrapper.emitted('submitted')).toEqual([['tx-id']]);
    expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.sent');
    expect(slide(wrapper).attributes('aria-disabled')).toBe('true');
    await typePassword(wrapper);
    await slideToPay(wrapper);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(signing.handleSign).toHaveBeenCalledTimes(1);
  });

  it('after a failed attempt it offers to slide again, which prepares and signs again', async () => {
    const prepare = vi.fn().mockRejectedValueOnce(new Error('card.paymentDetailsRefreshed')).mockResolvedValue(TX);
    const { wrapper } = render({}, prepare);
    await typePassword(wrapper);
    await slideToPay(wrapper);

    expect(snackbar.setError).toHaveBeenCalledWith('card.paymentDetailsRefreshed');
    expect(signing.handleSign).not.toHaveBeenCalled();
    expect(slide(wrapper).attributes('aria-label')).toBe('slideConfirm.tryAgain');
    expect(slide(wrapper).attributes('aria-disabled')).toBeUndefined();

    await slideToPay(wrapper);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(signing.handleSign).toHaveBeenCalledTimes(1);
  });

  it('hands a signed transaction to the Submit button, not to the slide', async () => {
    signing.sign = async () => {
      // Signed with auto-submit off: the user submits it.
      signing.isSubmit!.value = true;
    };
    const { wrapper } = render();
    await typePassword(wrapper);
    await slideToPay(wrapper);
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    expect(button(wrapper).text()).toBe('card.submitTransaction');
    expect(wrapper.text()).toContain('card.transactionSigned');
  });

  it('a Google wallet slides with nothing to type: the unlocked session signs', async () => {
    walletStore.loggedWallet = { type: 'Google' } as never;
    const { wrapper, prepare } = render();
    expect(button(wrapper).exists()).toBe(false);
    expect(wrapper.get('[role="slider"]').attributes('aria-disabled')).toBeUndefined();
    await slideToPay(wrapper);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(signing.handleSign).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a hardware wallet keeps its button: the device confirms', 'Ledger'],
  ])('%s', async (_name, type) => {
    walletStore.loggedWallet = { type } as never;
    const { wrapper, prepare } = render();
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    expect(button(wrapper).text()).toBe('card.confirmPayment');
    await button(wrapper).trigger('click');
    await flushPromises();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(signing.handleSign).toHaveBeenCalledTimes(1);
  });

  it('a PassKey wallet keeps its PassKey button and gets no slide', () => {
    signing.isPrfWallet = true;
    const { wrapper } = render();
    expect(wrapper.find('[role="slider"]').exists()).toBe(false);
    expect(button(wrapper).exists()).toBe(false);
    // The PassKey button is TransactionAuthSection's.
    expect(wrapper.findComponent({ name: 'TransactionAuthSection' }).props('isPrfWallet')).toBe(true);
  });
});
