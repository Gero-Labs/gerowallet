/**
 * Solana holdings with names, logos and USD values: the Solana counterpart of useMarketData +
 * useHoldingsValuation, read by the dashboard (SolanaPortfolioCard, SolanaHoldingsTable) and mini-Gero (SolanaHome), so both
 * show the same rows and the same value.
 *
 * Token info comes from Nexus `POST /api/sol/tokens/info` (Gero's Solana market engine), read in the
 * page, never in the worker. One reader per page whatever the number of components: the held mints
 * plus wrapped SOL (SOL's price), at most every SOLANA_TOKEN_INFO_POLL_MS while the page is visible,
 * Mainnet only. Until the first answer the last-known rows of this account stand in (lastKnown.ts,
 * as heldPrices.ts does for Cardano). A failed read keeps what is shown and waits longer each time
 * (a Nexus without the route answers 404 until it is deployed).
 */
import { computed, onScopeDispose, ref, watch } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network } from '@/models/types';
import { SolanaApi } from '@/api/solana-api';
import { readLastKnown, writeLastKnown } from '@/shared/utils/lastKnown';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { parseRawAmount } from '@/chains/solana/solanaAmount';
import {
  SOLANA_TOKEN_INFO_BATCH,
  SOLANA_WRAPPED_SOL_MINT,
  isMajorSolanaToken,
  solanaTokenLookalike,
  solanaTokenValueUsd,
  type SolanaTokenInfo,
} from '@/chains/solana/solanaTokenInfo';

export const SOLANA_TOKEN_INFO_POLL_MS = 60_000;
const RETRY_FIRST_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/** The last-known rows are written at most this often per account. */
const LAST_KNOWN_WRITE_MS = 60_000;

export interface SolanaHoldingRow {
  mint: string;
  /** Raw units, decimal string. */
  amount: string;
  decimals: number;
  name: string | null;
  symbol: string | null;
  image: string | null;
  /** USD; null when the token has no price (or its info disagrees on decimals). */
  valueUsd: number | null;
  /** One of the reviewed well-known tokens. */
  major: boolean;
  /** Calls itself by a well-known token's symbol or name under another mint. */
  lookalike: boolean;
}

type InfoMap = Record<string, SolanaTokenInfo | null>;

// One state per page, shared by every component that uses the composable.
const info = ref<InfoMap>({});
let infoKey = '';
let consumers = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight = false;
let lastReadAt = 0;
let retryMs = 0;
let nextAllowedAt = 0;
let lastWrittenAt = 0;
let apiFactory: (network: string) => Pick<SolanaApi, 'getTokenInfo'> = (network) => new SolanaApi(network);

function isInfoMap(value: unknown): value is InfoMap {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value as object)
    .every((row) => row === null || (!!row && typeof row === 'object' && typeof (row as SolanaTokenInfo).mint === 'string'
      && typeof (row as SolanaTokenInfo).decimals === 'number'));
}

function account(): { key: string; network: string; address: string } | null {
  const wallet = walletStore.loggedWallet;
  if (!wallet || wallet.chain !== Blockchain.SOLANA || wallet.network !== Network.MAINNET || !wallet.publicKey) return null;
  return { key: `${wallet.network}|${wallet.publicKey}`, network: wallet.network, address: wallet.publicKey };
}

/** Held fungible tokens: a balance above 0, NFTs left to the collectibles. */
function heldTokens() {
  return (walletStore.solana?.tokens ?? []).filter((t) => t.amount !== '0' && !walletStore.solanaNfts?.[t.mint]);
}

function wantedMints(): string[] {
  return [...new Set([SOLANA_WRAPPED_SOL_MINT, ...heldTokens().map((t) => t.mint)])];
}

function useAccount(): boolean {
  const current = account();
  const key = current?.key ?? '';
  if (key === infoKey) return !!current;
  infoKey = key;
  lastReadAt = 0;
  retryMs = 0;
  nextAllowedAt = 0;
  lastWrittenAt = 0;
  info.value = current ? readLastKnown('solanaTokenInfo', current.address, isInfoMap) ?? {} : {};
  return !!current;
}

async function read(): Promise<void> {
  if (!useAccount() || inFlight) return;
  const current = account()!;
  const now = Date.now();
  if (now < nextAllowedAt) return;
  inFlight = true;
  const mints = wantedMints();
  try {
    const api = apiFactory(current.network);
    const next: InfoMap = { ...info.value };
    for (let i = 0; i < mints.length; i += SOLANA_TOKEN_INFO_BATCH) {
      const batch = mints.slice(i, i + SOLANA_TOKEN_INFO_BATCH);
      const rows = await api.getTokenInfo(batch);
      batch.forEach((mint, j) => { if (rows[j] !== undefined) next[mint] = rows[j] as SolanaTokenInfo | null; });
    }
    // The account may have changed while Nexus answered.
    if (account()?.key !== current.key) return;
    for (const mint of Object.keys(next)) if (!mints.includes(mint)) delete next[mint];
    info.value = next;
    lastReadAt = Date.now();
    retryMs = 0;
    nextAllowedAt = 0;
    if (lastReadAt - lastWrittenAt >= LAST_KNOWN_WRITE_MS) {
      lastWrittenAt = lastReadAt;
      writeLastKnown('solanaTokenInfo', current.address, next, lastReadAt);
    }
  } catch {
    // A failure for the account the user has left says nothing about the one now shown.
    if (account()?.key !== current.key) return;
    retryMs = Math.min(retryMs ? retryMs * 2 : RETRY_FIRST_MS, RETRY_MAX_MS);
    nextAllowedAt = Date.now() + retryMs;
  } finally {
    inFlight = false;
  }
}

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

/** Never sooner than this, whatever the clock says: a timer must not spin. */
const SCHEDULE_MIN_MS = 1000;

/**
 * Arms the next read. No timer without a Mainnet Solana account or while the page is hidden: the
 * account watcher and `visibilitychange` start it again (through `readIfDue`), so nothing re-arms
 * at 0 ms on Devnet or in a background tab.
 */
function schedule(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  if (consumers === 0 || !useAccount() || !visible()) return;
  const now = Date.now();
  const due = Math.max(lastReadAt + SOLANA_TOKEN_INFO_POLL_MS, nextAllowedAt, now + SCHEDULE_MIN_MS);
  timer = setTimeout(() => {
    timer = null;
    void read().then(schedule);
  }, due - now);
}

/**
 * Reads now when a held mint has no answer yet, or the last read is due. A mint the route never
 * answers (it is not deployed, or keeps failing) stays "missing", but `read()` still waits for the
 * backoff (`nextAllowedAt`), so a missing mint never makes it ask more often than that.
 */
function readIfDue(): void {
  if (!useAccount()) {
    schedule();
    return;
  }
  const missing = wantedMints().some((mint) => !(mint in info.value));
  if ((missing || Date.now() - lastReadAt >= SOLANA_TOKEN_INFO_POLL_MS) && visible()) void read().then(schedule);
  else schedule();
}

function onVisibility(): void {
  if (visible()) readIfDue();
  else schedule();
}

export function useSolanaTokenInfo() {
  consumers += 1;
  if (consumers === 1 && typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  const stop = watch(
    () => [account()?.key ?? '', wantedMints().join(',')],
    () => readIfDue(),
    { immediate: true },
  );
  schedule();
  onScopeDispose(() => {
    stop();
    consumers -= 1;
    if (consumers === 0) {
      if (timer) clearTimeout(timer);
      timer = null;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    }
  });

  const network = computed(() => walletStore.loggedWallet?.network);

  /** USD per SOL, or null while unknown (Devnet SOL has none). */
  const solPriceUsd = computed<number | null>(() => (account() ? info.value[SOLANA_WRAPPED_SOL_MINT]?.priceUsd ?? null : null));

  const solValueUsd = computed<number | null>(() => {
    const lamports = walletStore.solana?.lamports;
    if (lamports == null || solPriceUsd.value === null) return null;
    return (Number(parseRawAmount(lamports)) / 1e9) * solPriceUsd.value;
  });

  const holdings = computed<SolanaHoldingRow[]>(() => {
    const known = account() ? info.value : {};
    const rows = heldTokens().map((t): SolanaHoldingRow => {
      const row = known[t.mint];
      const matches = !!row && row.decimals === t.decimals;
      return {
        mint: t.mint,
        amount: t.amount,
        decimals: t.decimals,
        name: matches ? row!.name : null,
        symbol: matches ? row!.symbol : null,
        image: matches ? row!.image : null,
        valueUsd: solanaTokenValueUsd(t.amount, t.decimals, row),
        major: isMajorSolanaToken(t.mint, network.value),
        lookalike: matches && solanaTokenLookalike(row!, network.value),
      };
    });
    // Most valuable first, then the named ones, then by mint so the order never jumps.
    return rows.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1)
      || Number(!!b.name) - Number(!!a.name)
      || a.mint.localeCompare(b.mint));
  });

  /** SOL plus every priced token; null until SOL's price is known. */
  const totalUsd = computed<number | null>(() => {
    if (solValueUsd.value === null) return null;
    return holdings.value.reduce((sum, row) => sum + (row.valueUsd ?? 0), solValueUsd.value);
  });

  const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
  /** A USD value in the wallet's chosen currency ("$1,234.56", "<$0.01"); '' when unknown. */
  function formatValue(usd: number | null): string {
    if (usd === null || !Number.isFinite(usd)) return '';
    const symbol = getCurrencySymbol();
    const value = convertFiat(usd);
    if (value < 0.01) return `<${symbol}0.01`;
    return symbol + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  return { holdings, solPriceUsd, solValueUsd, totalUsd, formatValue };
}

/** Test hooks. */
export function setSolanaTokenInfoApiForTests(factory: (network: string) => Pick<SolanaApi, 'getTokenInfo'>): void {
  apiFactory = factory;
}

export function resetSolanaTokenInfoForTests(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  info.value = {};
  infoKey = '';
  consumers = 0;
  inFlight = false;
  lastReadAt = 0;
  retryMs = 0;
  nextAllowedAt = 0;
  lastWrittenAt = 0;
}
