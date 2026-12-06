import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';

// Issue 1780: a token its issuer winds down (DJED, SHEN). The swap screen shows the server's notice
// when it is on either side, offers to sell it for ADA once buying it is over, and shows the swap
// API's own refusal text. Same module stand-ins as GeroSwapEmbed.pickedTokenOut.spec.ts.
const market = vi.hoisted(() => ({ tokens: {} as Record<string, unknown> }));
vi.mock('@/modules/market/composables/useMarketData', () => ({
  getTokenByUnit: (unit: string) => market.tokens[unit],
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
const snack = vi.hoisted(() => ({ setError: vi.fn() }));
vi.mock('@/plugins/snackbar', () => ({ default: snack }));

import GeroSwapEmbed from '../GeroSwapEmbed.vue';

const DJED = '8db269c3ec630e06ae29f74bc39edd1f87c819f1056206e879a1cd61446a65644d6963726f555344';
const NOTICE = 'COTI is winding down DJED on Dec 31, 2026 at 23:59 UTC.';
const djed = (woundDown: boolean, sunsetAt = '2099-12-31T23:59:00Z') => ({
  unit: DJED, ticker: 'DJED',
  sunset: { sunsetAt, notice: NOTICE, url: 'https://djed.xyz/', woundDown },
});
const widgetEvent = (name: string, payload: unknown) => new CustomEvent(name, { detail: [payload] });
type Widget = HTMLElement & { tokenIn?: unknown; tokenOut?: unknown };

beforeAll(() => {
  if (customElements.get('gero-swap')) return;
  class GeroSwapStub extends HTMLElement {
    readonly _isVueCE = true;
    readonly _def = { props: { tokenIn: {}, tokenOut: {}, context: {} } };
    _beginPatch() { /* no-op */ }
    _endPatch() { /* no-op */ }
    tokenIn: unknown = undefined;
    tokenOut: unknown = undefined;
  }
  customElements.define('gero-swap', GeroSwapStub);
});

enableAutoUnmount(afterEach);
beforeEach(() => {
  market.tokens = {};
  snack.setError.mockReset();
});

const mountEmbed = (props: Record<string, unknown> = {}) => mount(GeroSwapEmbed, {
  props,
  global: { mocks: { $t: (key: string) => key }, stubs: { 'v-icon': true } },
});
const pick = async (wrapper: ReturnType<typeof mount>, tokenIn: string, tokenOut: string) => {
  wrapper.find('gero-swap').element.dispatchEvent(widgetEvent('token-change', { tokenIn, tokenOut }));
  await flushPromises();
};

describe('GeroSwapEmbed and a token being wound down (issue 1780)', () => {
  it('shows the notice when the token is on either side before the deadline, and offers no flip', async () => {
    market.tokens = { [DJED]: djed(false) };
    const wrapper = mountEmbed();
    await pick(wrapper, 'lovelace', DJED);
    expect(wrapper.find('[data-test="token-sunset-notice"]').text()).toBe(NOTICE);
    expect(wrapper.find('[data-test="token-sunset-link"]').attributes('href')).toBe('https://djed.xyz/');
    expect(wrapper.find('[data-test="token-sunset-sell-instead"]').exists()).toBe(false);

    await pick(wrapper, DJED, 'lovelace');
    expect(wrapper.find('[data-test="token-sunset-notice"]').exists()).toBe(true);
  });

  it('leaves its notice out when the host already shows one', async () => {
    market.tokens = { [DJED]: djed(true) };
    const wrapper = mountEmbed({ tokenIn: DJED, tokenOut: 'lovelace', hideSunsetNotice: true });
    await flushPromises();
    expect(wrapper.find('[data-test="token-sunset-notice"]').exists()).toBe(false);
  });

  it('once buying is over, offers to sell it for ADA and turns the pair around', async () => {
    market.tokens = { [DJED]: djed(true) };
    const wrapper = mountEmbed();
    await pick(wrapper, 'lovelace', DJED);
    expect(wrapper.find('[data-test="token-sunset-wound-down"]').exists()).toBe(true);

    await wrapper.find('[data-test="token-sunset-sell-instead"]').trigger('click');
    await flushPromises();
    const el = wrapper.find('gero-swap').element as Widget;
    expect(el.tokenIn).toBe(DJED);
    expect(el.tokenOut).toBe('lovelace');
    expect(wrapper.find('[data-test="token-sunset-sell-instead"]').exists()).toBe(false);
  });

  it('reads the deadline from the clock too, when the cached row still says not wound down', async () => {
    market.tokens = { [DJED]: djed(false, '2000-01-01T00:00:00Z') };
    const wrapper = mountEmbed();
    await pick(wrapper, 'lovelace', DJED);
    expect(wrapper.find('[data-test="token-sunset-sell-instead"]').exists()).toBe(true);
  });

  it('does not flip a pair whose token to receive the host fixed', async () => {
    market.tokens = { [DJED]: djed(true) };
    const wrapper = mountEmbed({ tokenOut: DJED });
    await flushPromises();
    expect(wrapper.find('[data-test="token-sunset-notice"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="token-sunset-sell-instead"]').exists()).toBe(false);
  });

  it('shows nothing for a token with no wind-down', async () => {
    market.tokens = { [DJED]: { unit: DJED, ticker: 'DJED', sunset: null } };
    const wrapper = mountEmbed();
    await pick(wrapper, 'lovelace', DJED);
    expect(wrapper.find('[data-test="token-sunset-notice"]').exists()).toBe(false);
  });

  it('shows the swap API\'s own refusal text for TOKEN_WOUND_DOWN', async () => {
    const message = 'DJED was wound down by its issuer on 2026-12-31T23:59:00Z. Buying it is disabled; selling it is still available.';
    const wrapper = mountEmbed();
    await flushPromises();
    wrapper.find('gero-swap').element.dispatchEvent(widgetEvent('swap-error', { code: 'TOKEN_WOUND_DOWN', message }));
    expect(snack.setError).toHaveBeenCalledExactlyOnceWith(message);
  });
});
