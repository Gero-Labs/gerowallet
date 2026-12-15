import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBeaconQueue } from './beaconQueue';

const BACKEND = 'https://backend.test';
let fetchMock: ReturnType<typeof vi.fn>;
const settle = async (): Promise<void> => { for (let tick = 0; tick < 20; tick++) await Promise.resolve(); };
const advance = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); await settle(); };
const body = (call: number): { events: unknown[] } => JSON.parse(fetchMock.mock.calls[call]![1].body as string);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('VITE_BACKEND_URL', BACKEND);
  fetchMock = vi.fn().mockResolvedValue({ status: 204 });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('createBeaconQueue', () => {
  it('batches 30 events as 25 + 5', async () => {
    const queue = createBeaconQueue<{ n: number }>({ path: '/api/usage/events', allowed: async () => true });
    for (let n = 0; n < 30; n++) queue.push({ n });
    queue.flush();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(body(0).events).toHaveLength(25);
    expect(body(1).events).toHaveLength(5);
    expect(fetchMock.mock.calls[0]![0]).toBe(`${BACKEND}/api/usage/events`);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
  });

  it('flushes after 2 s quiet', async () => {
    const queue = createBeaconQueue<{ n: number }>({ path: '/api/usage/events', allowed: async () => true });
    queue.push({ n: 1 });
    await advance(1999);
    expect(fetchMock).not.toHaveBeenCalled();
    await advance(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('drops the queue when allowed() resolves false', async () => {
    let ok = false;
    const queue = createBeaconQueue<{ n: number }>({ path: '/api/usage/events', allowed: async () => ok });
    queue.push({ n: 1 });
    queue.flush();
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    ok = true;
    queue.push({ n: 2 });
    queue.flush();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body(0).events).toEqual([{ n: 2 }]);
  });

  it('never throws when fetch rejects', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    const queue = createBeaconQueue<{ n: number }>({ path: '/api/usage/events', allowed: async () => true });
    queue.push({ n: 1 });
    expect(() => queue.flush()).not.toThrow();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
