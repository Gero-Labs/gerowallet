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
  it('opens Earn on Cardano mainnet only in a release build', () => {
    expect(earnNetworkOpen('Cardano', 'Mainnet', false)).toBe(true);
    expect(earnNetworkOpen('Cardano', 'Preprod', false)).toBe(false);
    expect(earnNetworkOpen('Cardano', 'Preview', false)).toBe(false);
    expect(earnNetworkOpen('Bitcoin', 'Mainnet', false)).toBe(false);
  });

  it('also opens Cardano preprod in a development build, and nothing else', () => {
    expect(earnNetworkOpen('Cardano', 'Mainnet', true)).toBe(true);
    expect(earnNetworkOpen('Cardano', 'Preprod', true)).toBe(true);
    expect(earnNetworkOpen('Cardano', 'Preview', true)).toBe(false);
    expect(earnNetworkOpen('Bitcoin', 'Mainnet', true)).toBe(false);
    expect(earnNetworkOpen(undefined, undefined, true)).toBe(false);
  });

  it('reads the specs as a development build', () => {
    expect(earnNetworkOpen('Cardano', 'Preprod')).toBe(true);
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

  it('is on for Cardano mainnet and preprod with the flag', () => {
    flags.drops = true;
    expect(geroDropsAvailable('Cardano', 'Mainnet')).toBe(true);
    expect(geroDropsAvailable('Cardano', 'Preprod')).toBe(true);
  });

  it('is off on other networks and chains even with the flag', () => {
    flags.drops = true;
    expect(geroDropsAvailable('Cardano', 'Preview')).toBe(false);
    expect(geroDropsAvailable('Bitcoin', 'Mainnet')).toBe(false);
    expect(geroDropsAvailable(undefined, undefined)).toBe(false);
  });

  it('counts toward the Earn page and its maintenance switch', () => {
    expect(earnFlagsAllOff()).toBe(true);
    flags.drops = true;
    expect(earnFlagsAllOff()).toBe(false);
    expect(earnAvailable('Cardano', 'Preprod')).toBe(true);
  });
});
