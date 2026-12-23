import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { effectScope, ref } from 'vue';

// A first-time wallet's value history answers 202 PENDING until its full history is fetched.
// The chart must say so (not "no data"), ask again after the server's hint, and stop on
// unmount or when a newer request (timeframe, mode, wallet) replaces the pending one.

const ADDR = 'addr1qxwallet';
const usdToEurRate = ref(1);
const { loadForTimeframe } = vi.hoisted(() => ({ loadForTimeframe: vi.fn() }));

vi.mock('@/db/portfolio-cache', () => ({
  PortfolioCacheService: class {
    loadForTimeframe = loadForTimeframe;
  },
}));
vi.mock('@/shared/composables/useCurrencyConverter', () => ({
  useCurrencyConverter: () => ({ usdToEurRate, loadExchangeRate: vi.fn() }),
}));

const pendingResult = (pendingRetryAfterSeconds = 30) =>
  ({ adaData: [], usdData: [], eurData: [], pendingRetryAfterSeconds });
const readyResult = () =>
  ({ adaData: [[1_000, 5]], usdData: [[1_000, 2]], eurData: [[1_000, 1.8]] });

async function load() {
  const { usePortfolioData } = await import('./usePortfolioData');
  const scope = effectScope();
  const portfolio = scope.run(() => usePortfolioData())!;
  return { portfolio, scope };
}

describe('usePortfolioData: 202 PENDING', () => {
  beforeEach(() => {
    vi.resetModules();
    loadForTimeframe.mockReset();
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('marks the history pending, then loads it after the hint', async () => {
    const { portfolio } = await load();
    loadForTimeframe.mockResolvedValueOnce(pendingResult(30)).mockResolvedValueOnce(readyResult());

    await portfolio.loadForTimeframe(ADDR, '7d', false);
    expect(portfolio.historyPending.value).toBe(true);
    expect(portfolio.adaData.value).toEqual([]);
    expect(portfolio.isLoading.value).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);

    expect(loadForTimeframe).toHaveBeenCalledTimes(2);
    expect(loadForTimeframe).toHaveBeenLastCalledWith(ADDR, '7d', false);
    expect(portfolio.historyPending.value).toBe(false);
    expect(portfolio.adaData.value).toEqual([[1_000, 5]]);
  });

  it('stops asking on unmount', async () => {
    const { portfolio, scope } = await load();
    loadForTimeframe.mockResolvedValue(pendingResult(30));

    await portfolio.loadForTimeframe(ADDR, '7d', false);
    scope.stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(loadForTimeframe).toHaveBeenCalledTimes(1);
  });

  it('a newer request replaces the pending retry', async () => {
    const { portfolio } = await load();
    loadForTimeframe.mockResolvedValueOnce(pendingResult(30)).mockResolvedValue(readyResult());

    await portfolio.loadForTimeframe(ADDR, '7d', false);
    await portfolio.loadForTimeframe(ADDR, '30d', true);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(loadForTimeframe.mock.calls).toEqual([[ADDR, '7d', false], [ADDR, '30d', true]]);
    expect(portfolio.historyPending.value).toBe(false);
  });

  it('gives up polling after 30 minutes and stays pending', async () => {
    const { portfolio } = await load();
    loadForTimeframe.mockResolvedValue(pendingResult(300));

    await portfolio.loadForTimeframe(ADDR, '7d', false);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    const calls = loadForTimeframe.mock.calls.length;

    expect(calls).toBeLessThanOrEqual(1 + 30 / 5);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(loadForTimeframe).toHaveBeenCalledTimes(calls);
    expect(portfolio.historyPending.value).toBe(true);
  });
});

// The chart drew only once the server answered. The last series this wallet got for a view is
// now drawn at once, and a failed refresh keeps what is shown instead of blanking the chart.
describe('usePortfolioData: last-known series', () => {
  const DAY = 86_400_000;
  const NOW = Date.UTC(2026, 11, 11);
  const daily = (days: number, value = 100): [number, number][] =>
    Array.from({ length: days }, (_, i) => [NOW - (days - 1 - i) * DAY, value + i] as [number, number]);
  const answer = (points: [number, number][]) => ({ adaData: points, usdData: points, eurData: points });

  beforeEach(() => {
    vi.resetModules();
    loadForTimeframe.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    usdToEurRate.value = 1;
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fills only missing EUR totals when the rate arrives or changes after history loads', async () => {
    usdToEurRate.value = 0;
    const { portfolio } = await load();
    const reported = [[1_000, 0.8], [3_000, 0]];
    loadForTimeframe.mockResolvedValue({
      adaData: [], usdData: [[1_000, 1], [2_000, 2], [3_000, 3], [4_000, 4]], eurData: reported,
    });
    await portfolio.loadForTimeframe(ADDR, '7d');
    expect(portfolio.eurData.value).toEqual(reported);

    usdToEurRate.value = 0.9;
    expect(portfolio.eurData.value).toEqual([[1_000, 0.8], [2_000, 1.8], [3_000, 0], [4_000, 3.6]]);
    usdToEurRate.value = 0.75;
    expect(portfolio.eurData.value).toEqual([[1_000, 0.8], [2_000, 1.5], [3_000, 0], [4_000, 3]]);
    expect(portfolio.latestPortfolioValues.value.eur).toBe(3);
    expect(loadForTimeframe).toHaveBeenCalledTimes(1);
  });

  it('recalculates missing EUR totals from cached USD history when a refresh fails', async () => {
    usdToEurRate.value = 0.9;
    const first = await load();
    loadForTimeframe.mockResolvedValueOnce({ adaData: [], usdData: [[1_000, 2]], eurData: [] });
    await first.portfolio.loadForTimeframe(ADDR, '7d');
    expect(first.portfolio.eurData.value).toEqual([[1_000, 1.8]]);
    first.scope.stop();

    vi.resetModules();
    usdToEurRate.value = 0.75;
    const { portfolio } = await load();
    loadForTimeframe.mockResolvedValueOnce({ adaData: [], usdData: [], eurData: [], failed: true });
    await portfolio.loadForTimeframe(ADDR, '7d');
    expect(portfolio.eurData.value).toEqual([[1_000, 1.5]]);
  });

  it('draws the last series of this wallet and view before the server answers', async () => {
    const first = await load();
    loadForTimeframe.mockResolvedValue(answer(daily(3)));
    await first.portfolio.loadForTimeframe(ADDR, '7d', false);
    first.scope.stop();
    vi.resetModules(); // a page opened again: fresh module state, the stored series kept

    const { portfolio } = await load();
    let reply!: (value: unknown) => void;
    loadForTimeframe.mockReturnValue(new Promise(resolve => { reply = resolve; }));
    const loading = portfolio.loadForTimeframe(ADDR, '7d', false);

    expect(portfolio.adaData.value).toEqual(daily(3));
    expect(portfolio.firstLoadedCurrency.value).toBe('ADA');

    reply(answer(daily(3, 200)));
    await loading;
    expect(portfolio.adaData.value).toEqual(daily(3, 200));
  });

  it('never draws another view\'s or another wallet\'s series', async () => {
    const first = await load();
    loadForTimeframe.mockResolvedValue(answer(daily(3)));
    await first.portfolio.loadForTimeframe(ADDR, '7d', false);
    first.scope.stop();
    vi.resetModules(); // a page opened again: fresh module state, the stored series kept

    const { portfolio } = await load();
    loadForTimeframe.mockReturnValue(new Promise(() => undefined));
    void portfolio.loadForTimeframe(ADDR, '7d', true);
    expect(portfolio.adaData.value).toEqual([]);
    void portfolio.loadForTimeframe('addr1qother', '7d', false);
    expect(portfolio.adaData.value).toEqual([]);
  });

  it('keeps what is shown when a refresh fails', async () => {
    const { portfolio } = await load();
    loadForTimeframe.mockResolvedValueOnce(answer(daily(3)))
      .mockResolvedValueOnce({ adaData: [], usdData: [], eurData: [], failed: true });

    await portfolio.loadForTimeframe(ADDR, '7d', false);
    await portfolio.loadForTimeframe(ADDR, '7d', false);

    expect(portfolio.adaData.value).toEqual(daily(3));
  });

  it('keeps only the window the view draws, plus the point before it', async () => {
    const { portfolio } = await load();
    loadForTimeframe.mockResolvedValue(answer(daily(400)));
    await portfolio.loadForTimeframe(ADDR, '7d', false);

    const stored = JSON.parse(localStorage.getItem('gero.lastKnown.walletHistory.v1')!);
    const kept = stored[`${ADDR}|7d|full`].value.ada as [number, number][];
    expect(kept).toHaveLength(9); // 8 daily points within 7 days of the newest, plus one anchor
    expect(kept[0]![0]).toBe(NOW - 8 * DAY);
    expect(kept.at(-1)![0]).toBe(NOW);
  });
});
