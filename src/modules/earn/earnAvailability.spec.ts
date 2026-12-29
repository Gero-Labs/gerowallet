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

const { geroDropsAvailable, earnAvailable, earnNetworkOpen, stakingAvailable } = await import('./earnAvailability');

describe('earnAvailability: networks', () => {
  it('offers partner products on Cardano mainnet only', () => {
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

  it('opens the Earn page wherever staking is, whatever the flags say', () => {
    for (const network of ['Mainnet', 'Preprod', 'Preview']) expect(earnAvailable('Cardano', network)).toBe(true);
    expect(earnAvailable('Bitcoin', 'Mainnet')).toBe(false);
    expect(earnAvailable('Midnight', 'Mainnet')).toBe(false);
    expect(earnAvailable('Solana', 'Mainnet')).toBe(false);
    expect(earnAvailable(undefined, undefined)).toBe(false);
  });
});

describe('earnAvailability: staking', () => {
  const BASE = 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x';
  const ENTERPRISE_SCRIPT = 'addr1w8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gtcyjy7wx';

  it('needs an address that can delegate, when the address is given', () => {
    expect(stakingAvailable('Cardano', 'Mainnet')).toBe(true);
    expect(stakingAvailable('Cardano', 'Mainnet', BASE)).toBe(true);
    expect(stakingAvailable('Cardano', 'Mainnet', ENTERPRISE_SCRIPT)).toBe(false);
    expect(stakingAvailable('Cardano', 'Mainnet', null)).toBe(false);
    expect(stakingAvailable('Cardano', 'Mainnet', 'not an address')).toBe(false);
  });

  it('leaves nothing on Earn for a testnet wallet that cannot delegate', () => {
    expect(earnAvailable('Cardano', 'Preprod', ENTERPRISE_SCRIPT)).toBe(false);
  });
});
