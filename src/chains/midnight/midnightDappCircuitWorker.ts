/**
 * Proves ONE connected DApp's contract circuit in the browser: a module
 * Worker the offscreen prover document starts afresh for each `dapp-prove` /
 * `dapp-check` job and terminates after its reply. The job (preimage, the
 * DApp's IR, prover and verifier key) is taken from the extension's staging
 * store (midnightDappProvingStaging.ts) by id, so it never crosses the port.
 *
 * Kept apart from midnightDeviceProverWorker.ts on purpose: a DApp's bytes
 * never enter the wallet's pinned-key cache, and only the job's own circuit
 * resolves here (midnightDappKeyMaterial.ts), never a `midnight/*` built-in.
 * Public parameters come only from the pins of midnightZkKeys.ts.
 *
 * Order: sweep stale jobs, take this one, pick the zkir generation from the
 * IR header, read k, refuse k > DAPP_BROWSER_MAX_K before any parameter read,
 * read the parameters, reply `started`, prove. zkir is imported lazily so
 * `onmessage` is registered before any await.
 *
 * PRIVACY: the preimage carries the DApp's private inputs. Nothing here logs
 * it, the keys or the proof; it is zero-filled once the job ends; errors carry
 * messages only.
 */

/// <reference lib="webworker" />

import {
  bytesToBase64,
  encodeCheckResult,
  type DappBrowserFailure,
  type MidnightDappProverRequest,
  type MidnightProverReply,
} from './midnightDeviceProverProtocol';
import { DappCircuitError, makeDappKeyMaterial } from './midnightDappKeyMaterial';
import { sweepDappJobs, takeDappJob, type StagedDappJob } from './midnightDappProvingStaging';
import { readVerifiedZkFile, type FetchZkFile, type ZkirKeyMaterialProvider } from './midnightZkKeyMaterial';
import { MIDNIGHT_SRS_FILES } from './midnightZkKeys';
import { fetchZkFile } from './midnightZkFileFetch';
import type { ThreadedProvingUnavailable } from './midnightZkirThreads';
import { loadThreadedZkir } from './midnightZkirThreadedLoad';
import { DAPP_BROWSER_MAX_K, zkirVersionOf, type ZkirVersion } from './midnightZkirVersion';

/** Jobs older than this were never collected and are dropped first. */
const STALE_JOB_MS = 600_000;

/** The part of zkir-v2 / zkir-v3 (same API) this worker uses. */
export interface DappZkir {
  Zkir: { deserialize(bytes: Uint8Array): { getK(): number } };
  provingProvider(km: ZkirKeyMaterialProvider): {
    check(preimage: Uint8Array, keyLocation: string): Promise<(bigint | undefined)[]>;
    prove(preimage: Uint8Array, keyLocation: string, overwriteBindingInput?: bigint): Promise<Uint8Array>;
  };
}

export interface DappZkirLoad {
  zkir: DappZkir;
  /** 1 for the standard build. */
  threads: number;
  /** Set when the threaded build was asked for and the standard one is used. */
  threadsUnavailable?: ThreadedProvingUnavailable;
}

export interface DappWorkerDeps {
  sweepJobs(maxAgeMs: number): Promise<number>;
  takeJob(jobId: string): Promise<StagedDappJob | undefined>;
  /** `threaded` is only ever true for a v2 circuit. */
  loadZkir(version: ZkirVersion, threaded: boolean): Promise<DappZkirLoad>;
  readSrs(k: number): Promise<Uint8Array>;
  reply(message: MidnightProverReply): void;
}

function fail(code: DappBrowserFailure, message: string): never {
  throw new DappCircuitError(code, message);
}

async function run(request: MidnightDappProverRequest, job: StagedDappJob, deps: DappWorkerDeps): Promise<void> {
  const { ir } = job;
  if (!ir) fail('missing-keys', 'The DApp did not provide the circuit');
  if (request.type === 'dapp-prove' && (!job.proverKey || !job.verifierKey)) {
    fail('missing-keys', `The DApp did not provide the keys for circuit ${request.keyLocation}`);
  }
  const version = zkirVersionOf(ir);
  if (version === undefined) fail('unsupported-format', 'The circuit is in a format this wallet cannot prove');

  const { zkir, threads, threadsUnavailable } = await deps.loadZkir(version, version === 2 && request.threaded === true);
  let k: number;
  try {
    k = zkir.Zkir.deserialize(ir).getK();
  } catch (error) {
    fail('unsupported-format', error instanceof Error ? error.message : String(error));
  }
  if (k > DAPP_BROWSER_MAX_K) {
    fail(
      'too-large',
      `Circuit ${request.keyLocation} needs k=${k}; the browser proves circuits up to k=${DAPP_BROWSER_MAX_K}. Use a local proof server.`,
    );
  }

  const km = makeDappKeyMaterial({ ir, proverKey: job.proverKey, verifierKey: job.verifierKey }, request.keyLocation, k, deps.readSrs);
  // Parameters are read (and verified) before `started`, so the proving timeout covers proving only.
  await km.getParams(k);
  deps.reply({ type: 'started', id: request.id });

  const provider = zkir.provingProvider(km);
  if (request.type === 'dapp-check') {
    const result = await provider.check(job.preimage, request.keyLocation);
    deps.reply({ type: 'result', id: request.id, ok: true, check: encodeCheckResult(result) });
    return;
  }
  const started = performance.now();
  const overwrite = request.overwriteBindingInput === undefined ? undefined : BigInt(request.overwriteBindingInput);
  const proof = await provider.prove(job.preimage, request.keyLocation, overwrite);
  deps.reply({
    type: 'result',
    id: request.id,
    ok: true,
    proof: bytesToBase64(proof),
    proveMs: Math.round(performance.now() - started),
    threads,
    ...(threadsUnavailable ? { threadsUnavailable } : {}),
  });
}

/** Handles one DApp job and replies exactly once with a `result` (after `started`, when it got that far). */
export async function handleDappRequest(request: MidnightDappProverRequest, deps: DappWorkerDeps): Promise<void> {
  let job: StagedDappJob | undefined;
  try {
    // Housekeeping only: a failed sweep must not cost the DApp its proof.
    await deps.sweepJobs(STALE_JOB_MS).catch(() => 0);
    job = await deps.takeJob(request.jobId);
    if (!job) fail('missing-job', 'The proving job is no longer available');
    await run(request, job, deps);
  } catch (error) {
    deps.reply({
      type: 'result',
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      code: error instanceof DappCircuitError ? error.code : 'failed',
    });
  } finally {
    job?.preimage.fill(0);
  }
}

// ---- Worker wiring: the real staging store, zkir packages and pinned parameters.

export async function loadZkirFor(version: ZkirVersion, threaded: boolean): Promise<DappZkirLoad> {
  if (version === 3) return { zkir: await import('@midnightntwrk/zkir-v3'), threads: 1 };
  if (threaded) {
    const mt = await loadThreadedZkir();
    if (mt.zkir) return { zkir: mt.zkir, threads: mt.threads ?? 1 };
    const zkir = await import('@midnight-ntwrk/zkir-v2');
    return { zkir, threads: 1, ...(mt.reason ? { threadsUnavailable: mt.reason } : {}) };
  }
  return { zkir: await import('@midnight-ntwrk/zkir-v2'), threads: 1 };
}

/** The pinned, verified parameters for size k (bundled for k <= 13). The worker's `readSrs`. */
export function readPinnedSrs(k: number, fetchFile: FetchZkFile = fetchZkFile): Promise<Uint8Array> {
  const file = MIDNIGHT_SRS_FILES[k];
  if (!file) return Promise.reject(new DappCircuitError('failed', `No pinned parameters for k=${k}`));
  return readVerifiedZkFile(fetchFile, file);
}

declare const self: DedicatedWorkerGlobalScope;

// Absent under unit tests, which import this module for `handleDappRequest`.
if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = (event: MessageEvent<MidnightDappProverRequest>) => {
    const request = event.data;
    if (!request || (request.type !== 'dapp-prove' && request.type !== 'dapp-check')) return;
    void handleDappRequest(request, {
      sweepJobs: (maxAgeMs) => sweepDappJobs(maxAgeMs),
      takeJob: takeDappJob,
      loadZkir: loadZkirFor,
      readSrs: (k) => readPinnedSrs(k),
      reply: (message) => self.postMessage(message),
    });
  };
}
