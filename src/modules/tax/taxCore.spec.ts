// The Tax section's data layer: Nexus pages read strictly, the presets, the proxy client's outcomes,
// the page-by-page reader with its waits, exact sums, the summary and list rows, and the CSV files.
import { describe, expect, it, vi } from 'vitest';
import { readTaxPage, TaxPageError, type TaxPage } from './taxPage';
import { currentTaxYear, taxWindowParams, taxYearName, taxYears } from './taxPresets';
import { fetchTaxPage, retryAfterMs, taxOutcome, taxRequest, type TaxFetchOutcome } from './taxClient';
import { BUSY_BUDGET_MS, MAX_WAIT_PER_PAGE_MS, readTaxWindow, TIMEOUT_MIN_WAIT_MS } from './taxReader';
import { roundHalfEven, scaleQuantity, subtractDecimals, sumDecimals } from './taxDecimal';
import { isOneWay, matchesFilter, summarize, taxRows } from './taxSummary';
import { poolIdText } from './taxDisplay';
import nexusPage from './__fixtures__/nexusTaxPage.json';
import { KOINLY_TAX_HEADER, NEXUS_TAX_CSV_HEADER, koinlyTaxCsv, nexusTaxCsv, taxCsvFile, taxFileName } from './taxCsv';
import { adaLeg, event, hash, hoskyLeg, OTHER_STAKE, page, POOL_HEX, usdmLeg, VAULT_STAKE } from './__fixtures__/taxFixtures';

const read = (raw: Record<string, unknown>): TaxPage => readTaxPage(raw);

describe('readTaxPage', () => {
  it('reads a page whole', () => {
    const p = read(page([event(1, 'RECEIVE', [adaLeg('in', 25_000_000_000, '13375.00')])], 'abc'));
    expect(p.currency).toBe('GBP');
    expect(p.nextCursor).toBe('abc');
    expect(p.window.timezone).toBe('Europe/London');
    expect(p.events[0].legs[0]).toMatchObject({ direction: 'in', unit: 'lovelace', valueFiat: '13375.00', priceQuality: 'ADA' });
  });

  it('fails the whole page on one unreadable field, never dropping an event', () => {
    const bad = event(2, 'SEND', [{ ...adaLeg('out', 1, '1'), quantityRaw: '-1' }]);
    expect(() => read(page([event(1, 'RECEIVE', []), bad]))).toThrow(TaxPageError);
    expect(() => read(page([{ ...event(1, 'SEND', []), wallet: 'stake_test1abc' }]))).toThrow(TaxPageError);
    expect(() => read({ ...page([]), currency: 'gbp' })).toThrow(TaxPageError);
    expect(() => read(page([{ ...event(1, 'SEND', []), txHash: 'zz' }]))).toThrow(TaxPageError);
  });

  it('keeps a type or price source Nexus adds later, and drops a ticker it cannot show', () => {
    const leg = { ...adaLeg('in', 1_000_000, '0.5'), priceQuality: 'ORACLE_PRICE' };
    const p = read(page([event(1, 'LIQUIDITY_ADD', [{ ...hoskyLeg(), ticker: '<img src=x>' }, leg])]));
    expect(p.events[0].type).toBe('LIQUIDITY_ADD');
    expect(p.events[0].legs[0].ticker).toBeNull();
    expect(p.events[0].legs[1].priceQuality).toBe('ORACLE_PRICE');
  });

  it('fails a leg whose quantity is not its raw amount scaled by the decimals Nexus sent', () => {
    const leg = (over: Partial<ReturnType<typeof adaLeg>>) => read(page([event(1, 'RECEIVE', [{ ...adaLeg('in', 2_000_000, '1.00'), ...over }])]));
    expect(leg({ quantity: '2' }).events[0].legs[0].quantity).toBe('2');
    expect(() => leg({ quantity: '2.000001' })).toThrow(TaxPageError);
    expect(() => leg({ quantity: '2000000' })).toThrow(TaxPageError);
    // No decimals sent: the quantity is the raw amount.
    expect(() => leg({ decimals: null, quantity: '2' })).toThrow(TaxPageError);
    expect(leg({ decimals: null, quantity: '2000000' }).events[0].legs[0].decimals).toBeNull();
    // Decimals dropped as unreadable: nothing to check the quantity against.
    expect(leg({ decimals: 300, quantity: '2' }).events[0].legs[0].decimals).toBeNull();
  });

  it('reads an empty cursor as the last page', () => {
    expect(read(page([], '')).nextCursor).toBeNull();
  });
});

describe('taxPresets', () => {
  const at = (iso: string) => Date.parse(iso);
  it('numbers a tax year by the year it starts in', () => {
    expect(currentTaxYear('GB', at('2026-04-05T12:00:00Z'))).toBe(2025);
    expect(currentTaxYear('GB', at('2026-04-06T12:00:00Z'))).toBe(2026);
    expect(currentTaxYear('AU', at('2026-06-30T12:00:00Z'))).toBe(2025);
    expect(currentTaxYear('DE', at('2026-01-01T12:00:00Z'))).toBe(2026);
    expect(currentTaxYear('OTHER', at('2026-12-03T00:00:00Z'))).toBe(2026);
  });

  it('turns the year over in the country’s own time zone, not in UTC', () => {
    // 23:30 UTC on 5 April is already 6 April in London (summer time).
    expect(currentTaxYear('GB', at('2026-04-05T23:30:00Z'))).toBe(2026);
    // 15:00 UTC on 30 June is 1 July in Sydney.
    expect(currentTaxYear('AU', at('2026-06-30T15:00:00Z'))).toBe(2026);
    // 23:30 UTC on 31 December is already 1 January in Tokyo.
    expect(currentTaxYear('JP', at('2026-12-31T23:30:00Z'))).toBe(2027);
    expect(currentTaxYear('US', at('2027-01-01T03:00:00Z'))).toBe(2026);
  });

  it('offers the running year back to 2017', () => {
    const years = taxYears('GB', at('2026-12-03T00:00:00Z'));
    expect(years[0]).toBe(2026);
    expect(years.at(-1)).toBe(2017);
  });

  it('names a year that spans two', () => {
    expect(taxYearName('GB', 2025)).toBe('2025–26');
    expect(taxYearName('AU', 2099)).toBe('2099–00');
    expect(taxYearName('US', 2025)).toBe('2025');
  });

  it('asks for a preset window, or a calendar year in UTC without a country', () => {
    expect(taxWindowParams('GB', 2025, 'GBP')).toEqual({ country: 'GB', taxYear: '2025' });
    expect(taxWindowParams('GB', 2025, 'EUR')).toEqual({ country: 'GB', taxYear: '2025', currency: 'EUR' });
    expect(taxWindowParams('OTHER', 2025, 'USD')).toEqual({ from: '2025-01-01', to: '2025-12-31', timezone: 'UTC', currency: 'USD' });
  });
});

describe('taxClient', () => {
  const ok = (data: unknown, status = 200, headers: Record<string, string> = {}) => ({ status, headers, data });

  it('reads Retry-After in seconds, bounded, with a default', () => {
    expect(retryAfterMs('8', 1)).toBe(8000);
    expect(retryAfterMs(undefined, 30_000)).toBe(30_000);
    expect(retryAfterMs('soon', 7000)).toBe(7000);
    expect(retryAfterMs('0', 7000)).toBe(1000);
    expect(retryAfterMs('99999', 7000)).toBe(300_000);
  });

  it('turns every answer into an outcome without its text', () => {
    expect(taxOutcome(ok(page([]))).kind).toBe('page');
    expect(taxOutcome(ok({ events: 'x' }))).toEqual({ kind: 'failed', status: 200 });
    expect(taxOutcome(ok({ status: 'PENDING' }, 202, { 'retry-after': '30' }))).toEqual({ kind: 'pending', retryAfterMs: 30_000 });
    expect(taxOutcome(ok({ errorCode: 'TAX_ORG_CONCURRENCY' }, 429, { 'retry-after': '6' }))).toEqual({ kind: 'busy', retryAfterMs: 6000 });
    expect(taxOutcome(ok({ errorCode: 'TAX_READ_BUSY' }, 429))).toEqual({ kind: 'busy', retryAfterMs: 7000 });
    expect(taxOutcome(ok({ errorCode: 'TAX_READ_TIMEOUT' }, 429, { 'retry-after': '5' }))).toEqual({ kind: 'timeout', retryAfterMs: 5000 });
    expect(taxOutcome(ok({ errorCode: 'TAX_CHAIN_NOT_READY' }, 503, { 'retry-after': '60' }))).toEqual({ kind: 'chainNotReady', retryAfterMs: 60_000 });
    expect(taxOutcome(ok({}, 503))).toEqual({ kind: 'failed', status: 503 });
    for (const status of [402, 403, 404]) expect(taxOutcome(ok({ addon: 'taxData' }, status))).toEqual({ kind: 'unavailable' });
    expect(taxOutcome(ok({ errorCode: 'TAX_BAD_STAKE_ADDRESS' }, 400))).toEqual({ kind: 'failed', status: 400 });
  });

  it('asks for one vault by GET and several by POST, with the same window and cursor', () => {
    const window = { country: 'GB', taxYear: '2025' };
    expect(taxRequest({ stakeAddresses: [VAULT_STAKE], window }, null)).toEqual({
      method: 'GET', path: `/api/tax/cardano/${VAULT_STAKE}/events`, params: { country: 'GB', taxYear: '2025', limit: '200', format: 'json' },
    });
    expect(taxRequest({ stakeAddresses: [VAULT_STAKE, OTHER_STAKE], window }, 'c1')).toEqual({
      method: 'POST', path: '/api/tax/cardano/events',
      body: { country: 'GB', taxYear: 2025, limit: 200, format: 'json', cursor: 'c1', stakeAddresses: [VAULT_STAKE, OTHER_STAKE] },
    });
  });

  it('sends a calendar window (no country) by POST as its own strings, with no taxYear', () => {
    const window = taxWindowParams('', 2025, 'USD');
    expect(window).toEqual({ from: '2025-01-01', to: '2025-12-31', timezone: 'UTC', currency: 'USD' });
    expect(taxRequest({ stakeAddresses: [VAULT_STAKE, OTHER_STAKE], window }, null)).toEqual({
      method: 'POST', path: '/api/tax/cardano/events',
      body: { from: '2025-01-01', to: '2025-12-31', timezone: 'UTC', currency: 'USD', limit: 200, format: 'json', stakeAddresses: [VAULT_STAKE, OTHER_STAKE] },
    });
  });

  it('sends one tax request at a time from a page, and passes the abort signal on', async () => {
    const releases: (() => void)[] = [];
    const seen: (AbortSignal | undefined)[] = [];
    const transport = vi.fn((request: { signal?: AbortSignal }) => new Promise<{ status: number; headers: Record<string, string>; data: unknown }>(resolve => {
      seen.push(request.signal);
      releases.push(() => resolve({ status: 200, headers: {}, data: page([]) }));
    }));
    const query = { stakeAddresses: [VAULT_STAKE], window: {} };
    const first = fetchTaxPage(query, null, transport, new AbortController().signal);
    const second = fetchTaxPage(query, null, transport);
    await Promise.resolve();
    await Promise.resolve();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(seen[0]).toBeInstanceOf(AbortSignal);
    releases[0]();
    expect((await first).kind).toBe('page');
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    releases[1]();
    expect((await second).kind).toBe('page');
  });

  it('gives up a queued request that is aborted before its turn', async () => {
    let release: () => void = () => undefined;
    const transport = vi.fn(() => new Promise<{ status: number; headers: Record<string, string>; data: unknown }>(resolve => {
      release = () => resolve({ status: 200, headers: {}, data: page([]) });
    }));
    const query = { stakeAddresses: [VAULT_STAKE], window: {} };
    const first = fetchTaxPage(query, null, transport);
    const controller = new AbortController();
    const queued = fetchTaxPage(query, null, transport, controller.signal);
    controller.abort();
    expect(await queued).toEqual({ kind: 'failed', status: null });
    release();
    await first;
    expect(transport).toHaveBeenCalledTimes(1);
    const aborted = new AbortController();
    aborted.abort();
    expect(await fetchTaxPage(query, null, transport, aborted.signal)).toEqual({ kind: 'failed', status: null });
  });

  it('answers failed when nothing came back', async () => {
    const transport = vi.fn(async () => { throw new Error('offline'); });
    expect(await fetchTaxPage({ stakeAddresses: [VAULT_STAKE], window: {} }, null, transport)).toEqual({ kind: 'failed', status: null });
  });

  it('sends no read of nobody', async () => {
    const transport = vi.fn(async () => ({ status: 200, headers: {}, data: page([]) }));
    expect(await fetchTaxPage({ stakeAddresses: [], window: {} }, null, transport)).toEqual({ kind: 'failed', status: null });
    expect(transport).not.toHaveBeenCalled();
  });

  it('fails a page with an event for a wallet the read did not name', async () => {
    const answer = (wallet: string) => vi.fn(async () => ({ status: 200, headers: {}, data: page([event(1, 'RECEIVE', [adaLeg('in', 1_000_000, '0.5')], { wallet })]) }));
    expect((await fetchTaxPage({ stakeAddresses: [VAULT_STAKE, OTHER_STAKE], window: {} }, null, answer(OTHER_STAKE))).kind).toBe('page');
    expect(await fetchTaxPage({ stakeAddresses: [VAULT_STAKE], window: {} }, null, answer(OTHER_STAKE))).toEqual({ kind: 'failed', status: 200 });
  });
});

describe('readTaxWindow', () => {
  const pageOf = (cursor: string | null, n = 1): TaxFetchOutcome => ({ kind: 'page', page: read(page([event(n, 'RECEIVE', [adaLeg('in', 1_000_000, '0.5')])], cursor)) });
  function harness(outcomes: TaxFetchOutcome[]) {
    let clock = 0;
    const cursors: (string | null)[] = [];
    const waits: { ms: number; reason: string; attempt: number; of: number | null }[] = [];
    const fetchPage = vi.fn(async (cursor: string | null) => {
      cursors.push(cursor);
      const next = outcomes.shift();
      if (!next) throw new Error('no more answers');
      return next;
    });
    const wait = vi.fn(async (ms: number, info: { reason: string; attempt: number; of: number | null }) => {
      waits.push({ ms, reason: info.reason, attempt: info.attempt, of: info.of });
      clock += ms;
    });
    return { fetchPage, wait, now: () => clock, cursors, waits };
  }

  it('follows nextCursor until it is absent, even past an empty page', async () => {
    const empty: TaxFetchOutcome = { kind: 'page', page: read(page([], 'c2')) };
    const h = harness([pageOf('c1'), empty, pageOf(null, 2)]);
    const result = await readTaxWindow(h);
    expect(result.kind).toBe('done');
    expect(h.cursors).toEqual([null, 'c1', 'c2']);
    if (result.kind === 'done') expect(result.pages).toHaveLength(3);
  });

  it('waits Retry-After on busy and asks again with the same cursor', async () => {
    const h = harness([pageOf('c1'), { kind: 'busy', retryAfterMs: 8000 }, { kind: 'busy', retryAfterMs: 6000 }, pageOf(null, 2)]);
    const result = await readTaxWindow(h);
    expect(result.kind).toBe('done');
    expect(h.cursors).toEqual([null, 'c1', 'c1', 'c1']);
    expect(h.waits.map(w => w.ms)).toEqual([8000, 6000]);
    expect(h.waits[0]).toMatchObject({ reason: 'busy', attempt: 2, of: null });
  });

  it('stops asking a busy Nexus after the budget, keeping the pages and cursor', async () => {
    const busy = Array.from({ length: 40 }, () => ({ kind: 'busy', retryAfterMs: 10_000 }) as TaxFetchOutcome);
    const h = harness([pageOf('c1'), ...busy]);
    const result = await readTaxWindow(h);
    expect(result).toMatchObject({ kind: 'stopped', reason: 'busy', resume: { cursor: 'c1' } });
    if (result.kind === 'stopped') expect(result.resume.pages).toHaveLength(1);
    expect(h.waits.reduce((a, w) => a + w.ms, 0)).toBeLessThanOrEqual(BUSY_BUDGET_MS);
  });

  it('tries a slow read three times, at least a minute apart', async () => {
    const h = harness([{ kind: 'timeout', retryAfterMs: 5000 }, { kind: 'timeout', retryAfterMs: 5000 }, { kind: 'timeout', retryAfterMs: 5000 }]);
    const result = await readTaxWindow(h);
    expect(result).toMatchObject({ kind: 'stopped', reason: 'timeout' });
    expect(h.waits).toEqual([
      { ms: TIMEOUT_MIN_WAIT_MS, reason: 'timeout', attempt: 2, of: 3 },
      { ms: TIMEOUT_MIN_WAIT_MS, reason: 'timeout', attempt: 3, of: 3 },
    ]);
  });

  it('waits for prices, then for the chain, each with its own count', async () => {
    const h = harness([{ kind: 'pending', retryAfterMs: 30_000 }, { kind: 'chainNotReady', retryAfterMs: 60_000 }, pageOf(null)]);
    expect((await readTaxWindow(h)).kind).toBe('done');
    expect(h.waits.map(w => [w.reason, w.attempt])).toEqual([['pending', 2], ['chainNotReady', 2]]);
  });

  it('runs out when 202 and 429 take turns: each reason keeps its own count', async () => {
    const turns = Array.from({ length: 30 }, (_, i) => (i % 2 === 0
      ? { kind: 'pending', retryAfterMs: 1000 }
      : { kind: 'busy', retryAfterMs: 1000 }) as TaxFetchOutcome);
    const h = harness(turns);
    expect(await readTaxWindow(h)).toMatchObject({ kind: 'stopped', reason: 'pending' });
    expect(h.waits.filter(w => w.reason === 'pending').map(w => w.attempt)).toEqual([2, 3, 4, 5, 6]);
  });

  it('waits no longer than the page budget in all, whatever the reasons', async () => {
    const turns = Array.from({ length: 30 }, (_, i) => (i % 2 === 0
      ? { kind: 'chainNotReady', retryAfterMs: 120_000 }
      : { kind: 'pending', retryAfterMs: 120_000 }) as TaxFetchOutcome);
    const h = harness(turns);
    const result = await readTaxWindow(h);
    expect(result.kind).toBe('stopped');
    expect(h.waits.reduce((a, w) => a + w.ms, 0)).toBeLessThanOrEqual(MAX_WAIT_PER_PAGE_MS);
  });

  it('stops at once when the service is unavailable or the answer is wrong', async () => {
    expect(await readTaxWindow(harness([{ kind: 'unavailable' }]))).toMatchObject({ kind: 'stopped', reason: 'unavailable' });
    expect(await readTaxWindow(harness([{ kind: 'failed', status: 500 }]))).toMatchObject({ kind: 'stopped', reason: 'failed' });
  });

  it('refuses pages of two different windows, and a cursor that does not move', async () => {
    const other = read(page([], null, { from: '2025-04-06T00:00:00Z', toExclusive: '2026-01-01T00:00:00Z', timezone: 'Europe/London' }));
    expect(await readTaxWindow(harness([pageOf('c1'), { kind: 'page', page: other }]))).toMatchObject({ kind: 'stopped', reason: 'failed' });
    expect(await readTaxWindow(harness([pageOf('c1'), pageOf('c1')]))).toMatchObject({ kind: 'stopped', reason: 'failed' });
  });

  it('goes on from a stop, and stops when cancelled', async () => {
    const first = read(page([event(1, 'RECEIVE', [])], 'c1'));
    const h = harness([pageOf(null, 2)]);
    const result = await readTaxWindow({ ...h, resume: { cursor: 'c1', pages: [first] } });
    expect(h.cursors).toEqual(['c1']);
    if (result.kind === 'done') expect(result.pages).toHaveLength(2);
    let cancelled = false;
    const c = harness([pageOf('c1')]);
    c.fetchPage.mockImplementationOnce(async () => { cancelled = true; return pageOf('c1'); });
    expect(await readTaxWindow({ ...c, cancelled: () => cancelled })).toMatchObject({ kind: 'stopped', reason: 'cancelled' });
  });
});

describe('taxDecimal', () => {
  it('adds and subtracts exactly', () => {
    expect(sumDecimals(['0.1', '0.2'])).toBe('0.3');
    expect(sumDecimals(['13375', '0.000000123', '1.5'])).toBe('13376.500000123');
    expect(sumDecimals([])).toBe('0');
    expect(subtractDecimals('1.5', '2.25')).toBe('-0.75');
    expect(subtractDecimals('2', '2.0')).toBe('0');
  });

  it('rounds half to even to two places', () => {
    expect(roundHalfEven('371.485')).toBe('371.48');
    expect(roundHalfEven('371.495')).toBe('371.50');
    expect(roundHalfEven('0.125')).toBe('0.12');
    expect(roundHalfEven('0.1251')).toBe('0.13');
    expect(roundHalfEven('7')).toBe('7.00');
    expect(roundHalfEven('-2.345')).toBe('-2.34');
    expect(roundHalfEven('-0.001')).toBe('0.00');
  });

  it('scales raw quantities by decimals', () => {
    expect(scaleQuantity(1_250_172_211n, 6)).toBe('1250.172211');
    expect(scaleQuantity(2_000_000n, 6)).toBe('2');
    expect(scaleQuantity(120000n, null)).toBe('120000');
  });
});

describe('summarize and taxRows', () => {
  const pages = [
    read(page([
      event(1, 'RECEIVE', [adaLeg('in', 25_000_000_000, '13375.00')]),
      event(2, 'DEPOSIT', [adaLeg('out', 2_000_000, '1.07')], { role: 'deposit', id: `${hash(2)}:${VAULT_STAKE}:deposit` }),
      event(3, 'REWARD', [adaLeg('in', 10_000_000, '5.30')]),
      event(4, 'REWARD', [adaLeg('in', 12_000_000, '6.10')]),
    ], 'c1')),
    read(page([
      event(40, 'SEND', [adaLeg('out', 3_200_181_453, '1712.10')]),
      event(70, 'RECEIVE', [hoskyLeg()]),
      event(80, 'REWARD_WITHDRAWAL', [{ ...adaLeg('in', 312_400_000, null), valueFiat: null, priceQuality: null }], { role: 'withdrawal' }),
      event(160, 'SEND', [adaLeg('out', 1_250_172_211, '668.84'), usdmLeg()], { flags: ['MULTI_TOKEN_TX'] }),
      event(200, 'UNCLASSIFIED', [adaLeg('out', 80_000_000, '25.60')], { flags: ['UNCLASSIFIED'] }),
    ])),
  ];

  it('sums Nexus values per type, leaving unpriced legs and withdrawals out', () => {
    const s = summarize(pages);
    expect(s).not.toBeNull();
    if (!s) return;
    expect(s.events).toBe(9);
    expect(s.pages).toBe(2);
    const g = Object.fromEntries(s.groups.map(x => [x.group, x]));
    expect(Object.keys(g)).toEqual(['received', 'sent', 'reward', 'withdrawal', 'deposit', 'unclassified']);
    expect(g['received']).toMatchObject({ events: 2, pricedEvents: 1, fiatIn: '13375', fiatOut: '0' });
    expect(g['sent'].fiatOut).toBe('2752.425');
    expect(g['reward']).toMatchObject({ events: 2, fiatIn: '11.4' });
    expect(g['reward'].amounts[0]).toMatchObject({ unit: 'lovelace', inRaw: 22_000_000n });
    expect(g['withdrawal']).toMatchObject({ valued: false, fiatIn: '0' });
    expect(g['sent'].amounts.map(a => a.unit === 'lovelace' ? 'ADA' : a.ticker)).toEqual(['ADA', 'USDM']);
  });

  it('counts coverage from the legs, and says when a vault fee sits inside its sends', () => {
    const s = summarize(pages);
    expect(s?.coverage).toEqual({
      legs: 9, pricedLegs: 8, noPriceLegs: 1, noPriceAssets: ['HOSKY'], staleLegs: 1, staleAssets: ['USDM'],
      unclassified: 1, flagged: 1, feesInsideSends: true,
    });
    expect(summarize([])).toBeNull();
  });

  it('groups rewards by month, newest row first, and flags what needs a look', () => {
    const rows = taxRows(pages.flatMap(p => [...p.events]), 'Europe/London');
    expect(rows[0].group).toBe('unclassified');
    const rewards = rows.filter(r => r.group === 'reward');
    expect(rewards).toHaveLength(1);
    expect(rewards[0]).toMatchObject({ rewardCount: 2, firstEpoch: 553, lastEpoch: 554, value: '11.4', ids: [expect.stringContaining(':553:'), expect.stringContaining(':554:')] });
    const hosky = rows.find(r => r.amounts.some(a => a.ticker === 'HOSKY'));
    expect(hosky).toMatchObject({ value: null, price: 'none', attention: true });
    const multi = rows.find(r => r.flags.includes('MULTI_TOKEN_TX'));
    expect(multi).toMatchObject({ value: '-1040.325', price: 'stale', attention: true });
    expect(rows.filter(r => matchesFilter(r, 'attention')).map(r => r.group).sort()).toEqual(['received', 'sent', 'unclassified']);
    expect(rows.filter(r => matchesFilter(r, 'rewards')).map(r => r.group)).toEqual(['withdrawal', 'reward']);
    expect(rows.filter(r => matchesFilter(r, 'deposits'))).toHaveLength(1);
  });
});

describe('taxCsv', () => {
  const HOSKY_UNIT = `${'a0'.repeat(28)}484f534b59`;
  const events = [
    readTaxPage(page([
      event(1, 'RECEIVE', [adaLeg('in', 25_000_000_000, '13375.005')]),
      event(2, 'REWARD', [adaLeg('in', 10_000_000, '5.30')]),
      event(3, 'REWARD_WITHDRAWAL', [{ ...adaLeg('in', 312_400_000, null), priceQuality: null }], { role: 'withdrawal' }),
      event(4, 'SEND', [adaLeg('out', 1_250_172_211, '668.84'), usdmLeg()]),
      event(5, 'TRADE', [adaLeg('out', 100_000_000, '53.10'), { ...hoskyLeg(), ticker: '-HYP' }], { trade: { tradeKind: 'DIRECT_SWAP', venues: ['Minswap', 'Splash'], tradePriceAda: '0.0008' } }),
      event(6, 'FEE', [adaLeg('out', 180_000, '0.10')], { role: 'fee' }),
      event(7, 'INTERNAL_TRANSFER', [], {}),
    ])).events,
  ].flat();

  it('writes Nexus’s columns, one row per leg, with two-decimal fiat and no formulas', () => {
    const csv = nexusTaxCsv(events, 'GBP');
    const lines = csv.split('\r\n');
    expect(csv.endsWith('\r\n')).toBe(true);
    expect(lines[0]).toBe(NEXUS_TAX_CSV_HEADER.join(','));
    expect(NEXUS_TAX_CSV_HEADER).toHaveLength(25);
    expect(lines).toHaveLength(1 + 8 + 1);
    const first = lines[1].split(',');
    expect(first[13]).toBe('13375.00');
    expect(first[14]).toBe('GBP');
    const reward = lines[2].split(',');
    expect(reward.slice(19, 23)).toEqual(['552', '554', 'member', POOL_HEX]);
    expect(lines[3].split(',')[13]).toBe('');
    expect(lines[5].split(',')[13]).toBe('371.48');
    expect(lines[7]).toContain(",'-HYP,");
    expect(lines[7]).toContain(',DIRECT_SWAP,Minswap;Splash,');
  });

  it('exports public messages by transaction and wallet, independently of owner notes', () => {
    const wrapped = 'a'.repeat(60) + ' ';
    const metadata = { wallet: VAULT_STAKE, publicMessages: new Map([[hash(4), ['=2+2', wrapped, 'Funding']]]) };
    const nexus = nexusTaxCsv(events, 'GBP', metadata);
    expect(nexus.split('\r\n')[0]).toBe([...NEXUS_TAX_CSV_HEADER, 'public_message'].join(','));
    expect(nexus.split(`"'=2+2\n${wrapped}Funding"`)).toHaveLength(3);
    expect(koinlyTaxCsv(events, 'GBP', VAULT_STAKE, metadata)).toContain(`CIP-20 · =2+2\n${wrapped}Funding`);
    expect(nexusTaxCsv(events, 'GBP', { ...metadata, wallet: 'other' })).not.toContain('Funding');
  });

  it('preserves multi-leg and trade data with quoted metadata, including multiline memos', () => {
    const metadata = { wallet: VAULT_STAKE, byTx: new Map([
      [hash(4), { memo: '=test,"A"\r\nQ1', reference: '+INV-42', tags: ['rent'] }],
      [hash(5), { memo: 'Swap #exchange' }],
    ]) };
    const nexus = taxCsvFile('nexus', events, 'GBP', VAULT_STAKE, metadata);
    expect(nexus.rowCount).toBe(8);
    expect(nexus.text.split('"\u0027=test,""A""\r\nQ1",\u0027+INV-42,,rent\r\n')).toHaveLength(3);
    const koinly = taxCsvFile('koinly', events, 'GBP', VAULT_STAKE, metadata);
    expect(koinly.rowCount).toBe(6);
    expect(koinly.text.match(/INV-42/g)).toHaveLength(2);
    expect(koinly.text).toContain('TRADE · -HYP · Swap #exchange');
    expect(koinly.text).toContain(',reward,REWARD epoch 552,');
    expect(nexusTaxCsv(events, 'GBP')).not.toMatch(/INV-42|#exchange/);
    expect(koinlyTaxCsv(events, 'GBP', VAULT_STAKE)).not.toMatch(/INV-42|#exchange/);
  });

  it('writes Koinly rows: rewards labelled, withdrawals left out, a swap on one row, tokens by unit', () => {
    const lines = koinlyTaxCsv(events, 'GBP', VAULT_STAKE).split('\r\n');
    expect(lines[0]).toBe(KOINLY_TAX_HEADER.join(','));
    expect(lines[1]).toMatch(/^2025-04-0\d \d\d:\d\d:\d\d UTC,,,25000\.000000,ADA,,,13375\.00,GBP,,RECEIVE,0{63}1$/);
    expect(lines[2]).toContain(',reward,REWARD epoch 552,');
    expect(lines.some(l => l.includes('REWARD_WITHDRAWAL'))).toBe(false);
    expect(lines.filter(l => l.includes(',SEND'))).toHaveLength(2);
    expect(lines.find(l => l.includes(',TRADE'))).toContain(`,100.000000,ADA,120000,${HOSKY_UNIT},,,53.10,GBP,,TRADE · -HYP,`);
    expect(lines.find(l => l.includes(',FEE,'))).toContain(',cost,FEE,');
    expect(lines).toHaveLength(1 + 1 + 1 + 2 + 1 + 1 + 1);
  });

  it('never names a token by a ticker that could pass for another currency', () => {
    const fake = readTaxPage(page([event(1, 'RECEIVE', [{ ...hoskyLeg(), ticker: 'BTC' }, { ...usdmLeg(), direction: 'in', ticker: 'USDT' }])])).events;
    const lines = koinlyTaxCsv(fake, 'GBP', VAULT_STAKE).split('\r\n').slice(1, 3);
    for (const l of lines) {
      const cells = l.split(',');
      expect(cells[4]).toMatch(/^[0-9a-f]{56,}$/);
      expect(cells[4]).not.toMatch(/^(BTC|USDT)$/);
    }
    expect(lines[0]).toContain('RECEIVE · BTC');
  });

  it('keeps Koinly’s file to one vault, whose moves to another are plain sends there', () => {
    const transfer = { transfer: { fromWallet: VAULT_STAKE, toWallet: OTHER_STAKE }, id: `${hash(9)}:${VAULT_STAKE}:transfer:${OTHER_STAKE}`, role: 'transfer' };
    const both = readTaxPage(page([
      event(9, 'INTERNAL_TRANSFER', [adaLeg('out', 4_300_000_000, '2150.00')], transfer),
      event(9, 'INTERNAL_TRANSFER', [adaLeg('in', 4_300_000_000, '2150.00')], { ...transfer, wallet: OTHER_STAKE, id: `${hash(9)}:${OTHER_STAKE}:transfer:${VAULT_STAKE}` }),
      event(10, 'RECEIVE', [adaLeg('in', 1_000_000, '0.5')], { wallet: OTHER_STAKE }),
    ])).events;
    const mine = koinlyTaxCsv(both, 'GBP', VAULT_STAKE).split('\r\n').filter(Boolean);
    expect(mine).toHaveLength(2);
    expect(mine[1]).toMatch(/,4300\.000000,ADA,,,,,2150\.00,GBP,,INTERNAL_TRANSFER,/);
    const theirs = koinlyTaxCsv(both, 'GBP', OTHER_STAKE).split('\r\n').filter(Boolean);
    expect(theirs).toHaveLength(3);
    // Nexus's own format keeps every vault, with its wallet column.
    expect(nexusTaxCsv(both, 'GBP').split('\r\n').filter(Boolean)).toHaveLength(4);
  });

  it('names the file by vault, preset and the window’s days in its own time zone', () => {
    expect(taxFileName('ab'.repeat(32), 'GB 2025–26', { from: '2025-04-05T23:00:00Z', toExclusive: '2026-04-05T23:00:00Z', timezone: 'Europe/London' }, 'nexus'))
      .toBe('gerovault-abababab-tax-GB-2025-26-2025-04-06_2026-04-05.csv');
    expect(taxFileName('ab'.repeat(32), 'DE 2025', { from: '2024-12-31T23:00:00Z', toExclusive: '2025-12-31T23:00:00Z', timezone: 'Europe/Berlin' }, 'nexus', 2))
      .toBe('gerovault-abababab-and-2-tax-DE-2025-2025-01-01_2025-12-31.csv');
    expect(taxFileName('cd'.repeat(32), 'calendar 2024', { from: '2024-01-01T00:00:00Z', toExclusive: '2025-01-01T00:00:00Z', timezone: 'UTC' }, 'koinly', 2))
      .toBe('gerovault-cdcdcdcd-tax-calendar-2024-2024-01-01_2024-12-31-koinly.csv');
  });
});

describe('a page as Nexus serialises it', () => {
  const p = readTaxPage(nexusPage);

  it('reads Nexus’s own shape: omitted trade / reward / transfer, plain-string quantities, hex pools', () => {
    expect(p.events).toHaveLength(4);
    const [reward, refund, trade, nft] = p.events;
    expect(reward.reward).toMatchObject({ rewardType: 'member', poolId: '0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef2735' });
    expect(reward.trade).toBeNull();
    expect(reward.legs[0].valueFiat).toBe('3.4294682350000000000000000000000000');
    expect(refund.reward?.poolId).toBeNull();
    expect(refund.legs[0]).toMatchObject({ quantity: '2.000000', valueAda: '2.000000', valueFiat: null });
    expect(nft.legs[0]).toMatchObject({ ticker: null, decimals: null, quantity: '1' });
    expect(trade.trade?.tradeKind).toBe('DIRECT_SWAP');
  });

  it('keeps third-party values it can read and drops the rest, never failing the page', () => {
    const trade = p.events[2];
    expect(trade.legs[1].decimals).toBe(38);
    expect(trade.legs[1].quantity).toBe('0.00000000000000000000000000000000012345');
    expect(trade.trade?.venues).toEqual(['Minswap', 'Spectrum']);
    const odd = readTaxPage(page([event(1, 'REWARD', [adaLeg('in', 1, '0.01')], {
      reward: { earnedEpoch: 1, spendableEpoch: 3, rewardType: 'mïr reward', poolId: 'pool:bad' },
      role: null,
    }), event(2, 'TRADE', [{ ...hoskyLeg(), decimals: 300 }, { ...hoskyLeg(), decimals: 31, quantity: scaleQuantity(120_000n, 31) }], {
      trade: { tradeKind: 'MAYBE SWAP', venues: [42, 'Ok'], tradePriceAda: 'n/a' },
    })]));
    expect(odd.events[0].reward).toMatchObject({ rewardType: 'unknown', poolId: null });
    expect(odd.events[0].role).toBe('');
    expect(odd.events[1].legs.map(l => l.decimals)).toEqual([null, 31]);
    expect(odd.events[1].trade).toEqual({ tradeKind: 'UNKNOWN', venues: ['Ok'], tradePriceAda: null });
  });

  it('shows a hex pool as pool1…', () => {
    expect(poolIdText('0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef2735')).toMatch(/^pool1[0-9a-z]{51}$/);
    expect(poolIdText('pool1abc')).toBe('pool1abc');
  });

  it('summarises it, values each way for a trade, and pools on the reward row', () => {
    const s = summarize([p]);
    expect(s?.coverage).toMatchObject({ legs: 5, pricedLegs: 2, noPriceLegs: 3, flagged: 1 });
    const rows = taxRows(p.events, 'Europe/London');
    const trade = rows.find(r => r.group === 'trade');
    expect(isOneWay('trade')).toBe(false);
    expect(trade).toMatchObject({ fiatIn: '0', fiatOut: '53.1', partlyPriced: true });
    expect(rows.find(r => r.group === 'reward')?.pools).toEqual(['0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef2735']);
    expect(['received', 'reward', 'refund', 'sent', 'fee', 'deposit'].every(g => isOneWay(g as never))).toBe(true);
  });
});
