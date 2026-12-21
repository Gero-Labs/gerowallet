import type { FluidLendingSnapshot } from './types';

/**
 * Reads FluidTokens lending for the Earn page.
 *
 * FluidTokens' partner API does not exist yet (they are building it; Gero will read it
 * through gero-backend, which holds the partner key, as RealFi goes through Nexus). Until
 * then every build answers `api-not-ready`: never sample figures in front of a real user.
 */

/**
 * Off in every build, so a development build shows what production shows. To review the
 * lending screens with sample data, set it to `true` locally (never commit that); the
 * sample branch still only runs in a development or test build (`SAMPLE_ALLOWED`).
 */
export const FLUID_LENDING_SAMPLE_MODE: boolean = false;

export type FluidLendingUnavailable = 'api-not-ready' | 'request-failed';

export class FluidLendingUnavailableError extends Error {
  constructor(readonly reason: FluidLendingUnavailable) {
    super(`FluidTokens lending unavailable: ${reason}`);
    this.name = 'FluidLendingUnavailableError';
  }
}

/**
 * Folds to `false` in a production or beta build, so the sample branch and its dynamic
 * import are dropped and no sample figure ships. `test` keeps it reachable for specs.
 */
const SAMPLE_ALLOWED: boolean = import.meta.env.MODE === 'development' || import.meta.env.MODE === 'test';

export interface LoadOptions {
  /** Defaults to `FLUID_LENDING_SAMPLE_MODE`; specs pass it explicitly. */
  sample?: boolean;
}

export async function loadFluidLending(stakeAddress: string, opts: LoadOptions = {}): Promise<FluidLendingSnapshot> {
  if (!stakeAddress) throw new FluidLendingUnavailableError('request-failed');
  if (SAMPLE_ALLOWED && (opts.sample ?? FLUID_LENDING_SAMPLE_MODE)) {
    const { SAMPLE_SNAPSHOT } = await import('./sampleData');
    // A copy, so a screen that sorts or edits never changes the shared sample.
    return structuredClone(SAMPLE_SNAPSHOT);
  }
  throw new FluidLendingUnavailableError('api-not-ready');
}
