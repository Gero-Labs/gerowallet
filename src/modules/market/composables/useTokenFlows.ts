import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import terminalApi, { type AssetFlow, type FlowReport, type MarketWindow } from '@/api/market-terminal-api';
import { isTokenRouteUnavailable, markTokenRouteUnavailable } from '@/modules/market/composables/useTokenRouteAvailability';

export const FLOW_WINDOWS: readonly MarketWindow[] = ['24h', '7d', '30d'];
export const FLOW_REFRESH_MS = 60_000;

/**
 * 'unknown': no answer yet, or the first read failed; 'ready': the route answers (the block
 * shows); 'unavailable': not deployed or not granted here (the drawer keeps its buy-vs-sell bar).
 */
export type FlowState = 'unknown' | 'ready' | 'unavailable';

export interface FlowShares {
  totalAda: number;
  /** Percent 0..100 of the ADA volume; 50/50 when there was none. */
  buyPct: number;
  sellPct: number;
  /** Net flow as a percent of the volume, -100..100 (positive: more ADA went in). */
  netPct: number;
}

export function flowShares(flow: Pick<AssetFlow, 'buyVolumeAda' | 'sellVolumeAda' | 'netFlowAda'>): FlowShares {
  const buy = Math.max(flow.buyVolumeAda || 0, 0);
  const sell = Math.max(flow.sellVolumeAda || 0, 0);
  const totalAda = buy + sell;
  if (totalAda <= 0) return { totalAda: 0, buyPct: 50, sellPct: 50, netPct: 0 };
  return {
    totalAda,
    buyPct: (buy / totalAda) * 100,
    sellPct: (sell / totalAda) * 100,
    netPct: ((flow.netFlowAda || 0) / totalAda) * 100,
  };
}

/** This token's row of a flow report; null when it had no trade in the window. */
export function tokenFlowOf(report: FlowReport, assetId: string): AssetFlow | null {
  return report.tokens?.find(row => row.assetId === assetId) ?? null;
}

/** Order flow of one token (policy id + hex name) over a chosen window. */
export function useTokenFlows(assetId: Ref<string>) {
  const flowWindow = ref<MarketWindow>('24h');
  const state = ref<FlowState>(isTokenRouteUnavailable('flows') ? 'unavailable' : 'unknown');
  const flow = ref<AssetFlow | null>(null);
  const loading = ref(false);
  /** A read failed after the route had answered: the block says N/A until the next one works. */
  const failed = ref(false);

  let requestId = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function load(silent = false) {
    if (!assetId.value || isTokenRouteUnavailable('flows')) {
      if (isTokenRouteUnavailable('flows')) state.value = 'unavailable';
      return;
    }
    const id = ++requestId;
    if (!silent) loading.value = true;
    try {
      const result = await terminalApi.getFlows({ assetId: assetId.value, window: flowWindow.value });
      if (id !== requestId) return;
      if (result.state === 'unavailable') {
        markTokenRouteUnavailable('flows');
        state.value = 'unavailable';
        stopRefresh();
        return;
      }
      flow.value = tokenFlowOf(result.data, assetId.value);
      state.value = 'ready';
      failed.value = false;
    } catch (err) {
      if (id !== requestId) return;
      console.warn('useTokenFlows: failed to load order flow', err);
      flow.value = null;
      failed.value = state.value === 'ready';
    } finally {
      if (id === requestId) loading.value = false;
    }
  }

  function startRefresh() {
    stopRefresh();
    if (state.value === 'unavailable') return;
    timer = setInterval(() => { void load(true); }, FLOW_REFRESH_MS);
  }

  function stopRefresh() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function setWindow(next: MarketWindow) {
    if (next === flowWindow.value) return;
    flowWindow.value = next;
    void load();
  }

  watch(assetId, () => {
    flow.value = null;
    failed.value = false;
    void load();
    startRefresh();
  });
  onMounted(() => { void load(); startRefresh(); });
  onBeforeUnmount(() => { stopRefresh(); requestId++; });

  return { flowWindow, state, flow, loading, failed, setWindow };
}
