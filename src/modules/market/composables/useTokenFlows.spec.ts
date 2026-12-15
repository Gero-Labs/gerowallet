import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { AssetFlow, FlowReport } from '@/api/market-terminal-api';

const api = vi.hoisted(() => ({ getFlows: vi.fn() }));
vi.mock('@/api/market-terminal-api', () => ({ default: api }));

import { flowShares, tokenFlowOf, useTokenFlows } from './useTokenFlows';
import { resetTokenRouteAvailability } from './useTokenRouteAvailability';

const ASSET = 'a'.repeat(56) + '4e';

function flow(overrides: Partial<AssetFlow> = {}): AssetFlow {
  return {
    assetId: ASSET, buyVolumeAda: 300, sellVolumeAda: 100, netFlowAda: 200, buys: 6, sells: 2, buyers: 4, sellers: 1,
    bySize: [{ bucket: '<1k', buyVolumeAda: 300, sellVolumeAda: 100, netFlowAda: 200, trades: 8 }],
    ...overrides,
  };
}
function report(tokens: AssetFlow[]): FlowReport {
  return { window: '24h', from: 0, to: 1, sort: 'net', total: flow({ assetId: null }), tokens };
}

beforeEach(() => {
  api.getFlows.mockReset();
  resetTokenRouteAvailability();
});

describe('flow shares', () => {
  it('splits the ADA volume into buy and sell shares and a net share', () => {
    expect(flowShares(flow())).toEqual({ totalAda: 400, buyPct: 75, sellPct: 25, netPct: 50 });
    expect(flowShares(flow({ buyVolumeAda: 0, sellVolumeAda: 50, netFlowAda: -50 })).netPct).toBe(-100);
  });

  it('reads an even split, not a division by zero, when nothing traded', () => {
    expect(flowShares(flow({ buyVolumeAda: 0, sellVolumeAda: 0, netFlowAda: 0 }))).toEqual({ totalAda: 0, buyPct: 50, sellPct: 50, netPct: 0 });
  });

  it("picks this token's row, or none", () => {
    expect(tokenFlowOf(report([flow()]), ASSET)?.buyers).toBe(4);
    expect(tokenFlowOf(report([]), ASSET)).toBeNull();
  });
});

describe('useTokenFlows', () => {
  function host() {
    let state!: ReturnType<typeof useTokenFlows>;
    const wrapper = mount(defineComponent({
      setup() {
        state = useTokenFlows(ref(ASSET));
        return () => null;
      },
    }));
    return { wrapper, state: () => state };
  }

  it('is ready with the token row, and asks again for another window', async () => {
    api.getFlows.mockResolvedValue({ state: 'ready', data: report([flow()]) });
    const { wrapper, state } = host();
    await flushPromises();
    expect(state().state.value).toBe('ready');
    expect(state().flow.value?.netFlowAda).toBe(200);
    expect(api.getFlows).toHaveBeenLastCalledWith({ assetId: ASSET, window: '24h' });

    state().setWindow('7d');
    await flushPromises();
    expect(api.getFlows).toHaveBeenLastCalledWith({ assetId: ASSET, window: '7d' });
    wrapper.unmount();
  });

  it('stays unavailable for the page once the route says so, without asking again', async () => {
    api.getFlows.mockResolvedValue({ state: 'unavailable', status: 404 });
    const first = host();
    await flushPromises();
    expect(first.state().state.value).toBe('unavailable');
    first.wrapper.unmount();

    const second = host();
    await flushPromises();
    expect(second.state().state.value).toBe('unavailable');
    expect(api.getFlows).toHaveBeenCalledTimes(1);
    second.wrapper.unmount();
  });

  it('stays unknown (the buy-vs-sell bar keeps showing) when the first read fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    api.getFlows.mockRejectedValue(new Error('network'));
    const { wrapper, state } = host();
    await flushPromises();
    expect(state().state.value).toBe('unknown');
    expect(state().failed.value).toBe(false);
    wrapper.unmount();
  });
});
