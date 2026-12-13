// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDustLightTransport, DUST_LIGHT_SYNC_REQUESTS_PER_SECOND, resetDustLightSyncPaceForTest } from './midnightDustLightTransport';
import { getMidnightEndpoints } from './midnightConfig';
import type { DustSyncBlock } from './midnightDustLightSync';

const auth = vi.hoisted(() => ({ token: vi.fn(), refresh: vi.fn() }));
const log = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@/services/nexusDevice.service', () => ({ getNexusAccessToken: auth.token, reauthenticateNexus: auth.refresh }));
describe('DUST projection transport', () => {
  const fetchMock = vi.fn();
  const endpoints = getMidnightEndpoints('Mainnet')!;
  const block = { hash: 'ab'.repeat(32) } as DustSyncBlock;
  beforeEach(() => {
    resetDustLightSyncPaceForTest();
    vi.resetAllMocks(); vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(log.warn);
    auth.token.mockResolvedValue('first'); auth.refresh.mockResolvedValue('fresh');
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it('resumes the same pinned page after Retry-After without restarting synchronization', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '2' } }))
      .mockResolvedValueOnce(Response.json({ blockHash: block.hash, transactions: [], nextBlock: 500001 }));
    const result = createDustLightTransport(endpoints, new AbortController().signal).spends(block, ['12'], 250001, 500000);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ transactions: [], nextBlock: 500001 });
    expect(fetchMock.mock.calls[1]).toEqual(fetchMock.mock.calls[0]);
    expect(log.warn).toHaveBeenCalledWith('Midnight DUST projection request rejected', {
      operation: 'spends', status: 429, retryInMs: 2000,
    });
    expect(auth.refresh).not.toHaveBeenCalled();
  });
  it.each([
    ['Thu, 01 Oct 2026 15:00:03 GMT', 3000],
    ['invalid', 1000],
    ['0', 1000],
  ])('waits safely for Retry-After %s', async (header, delay) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-01T15:00:00Z'));
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': header } }))
      .mockResolvedValueOnce(Response.json({ version: 1 }));
    const result = createDustLightTransport(endpoints, new AbortController().signal).snapshot('public-address');
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ version: 1 });
  });
  it('reports each server answer as activity, rate limits included, but not a request still waiting', async () => {
    vi.useFakeTimers();
    const activity = vi.fn();
    let answer!: (response: Response) => void;
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '2' } }))
      .mockReturnValueOnce(new Promise<Response>(resolve => { answer = resolve; }));
    const result = createDustLightTransport(endpoints, new AbortController().signal, activity)
      .spends(block, ['12'], 250001, 500000);
    await vi.advanceTimersByTimeAsync(0);
    expect(activity).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(activity).toHaveBeenCalledTimes(1);
    answer(Response.json({ blockHash: block.hash, transactions: [], nextBlock: 500001 }));
    await expect(result).resolves.toEqual({ transactions: [], nextBlock: 500001 });
    // The second reply's headers, then its body.
    expect(activity).toHaveBeenCalledTimes(3);
  });
  it('bounds persistent rate limits and exponential fallback delays', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(() => Promise.resolve(new Response('', { status: 429 })));
    const result = expect(createDustLightTransport(endpoints, new AbortController().signal).snapshot('public-address'))
      .rejects.toThrow('busy');
    await vi.advanceTimersByTimeAsync(25_000);
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(log.warn.mock.calls.map(call => call[1].retryInMs)).toEqual([1000, 2000, 4000, 8000, 10000, null]);
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['31', '1' + '0'.repeat(308), '9'.repeat(400)])('does not retry earlier than a long server delay', async header => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': header } }));
    await expect(createDustLightTransport(endpoints, new AbortController().signal).snapshot('public-address'))
      .rejects.toThrow('busy');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('stops and clears the backoff timer when the shared deadline expires', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValue(new Response('', { status: 429, headers: { 'Retry-After': '1' } }));
    const controller = new AbortController();
    const result = expect(createDustLightTransport(endpoints, controller.signal).snapshot('public-address'))
      .rejects.toThrow('cancelled');
    await vi.advanceTimersByTimeAsync(500);
    controller.abort(new Error('cancelled'));
    await result;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('can refresh an expired token after a rate limit without repeatedly refreshing', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(new Response('', { status: 429 }))
      .mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(Response.json({ version: 1 }));
    const result = createDustLightTransport(endpoints, new AbortController().signal).snapshot('public-address');
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The retry with the fresh token waits for its own slot, one pace step after the 401.
    await vi.advanceTimersByTimeAsync(250);
    await expect(result).resolves.toEqual({ version: 1 });
    expect(auth.refresh).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[2][1].headers.Authorization).toBe('Bearer fresh');
  });
  it('does not repeatedly hit an exhausted upstream daily quota', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 402 }));
    await expect(createDustLightTransport(endpoints, new AbortController().signal).snapshot('public-address'))
      .rejects.toThrow('temporarily unavailable');
    expect(fetchMock).toHaveBeenCalledOnce();
  });
  it('retries once after token expiry and sends only public projection fields', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }))
      .mockResolvedValueOnce(Response.json({ blockHash: block.hash, transactions: [], nextBlock: null }));
    const signal = new AbortController().signal;
    await createDustLightTransport(endpoints, signal).spends(block, ['12'], 0, 100);
    expect(auth.refresh).toHaveBeenCalledOnce();
    expect(auth.refresh).toHaveBeenCalledWith('first');
    expect(fetchMock.mock.calls[1]).toEqual([expect.stringContaining('/midnight-mainnet/dust/light-sync'), {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fresh' },
      body: JSON.stringify({ operation: 'spends', blockHash: block.hash, prefixes: ['12'], fromBlock: 0, toBlock: 100 }), signal,
    }]);
  });
  it('rejects a different pinned block', async () => {
    fetchMock.mockResolvedValue(Response.json({ blockHash: 'cd'.repeat(32), updates: [] }));
    await expect(createDustLightTransport(endpoints, new AbortController().signal).commitments(block, []))
      .rejects.toThrow('snapshot mismatch');
  });
  it('stops waiting when shared authentication stalls', async () => {
    auth.token.mockReturnValue(new Promise(() => {}));
    const controller = new AbortController();
    const result = expect(createDustLightTransport(endpoints, controller.signal).snapshot('public-address')).rejects.toThrow('cancelled');
    controller.abort(new Error('cancelled'));
    await result;
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('fails promptly on unavailable service without retrying a replay path', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 503 }));
    await expect(createDustLightTransport(endpoints, new AbortController().signal).snapshot('public-address'))
      .rejects.toThrow('temporarily unavailable');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  // Preprod, 2026-11-22: one 503 and one 502 each ended a synchronization that had been
  // running for minutes.
  describe('transient failures of a page pinned to the snapshot', () => {
    const page = () => Response.json({ blockHash: block.hash, transactions: [], nextBlock: null });
    it.each([502, 503, 504])('retries a %i with back-off and resumes the same page', async status => {
      vi.useFakeTimers();
      fetchMock.mockResolvedValueOnce(new Response('', { status }))
        .mockResolvedValueOnce(new Response('', { status }))
        .mockResolvedValueOnce(page());
      const result = createDustLightTransport(endpoints, new AbortController().signal).spends(block, ['12'], 0, 100);
      await vi.advanceTimersByTimeAsync(1999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(4000);
      await expect(result).resolves.toEqual({ transactions: [], nextBlock: null });
      expect(fetchMock.mock.calls[2]).toEqual(fetchMock.mock.calls[0]);
      expect(log.warn.mock.calls.map(call => call[1])).toEqual([
        { operation: 'spends', status, retryInMs: 2000 }, { operation: 'spends', status, retryInMs: 4000 },
      ]);
    });
    it('gives up after three retries', async () => {
      vi.useFakeTimers();
      fetchMock.mockImplementation(() => Promise.resolve(new Response('', { status: 503 })));
      const result = expect(createDustLightTransport(endpoints, new AbortController().signal)
        .commitments(block, [{ startIndex: 0, endIndex: 9 }])).rejects.toThrow('temporarily unavailable');
      await vi.advanceTimersByTimeAsync(14_000);
      await result;
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(log.warn.mock.calls.map(call => call[1].retryInMs)).toEqual([2000, 4000, 8000, null]);
      expect(vi.getTimerCount()).toBe(0);
    });
    it('honours a Retry-After on a 503, and never retries before it', async () => {
      vi.useFakeTimers();
      fetchMock.mockResolvedValueOnce(new Response('', { status: 503, headers: { 'Retry-After': '5' } })).mockResolvedValueOnce(page());
      const result = createDustLightTransport(endpoints, new AbortController().signal).spends(block, ['12'], 0, 100);
      await vi.advanceTimersByTimeAsync(4999);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(result).resolves.toEqual({ transactions: [], nextBlock: null });
    });
    it('retries a dropped connection and an answer cut mid-body, without counting a dropped connection as activity', async () => {
      vi.useFakeTimers();
      const activity = vi.fn();
      const cut = new Response('{"blockHash":"', { status: 200, headers: { 'Content-Type': 'application/json' } });
      fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(cut).mockResolvedValueOnce(page());
      const result = createDustLightTransport(endpoints, new AbortController().signal, activity).spends(block, ['12'], 0, 100);
      await vi.advanceTimersByTimeAsync(0);
      expect(activity).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2000 + 4000);
      await expect(result).resolves.toEqual({ transactions: [], nextBlock: null });
      // The cut answer's headers, then the good answer's headers and body.
      expect(activity).toHaveBeenCalledTimes(3);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
    it('gives a dropped connection back to the caller once the retries are spent', async () => {
      vi.useFakeTimers();
      fetchMock.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
      const result = expect(createDustLightTransport(endpoints, new AbortController().signal).spends(block, ['12'], 0, 100))
        .rejects.toThrow('Failed to fetch');
      await vi.advanceTimersByTimeAsync(14_000);
      await result;
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });
    it('stops retrying when the shared deadline expires', async () => {
      vi.useFakeTimers();
      fetchMock.mockImplementation(() => Promise.resolve(new Response('', { status: 502 })));
      const controller = new AbortController();
      const result = expect(createDustLightTransport(endpoints, controller.signal).spends(block, ['12'], 0, 100))
        .rejects.toThrow('cancelled');
      await vi.advanceTimersByTimeAsync(500);
      controller.abort(new Error('cancelled'));
      await result;
      expect(vi.getTimerCount()).toBe(0);
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    it.each([400, 409, 500])('does not retry a %i: the same request would get the same answer', async status => {
      fetchMock.mockResolvedValue(new Response('', { status }));
      await expect(createDustLightTransport(endpoints, new AbortController().signal).spends(block, ['12'], 0, 100))
        .rejects.toThrow('temporarily unavailable');
      expect(fetchMock).toHaveBeenCalledOnce();
    });
    it('does not retry a snapshot whose connection dropped: nothing is lost by starting again', async () => {
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
      await expect(createDustLightTransport(endpoints, new AbortController().signal).snapshot('public-address'))
        .rejects.toThrow('Failed to fetch');
      expect(fetchMock).toHaveBeenCalledOnce();
    });
  });
  describe('request pace', () => {
    const page = (fromBlock: number) => Response.json({ blockHash: block.hash, transactions: [], nextBlock: fromBlock + 1 });
    /** Most fetch starts inside any one-second window. */
    const busiestSecond = (starts: number[]) => Math.max(...starts.map(at => starts.filter(t => t >= at && t < at + 1000).length));

    it('spaces a burst of pages to four a second, across transports, and still answers every page', async () => {
      vi.useFakeTimers();
      const starts: number[] = [];
      const origin = Date.now();
      fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
        starts.push(Date.now() - origin);
        return page(JSON.parse(String(init.body)).fromBlock);
      });
      const signal = new AbortController().signal;
      // A spend scan's side-by-side slices, plus a second build of the same network at once.
      const first = createDustLightTransport(endpoints, signal);
      const second = createDustLightTransport(endpoints, signal);
      const pages = Array.from({ length: 12 }, (_, i) => (i % 2 ? second : first).spends(block, ['12'], i * 10, i * 10 + 9));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(999);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1_800);
      await expect(Promise.all(pages)).resolves.toHaveLength(12);
      expect(starts).toEqual(Array.from({ length: 12 }, (_, i) => i * 250));
      expect(busiestSecond(starts)).toBe(4);
      expect(DUST_LIGHT_SYNC_REQUESTS_PER_SECOND).toBe(4);
    });

    it('keeps queued starts spaced when a suspended page wakes with several timers due', async () => {
      vi.useFakeTimers();
      const now = performance.now.bind(performance);
      // Timers due before 1 s are processed together when the page can run again.
      vi.spyOn(performance, 'now').mockImplementation(() => now() === 0 ? 0 : Math.max(1000, now()));
      const starts: number[] = [];
      fetchMock.mockImplementation(async () => {
        starts.push(performance.now());
        return page(0);
      });
      const transport = createDustLightTransport(endpoints, new AbortController().signal);
      const pages = Array.from({ length: 4 }, () => transport.spends(block, ['12'], 0, 9));
      await vi.advanceTimersByTimeAsync(2_000);
      await Promise.all(pages);
      expect(starts).toEqual([0, 1000, 1250, 1500]);
    });

    it('cancelling a queued request leaves the next slot available to another transport', async () => {
      vi.useFakeTimers();
      fetchMock.mockImplementation(async () => page(0));
      const controller = new AbortController();
      const first = createDustLightTransport(endpoints, new AbortController().signal);
      const cancelled = createDustLightTransport(endpoints, controller.signal);
      await first.spends(block, ['12'], 0, 9);
      const pending = expect(cancelled.spends(block, ['12'], 10, 19)).rejects.toThrow('cancelled');
      const next = first.spends(block, ['12'], 20, 29);
      await vi.advanceTimersByTimeAsync(100);
      controller.abort(new Error('cancelled'));
      await pending;
      await vi.advanceTimersByTimeAsync(150);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await next;
    });

    it('keeps a quiet transport immediate: a lone request does not wait', async () => {
      vi.useFakeTimers();
      fetchMock.mockImplementationOnce(async () => Response.json({ version: 1 }));
      const transport = createDustLightTransport(endpoints, new AbortController().signal);
      await expect(transport.snapshot('public-address')).resolves.toEqual({ version: 1 });
      await vi.advanceTimersByTimeAsync(5_000);
      fetchMock.mockImplementationOnce(async () => Response.json({ version: 2 }));
      await expect(transport.snapshot('public-address')).resolves.toEqual({ version: 2 });
    });

    it('holds every request to the network for a 429\'s Retry-After, not only the one refused', async () => {
      vi.useFakeTimers();
      const starts: number[] = [];
      const origin = Date.now();
      let refused = false;
      fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
        starts.push(Date.now() - origin);
        if (!refused) {
          refused = true;
          return new Response('', { status: 429, headers: { 'Retry-After': '3' } });
        }
        return page(JSON.parse(String(init.body)).fromBlock);
      });
      const transport = createDustLightTransport(endpoints, new AbortController().signal);
      const pages = [0, 10, 20, 30].map(from => transport.spends(block, ['12'], from, from + 9));
      await vi.advanceTimersByTimeAsync(2_999);
      // The others had their slots at 250, 500 and 750 ms: the refusal came first and moved them.
      expect(starts).toEqual([0]);
      await vi.advanceTimersByTimeAsync(1);
      expect(starts).toEqual([0, 3_000]);
      await vi.advanceTimersByTimeAsync(750);
      await expect(Promise.all(pages)).resolves.toHaveLength(4);
      expect(starts).toEqual([0, 3_000, 3_250, 3_500, 3_750]);
    });

    it('lets a request waiting for its slot be cancelled, and leaves no timer behind', async () => {
      vi.useFakeTimers();
      fetchMock.mockImplementation(async () => page(0));
      const controller = new AbortController();
      const transport = createDustLightTransport(endpoints, controller.signal);
      const firstPage = transport.spends(block, ['12'], 0, 9);
      const waiting = expect(transport.spends(block, ['12'], 10, 19)).rejects.toThrow('cancelled');
      await vi.advanceTimersByTimeAsync(100);
      controller.abort(new Error('cancelled'));
      await waiting;
      await expect(firstPage).resolves.toBeDefined();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([['back', -3_600_000], ['forward', 3_600_000], ['back a little', -2_000]])(
      'keeps the same pace when the wall clock is set %s', async (_direction, step) => {
        vi.useFakeTimers();
        fetchMock.mockImplementation(async () => Response.json({ version: 1 }));
        const transport = createDustLightTransport(endpoints, new AbortController().signal);
        await transport.snapshot('public-address');
        vi.setSystemTime(Date.now() + step);
        const next = transport.snapshot('public-address');
        // Neither held until the wall clock catches up nor let through early.
        await vi.advanceTimersByTimeAsync(249);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        await expect(next).resolves.toEqual({ version: 1 });
        expect(fetchMock).toHaveBeenCalledTimes(2);
      },
    );
  });
});
