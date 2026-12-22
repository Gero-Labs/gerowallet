import { beforeEach, describe, expect, it, vi } from 'vitest';

const flags = { realfi: false, fluid: false, drip: false, drops: false };
vi.mock('@/stores/featureFlagsStore', () => ({
  default: {
    isRealFiEnabled: () => flags.realfi,
    isFluidLendingEnabled: () => flags.fluid,
    isDripDropzEnabled: () => flags.drip,
    isGeroDropsEnabled: () => flags.drops,
  },
}));
vi.mock('@/modules/fluidLending/fluidLendingClient', () => ({ FLUID_LENDING_SAMPLE_MODE: false }));

const { geroDropsAvailable, earnFlagsAllOff, earnAvailable, earnNetworkOpen } = await import('./earnAvailability');

describe('earnAvailability: networks', () => {
  it('opens Earn on Cardano mainnet only', () => {
    expect(earnNetworkOpen('Cardano', 'Mainnet')).toBe(true);
    expect(earnNetworkOpen('Cardano', 'Preprod')).toBe(false);
    expect(earnNetworkOpen('Cardano', 'Preview')).toBe(false);
    expect(earnNetworkOpen('Bitcoin', 'Mainnet')).toBe(false);
    expect(earnNetworkOpen(undefined, undefined)).toBe(false);
  });
});

describe('earnAvailability: Gero Drops', () => {
  beforeEach(() => {
    flags.realfi = false;
    flags.fluid = false;
    flags.drip = false;
    flags.drops = false;
  });

  it('is off while the flag is off', () => {
    expect(geroDropsAvailable('Cardano', 'Mainnet')).toBe(false);
  });

  it('is on for Cardano mainnet with the flag', () => {
    flags.drops = true;
    expect(geroDropsAvailable('Cardano', 'Mainnet')).toBe(true);
  });

  it('is off on other networks and chains even with the flag', () => {
    flags.drops = true;
    expect(geroDropsAvailable('Cardano', 'Preprod')).toBe(false);
    expect(geroDropsAvailable('Cardano', 'Preview')).toBe(false);
    expect(geroDropsAvailable('Bitcoin', 'Mainnet')).toBe(false);
    expect(geroDropsAvailable(undefined, undefined)).toBe(false);
  });

  it('counts toward the Earn page and its maintenance switch', () => {
    expect(earnFlagsAllOff()).toBe(true);
    flags.drops = true;
    expect(earnFlagsAllOff()).toBe(false);
    expect(earnAvailable('Cardano', 'Mainnet')).toBe(true);
    expect(earnAvailable('Cardano', 'Preprod')).toBe(false);
  });
});
