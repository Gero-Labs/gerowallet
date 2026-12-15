import { mockGlobalProperties } from '@test/helpers/globalProperties';
// The Bring portal bridge, end to end from a `SIGN_MESSAGE` postMessage to the
// `SIGNATURE` / `ABORT_SIGN_MESSAGE` reply. The bug these pin: the portal used
// to route its challenge through the CIP-30 `signData` handler as a webpage
// request with no origin, which the connected-site allowlist refused before
// any prompt opened, so every claim silently reset. The prompt is a stub here;
// what is under test is the binding of a request to the wallet it was made
// for, and that exactly one answer reaches the portal.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import * as Vue from 'vue';
import { Blockchain, Network } from '@/models/types';

/** The prompt, reduced to the two answers it can give. A `<script setup>` import
 *  is not registered by name, so it is mocked as a module rather than stubbed. */
const SignDialogStub = vi.hoisted(() => ({
  name: 'CashbackSignDialogStub',
  props: ['isOpen', 'requestId', 'message', 'address', 'origin'],
  render(this: { isOpen: boolean; requestId: number; message: string; address: string; origin: string }) {
    return Vue.h('div', { 'data-testid': 'dialog',
        'data-open': String(this.isOpen),
        'data-request-id': String(this.requestId),
        'data-message': this.message,
        'data-address': this.address,
        'data-origin': this.origin });
  },
}));
vi.mock('./CashbackSignDialog.vue', () => ({ default: SignDialogStub }));
vi.mock('@/api/cashback-api', () => ({
  default: { portal: vi.fn(async () => ({ portalUrl: 'https://portal.bringweb3.io/?token=abc', token: 'tok' })) },
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: Vue.reactive({ loggedWallet: null as unknown }) }));
vi.mock('@/plugins/snackbar', () => ({ default: { setError: vi.fn(), setSuccess: vi.fn() } }));
const $t = (key: string): string => key;
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: $t }) }));

// @ts-ignore — tsconfig ships no `*.vue` shim; vite resolves this fine.
import CashbackPortal from './CashbackPortal.vue';
import { walletStore } from '@/stores/walletStore';
import snackbar from '@/plugins/snackbar';
import cashbackApi from '@/api/cashback-api';
import { resolvedTheme } from '@/shared/appearance/useAppearance';

vi.mock('@/shared/appearance/useAppearance', async () => {
  const { ref } = await import('vue');
  return { resolvedTheme: ref<'dark' | 'light'>('dark') };
});

const ORIGIN = 'https://portal.bringweb3.io';
const ADDRESS = 'addr1qy44ytv354nqrs0f3hfsecj45w623wgqskt7nx84qd8v6lgxeg90kc8dfzpcg9xl8nuhvdesgq5cz6ejq83vk60hpns2c2kwh';

function mainnetWallet(over: Record<string, unknown> = {}) {
  return { id: 1, chain: Blockchain.CARDANO, network: Network.MAINNET, baseAddress: ADDRESS, type: 'normal', ...over };
}

let wrapper: VueWrapper;
let postMessage: ReturnType<typeof vi.fn>;

async function mountPortal() {
  wrapper = mount(CashbackPortal, { attachTo: document.body, global: { config: { globalProperties: mockGlobalProperties({ $t }) }, stubs: { 'v-icon': true, 'v-btn': true, 'v-progress-circular': true } } });
  await flush();
  const frame = wrapper.find('iframe').element as HTMLIFrameElement;
  postMessage = vi.fn();
  // happy-dom gives the iframe a window; the portal compares `event.source` against it.
  Object.defineProperty(frame, 'contentWindow', { value: { postMessage }, configurable: true });
  return frame;
}

async function flush() {
  for (let i = 0; i < 4; i++) await Promise.resolve();
  await wrapper.vm.$nextTick();
}

function portalMessage(data: unknown, { origin = ORIGIN, source }: { origin?: string; source?: unknown } = {}) {
  const frame = wrapper.find('iframe').element as HTMLIFrameElement;
  const event = new MessageEvent('message', { data, origin });
  Object.defineProperty(event, 'source', { value: source === undefined ? frame.contentWindow : source });
  window.dispatchEvent(event);
  return flush();
}

const signRequest = (messageToSign: unknown = 'Claim 12.5 ADA to addr1... nonce 42') =>
  portalMessage({ from: 'bringweb3', action: 'SIGN_MESSAGE', messageToSign });

function dialog() {
  return wrapper.find('[data-testid="dialog"]');
}

/** The id of the request the prompt is showing right now. */
function shownRequestId(): number {
  return Number(dialog().attributes('data-request-id'));
}

/** Answer as the prompt would: a signature echoes the id it was approved for (the shown one unless given). */
function answer(event: 'signed' | 'close', payload?: { signature: string; key: string; requestId?: number }) {
  const body = event === 'signed' && payload ? { requestId: shownRequestId(), ...payload } : payload;
  wrapper.findComponent({ name: 'CashbackSignDialogStub' }).vm.$emit(event, body);
  return flush();
}

/** Every message the portal has been sent, minus the session bootstrap traffic. */
function replies() {
  return postMessage.mock.calls.map(([message]) => message).filter(m => m.action !== 'SESSION_UPDATE');
}

describe('cashback claim signing bridge', () => {
  beforeAll(() => {
    // happy-dom would otherwise fetch the portal URL for the iframe.
    (window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } })
      .happyDOM.settings.disableIframePageLoading = true;
  });
  beforeEach(() => {
    vi.useFakeTimers();
    walletStore.loggedWallet = mainnetWallet();
  });
  afterEach(() => {
    wrapper?.unmount();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('opens the prompt with the verbatim challenge, bound to the claim address', async () => {
    await mountPortal();
    await signRequest('Claim 12.5 ADA nonce 42');
    expect(dialog().attributes('data-open')).toBe('true');
    expect(dialog().attributes('data-message')).toBe('Claim 12.5 ADA nonce 42');
    expect(dialog().attributes('data-address')).toBe(ADDRESS);
    expect(dialog().attributes('data-origin')).toBe(ORIGIN);
    expect(replies()).toEqual([]);
  });

  it('returns the signature, key and original challenge to the portal origin', async () => {
    await mountPortal();
    await signRequest('Claim 12.5 ADA nonce 42');
    await answer('signed', { signature: 'sig', key: 'key' });
    expect(replies()).toEqual([{ to: 'bringweb3', action: 'SIGNATURE', signature: 'sig', key: 'key', message: 'Claim 12.5 ADA nonce 42' }]);
    expect(postMessage).toHaveBeenLastCalledWith(expect.anything(), ORIGIN);
    expect(dialog().attributes('data-open')).toBe('false');
  });

  it('aborts on decline and keeps the claim retryable', async () => {
    await mountPortal();
    await signRequest();
    await answer('close');
    expect(replies()).toEqual([{ to: 'bringweb3', action: 'ABORT_SIGN_MESSAGE' }]);
    expect(snackbar.setError).not.toHaveBeenCalled();
    await signRequest();
    expect(dialog().attributes('data-open')).toBe('true');
  });

  it('aborts, and never signs, when the wallet changed while the prompt was open', async () => {
    await mountPortal();
    await signRequest();
    walletStore.loggedWallet = mainnetWallet({ id: 2, baseAddress: 'addr1other' });
    await flush();
    expect(replies()).toEqual([{ to: 'bringweb3', action: 'ABORT_SIGN_MESSAGE' }]);
    expect(dialog().attributes('data-open')).toBe('false');
    expect(snackbar.setError).toHaveBeenCalledWith('cashback.signWalletChanged');
    // A late answer from the closed prompt is dropped, not forwarded.
    await answer('signed', { signature: 'sig', key: 'key' });
    expect(replies().filter(m => m.action === 'SIGNATURE')).toEqual([]);
  });

  it('aborts a request that waited too long for approval', async () => {
    await mountPortal();
    await signRequest();
    vi.advanceTimersByTime(5 * 60_000);
    await flush();
    expect(replies()).toEqual([{ to: 'bringweb3', action: 'ABORT_SIGN_MESSAGE' }]);
    expect(snackbar.setError).toHaveBeenCalledWith('cashback.signTimedOut');
    expect(dialog().attributes('data-open')).toBe('false');
  });

  it('answers only the newest request when the portal asks again', async () => {
    await mountPortal();
    await signRequest('first');
    await signRequest('second');
    expect(dialog().attributes('data-message')).toBe('second');
    await answer('signed', { signature: 'sig', key: 'key' });
    expect(replies()).toEqual([expect.objectContaining({ action: 'SIGNATURE', message: 'second' })]);
  });

  it('drops a signature approved for a request the portal has since replaced', async () => {
    await mountPortal();
    await signRequest('first');
    const first = shownRequestId();
    await signRequest('second');
    // The approval for "first" completes late, after "second" took its place.
    await answer('signed', { requestId: first, signature: 'sig-a', key: 'key-a' });
    expect(replies()).toEqual([]);
    expect(dialog().attributes('data-open')).toBe('true');
    expect(dialog().attributes('data-message')).toBe('second');
    await answer('signed', { signature: 'sig-b', key: 'key-b' });
    expect(replies()).toEqual([expect.objectContaining({ action: 'SIGNATURE', signature: 'sig-b', message: 'second' })]);
  });

  it('cancels a pending request when the portal document reloads', async () => {
    await mountPortal();
    await signRequest();
    const stale = shownRequestId();
    await wrapper.find('iframe').trigger('load');
    expect(dialog().attributes('data-open')).toBe('false');
    // The prompt that was open for the old document cannot answer into the new one.
    await answer('signed', { requestId: stale, signature: 'sig', key: 'key' });
    expect(replies()).toEqual([]);
  });

  it.each([
    ['a foreign origin', { origin: 'https://evil.example' }],
    ['another window', { source: { postMessage: vi.fn() } }],
  ])('ignores a SIGN_MESSAGE from %s', async (_name, from) => {
    await mountPortal();
    await portalMessage({ from: 'bringweb3', action: 'SIGN_MESSAGE', messageToSign: 'x' }, from);
    expect(dialog().attributes('data-open')).toBe('false');
    expect(replies()).toEqual([]);
  });

  it.each([
    ['no challenge', {}],
    ['a non-string challenge', { messageToSign: 42 }],
    ['an empty challenge', { messageToSign: '' }],
    ['an oversized challenge', { messageToSign: 'a'.repeat(2049) }],
    ['a control character', { messageToSign: 'claim\u0000hidden' }],
  ])('aborts a request with %s without a prompt', async (_name, data) => {
    await mountPortal();
    await portalMessage({ from: 'bringweb3', action: 'SIGN_MESSAGE', ...data });
    expect(dialog().attributes('data-open')).toBe('false');
    expect(replies()).toEqual([{ to: 'bringweb3', action: 'ABORT_SIGN_MESSAGE' }]);
  });

  it('refuses to sign for a wallet Bring does not support', async () => {
    walletStore.loggedWallet = mainnetWallet({ network: Network.PREPROD });
    await mountPortal();
    await signRequest();
    expect(dialog().attributes('data-open')).toBe('false');
    expect(replies()).toEqual([{ to: 'bringweb3', action: 'ABORT_SIGN_MESSAGE' }]);
    expect(snackbar.setError).toHaveBeenCalledWith('cashback.signUnsupportedNetwork');
  });

  it('never loads, or trusts, a portal URL on an origin that is not pinned', async () => {
    vi.mocked(cashbackApi.portal).mockResolvedValueOnce({ portalUrl: 'https://evil.example/?token=abc', token: 'tok' });
    await mountPortal();
    expect(wrapper.find('iframe').attributes('src') || '').toBe('');
    await signRequest('Claim 12.5 ADA nonce 42');
    await portalMessage({ from: 'bringweb3', action: 'SIGN_MESSAGE', messageToSign: 'x' }, { origin: 'https://evil.example' });
    expect(dialog().attributes('data-open')).toBe('false');
    expect(postMessage).not.toHaveBeenCalled();
  });
});

// The options router view keeps pages in <keep-alive>: coming back to Cashback
// does not re-mount the portal, and the re-attached iframe would reload the old
// portalUrl with its expired token. Every visit must fetch a fresh one.
describe('cashback portal across visits (keep-alive)', () => {
  const Away = { name: 'AwayPage', render: () => Vue.h('div', 'away') };
  let host: VueWrapper;
  const page = Vue.ref<'cashback' | 'away'>('cashback');

  async function settle() {
    for (let i = 0; i < 4; i++) await Promise.resolve();
    await host.vm.$nextTick();
  }

  beforeAll(() => {
    (window as unknown as { happyDOM: { settings: { disableIframePageLoading: boolean } } })
      .happyDOM.settings.disableIframePageLoading = true;
  });
  beforeEach(async () => {
    walletStore.loggedWallet = mainnetWallet();
    page.value = 'cashback';
    let n = 0;
    vi.mocked(cashbackApi.portal).mockImplementation(async () => {
      n++;
      return { portalUrl: `https://portal.bringweb3.io/?token=t${n}`, token: `tok${n}` };
    });
    host = mount({
      render: () => Vue.h(Vue.KeepAlive, null, [page.value === 'cashback' ? Vue.h(CashbackPortal) : Vue.h(Away)]),
    }, { attachTo: document.body, global: { config: { globalProperties: mockGlobalProperties({ $t }) }, stubs: { 'v-icon': true, 'v-btn': true, 'v-progress-circular': true } } });
    await settle();
  });
  afterEach(() => {
    host?.unmount();
    vi.clearAllMocks();
  });

  it('asks for the theme shown now, and reloads the portal when it changes', async () => {
    expect(cashbackApi.portal).toHaveBeenLastCalledWith(expect.anything(), 'dark');
    (resolvedTheme as unknown as Vue.Ref<'dark' | 'light'>).value = 'light';
    await settle();
    expect(cashbackApi.portal).toHaveBeenCalledTimes(2);
    expect(cashbackApi.portal).toHaveBeenLastCalledWith(expect.anything(), 'light');
    expect(host.find('iframe').attributes('src')).toBe('https://portal.bringweb3.io/?token=t2');
    (resolvedTheme as unknown as Vue.Ref<'dark' | 'light'>).value = 'dark';
    await settle();
  });

  it('bootstraps once on the first visit', () => {
    expect(cashbackApi.portal).toHaveBeenCalledTimes(1);
    expect(host.find('iframe').attributes('src')).toBe('https://portal.bringweb3.io/?token=t1');
  });

  it('fetches a fresh portal URL and token on every return visit', async () => {
    page.value = 'away';
    await settle();
    page.value = 'cashback';
    await settle();
    expect(cashbackApi.portal).toHaveBeenCalledTimes(2);
    expect(host.find('iframe').attributes('src')).toBe('https://portal.bringweb3.io/?token=t2');

    page.value = 'away';
    await settle();
    page.value = 'cashback';
    await settle();
    expect(cashbackApi.portal).toHaveBeenCalledTimes(3);
    expect(host.find('iframe').attributes('src')).toBe('https://portal.bringweb3.io/?token=t3');
  });

  it('drops a bootstrap that was still in flight when the user left', async () => {
    let release!: (v: { portalUrl: string; token: string }) => void;
    vi.mocked(cashbackApi.portal).mockImplementationOnce(() => new Promise(r => { release = r; }));
    page.value = 'away';
    await settle();
    page.value = 'cashback';
    await settle();
    page.value = 'away';
    await settle();
    release({ portalUrl: 'https://portal.bringweb3.io/?token=stale', token: 'stale' });
    await settle();
    page.value = 'cashback';
    await settle();
    expect(host.find('iframe').attributes('src')).not.toContain('stale');
  });
});
