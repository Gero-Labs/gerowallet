import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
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
// Reactive so a test can turn Swap off and on, which re-creates the <gero-swap> element.
const swapFlag = vi.hoisted(() => ({ state: null as null | { enabled: boolean } }));
vi.mock('@/stores/featureFlagsStore', async () => {
  const { reactive } = await import('vue');
  swapFlag.state = reactive({ enabled: true });
  return { featureFlagsStore: { isSwapEnabled: () => swapFlag.state!.enabled } };
});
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

/** The widget's tokens as it now holds them, and every value the host gave each, in order. */
type Recorder = HTMLElement & { tokenIn?: unknown; tokenOut?: unknown; tokenInWrites: unknown[]; tokenOutWrites: unknown[] };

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
    tokenInWrites: unknown[] = [];
    tokenOutWrites: unknown[] = [];
    private currentIn: unknown = undefined;
    private current: unknown = undefined;
    get tokenIn() { return this.currentIn; }
    set tokenIn(value: unknown) { this.tokenInWrites.push(value); this.currentIn = value; }
    get tokenOut() { return this.current; }
    set tokenOut(value: unknown) { this.tokenOutWrites.push(value); this.current = value; }
  }
  customElements.define('gero-swap', GeroSwapStub);
});

// Unmount each test's wrapper, or it re-renders when a later test turns Swap off.
enableAutoUnmount(afterEach);

beforeEach(() => {
  TokenMetadataStore.state.tokens = { [GERO]: { unit: GERO, ticker: 'GERO', decimals: 6 } };
  swapFlag.state!.enabled = true;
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

describe('GeroSwapEmbed never moves a bound token back to undefined', () => {
  // The same patchDOMProp hazard on the Selling side: a host that cleared tokenIn sent ''.
  it('keeps the Selling token when the host stops passing tokenIn', async () => {
    const wrapper = mount(GeroSwapEmbed, { props: { tokenIn: NIGHT } });
    await wrapper.vm.$nextTick();
    const el = wrapper.find('gero-swap').element as Recorder;
    expect(el.tokenIn).toBe(NIGHT);

    await wrapper.setProps({ tokenIn: undefined });

    expect(el.tokenIn).toBe(NIGHT);
    expect(el.tokenInWrites).not.toContain('');
  });

  it('keeps the Buying token when the host stops passing tokenOut', async () => {
    const wrapper = mount(GeroSwapEmbed, { props: { tokenOut: NIGHT } });
    await wrapper.vm.$nextTick();
    const el = wrapper.find('gero-swap').element as Recorder;

    await wrapper.setProps({ tokenOut: undefined });

    expect(el.tokenOut).toBe(NIGHT);
    expect(el.tokenOutWrites).not.toContain('');
  });

  it('keeps the bound Selling token when a token-change carries no tokenIn', async () => {
    const wrapper = mount(GeroSwapEmbed, { props: { tokenIn: NIGHT } });
    await wrapper.vm.$nextTick();
    const el = wrapper.find('gero-swap').element as Recorder;
    await wrapper.setProps({ tokenIn: undefined });

    el.dispatchEvent(widgetEvent('token-change', { tokenOut: GERO }));
    await wrapper.vm.$nextTick();

    expect(el.tokenIn).toBe(NIGHT);
    expect(el.tokenInWrites).not.toContain('');
  });
});

describe('GeroSwapEmbed keeps the picked pair when the widget is re-created', () => {
  // A new element defaults Selling to ADA. After a flip (Buying = ADA) binding only the
  // picked Buying token opened the new widget on ADA -> ADA.
  it('binds the flipped pair to the new element', async () => {
    // The maintenance overlay shown in between is the only part here that renders text.
    const wrapper = mount(GeroSwapEmbed, { global: { mocks: { $t: (key: string) => key }, stubs: { 'v-icon': true } } });
    await wrapper.vm.$nextTick();
    const first = wrapper.find('gero-swap').element as Recorder;
    first.dispatchEvent(widgetEvent('token-change', { tokenIn: GERO, tokenOut: 'lovelace' }));
    await wrapper.vm.$nextTick();

    swapFlag.state!.enabled = false;
    await wrapper.vm.$nextTick();
    expect(wrapper.find('gero-swap').exists()).toBe(false);
    swapFlag.state!.enabled = true;
    await wrapper.vm.$nextTick();

    const second = wrapper.find('gero-swap').element as Recorder;
    expect(second).not.toBe(first);
    expect(second.tokenIn).toBe(GERO);
    expect(second.tokenOut).toBe('lovelace');
  });

  // TokenDetailPanel and the Portfolio swap dialog fix Buying to one token. After a flip the
  // host still binds that token to Buying, so binding the flipped Selling pick (the same
  // token) would open the re-created widget on T -> T.
  it('never binds a picked side equal to the token the host fixes on the other side', async () => {
    const wrapper = mount(GeroSwapEmbed, {
      props: { tokenOut: NIGHT },
      global: { mocks: { $t: (key: string) => key }, stubs: { 'v-icon': true } },
    });
    await wrapper.vm.$nextTick();
    const first = wrapper.find('gero-swap').element as Recorder;
    first.dispatchEvent(widgetEvent('token-change', { tokenIn: NIGHT, tokenOut: 'lovelace' }));
    await wrapper.vm.$nextTick();
    expect(first.tokenInWrites).not.toContain('');

    swapFlag.state!.enabled = false;
    await wrapper.vm.$nextTick();
    swapFlag.state!.enabled = true;
    await wrapper.vm.$nextTick();

    const second = wrapper.find('gero-swap').element as Recorder;
    expect(second).not.toBe(first);
    expect(second.tokenOut).toBe(NIGHT);
    expect(second.tokenIn).not.toBe(NIGHT);
    expect(second.tokenInWrites).not.toContain('');
  });
});
