import { getCurrentScope, onScopeDispose, ref, watch, type Ref } from 'vue';
import marketApi, {
  pendingRetryDelayMs,
  WALLET_PENDING_MAX_WAIT_MS,
  type WalletPnlSummary,
  type WalletPnlToken,
} from '@/api/market-api';
import { Network } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { readLastKnown, writeLastKnown } from '@/shared/utils/lastKnown';

const pnlSummary: Ref<WalletPnlSummary | null> = ref(null);
const pnlByUnit = ref<Record<string, WalletPnlToken>>({});
const pnlLoading = ref(false);
const pnlError: Ref<string | null> = ref(null);
// The wallet's full history is still being fetched upstream (202 PENDING): there is no P&L to
// show yet, which is different from a wallet with no P&L.
const pnlPending = ref(false);

// Only the latest request may write state. A pending answer is asked again after the
// server's hint while any component still uses this composable, for up to
// WALLET_PENDING_MAX_WAIT_MS per wallet.
let requestSeq = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSince: number | null = null;
let consumers = 0;
// Whose P&L pnlSummary holds (a server answer or the last-known one), and the last server answer.
let summaryStake: string | null = null;
let answeredStake: string | null = null;
let answeredAt = 0;
let inFlightStake: string | null = null;
/** ensurePnl() asks again only when the last answer is older than this. */
export const PNL_FRESH_MS = 60_000;

function isPnlSummary(value: unknown): value is WalletPnlSummary {
  const v = value as Partial<WalletPnlSummary> | null;
  return !!v && Number.isFinite(v.totalRealizedPnlAda) && Number.isFinite(v.totalUnrealizedPnlAda)
    && Array.isArray(v.tokens);
}

function clearRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

// The shared market service has no Musashi endpoint. A test stake address
// can also be used on another network, so a network change matters here.
function pnlAddress(): string | undefined {
  const wallet = walletStore.loggedWallet;
  return wallet?.network === Network.MUSASHI ? undefined : wallet?.stakeAddress;
}

watch(pnlAddress, (addr) => {
  clearRetry();
  pendingSince = null;
  pnlPending.value = false;
  if (addr) {
    void fetchPnl();
    return;
  }
  ++requestSeq;
  inFlightStake = null;
  answeredStake = null;
  pnlLoading.value = false;
  pnlError.value = null;
  setPnl(null, null);
});

function setPnl(data: WalletPnlSummary | null, stakeAddress: string | null) {
  summaryStake = data ? stakeAddress : null;
  pnlSummary.value = data;
  // Build lookup by unit for fast access in table
  const lookup: Record<string, WalletPnlToken> = {};
  for (const t of data?.tokens ?? []) {
    lookup[t.unit] = t;
  }
  pnlByUnit.value = lookup;
}

function scheduleRetry(retryAfterSeconds: number) {
  if (consumers === 0) return;
  pendingSince ??= Date.now();
  const delay = pendingRetryDelayMs(retryAfterSeconds);
  // Past the cap the P&L stays pending; the next visit asks again.
  if (Date.now() - pendingSince + delay > WALLET_PENDING_MAX_WAIT_MS) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void fetchPnl();
  }, delay);
}

async function fetchPnl() {
  const stakeAddress = pnlAddress();
  if (!stakeAddress) return;

  clearRetry();
  const seq = ++requestSeq;
  pnlLoading.value = true;
  pnlError.value = null;
  inFlightStake = stakeAddress;
  // This wallet's last-known P&L is shown at once (another wallet's never); the answer replaces it.
  if (summaryStake !== stakeAddress) {
    setPnl(readLastKnown('walletPnl', stakeAddress, isPnlSummary), stakeAddress);
  }

  try {
    const result = await marketApi.getWalletPnl(stakeAddress);
    if (seq !== requestSeq || pnlAddress() !== stakeAddress) return;

    if (result.state === 'pending') {
      setPnl(null, null);
      pnlPending.value = true;
      scheduleRetry(result.retryAfterSeconds);
      return;
    }

    const data = result.data;
    pnlPending.value = false;
    pendingSince = null;

    // Sort tokens by current value (most allocated first)
    if (data?.tokens) {
      data.tokens.sort((a, b) => {
        const valA = Math.abs(a.currentQuantity * a.currentPriceAda);
        const valB = Math.abs(b.currentQuantity * b.currentPriceAda);
        return valB - valA;
      });
    }

    setPnl(data, stakeAddress);
    answeredStake = stakeAddress;
    answeredAt = Date.now();
    writeLastKnown('walletPnl', stakeAddress, data);
  } catch (err: unknown) {
    if (seq !== requestSeq || pnlAddress() !== stakeAddress) return;
    const message = err instanceof Error ? err.message : '';
    console.debug('Wallet P&L fetch error:', message || err);
    pnlError.value = message || 'Failed to load P&L data';
    pnlPending.value = false;
    pendingSince = null;
  } finally {
    if (seq === requestSeq) {
      pnlLoading.value = false;
      inFlightStake = null;
    }
  }
}

/**
 * Asks for the logged wallet's P&L unless it is already being asked for or was answered in the
 * last PNL_FRESH_MS. A page opening calls this: the wallet watcher above has usually asked already.
 */
function ensurePnl(): void {
  const stakeAddress = pnlAddress();
  if (!stakeAddress || inFlightStake === stakeAddress) return;
  if (answeredStake === stakeAddress && summaryStake === stakeAddress && Date.now() - answeredAt < PNL_FRESH_MS) return;
  void fetchPnl();
}

export function useWalletPnl() {
  if (getCurrentScope()) {
    consumers++;
    onScopeDispose(() => {
      consumers--;
      if (consumers === 0) clearRetry();
    });
  }

  function getTokenPnl(unit: string): WalletPnlToken | null {
    return pnlByUnit.value[unit] ?? null;
  }

  function getTotalPnl(unit: string): number | null {
    const t = pnlByUnit.value[unit];
    if (!t) return null;
    return t.realizedPnlAda + t.unrealizedPnlAda;
  }

  return {
    pnlSummary,
    pnlByUnit,
    pnlLoading,
    pnlError,
    pnlPending,
    fetchPnl,
    ensurePnl,
    getTokenPnl,
    getTotalPnl,
  };
}
