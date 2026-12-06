import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import {
  stageDappJob,
  takeDappJob,
  deleteDappJob,
  deleteDappJobsForOrigin,
  sweepDappJobs,
} from '@/chains/midnight/midnightDappProvingStaging';

const bytes = (...n: number[]) => new Uint8Array(n);

describe('midnightDappProvingStaging', () => {
  it('stages then takes equal bytes, and a second take is empty', async () => {
    const id = await stageDappJob(
      { origin: 'https://a', preimage: bytes(1, 2, 3), ir: bytes(4), proverKey: bytes(5, 6), verifierKey: bytes(7) },
      1000,
    );
    const job = await takeDappJob(id);
    expect(job).toBeDefined();
    expect(job!.origin).toBe('https://a');
    expect(job!.createdAt).toBe(1000);
    expect(Array.from(job!.preimage)).toEqual([1, 2, 3]);
    expect(Array.from(job!.ir!)).toEqual([4]);
    expect(Array.from(job!.proverKey!)).toEqual([5, 6]);
    expect(Array.from(job!.verifierKey!)).toEqual([7]);
    expect(await takeDappJob(id)).toBeUndefined();
  });

  it('returns a 32-hex job id, distinct per job', async () => {
    const a = await stageDappJob({ origin: 'https://a', preimage: bytes(1) });
    const b = await stageDappJob({ origin: 'https://a', preimage: bytes(1) });
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    await deleteDappJob(a);
    expect(await takeDappJob(a)).toBeUndefined();
    await deleteDappJob(b);
  });

  it('deletes only one origin and returns the count', async () => {
    const a1 = await stageDappJob({ origin: 'https://a', preimage: bytes(1) });
    const a2 = await stageDappJob({ origin: 'https://a', preimage: bytes(2) });
    const b = await stageDappJob({ origin: 'https://b', preimage: bytes(3) });
    expect(await deleteDappJobsForOrigin('https://a')).toBe(2);
    expect(await takeDappJob(a1)).toBeUndefined();
    expect(await takeDappJob(a2)).toBeUndefined();
    expect(await takeDappJob(b)).toBeDefined();
  });

  it('sweeps only rows older than the max age', async () => {
    const now = 10_000_000;
    const old = await stageDappJob({ origin: 'https://a', preimage: bytes(1) }, now - 600_001);
    const edge = await stageDappJob({ origin: 'https://a', preimage: bytes(2) }, now - 600_000);
    const fresh = await stageDappJob({ origin: 'https://a', preimage: bytes(3) }, now);
    expect(await sweepDappJobs(600_000, now)).toBe(1);
    expect(await takeDappJob(old)).toBeUndefined();
    expect(await takeDappJob(edge)).toBeDefined();
    expect(await takeDappJob(fresh)).toBeDefined();
  });
});

const DB = 'gero-midnight-dapp-proving';
const del = () => new Promise<void>((res, rej) => {
  const r = indexedDB.deleteDatabase(DB);
  r.onsuccess = () => res();
  r.onerror = () => rej(r.error);
});
const precreate = (withStore: boolean) => new Promise<void>((res, rej) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => { if (withStore) r.result.createObjectStore('jobs'); };
  r.onsuccess = () => { r.result.close(); res(); };
  r.onerror = () => rej(r.error);
});

describe('schema repair on open', () => {
  it('adds the origin index to an existing v1 database without it', async () => {
    await del();
    await precreate(true);
    const id = await stageDappJob({ origin: 'https://a', preimage: bytes(1) });
    expect(await deleteDappJobsForOrigin('https://a')).toBe(1);
    expect(await takeDappJob(id)).toBeUndefined();
  });

  it('creates the store in an existing v1 database without it', async () => {
    await del();
    await precreate(false);
    const id = await stageDappJob({ origin: 'https://a', preimage: bytes(1) });
    expect(await takeDappJob(id)).toBeDefined();
  });

  it('completes once a held connection closes and leaks none', async () => {
    await del();
    await precreate(true);
    const held = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open(DB);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    // The repair open must wait for this connection; close it shortly after.
    const job = stageDappJob({ origin: 'https://a', preimage: bytes(1) });
    setTimeout(() => held.close(), 20);
    const id = await job;
    expect(await takeDappJob(id)).toBeDefined();
    // A later upgrade is not blocked by a connection left open by the module.
    const blocked = await new Promise<boolean>((res, rej) => {
      let wasBlocked = false;
      const r = indexedDB.open(DB, 99);
      r.onblocked = () => { wasBlocked = true; };
      r.onsuccess = () => { r.result.close(); res(wasBlocked); };
      r.onerror = () => rej(r.error);
    });
    expect(blocked).toBe(false);
  });
});
