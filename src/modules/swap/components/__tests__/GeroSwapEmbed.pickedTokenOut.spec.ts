import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import { ref } from 'vue';

// Same module stand-ins as GeroSwapEmbed.spec.ts. This file is separate because it defines a
// real <gero-swap> custom element: Vue then sets `tokenOut` as a PROPERTY (as in the
// extension), where GeroSwapEmbed.spec.ts, with no element defined, sees attributes.
vi.mock('@/modules/market/composables/useMarketData', () => ({
  getTokenByUnit: () => undefined,
  getTokenImage: () => '',
  marketTokensRef: ref([]),
}));
vi.mock('../../composables/useNativeSwapSigner', () => ({
  useNativeSwapSigner: () => ({
    signer: { meta: { name: 'Gero' } },
    keystone: { keystoneShow: { value: false }, keystoneType: { value: '' }, keystoneCbor: { value: '' }, onKeystoneScan: vi.fn(), cancelKeystone: vi.fn(), failKeystone: vi.fn() },
  }),
}));
vi.mock('../../composables/useSwapTokenResolver', () => ({
  useSwapTokenResolver: () => ({ resolveToken: vi.fn() }),
  buildHeldBalanceMap: () => new Map(),
}));
vi.mock('@/stores/featureFlagsStore', () => ({ featureFlagsStore: { isSwapEnabled: () => true } }));
vi.mock('@/stores/tokenMetadataStore', async () => {
  const { reactive } = await import('vue');
  const state = reactive({ tokens: {} as Record<string, unknown> });
  return { default: { state }, tokenMetadataStore: state };
});
vi.mock('@/stores/walletStore', () => ({ walletStore: { loggedWallet: { network: 'Mainnet', type: 'Normal' } } }));
vi.mock('@/chrome/messaging', () => ({ Messaging: { sendToBackgroundFromOptions: vi.fn() } }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn() } }));

import GeroSwapEmbed from '../GeroSwapEmbed.vue';
import TokenMetadataStore from '@/stores/tokenMetadataStore';

const GERO = 'policygero.token';
const NIGHT = '0691b2fecca1ac4f53cb6dfb00b7013e561d1f34403b957cbb5af1fa4e49474854';
const widgetEvent = (name: string, payload: unknown) => new CustomEvent(name, { detail: [payload] });

/** The widget's `tokenOut` as it now holds it, and every value the host gave it, in order. */
type Recorder = HTMLElement & { tokenOut?: unknown; tokenOutWrites: unknown[] };

/**
 * Stands in for the real <gero-swap>, a Vue custom element. Vue's runtime-dom sets a declared
 * prop of one (`_isVueCE` with `_def.props`) as a PROPERTY, and patchDOMProp turns undefined
 * into '' when the property held a string (runtime-dom `shouldSetAsPropForVueCE`).
 */
beforeAll(() => {
  if (customElements.get('gero-swap')) return;
  class GeroSwapStub extends HTMLElement {
    readonly _isVueCE = true;
    readonly _def = { props: { tokenIn: {}, tokenOut: {}, context: {} } };
    // runtime-core brackets a Vue custom element's patch with these.
    _beginPatch() { /* no-op */ }
    _endPatch() { /* no-op */ }
    tokenOutWrites: unknown[] = [];
    private current: unknown = undefined;
    get tokenOut() { return this.current; }
    set tokenOut(value: unknown) { this.tokenOutWrites.push(value); this.current = value; }
  }
  customElements.define('gero-swap', GeroSwapStub);
});

beforeEach(() => {
  TokenMetadataStore.state.tokens = { [GERO]: { unit: GERO, ticker: 'GERO', decimals: 6 } };
});

describe('GeroSwapEmbed keeps the Buying token the user picked', () => {
  // 2026-11-29: picking a token after the GERO default flipped the binding to undefined, Vue's
  // patchDOMProp wrote '' into the string property, and the widget took '' as "no token".
  it('echoes the pick back to the widget and never writes an empty token', async () => {
    const wrapper = mount(GeroSwapEmbed, {});
    await wrapper.vm.$nextTick();
    const el = wrapper.find('gero-swap').element as Recorder;
    expect(el.tokenOut).toBe(GERO);

    el.dispatchEvent(widgetEvent('token-change', { tokenIn: 'lovelace', tokenOut: NIGHT }));
    await wrapper.vm.$nextTick();

    expect(el.tokenOut).toBe(NIGHT);
    expect(el.tokenOutWrites).not.toContain('');
  });

  it('keeps the bound token when a token-change carries no tokenOut', async () => {
    const wrapper = mount(GeroSwapEmbed, {});
    await wrapper.vm.$nextTick();
    const el = wrapper.find('gero-swap').element as Recorder;

    el.dispatchEvent(widgetEvent('token-change', { tokenIn: NIGHT }));
    await wrapper.vm.$nextTick();

    expect(el.tokenOut).toBe(GERO);
    expect(el.tokenOutWrites).not.toContain('');
  });

  it('a later GERO change does not replace the pick', async () => {
    const wrapper = mount(GeroSwapEmbed, {});
    await wrapper.vm.$nextTick();
    const el = wrapper.find('gero-swap').element as Recorder;
    el.dispatchEvent(widgetEvent('token-change', { tokenIn: 'lovelace', tokenOut: NIGHT }));
    await wrapper.vm.$nextTick();

    TokenMetadataStore.state.tokens = { 'policygero2.token': { unit: 'policygero2.token', ticker: 'GERO', decimals: 6 } };
    await new Promise((resolve) => setTimeout(resolve, 260)); // scheduleCatalogRebuild debounces 200 ms
    await wrapper.vm.$nextTick();

    expect(el.tokenOut).toBe(NIGHT);
  });
});
