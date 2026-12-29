import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

const env = vi.hoisted(() => ({ api: null as null | Record<string, unknown> }));
vi.mock('@/shared/composables/useAgentRequests', () => ({ useAgentRequests: () => env.api }));
vi.mock('@/shared/composables/useTranslation', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/modules/dashboard/agentAccess/AgentProposals.vue', () => ({
  default: { props: { walletId: Number, now: Number, names: Object, compact: Boolean }, template: '<div class="requests" :data-compact="String(compact)" :data-wallet="walletId" />' },
}));
vi.mock('./BottomSheet.vue', () => ({
  default: { props: ['modelValue', 'title'], emits: ['update:modelValue'], template: '<div v-if="modelValue" class="sheet"><button class="dismiss" @click="$emit(\'update:modelValue\', false)" /><slot /></div>' },
}));

import AgentPaymentSheet from './AgentPaymentSheet.vue';

const request = (id: string) => ({ id, pairingId: '0a0b0c0d', state: 'awaiting' });
let waiting = ref<Array<{ id: string; phoneOnly?: true }>>([]);
let justAnswered = ref<Array<{ id: string }>>([]);
let failed = ref(false);
let sheet: ReturnType<typeof mount> | undefined;
const show = () => { sheet = mount(AgentPaymentSheet); return sheet; };
const close = vi.fn();

beforeEach(() => {
  waiting = ref([]);
  justAnswered = ref([]);
  failed = ref(false);
  env.api = { walletId: ref(7), waiting, justAnswered, failed, names: ref({}), now: ref(0) };
  close.mockReset();
  vi.stubGlobal('close', close);
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  sheet?.unmount();
  sheet = undefined;
  vi.unstubAllGlobals();
});

describe('Gero Mini brings a payment request up', () => {
  it('opens on a request that waits, with the same review as the Payments tab, in its compact form', async () => {
    waiting.value = [request('p1')];
    const w = show();
    await flushPromises();
    expect(w.find('.sheet').exists()).toBe(true);
    expect(w.find('.requests').attributes()).toMatchObject({ 'data-compact': 'true', 'data-wallet': '7' });
    expect(w.emitted('count')?.at(-1)).toEqual([1]);
  });

  it('stays closed while nothing waits, and opens when a request arrives', async () => {
    const w = show();
    await flushPromises();
    expect(w.find('.sheet').exists()).toBe(false);
    waiting.value = [request('p1')];
    await nextTick();
    expect(w.find('.sheet').exists()).toBe(true);
  });

  it('stays closed for a request the owner dismissed, until the bell asks or a new request arrives', async () => {
    waiting.value = [request('p1')];
    const w = show();
    await flushPromises();
    await w.find('.dismiss').trigger('click');
    expect(w.find('.sheet').exists()).toBe(false);
    // The same request, read again: not raised a second time.
    waiting.value = [request('p1')];
    await nextTick();
    expect(w.find('.sheet').exists()).toBe(false);
    (w.vm as unknown as { open: () => void }).open();
    await nextTick();
    expect(w.find('.sheet').exists()).toBe(true);
    await w.find('.dismiss').trigger('click');
    waiting.value = [request('p1'), request('p2')];
    await nextTick();
    expect(w.find('.sheet').exists()).toBe(true);
  });

  it('brings nothing up for a request its owner asked to see on the phone, until the worker falls back to this computer', async () => {
    waiting.value = [{ ...request('p1'), phoneOnly: true }];
    const w = show();
    await flushPromises();
    expect(w.find('.sheet').exists()).toBe(false);
    // Listed all the same: the bell counts it and its row opens the sheet.
    expect(w.emitted('count')?.at(-1)).toEqual([1]);
    (w.vm as unknown as { open: () => void }).open();
    await nextTick();
    expect(w.find('.sheet').exists()).toBe(true);
    await w.find('.dismiss').trigger('click');
    // The phone could not be reached: the worker opens it here.
    waiting.value = [request('p1')];
    await nextTick();
    expect(w.find('.sheet').exists()).toBe(true);
  });

  it('shows what became of a request for a moment, then closes', async () => {
    waiting.value = [request('p1')];
    const w = show();
    await flushPromises();
    waiting.value = [];
    justAnswered.value = [request('p1')];
    await nextTick();
    expect(w.find('.sheet').exists()).toBe(true);
    justAnswered.value = [];
    await nextTick();
    expect(w.find('.sheet').exists()).toBe(false);
    expect(w.emitted('count')?.at(-1)).toEqual([0]);
    // A side panel is not a window of its own: it is never closed.
    expect(close).not.toHaveBeenCalled();
  });

  it('closes the window the worker opened for a request once that request is answered', async () => {
    window.history.replaceState(null, '', '/?proposal=p1');
    waiting.value = [request('p1')];
    show();
    await flushPromises();
    waiting.value = [];
    await nextTick();
    expect(close).toHaveBeenCalledTimes(1);
  });

  // The list can be lost to reads that got no answer (a restarting worker). That is no outcome:
  // the request still waits, and the window that was opened for it stays.
  it('keeps that window when the list was lost and not answered, and brings the request up again when it is back', async () => {
    window.history.replaceState(null, '', '/?proposal=p1');
    waiting.value = [request('p1')];
    const w = show();
    await flushPromises();
    failed.value = true;
    waiting.value = [];
    await nextTick();
    expect(close).not.toHaveBeenCalled();
    expect(w.find('.sheet').exists()).toBe(false);
    failed.value = false;
    waiting.value = [request('p1')];
    await nextTick();
    expect(w.find('.sheet').exists()).toBe(true);
  });

  // The owner put the sheet away and went on to something else in that window: it is theirs now.
  it('leaves that window open when its owner had closed the sheet before the request was answered', async () => {
    window.history.replaceState(null, '', '/?proposal=p1');
    waiting.value = [request('p1')];
    const w = show();
    await flushPromises();
    await w.find('.dismiss').trigger('click');
    waiting.value = [];
    await nextTick();
    expect(close).not.toHaveBeenCalled();
  });

  it('leaves that window open when it found nothing waiting, so Gero Mini can still be used', async () => {
    window.history.replaceState(null, '', '/?proposal=gone');
    show();
    await flushPromises();
    expect(close).not.toHaveBeenCalled();
  });

  it('tells the bell that nothing waits once it is gone with a lock', async () => {
    waiting.value = [request('p1')];
    const w = show();
    await flushPromises();
    const emitted = w.emitted('count');
    w.unmount();
    sheet = undefined;
    expect(emitted?.at(-1)).toEqual([0]);
  });
});
