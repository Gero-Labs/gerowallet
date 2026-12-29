import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWorkerStart, WORKER_START_CAP_MS } from './workerStart';

describe('createWorkerStart', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** Whether `promise` has settled by now, timers untouched. */
  const settled = async (promise: Promise<void>) => {
    let done = false;
    void promise.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(0);
    return done;
  };

  it('has nothing to wait for once the start is over, so a click still counts as a user gesture', () => {
    const start = createWorkerStart();
    start.finish();
    expect(start.pending(() => false)).toBeNull();
  });

  it('has nothing to wait for once the wallet is open, though the start still runs', () => {
    expect(createWorkerStart().pending(() => true)).toBeNull();
  });

  it('waits for the start to finish when no wallet is open yet', async () => {
    const start = createWorkerStart();
    const wait = start.pending(() => false)!;
    expect(await settled(wait)).toBe(false);
    start.finish();
    expect(await settled(wait)).toBe(true);
  });

  it('stops waiting when the wallet opens before the start is over (a first sync holds the login)', async () => {
    let open = false;
    const wait = createWorkerStart().pending(() => open)!;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await settled(wait)).toBe(false);
    open = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(await settled(wait)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never waits longer than the cap', async () => {
    const start = createWorkerStart();
    const wait = start.pending(() => false)!;
    const booted = start.booted();
    await vi.advanceTimersByTimeAsync(WORKER_START_CAP_MS - 1);
    expect(await settled(wait)).toBe(false);
    expect(await settled(booted)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled(wait)).toBe(true);
    expect(await settled(booted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** Source tripwire: background.ts cannot be loaded in a unit test. */
describe('requests that reach a starting worker', () => {
  const bg = readFileSync(join(__dirname, 'background.ts'), 'utf8');
  const handler = (name: string) => {
    const start = bg.indexOf(`app.add(${name},`);
    expect(start).toBeGreaterThan(-1);
    return bg.slice(start, bg.indexOf('\napp.add', start + 10));
  };

  it('enable() waits for the login before it takes the logged-out path', () => {
    const body = handler('METHOD.enable');
    const wait = body.indexOf('const starting = workerStart.pending(() => !!walletManager.getWallet());');
    expect(wait).toBeGreaterThan(-1);
    // Every path that opens a panel or a popup is inside `route`, which runs after the wait.
    expect(body.slice(wait)).toMatch(/if \(starting\) starting\.then\(route\)\.catch\(failed\);\s+else route\(\);/);
    expect(body.indexOf('if (!walletManager.getWallet()) return coldStartEnable();')).toBeGreaterThan(body.indexOf('const route = () => {'));
  });

  it('isEnabled() waits for the connected sites of the wallet being logged in', () => {
    expect(handler('METHOD.isEnabled')).toContain('workerStart.pending(() => !!walletManager.getWallet())');
  });
});
