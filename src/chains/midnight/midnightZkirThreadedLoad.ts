/**
 * The multi-threaded zkir-v2 prover (midnightZkirThreads.ts) as a prover
 * worker starts it: once per worker, or the reason it cannot be used.
 * Shared by the pinned-key worker (midnightDeviceProverWorker.ts) and the
 * per-job DApp circuit worker (midnightDappCircuitWorker.ts). Worker context
 * only: it reads `self.location` and `self.navigator`.
 */

/// <reference lib="webworker" />

import { fetchBytes } from './midnightZkFileFetch';
import {
  MIDNIGHT_ZKIR_MT,
  MIDNIGHT_ZKIR_MT_PATH,
  threadedProvingPlan,
  type ThreadedProvingUnavailable,
} from './midnightZkirThreads';
import { startThreadedZkir, type ThreadedZkirModule } from './midnightZkirThreadsLoader';

declare const self: DedicatedWorkerGlobalScope;

export type ZkirV2 = typeof import('@midnight-ntwrk/zkir-v2');

/** `zkir` and `threads` when the threaded build started; else `reason`. */
export interface ThreadedLoad {
  zkir?: ZkirV2;
  threads?: number;
  reason?: ThreadedProvingUnavailable;
}

let threadedLoad: Promise<ThreadedLoad> | undefined;

/**
 * Every file of the package is hashed against its pin before any of it runs
 * (midnightZkirThreadsLoader.ts). It never throws, so a browser or a build
 * without it simply proves with the standard one.
 */
export function loadThreadedZkir(): Promise<ThreadedLoad> {
  threadedLoad ??= (async (): Promise<ThreadedLoad> => {
    const base = new URL(MIDNIGHT_ZKIR_MT_PATH, self.location.origin);
    const loaded = await startThreadedZkir<ZkirV2 & ThreadedZkirModule>({
      pkg: MIDNIGHT_ZKIR_MT,
      plan: threadedProvingPlan(self.navigator?.hardwareConcurrency),
      readFile: (name) => fetchBytes(new URL(name, base).toString()),
      // Its own origin, a path fixed at build time: the glue runs unbundled so that
      // the thread helper beside it resolves as upstream wrote it.
      importGlue: (name) => import(/* @vite-ignore */ new URL(name, base).toString()),
    });
    return loaded.ok === true ? { zkir: loaded.zkir, threads: loaded.threads } : { reason: loaded.reason };
  })();
  return threadedLoad;
}
