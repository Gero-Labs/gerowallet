// @vitest-environment node
//
// The per-job DApp circuit worker, with every outside effect injected: the
// staging store, the zkir module, the parameter read and the reply channel.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { env } from 'node:process';
import { describe, expect, it, vi } from 'vitest';
import { handleDappRequest, loadZkirFor, readPinnedSrs, type DappWorkerDeps, type DappZkir } from './midnightDappCircuitWorker';
import { MIDNIGHT_SRS_FILES, type MidnightZkFile } from './midnightZkKeys';
import { base64ToBytes, decodeCheckResult, type MidnightDappProverRequest, type MidnightProverReply } from './midnightDeviceProverProtocol';
import type { StagedDappJob } from './midnightDappProvingStaging';

const enc = new TextEncoder();
const V3_IR = enc.encode('midnight:ir-source[v3-generic]:circuit');
const V2_IR = enc.encode('midnight:ir-source[v2-generic]:circuit');
const PROOF = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);

function fakeZkir(k: number, calls: string[] = []): DappZkir {
  return {
    Zkir: { deserialize: () => ({ getK: () => k }) },
    provingProvider: (km) => ({
      ...km,
      async prove(_preimage, keyLocation) {
        calls.push('prove');
        const material = await km.lookupKey(keyLocation);
        if (!material) throw new Error('no key');
        await km.getParams(k);
        return PROOF;
      },
      async check(_preimage, keyLocation) {
        calls.push('check');
        if (!(await km.lookupKey(keyLocation))) throw new Error('no key');
        return [5n, undefined];
      },
    }),
  };
}

function job(overrides: Partial<StagedDappJob> = {}): StagedDappJob {
  return {
    origin: 'https://dapp.example',
    preimage: new Uint8Array([1, 2, 3, 4]),
    ir: V3_IR,
    proverKey: new Uint8Array([7]),
    verifierKey: new Uint8Array([8]),
    createdAt: 0,
    ...overrides,
  };
}

function setup(options: { staged?: StagedDappJob | undefined; k?: number } = {}) {
  const replies: MidnightProverReply[] = [];
  const order: string[] = [];
  const staged = 'staged' in options ? options.staged : job();
  const deps: DappWorkerDeps = {
    sweepJobs: vi.fn(async () => { order.push('sweep'); return 0; }),
    takeJob: vi.fn(async () => { order.push('take'); return staged; }),
    loadZkir: vi.fn(async () => ({ zkir: fakeZkir(options.k ?? 13, order), threads: 1 })),
    readSrs: vi.fn(async () => { order.push('srs'); return new Uint8Array([9]); }),
    reply: (message) => { replies.push(message); order.push(`reply:${message.type}`); },
  };
  return { deps, replies, order, staged };
}

const prove: MidnightDappProverRequest = { type: 'dapp-prove', id: 7, jobId: 'job-1', keyLocation: 'increment' };
const check: MidnightDappProverRequest = { type: 'dapp-check', id: 8, jobId: 'job-1', keyLocation: 'increment' };

function failure(replies: MidnightProverReply[]) {
  expect(replies).toHaveLength(1);
  const [reply] = replies;
  expect(reply).toMatchObject({ type: 'result', ok: false });
  return reply as Extract<MidnightProverReply, { ok: false }>;
}

describe('handleDappRequest', () => {
  it('sweeps stale jobs before taking this one', async () => {
    const { deps, order } = setup();
    await handleDappRequest(prove, deps);
    expect(deps.sweepJobs).toHaveBeenCalledWith(600_000);
    expect(order.indexOf('sweep')).toBeLessThan(order.indexOf('take'));
    expect(deps.takeJob).toHaveBeenCalledWith('job-1');
  });

  it('refuses a circuit above k=15 before reading any parameters', async () => {
    const { deps, replies, staged } = setup({ k: 16 });
    await handleDappRequest(prove, deps);
    const reply = failure(replies);
    expect(reply.code).toBe('too-large');
    expect(reply.error).toContain('k=15');
    expect(reply.error).toContain('local proof server');
    expect(deps.readSrs).not.toHaveBeenCalled();
    expect(Array.from(staged!.preimage)).toEqual([0, 0, 0, 0]);
  });

  it('refuses an IR of an unknown generation', async () => {
    const { deps, replies } = setup({ staged: job({ ir: enc.encode('midnight:ir-source[v9]:x') }) });
    await handleDappRequest(prove, deps);
    expect(failure(replies).code).toBe('unsupported-format');
    expect(deps.loadZkir).not.toHaveBeenCalled();
  });

  it('says so when the job is gone', async () => {
    const { deps, replies } = setup({ staged: undefined });
    await handleDappRequest(prove, deps);
    expect(failure(replies).code).toBe('missing-job');
  });

  it('refuses to prove without the prover or verifier key', async () => {
    for (const staged of [job({ proverKey: undefined }), job({ verifierKey: undefined }), job({ ir: undefined })]) {
      const { deps, replies } = setup({ staged });
      await handleDappRequest(prove, deps);
      expect(failure(replies).code).toBe('missing-keys');
      expect(deps.readSrs).not.toHaveBeenCalled();
    }
  });

  it('proves: started first, then a base64 proof, and the preimage is wiped', async () => {
    const { deps, replies, order, staged } = setup();
    await handleDappRequest(prove, deps);
    expect(replies.map((r) => r.type)).toEqual(['started', 'result']);
    expect(replies[0]).toEqual({ type: 'started', id: 7 });
    // Parameters are read before `started`, proving after it.
    expect(order.indexOf('srs')).toBeLessThan(order.indexOf('reply:started'));
    expect(order.indexOf('reply:started')).toBeLessThan(order.indexOf('prove'));
    const result = replies[1] as Extract<MidnightProverReply, { type: 'result'; ok: true }>;
    expect(result).toMatchObject({ id: 7, ok: true, proof: '3q2+7w==', threads: 1 });
    expect(atob(result.proof!)).toBe(String.fromCharCode(...PROOF));
    expect(Array.from(staged!.preimage)).toEqual([0, 0, 0, 0]);
  });

  it('checks without prover or verifier keys', async () => {
    const { deps, replies } = setup({ staged: job({ proverKey: undefined, verifierKey: undefined }) });
    await handleDappRequest(check, deps);
    expect(replies.map((r) => r.type)).toEqual(['started', 'result']);
    expect(replies[1]).toMatchObject({ id: 8, ok: true, check: ['5', null] });
  });

  it('asks for the threaded build only for a v2 circuit', async () => {
    const v3 = setup();
    await handleDappRequest({ ...prove, threaded: true }, v3.deps);
    expect(v3.deps.loadZkir).toHaveBeenCalledWith(3, false);

    const v2 = setup({ staged: job({ ir: V2_IR }) });
    await handleDappRequest({ ...prove, threaded: true }, v2.deps);
    expect(v2.deps.loadZkir).toHaveBeenCalledWith(2, true);
  });

  it('reports a prover failure as failed, with its message only, and still wipes the preimage', async () => {
    const { deps, replies, staged } = setup();
    deps.readSrs = vi.fn(async () => { throw new Error('parameters unavailable'); });
    await handleDappRequest(prove, deps);
    const reply = failure(replies);
    expect(reply).toEqual({ type: 'result', id: 7, ok: false, error: 'parameters unavailable', code: 'failed' });
    expect(Array.from(staged!.preimage)).toEqual([0, 0, 0, 0]);
  });

  it('proves a small (k=6) circuit with the bundled, verified k=6 parameters', async () => {
    const { deps, replies } = setup({ k: 6 });
    const fetchFile = vi.fn(fromDisk);
    deps.readSrs = vi.fn((k: number) => readPinnedSrs(k, fetchFile));
    await handleDappRequest(prove, deps);
    expect(replies.map((r) => r.type)).toEqual(['started', 'result']);
    expect(replies[1]).toMatchObject({ ok: true });
    expect(deps.readSrs).toHaveBeenCalledWith(6);
    expect(fetchFile).toHaveBeenCalledWith(MIDNIGHT_SRS_FILES[6]);
  });
});

const ASSETS = join(__dirname, '../../assets/midnight-zk');
async function fromDisk(file: MidnightZkFile): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(ASSETS, file.name)));
}

describe('readPinnedSrs', () => {
  it('reads every bundled size k=1..13 and checks it against its pin', async () => {
    for (let k = 1; k <= 13; k += 1) {
      await expect(readPinnedSrs(k, fromDisk)).resolves.toHaveLength(192 * 2 ** k + 388);
    }
  });

  it('refuses tampered bytes', async () => {
    const tampered = async (file: MidnightZkFile) => {
      const bytes = await fromDisk(file);
      bytes[10] ^= 0xff;
      return bytes;
    };
    await expect(readPinnedSrs(6, tampered)).rejects.toThrow(/does not match its pinned hash/);
  });

  it('has no parameters past k=15 or below k=1', async () => {
    const fetchFile = vi.fn(fromDisk);
    for (const k of [0, 16]) {
      const error = await readPinnedSrs(k, fetchFile).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'failed' });
    }
    expect(fetchFile).not.toHaveBeenCalled();
  });
});

// The real path end to end: the compiled counter fixture (zkir v3, k=6), a
// preimage the ledger handed to a ProvingProvider for a real `increment` call
// (fixtures/dapp-counter/README.md), the real zkir loader and the bundled,
// pinned k=6 parameters. Only the staging store and the reply channel are
// stand-ins.
describe.runIf(env['MIDNIGHT_PROVE'] === '1')('handleDappRequest with the real zkir-v3 prover', () => {
  const FIXTURE = join(__dirname, 'fixtures/dapp-counter');
  /** The binding input the ledger passed with the fixture preimage. */
  const BINDING = '86255076168457108165277120510644778645279658785518332826257426993859562627';

  async function fixtureJob(withKeys: boolean): Promise<StagedDappJob> {
    const [preimage, ir, proverKey, verifierKey] = await Promise.all(
      ['increment.preimage', 'increment.bzkir', 'increment.prover', 'increment.verifier']
        .map(async (f) => new Uint8Array(await readFile(join(FIXTURE, f)))),
    );
    return { origin: 'https://dapp.example', preimage, ir, ...(withKeys ? { proverKey, verifierKey } : {}), createdAt: 0 };
  }

  function realDeps(staged: StagedDappJob) {
    const replies: MidnightProverReply[] = [];
    const deps: DappWorkerDeps = {
      sweepJobs: async () => 0,
      takeJob: async () => staged,
      loadZkir: vi.fn(loadZkirFor),
      readSrs: vi.fn((k: number) => readPinnedSrs(k, fromDisk)),
      reply: (message) => { replies.push(message); },
    };
    return { deps, replies };
  }

  it('checks the preimage with the circuit alone (no prover or verifier key)', async () => {
    const staged = await fixtureJob(false);
    const { deps, replies } = realDeps(staged);
    await handleDappRequest({ ...check, keyLocation: 'increment' }, deps);
    expect(replies.map((r) => r.type)).toEqual(['started', 'result']);
    const result = replies[1] as Extract<MidnightProverReply, { type: 'result'; ok: true }>;
    expect(result.ok).toBe(true);
    // `increment` takes no input and returns nothing: every slot is empty.
    expect(decodeCheckResult(result.check!)).toEqual([undefined, undefined, undefined]);
    expect(deps.loadZkir).toHaveBeenCalledWith(3, false);
    expect(deps.readSrs).toHaveBeenCalledWith(6);
    expect(staged.preimage.every((b) => b === 0)).toBe(true);
  });

  it('proves the fixture preimage, and fails a corrupted one as failed', async () => {
    const { deps, replies } = realDeps(await fixtureJob(true));
    const started = performance.now();
    await handleDappRequest({ ...prove, keyLocation: 'increment', overwriteBindingInput: BINDING }, deps);
    const elapsed = Math.round(performance.now() - started);
    expect(replies.map((r) => r.type)).toEqual(['started', 'result']);
    const result = replies[1] as Extract<MidnightProverReply, { type: 'result'; ok: true }>;
    expect(result).toMatchObject({ ok: true, threads: 1 });
    const proof = base64ToBytes(result.proof!);
    expect(proof.length).toBeGreaterThan(1_000);
    console.info(`[midnight-prove] dapp counter/increment (k=6): proof ${proof.length}B, prover ${result.proveMs}ms, job ${elapsed}ms`);

    const corrupted = await fixtureJob(true);
    corrupted.preimage[corrupted.preimage.length - 20] ^= 0xff;
    const bad = realDeps(corrupted);
    await handleDappRequest({ ...prove, keyLocation: 'increment', overwriteBindingInput: BINDING }, bad.deps);
    expect(bad.replies.at(-1)).toMatchObject({ type: 'result', ok: false, code: 'failed' });
  }, 120_000);
});
