/**
 * The key-material provider zkir proves a connected DApp's circuit with in
 * the browser: the one circuit the DApp staged for this job (its IR, prover
 * and verifier key) and the pinned public parameters for that circuit's size.
 * Nothing else resolves, so a DApp job can never reach the wallet's built-in
 * `midnight/*` keys (midnightZkKeyMaterial.ts) and the wallet's pinned-key
 * cache never holds a DApp's bytes.
 *
 * Runs in the per-job DApp circuit worker (midnightDappCircuitWorker.ts) and
 * in Node tests; the parameter read is injected.
 */

import type { DappBrowserFailure } from './midnightDeviceProverProtocol';
import type { ZkirKeyMaterialProvider } from './midnightZkKeyMaterial';

/** A DApp proving job that cannot go on, with the reason the page is told. Messages only. */
export class DappCircuitError extends Error {
  constructor(readonly code: DappBrowserFailure, message: string) {
    super(message);
    this.name = 'DappCircuitError';
  }
}

const EMPTY = new Uint8Array(0);

/**
 * `k` is the circuit's own size, read from its IR by the worker. A `check`
 * needs only the IR, so a job staged without keys resolves them as empty;
 * the worker refuses to `prove` such a job before zkir sees it.
 */
export function makeDappKeyMaterial(
  job: { ir: Uint8Array; proverKey?: Uint8Array; verifierKey?: Uint8Array },
  keyLocation: string,
  k: number,
  readSrs: (k: number) => Promise<Uint8Array>,
): ZkirKeyMaterialProvider {
  let params: Promise<Uint8Array> | undefined;
  return {
    async lookupKey(location) {
      if (location !== keyLocation) return undefined;
      return { proverKey: job.proverKey ?? EMPTY, verifierKey: job.verifierKey ?? EMPTY, ir: job.ir };
    },
    getParams(size) {
      if (size !== k) {
        return Promise.reject(new DappCircuitError('failed', `Circuit ${keyLocation} has k=${k}; no parameters for k=${size}`));
      }
      if (!params) {
        params = readSrs(k);
        // A failed read is not remembered: the next call tries again.
        params.catch(() => { params = undefined; });
      }
      return params;
    },
  };
}
