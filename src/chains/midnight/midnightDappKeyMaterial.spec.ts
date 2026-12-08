// @vitest-environment node
//
// The key material a DApp proving job hands to zkir: exactly the job's own
// circuit and the pinned parameters for its size, nothing else.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from 'node:process';
import { describe, expect, it, vi } from 'vitest';
import { readPinnedSrs } from './midnightDappCircuitWorker';
import { DappCircuitError, makeDappKeyMaterial } from './midnightDappKeyMaterial';
import type { MidnightZkFile } from './midnightZkKeys';
import { zkirVersionOf } from './midnightZkirVersion';

const ir = new Uint8Array([1, 2, 3]);
const proverKey = new Uint8Array([4, 5]);
const verifierKey = new Uint8Array([6]);
const params = new Uint8Array([9, 9, 9]);

describe('makeDappKeyMaterial', () => {
  it("resolves the job's own circuit and nothing else", async () => {
    const km = makeDappKeyMaterial({ ir, proverKey, verifierKey }, 'increment', 6, vi.fn());
    await expect(km.lookupKey('increment')).resolves.toEqual({ proverKey, verifierKey, ir });
    await expect(km.lookupKey('other')).resolves.toBeUndefined();
  });

  it('reads parameters for its own k, once', async () => {
    const readSrs = vi.fn(async () => params);
    const km = makeDappKeyMaterial({ ir, proverKey, verifierKey }, 'increment', 13, readSrs);
    await expect(km.getParams(13)).resolves.toBe(params);
    await expect(km.getParams(13)).resolves.toBe(params);
    expect(readSrs).toHaveBeenCalledTimes(1);
    expect(readSrs).toHaveBeenCalledWith(13);
  });

  it('refuses parameters for any other k', async () => {
    const readSrs = vi.fn(async () => params);
    const km = makeDappKeyMaterial({ ir, proverKey, verifierKey }, 'increment', 13, readSrs);
    const error = await km.getParams(14).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DappCircuitError);
    expect((error as DappCircuitError).code).toBe('failed');
    expect(readSrs).not.toHaveBeenCalled();
  });

  it('retries a failed parameter read', async () => {
    const readSrs = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(params);
    const km = makeDappKeyMaterial({ ir }, 'increment', 13, readSrs);
    await expect(km.getParams(13)).rejects.toThrow('offline');
    await expect(km.getParams(13)).resolves.toBe(params);
  });

  // Real WASM, no proof: the v3 fixture's keys load through the provider and
  // zkir-v3 reads its size from the IR the provider hands out.
  it.runIf(env['MIDNIGHT_PROVE'] === '1')('loads the v3 counter fixture with zkir-v3', async () => {
    const dir = join(__dirname, 'fixtures/dapp-counter');
    const [fixtureIr, fixtureProver, fixtureVerifier] = await Promise.all(
      ['increment.bzkir', 'increment.prover', 'increment.verifier'].map(async (f) => new Uint8Array(await readFile(join(dir, f)))),
    );
    expect(zkirVersionOf(fixtureIr)).toBe(3);
    const zkir = await import('@midnightntwrk/zkir-v3');
    const k = zkir.Zkir.deserialize(fixtureIr).getK();
    expect(k).toBe(6);
    const fromAssets = async (file: MidnightZkFile) =>
      new Uint8Array(await readFile(join(__dirname, '../../assets/midnight-zk', file.name)));
    const readSrs = vi.fn((size: number) => readPinnedSrs(size, fromAssets));
    const km = makeDappKeyMaterial({ ir: fixtureIr, proverKey: fixtureProver, verifierKey: fixtureVerifier }, 'increment', k, readSrs);
    // The bundled k=6 parameters, verified against their pin.
    await expect(km.getParams(6)).resolves.toHaveLength(192 * 2 ** 6 + 388);
    const material = await km.lookupKey('increment');
    expect(material?.ir).toBe(fixtureIr);
    expect(material?.proverKey.length).toBeGreaterThan(0);
    expect(material?.verifierKey.length).toBeGreaterThan(0);
    // The provider zkir builds over it exposes the same lookup.
    const provider = zkir.provingProvider(km);
    await expect(provider.lookupKey('increment')).resolves.toBeDefined();
  });
});
