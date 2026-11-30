import { mockGlobalProperties } from '@test/helpers/globalProperties';
import * as Vue from 'vue';
import { ref } from 'vue';
import { mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The flow's own logic around the shared signer: which Ledger transport it asks for.
// The signer and the order runner are stubbed; each is covered by its own spec.

const { signerOpts, sharedSignTx, flowSigner, wallet, clickConnect, runOrder, orderError, orderStage, releaseTransport } = vi.hoisted(() => ({
  signerOpts: { current: null as null | { getIsBT(): boolean; orderBuilder?: string; takeDeviceConnect?: unknown } },
  sharedSignTx: vi.fn(),
  flowSigner: { current: null as null | { signTx(cbor: string): Promise<string> } },
  wallet: { loggedWallet: null as null | Record<string, unknown> },
  clickConnect: { start: vi.fn(), take: vi.fn(), release: vi.fn() },
  runOrder: vi.fn(),
  orderError: { current: null as null | { reason: string; message: string; correlationId: string | null } },
  orderStage: { current: 'idle' },
  releaseTransport: vi.fn(),
}));

vi.mock('@/shared/composables/ledgerClickConnect', () => ({ createLedgerClickConnect: () => clickConnect }));
vi.mock('@/shared/utils/ledger', () => ({ default: { releaseTransport: (...a: unknown[]) => releaseTransport(...a) } }));

vi.mock('@/modules/swap/composables/useNativeSwapSigner', () => ({
  useNativeSwapSigner: (opts: { getIsBT(): boolean; orderBuilder?: string }) => {
    signerOpts.current = opts;
    return {
      signer: { signTx: sharedSignTx },
      keystone: {
        keystoneShow: ref(false),
        keystoneType: ref(''),
        keystoneCbor: ref(''),
        onKeystoneScan: vi.fn(),
        cancelKeystone: vi.fn(),
        failKeystone: vi.fn(),
      },
    };
  },
}));
vi.mock('../composables/useRealFiOrder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../composables/useRealFiOrder')>()),
  useRealFiOrder: (signer: { signTx(cbor: string): Promise<string> }) => {
    flowSigner.current = signer;
    const failed = orderError.current;
    return { stage: ref(failed ? 'error' : orderStage.current), kind: ref(null), error: ref(failed), run: runOrder, reset: vi.fn() };
  },
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: wallet }));
vi.mock('@/plugins/snackbar', () => ({ default: { fireSuccess: vi.fn(), setError: vi.fn() } }));
vi.mock('@/plugins/i18n', () => ({ default: { locale: 'en-US', t: (k: string) => k } }));

// Render functions, not templates: vi.mock output is not compiled. Hoisted because
// the component import below is.
const { slotDiv } = vi.hoisted(() => ({
  slotDiv: (name: string, props: string[] = []) => ({
    __esModule: true,
    default: {
      name,
      props,
      render(this: {
    $slots: Vue.Slots;
    title?: string;
}) {
    return Vue.h('div', { 'data-title': this.title }, this.$slots['default']?.());
},
    },
  }),
}));
vi.mock('@/shared/dialogs/BaseDialog.vue', () => slotDiv('BaseDialog', ['title']));
vi.mock('@/shared/dialogs/KeystoneSignDialog.vue', () => slotDiv('KeystoneSignDialog'));
vi.mock('@/shared/components/PassKeyAuthButton.vue', () => slotDiv('PassKeyAuthButton'));

const { SigningCancelled } = await import('../composables/useRealFiOrder');
import FlowSfc from './RealFiOrderFlow.vue';

const Flow = FlowSfc as unknown as Parameters<typeof mount>[0];

function mountFlow() {
  return mount(Flow, { global: { config: { globalProperties: mockGlobalProperties({ $t: (key: string) => key }) }, stubs: {
      'v-card-text': { template: '<div><slot /></div>' },
      'v-progress-linear': true,
      'v-text-field': true,
      'v-btn': { emits: ['click'], template: '<button @click="$emit(\'click\')"><slot /></button>' },
    } } });
}

type VueWrapper = ReturnType<typeof mountFlow>;

const transportPrompt = (w: VueWrapper) => w.find('[data-title="realfi.order.ledgerTransport"]');

function button(w: VueWrapper, label: string) {
  const found = w.findAll('button').find((b) => b.text() === label);
  if (!found) throw new Error(`no button labelled ${label}`);
  return found;
}

describe('RealFiOrderFlow signer', () => {
  it('signs only what pays the wallet or a RealFi request for it', () => {
    wallet.loggedWallet = { type: 'Normal' };
    mountFlow();
    expect(signerOpts.current?.orderBuilder).toBe('realfi');
  });
});

describe('RealFiOrderFlow Ledger transport', () => {
  beforeEach(() => {
    sharedSignTx.mockReset().mockImplementation(async () => {
      return signerOpts.current?.getIsBT() ? 'signed-over-bt' : 'signed-over-usb';
    });
  });

  it('asks a Bluetooth-capable Ledger how it is connected, and USB means USB', async () => {
    wallet.loggedWallet = { type: 'Ledger', btSupported: true };
    const w = mountFlow();

    const signing = flowSigner.current!.signTx('84a0');
    await w.vm.$nextTick();
    expect(transportPrompt(w).exists()).toBe(true);
    expect(sharedSignTx).not.toHaveBeenCalled();

    await button(w, 'governance.usb').trigger('click');

    await expect(signing).resolves.toBe('signed-over-usb');
  });

  it('uses Bluetooth only when the user picks it', async () => {
    wallet.loggedWallet = { type: 'Ledger', btSupported: true };
    const w = mountFlow();

    const signing = flowSigner.current!.signTx('84a0');
    await w.vm.$nextTick();
    await button(w, 'governance.bluetooth').trigger('click');

    await expect(signing).resolves.toBe('signed-over-bt');
  });

  it('goes straight to USB for a Ledger without Bluetooth', async () => {
    wallet.loggedWallet = { type: 'Ledger', btSupported: false };
    const w = mountFlow();

    await expect(flowSigner.current!.signTx('84a0')).resolves.toBe('signed-over-usb');
    expect(transportPrompt(w).exists()).toBe(false);
  });

  it('does not ask other wallet types', async () => {
    wallet.loggedWallet = { type: 'Normal', btSupported: true };
    const w = mountFlow();

    await flowSigner.current!.signTx('84a0');
    expect(transportPrompt(w).exists()).toBe(false);
  });

  it('treats closing the question as a change of mind', async () => {
    wallet.loggedWallet = { type: 'Ledger', btSupported: true };
    const w = mountFlow();

    const signing = flowSigner.current!.signTx('84a0');
    await w.vm.$nextTick();
    w.findComponent({ name: 'BaseDialog' }).vm.$emit('close');

    await expect(signing).rejects.toBeInstanceOf(SigningCancelled);
    expect(sharedSignTx).not.toHaveBeenCalled();
  });
});

describe('RealFiOrderFlow Ledger click', () => {
  beforeEach(() => {
    clickConnect.start.mockReset();
    clickConnect.take.mockReset();
    clickConnect.release.mockReset();
    releaseTransport.mockReset().mockResolvedValue(undefined);
    runOrder.mockReset().mockResolvedValue(null);
    orderError.current = null;
    orderStage.current = 'idle';
  });

  it('opens a USB Ledger on the click that places the order, before the order is built', async () => {
    wallet.loggedWallet = { type: 'Ledger', btSupported: false };
    const w = mountFlow();
    expect(signerOpts.current?.takeDeviceConnect).toBe(clickConnect.take);

    const placing = (w.vm as unknown as { run(req: unknown): Promise<void> }).run({ kind: 'stake', amount: '1' });
    expect(clickConnect.start).toHaveBeenCalledTimes(1);
    expect(clickConnect.start.mock.invocationCallOrder[0]).toBeLessThan(runOrder.mock.invocationCallOrder[0]);
    await placing;
  });

  it('frees the click\'s Ledger once the order attempt ends (a no-op when a signature took it)', async () => {
    wallet.loggedWallet = { type: 'Ledger', btSupported: false };
    const w = mountFlow();
    await (w.vm as unknown as { run(req: unknown): Promise<void> }).run({ kind: 'stake', amount: '1' });
    expect(clickConnect.release).toHaveBeenCalledTimes(1);
    expect(clickConnect.release.mock.invocationCallOrder[0]).toBeGreaterThan(runOrder.mock.invocationCallOrder[0]);
  });

  it('opens and frees nothing on a click made while an order is in progress', async () => {
    wallet.loggedWallet = { type: 'Ledger', btSupported: false };
    orderStage.current = 'signing';
    const w = mountFlow();
    await (w.vm as unknown as { run(req: unknown): Promise<void> }).run({ kind: 'claim' });
    expect(clickConnect.start).not.toHaveBeenCalled();
    expect(clickConnect.release).not.toHaveBeenCalled();
  });

  it('frees the Ledger when the signer refuses the order, and when the flow goes away', async () => {
    wallet.loggedWallet = { type: 'Ledger', btSupported: false };
    const { TxIntentMismatchError } = await import('@/shared/utils/txIntentGuard');
    sharedSignTx.mockReset().mockRejectedValue(new TxIntentMismatchError('refused', ['foreignOrderRecipient']));
    const w = mountFlow();

    await expect(flowSigner.current!.signTx('84a0')).rejects.toBeInstanceOf(TxIntentMismatchError);
    expect(releaseTransport).toHaveBeenCalledTimes(1);

    clickConnect.release.mockClear();
    w.unmount();
    expect(clickConnect.release).toHaveBeenCalledTimes(1);
  });

  it('shows why the Ledger could not be reached instead of a generic signing failure', () => {
    wallet.loggedWallet = { type: 'Ledger', btSupported: false };
    orderError.current = { reason: 'device-unreachable', message: 'No Ledger device found.', correlationId: null };
    const w = mountFlow();
    expect(w.text()).toContain('No Ledger device found.');
    expect(w.text()).not.toContain('realfi.order.errors.signFailed');
  });
});
