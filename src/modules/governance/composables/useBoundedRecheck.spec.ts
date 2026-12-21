// Looking again while something is unresolved: growing delays that end, and nothing while hidden.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref, type Ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { useBoundedRecheck } from './useBoundedRecheck';

const DELAYS = [1_000, 2_000, 4_000];

function host(active: Ref<boolean>, check: () => Promise<void> | void) {
  return mount(defineComponent({
    setup() {
      useBoundedRecheck(active, check, DELAYS);
      return () => h('div');
    },
  }));
}

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  setHidden(false);
});
afterEach(() => {
  vi.useRealTimers();
  setHidden(false);
});

const advance = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
  await flushPromises();
};

describe('useBoundedRecheck', () => {
  it('never looks while there is nothing unresolved', async () => {
    const check = vi.fn();
    const wrapper = host(ref(false), check);
    await advance(60_000);
    expect(check).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('looks after each delay in turn, then stops for good', async () => {
    const check = vi.fn();
    const wrapper = host(ref(true), check);
    await advance(999);
    expect(check).toHaveBeenCalledTimes(0);
    await advance(1);
    expect(check).toHaveBeenCalledTimes(1);
    await advance(2_000);
    expect(check).toHaveBeenCalledTimes(2);
    await advance(4_000);
    expect(check).toHaveBeenCalledTimes(3);
    await advance(10 * 60_000);
    expect(check).toHaveBeenCalledTimes(3);
    wrapper.unmount();
  });

  it('stops as soon as it is resolved, and starts the delays over when it is unresolved again', async () => {
    const active = ref(true);
    const check = vi.fn();
    const wrapper = host(active, check);
    await advance(1_000);
    await advance(2_000);
    expect(check).toHaveBeenCalledTimes(2);

    active.value = false;
    await advance(60_000);
    expect(check).toHaveBeenCalledTimes(2);

    active.value = true;
    await advance(1_000);
    expect(check).toHaveBeenCalledTimes(3);
    wrapper.unmount();
  });

  it('schedules nothing while the page is hidden, and picks up where it was when shown again', async () => {
    const check = vi.fn();
    const wrapper = host(ref(true), check);
    await advance(1_000);
    expect(check).toHaveBeenCalledTimes(1);

    setHidden(true);
    await advance(60_000);
    expect(check).toHaveBeenCalledTimes(1);

    setHidden(false);
    await advance(1_999);
    expect(check).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(check).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('goes on after a check that throws, and leaves no timer behind when unmounted', async () => {
    const check = vi.fn().mockRejectedValueOnce(new Error('offline'));
    const wrapper = host(ref(true), check);
    await advance(1_000);
    await advance(2_000);
    expect(check).toHaveBeenCalledTimes(2);
    wrapper.unmount();
    await advance(60_000);
    expect(check).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('sets no further timer when the view goes away while a check is still running', async () => {
    let finish!: () => void;
    const check = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const wrapper = host(ref(true), check);
    await advance(1_000);
    expect(check).toHaveBeenCalledTimes(1);

    // Unmounted with that check still out. When it answers, nothing is left to look again for.
    wrapper.unmount();
    finish();
    await flushPromises();
    expect(vi.getTimerCount()).toBe(0);
    await advance(10 * 60_000);
    expect(check).toHaveBeenCalledTimes(1);
  });
});
