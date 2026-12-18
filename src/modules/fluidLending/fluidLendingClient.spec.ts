import { describe, expect, it } from 'vitest';
import { FLUID_LENDING_SAMPLE_MODE, FluidLendingUnavailableError, loadFluidLending } from './fluidLendingClient';
import { SAMPLE_SNAPSHOT } from './sampleData';

describe('loadFluidLending', () => {
  it('is never in sample mode outside a development build', () => {
    expect(FLUID_LENDING_SAMPLE_MODE).toBe(false);
  });

  it('answers api-not-ready instead of sample data by default', async () => {
    await expect(loadFluidLending('stake1u8xample')).rejects.toMatchObject({ reason: 'api-not-ready' });
  });

  it('returns a copy of the sample when asked', async () => {
    const snap = await loadFluidLending('stake1u8xample', { sample: true });
    expect(snap.source).toBe('sample');
    snap.markets.pop();
    expect(SAMPLE_SNAPSHOT.markets).toHaveLength(4);
  });

  it('refuses a missing stake address', async () => {
    await expect(loadFluidLending('', { sample: true })).rejects.toBeInstanceOf(FluidLendingUnavailableError);
  });
});
