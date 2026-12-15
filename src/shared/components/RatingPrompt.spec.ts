import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import * as Vue from 'vue';
import { defineComponent } from 'vue';

const client = vi.hoisted(() => ({ due: vi.fn(async () => true), answer: vi.fn() }));
const stores = vi.hoisted(() => ({
  wallet: { loggedWallet: { id: 1 } as { id: number } | null, isLocked: false },
  flags: { enabled: true },
}));

vi.mock('@/services/ratingPrompt/ratingPromptClient', () => ({ ratingPromptDueNow: client.due, answerRatingPrompt: client.answer }));
vi.mock('@/stores/walletStore', () => ({ walletStore: (stores.wallet = Vue.reactive(stores.wallet)) }));
vi.mock('@/stores/featureFlagsStore', () => {
  stores.flags = Vue.reactive(stores.flags);
  return { featureFlagsStore: { isRatingPromptEnabled: () => stores.flags.enabled } };
});

// @ts-ignore: tsconfig ships no `*.vue` shim; vite resolves this fine.
import RatingPrompt from './RatingPrompt.vue';
import { i18nPlugin } from '@/plugins/i18n';
import { CHROME_WEB_STORE_REVIEWS_URL } from '@/config/storeLinks';

const BaseDialogStub = defineComponent({
  props: { isOpen: Boolean, title: String, subtitle: String },
  emits: ['close'],
  render() {
    if (!this.isOpen) return null;
    return Vue.h('div', { 'data-test': 'dialog' }, [
      Vue.h('h2', this.title),
      Vue.h('button', { 'data-test': 'dialog-close', onClick: () => this.$emit('close') }),
      this.$slots['default']?.(),
    ]);
  },
});
const GButtonStub = defineComponent({
  render() { return Vue.h('button', { ...this.$attrs }, this.$slots['default']?.()); },
});

enableAutoUnmount(afterEach);

async function mountPrompt(props: Record<string, unknown> = {}) {
  const w = mount(RatingPrompt, {
    props,
    global: { plugins: [i18nPlugin], stubs: { BaseDialog: BaseDialogStub, GButton: GButtonStub, 'v-card-actions': { template: '<div><slot /></div>' } } },
  });
  await flushPromises();
  await vi.advanceTimersByTimeAsync(1_500);
  await flushPromises();
  return w;
}

const openSpy = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  client.due.mockReset().mockResolvedValue(true);
  client.answer.mockReset();
  stores.wallet.loggedWallet = { id: 1 };
  stores.wallet.isLocked = false;
  stores.flags.enabled = true;
  openSpy.mockReset();
  vi.stubGlobal('open', openSpy);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('RatingPrompt', () => {
  it('asks the worker once the page settles and shows when due', async () => {
    const w = await mountPrompt();
    expect(client.due).toHaveBeenCalledTimes(1);
    expect(w.find('[data-test="dialog"]').exists()).toBe(true);
  });

  it('stays closed when not due', async () => {
    client.due.mockResolvedValue(false);
    const w = await mountPrompt();
    expect(w.find('[data-test="dialog"]').exists()).toBe(false);
  });

  it('does not ask while suppressed, locked or switched off', async () => {
    await mountPrompt({ suppressed: true });
    stores.wallet.isLocked = true;
    await mountPrompt();
    stores.wallet.isLocked = false;
    stores.flags.enabled = false;
    await mountPrompt();
    expect(client.due).not.toHaveBeenCalled();
  });

  it('asks once it is no longer suppressed', async () => {
    const w = await mountPrompt({ suppressed: true });
    await w.setProps({ suppressed: false });
    await vi.advanceTimersByTimeAsync(1_500);
    await flushPromises();
    expect(client.due).toHaveBeenCalledTimes(1);
    expect(w.find('[data-test="dialog"]').exists()).toBe(true);
  });

  it('"Rate Gero" opens the reviews page and records the answer', async () => {
    const w = await mountPrompt();
    await w.find('[data-test="rating-prompt-rate"]').trigger('click');
    expect(openSpy).toHaveBeenCalledWith(CHROME_WEB_STORE_REVIEWS_URL, '_blank', 'noopener,noreferrer');
    expect(client.answer).toHaveBeenCalledWith('rated');
    expect(w.find('[data-test="dialog"]').exists()).toBe(false);
  });

  it('"Not now" and closing record a dismissal once', async () => {
    const w = await mountPrompt();
    await w.find('[data-test="rating-prompt-not-now"]').trigger('click');
    expect(client.answer).toHaveBeenCalledWith('dismissed');
    expect(client.answer).toHaveBeenCalledTimes(1);
    expect(openSpy).not.toHaveBeenCalled();
  });
});
