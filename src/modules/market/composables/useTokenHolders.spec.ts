import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({ getTopTraders: vi.fn(), getTokenHolders: vi.fn() }));
vi.mock('@/api/market-terminal-api', () => ({ default: api }));

import { HOLDERS_MAX_RETRIES, holdersTabVisible, useTokenHolders } from './useTokenHolders';
import { resetTokenRouteAvailability } from './useTokenRouteAvailability';

const unavailable = { state: 'unavailable', status: 404 } as const;
const pending = { state: 'pending', retryAfterSeconds: 60 } as const;

function host() {
  let state!: ReturnType<typeof useTokenHolders>;
  const wrapper = mount(defineComponent({
    setup() {
      state = useTokenHolders(ref('p'.repeat(56)), ref('4e'));
      return () => null;
    },
  }));
  return { wrapper, state: () => state };
}

beforeEach(() => {
  api.getTopTraders.mockReset().mockResolvedValue(unavailable);
  api.getTokenHolders.mockReset().mockResolvedValue(unavailable);
  resetTokenRouteAvailability();
});
afterEach(() => { vi.useRealTimers(); });

describe('Holders tab visibility', () => {
  it('shows with either list, or while the holder snapshot is on its way; hides when both are out', () => {
    expect(holdersTabVisible('unavailable', 'unavailable')).toBe(false);
    expect(holdersTabVisible('failed', 'failed')).toBe(false);
    expect(holdersTabVisible('loading', 'loading')).toBe(false);
    expect(holdersTabVisible('ready', 'unavailable')).toBe(true);
    expect(holdersTabVisible('unavailable', 'ready')).toBe(true);
    expect(holdersTabVisible('unavailable', 'pending')).toBe(true);
    expect(holdersTabVisible('unavailable', 'gaveUp')).toBe(true);
  });
});

describe('useTokenHolders', () => {
  it('hides the tab when both routes are unavailable', async () => {
    const { wrapper, state } = host();
    await flushPromises();
    expect(state().tradersState.value).toBe('unavailable');
    expect(state().holdersState.value).toBe('unavailable');
    expect(state().tabVisible.value).toBe(false);
    wrapper.unmount();
  });

  it(`asks a pending holder snapshot again at most ${HOLDERS_MAX_RETRIES} times, then says to come back later`, async () => {
    vi.useFakeTimers();
    api.getTokenHolders.mockResolvedValue(pending);
    const { wrapper, state } = host();
    await flushPromises();
    expect(state().holdersState.value).toBe('pending');
    expect(state().tabVisible.value).toBe(true);

    for (let i = 0; i < HOLDERS_MAX_RETRIES + 3; i++) await vi.advanceTimersByTimeAsync(60_000);
    expect(api.getTokenHolders).toHaveBeenCalledTimes(HOLDERS_MAX_RETRIES + 1);
    expect(state().holdersState.value).toBe('gaveUp');
    wrapper.unmount();
  });

  it('shows the holders once a pending snapshot is ready', async () => {
    vi.useFakeTimers();
    api.getTokenHolders.mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({ state: 'ready', data: [{ address: 'addr1x', balance: 5, pct: 12.5, handle: '$gero' }] });
    const { wrapper, state } = host();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state().holdersState.value).toBe('ready');
    expect(state().holders.value[0].handle).toBe('$gero');
    wrapper.unmount();
  });

  it('stops retrying when the drawer closes', async () => {
    vi.useFakeTimers();
    api.getTokenHolders.mockResolvedValue(pending);
    const { wrapper } = host();
    await flushPromises();
    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(api.getTokenHolders).toHaveBeenCalledTimes(1);
  });
});
