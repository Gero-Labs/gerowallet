// Solana holdings rows for the dashboard and mini-Gero: names, logos and values from Nexus's
// token info, read in the page (Mainnet only), shared by every component, last-known rows while
// loading, and a failed read keeping what is shown.
import * as Vue from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/stores/walletStore', () => ({
  walletStore: Vue.reactive({
    loggedWallet: { chain: 'Solana', network: 'Mainnet', publicKey: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk' },
    solana: { lamports: '2000000000', tokens: [] as unknown[] },
    solanaNfts: {} as Record<string, unknown>,
  }),
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ convertFiat: (usd: number) => usd, getCurrencySymbol: () => '$' }),
}));

import { walletStore } from '@/stores/walletStore';
import {
  SOLANA_TOKEN_INFO_POLL_MS,
  resetSolanaTokenInfoForTests,
  setSolanaTokenInfoApiForTests,
  useSolanaTokenInfo,
} from './useSolanaTokenInfo';
import { SOLANA_WRAPPED_SOL_MINT, type SolanaTokenInfo } from '@/chains/solana/solanaTokenInfo';

const ADDRESS = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const FAKE = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const NFT = 'Gx8xWHNnwGqAjVbJ9VEBJQwMPHcMfKZmRRzTmwkZ4dsv';

const store = walletStore as unknown as {
  loggedWallet: { chain: string; network: string; publicKey: string };
  solana: { lamports: string | null; tokens: Array<{ mint: string; amount: string; decimals: number }> };
  solanaNfts: Record<string, unknown>;
};

const info = (mint: string, extra: Partial<SolanaTokenInfo> = {}): SolanaTokenInfo => ({
  mint, symbol: 'JUP', name: 'Jupiter', decimals: 6, image: 'https://example.com/jup.png', priceUsd: 0.5, stale: false, ...extra,
});

let answers: Record<string, SolanaTokenInfo | null>;
let fail: boolean;
const getTokenInfo = vi.fn(async (mints: string[]) => {
  if (fail) throw new Error('404');
  return mints.map((m) => (m in answers ? answers[m] : null));
});

function hidden(value: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') });
  document.dispatchEvent(new Event('visibilitychange'));
}

function use() {
  const scope = Vue.effectScope();
  const result = scope.run(() => useSolanaTokenInfo())!;
  return { ...result, stop: () => scope.stop() };
}

async function settle() {
  await vi.advanceTimersByTimeAsync(0);
  await Vue.nextTick();
}

describe('useSolanaTokenInfo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    resetSolanaTokenInfoForTests();
    getTokenInfo.mockClear();
    setSolanaTokenInfoApiForTests(() => ({ getTokenInfo }));
    fail = false;
    answers = {
      [SOLANA_WRAPPED_SOL_MINT]: info(SOLANA_WRAPPED_SOL_MINT, { symbol: 'SOL', name: 'Wrapped SOL', decimals: 9, priceUsd: 150 }),
      [JUP]: info(JUP),
      [FAKE]: info(FAKE, { symbol: 'USDC', name: 'USD Coin', priceUsd: 1 }),
    };
    store.loggedWallet = { chain: 'Solana', network: 'Mainnet', publicKey: ADDRESS };
    store.solana = {
      lamports: '2000000000',
      tokens: [
        { mint: JUP, amount: '3000000', decimals: 6 },
        { mint: FAKE, amount: '1000000', decimals: 6 },
        { mint: NFT, amount: '1', decimals: 0 },
        { mint: 'So1idEmpty1111111111111111111111111111111111', amount: '0', decimals: 6 },
      ],
    };
    store.solanaNfts = { [NFT]: { mint: NFT } };
  });

  afterEach(() => {
    hidden(false);
    resetSolanaTokenInfoForTests();
    vi.useRealTimers();
  });

  it('asks once for wrapped SOL and the held fungible tokens, never NFTs or empty accounts', async () => {
    const a = use();
    const b = use();
    await settle();
    expect(getTokenInfo).toHaveBeenCalledTimes(1);
    expect(getTokenInfo.mock.calls[0][0]).toEqual([SOLANA_WRAPPED_SOL_MINT, JUP, FAKE]);
    a.stop();
    b.stop();
  });

  it('gives each row its name, logo, value and lookalike mark, and the total in the chosen currency', async () => {
    const { holdings, solValueUsd, totalUsd, formatValue, stop } = use();
    await settle();
    expect(holdings.value.map((r) => r.mint)).toEqual([JUP, FAKE]);
    expect(holdings.value[0]).toMatchObject({ name: 'Jupiter', symbol: 'JUP', image: 'https://example.com/jup.png', lookalike: false });
    expect(holdings.value[0].valueUsd).toBeCloseTo(1.5);
    expect(holdings.value[1]).toMatchObject({ symbol: 'USDC', lookalike: true, major: false });
    expect(solValueUsd.value).toBeCloseTo(300);
    expect(totalUsd.value).toBeCloseTo(302.5);
    expect(formatValue(totalUsd.value)).toBe('$302.50');
    expect(formatValue(0.001)).toBe('<$0.01');
    expect(formatValue(null)).toBe('');
    stop();
  });

  it('ignores a row whose decimals disagree with the holding', async () => {
    answers[JUP] = info(JUP, { decimals: 9 });
    const { holdings, stop } = use();
    await settle();
    const jup = holdings.value.find((r) => r.mint === JUP)!;
    expect(jup).toMatchObject({ name: null, symbol: null, image: null, valueUsd: null });
    stop();
  });

  it('a token the engine does not know keeps its mint only', async () => {
    delete answers[JUP];
    const { holdings, stop } = use();
    await settle();
    expect(holdings.value.find((r) => r.mint === JUP)).toMatchObject({ name: null, valueUsd: null });
    stop();
  });

  it('reads nothing on Devnet and shows no value there', async () => {
    store.loggedWallet.network = 'Devnet';
    const { holdings, totalUsd, stop } = use();
    await settle();
    expect(getTokenInfo).not.toHaveBeenCalled();
    expect(totalUsd.value).toBeNull();
    expect(holdings.value.every((r) => r.name === null && r.valueUsd === null)).toBe(true);
    stop();
  });

  it('arms no timer on Devnet, so nothing spins there', async () => {
    store.loggedWallet.network = 'Devnet';
    const { stop } = use();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_INFO_POLL_MS * 5);
    expect(getTokenInfo).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });

  it('arms no timer while the page is hidden, and reads once it is shown again', async () => {
    const { stop } = use();
    await settle();
    expect(getTokenInfo).toHaveBeenCalledTimes(1);

    hidden(true);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_INFO_POLL_MS * 5);
    expect(getTokenInfo).toHaveBeenCalledTimes(1);

    hidden(false);
    await settle();
    expect(getTokenInfo).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
    stop();
  });

  it('reads once a minute while shown, never once per timer tick', async () => {
    const { stop } = use();
    await settle();
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_INFO_POLL_MS * 3);
    // One read a minute, not one per tick.
    expect(getTokenInfo).toHaveBeenCalledTimes(4);
    stop();
  });

  it('a failed read for the account the user left does not hold back the new one', async () => {
    let fail1: (e: Error) => void = () => {};
    getTokenInfo.mockImplementationOnce(() => new Promise((_, reject) => { fail1 = reject; }));
    const first = use();
    await settle();
    store.loggedWallet = { chain: 'Solana', network: 'Mainnet', publicKey: FAKE };
    await settle();
    fail1(new Error('timeout'));
    await settle();
    // The new account reads at once, with no backoff carried over.
    const before = getTokenInfo.mock.calls.length;
    store.solana = { ...store.solana, tokens: [...store.solana.tokens, { mint: 'Mint111111111111111111111111111111111111111', amount: '5', decimals: 0 }] };
    await settle();
    expect(getTokenInfo.mock.calls.length).toBe(before + 1);
    first.stop();
  });

  it('reads again every minute while used, and stops when nothing uses it', async () => {
    const { stop } = use();
    await settle();
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_INFO_POLL_MS);
    expect(getTokenInfo).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_INFO_POLL_MS * 3);
    expect(getTokenInfo).toHaveBeenCalledTimes(2);
  });

  it('a failed read keeps the rows shown and waits longer before the next', async () => {
    const { holdings, stop } = use();
    await settle();
    fail = true;
    await vi.advanceTimersByTimeAsync(SOLANA_TOKEN_INFO_POLL_MS);
    expect(getTokenInfo).toHaveBeenCalledTimes(2);
    expect(holdings.value[0].name).toBe('Jupiter');
    // The next try waits 30 s after the failure, not another minute plus nothing.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getTokenInfo).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getTokenInfo).toHaveBeenCalledTimes(3);
    stop();
  });

  it('shows the last-known rows of the account before the first answer', async () => {
    const first = use();
    await settle();
    first.stop();

    resetSolanaTokenInfoForTests();
    fail = true;
    const { holdings, stop } = use();
    expect(holdings.value.find((r) => r.mint === JUP)?.name).toBe('Jupiter');
    stop();
  });

  it('never shows one account\'s rows for another', async () => {
    const first = use();
    await settle();
    first.stop();

    resetSolanaTokenInfoForTests();
    fail = true;
    store.loggedWallet = { chain: 'Solana', network: 'Mainnet', publicKey: FAKE };
    const { holdings, stop } = use();
    await settle();
    expect(holdings.value.every((r) => r.name === null)).toBe(true);
    stop();
  });
});
