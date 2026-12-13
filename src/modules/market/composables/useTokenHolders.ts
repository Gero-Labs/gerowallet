import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import { pendingRetryDelayMs } from '@/api/market-api';
import terminalApi, { type TokenHolder, type TopTrader } from '@/api/market-terminal-api';
import { isTokenRouteUnavailable, markTokenRouteUnavailable } from '@/modules/market/composables/useTokenRouteAvailability';

export const TOKEN_TRADERS_LIMIT = 10;
export const TOKEN_HOLDERS_LIMIT = 10;
/**
 * How many times a holder snapshot that is still being computed is asked for again. With the
 * engine's 60 s hint that is about five minutes; after that the tab says to come back later.
 */
export const HOLDERS_MAX_RETRIES = 5;

/** 'failed': a real error (network, 5xx). The list hides as for unavailable, quietly. */
export type ListState = 'loading' | 'ready' | 'unavailable' | 'failed';
/** 'pending': the snapshot is being computed; 'gaveUp': it still was after HOLDERS_MAX_RETRIES. */
export type HoldersState = ListState | 'pending' | 'gaveUp';

/** Whether the Holders tab shows: something to show, or the holder snapshot on its way. */
export function holdersTabVisible(traders: ListState, holders: HoldersState): boolean {
  return traders === 'ready' || holders === 'ready' || holders === 'pending' || holders === 'gaveUp';
}

/** Most active traders and top holders of one token, for the drawer's Holders tab. */
export function useTokenHolders(policyId: Ref<string>, assetName: Ref<string>) {
  const traders = ref<TopTrader[]>([]);
  const tradersState = ref<ListState>('loading');
  const holders = ref<TokenHolder[]>([]);
  const holdersState = ref<HoldersState>('loading');

  let generation = 0;
  let retries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  function clearRetry() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  }

  async function loadTraders(gen: number) {
    if (isTokenRouteUnavailable('topTraders')) { tradersState.value = 'unavailable'; return; }
    try {
      const result = await terminalApi.getTopTraders(policyId.value, assetName.value, TOKEN_TRADERS_LIMIT);
      if (gen !== generation) return;
      if (result.state === 'unavailable') {
        markTokenRouteUnavailable('topTraders');
        tradersState.value = 'unavailable';
        return;
      }
      traders.value = result.data ?? [];
      tradersState.value = 'ready';
    } catch (err) {
      if (gen !== generation) return;
      console.warn('useTokenHolders: failed to load top traders', err);
      tradersState.value = 'failed';
    }
  }

  async function loadHolders(gen: number) {
    if (isTokenRouteUnavailable('holders')) { holdersState.value = 'unavailable'; return; }
    try {
      const result = await terminalApi.getTokenHolders(policyId.value, assetName.value, TOKEN_HOLDERS_LIMIT);
      if (gen !== generation) return;
      if (result.state === 'unavailable') {
        markTokenRouteUnavailable('holders');
        holdersState.value = 'unavailable';
        return;
      }
      if (result.state === 'pending') {
        if (retries >= HOLDERS_MAX_RETRIES) { holdersState.value = 'gaveUp'; return; }
        retries++;
        holdersState.value = 'pending';
        clearRetry();
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (gen === generation) void loadHolders(gen);
        }, pendingRetryDelayMs(result.retryAfterSeconds));
        return;
      }
      holders.value = result.data ?? [];
      holdersState.value = 'ready';
    } catch (err) {
      if (gen !== generation) return;
      console.warn('useTokenHolders: failed to load token holders', err);
      holdersState.value = 'failed';
    }
  }

  function load() {
    const gen = ++generation;
    clearRetry();
    retries = 0;
    traders.value = [];
    holders.value = [];
    if (!policyId.value || !assetName.value) {
      tradersState.value = 'unavailable';
      holdersState.value = 'unavailable';
      return;
    }
    tradersState.value = 'loading';
    holdersState.value = 'loading';
    void loadTraders(gen);
    void loadHolders(gen);
  }

  const tabVisible = computed(() => holdersTabVisible(tradersState.value, holdersState.value));

  watch([policyId, assetName], load);
  onMounted(load);
  onBeforeUnmount(() => { generation++; clearRetry(); });

  return { traders, tradersState, holders, holdersState, tabVisible };
}
