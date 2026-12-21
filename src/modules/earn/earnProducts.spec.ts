import { beforeEach, describe, expect, it, vi } from 'vitest';

const avail = { realfi: true, fluid: false, drip: false, drops: false };
vi.mock('./earnAvailability', () => ({
  realFiAvailable: () => avail.realfi,
  fluidLendingAvailable: () => avail.fluid,
  dripDropzAvailable: () => avail.drip,
  geroDropsAvailable: () => avail.drops,
  // A development build: Cardano mainnet and preprod.
  earnNetworkOpen: (chain: string, network: string) => chain === 'Cardano' && (network === 'Mainnet' || network === 'Preprod'),
}));
const sample = { on: false };
vi.mock('@/modules/fluidLending/fluidLendingClient', () => ({
  get FLUID_LENDING_SAMPLE_MODE() {
    return sample.on;
  },
}));

const { earnProducts, DRIPDROPZ_URL } = await import('./earnProducts');

type Product = ReturnType<typeof earnProducts>[number];
const byId = (chain: string, network: string) =>
  Object.fromEntries(earnProducts(chain, network).map((p) => [p.id, p])) as Record<Product['id'], Product>;

describe('earnProducts', () => {
  beforeEach(() => {
    avail.realfi = true;
    avail.fluid = false;
    avail.drip = false;
    avail.drops = false;
    sample.on = false;
  });

  it('lists RealFi, FluidTokens and DripDropz in that order', () => {
    expect(earnProducts('Cardano', 'Mainnet').map((p) => p.id)).toEqual(['realfi', 'fluid', 'drip', 'drops']);
  });

  it('lists Gero Drops as coming soon on its networks while its flag is off, open when available', () => {
    expect(byId('Cardano', 'Mainnet').drops.state).toEqual({ kind: 'comingSoon' });
    expect(byId('Cardano', 'Preprod').drops.state).toEqual({ kind: 'comingSoon' });
    avail.drops = true;
    expect(byId('Cardano', 'Preprod').drops.state).toEqual({ kind: 'open', tab: 'drops' });
  });

  it('lists Gero Drops as unavailable on a network it does not serve', () => {
    expect(byId('Cardano', 'Preview').drops.state).toEqual({ kind: 'unavailable', reason: 'network' });
    expect(byId('Bitcoin', 'Mainnet').drops.state).toEqual({ kind: 'unavailable', reason: 'network' });
  });

  it('opens RealFi and lending inside Gero when available', () => {
    avail.fluid = true;
    const p = byId('Cardano', 'Mainnet');
    expect(p.realfi.state).toEqual({ kind: 'open', tab: 'realfi' });
    expect(p.fluid.state).toEqual({ kind: 'open', tab: 'lending' });
  });

  it('shows FluidTokens as coming soon on Cardano while its flag is off', () => {
    expect(byId('Cardano', 'Mainnet').fluid.state).toEqual({ kind: 'comingSoon' });
  });

  it('marks FluidTokens as a preview only when it shows sample data', () => {
    avail.fluid = true;
    expect(byId('Cardano', 'Mainnet').fluid.preview).toBe(false);
    sample.on = true;
    expect(byId('Cardano', 'Mainnet').fluid.preview).toBe(true);
  });

  it('opens DripDropz inside the wallet when its claims are available', () => {
    avail.drip = true;
    expect(byId('Cardano', 'Mainnet').drip.state).toEqual({ kind: 'open', tab: 'drip' });
  });

  it('links DripDropz out on Cardano mainnet only, to its fixed site', () => {
    expect(byId('Cardano', 'Mainnet').drip.state).toEqual({ kind: 'external', url: DRIPDROPZ_URL, site: 'dripdropz.io' });
    expect(DRIPDROPZ_URL).toBe('https://dripdropz.io');
    expect(byId('Cardano', 'Preprod').drip.state).toEqual({ kind: 'unavailable', reason: 'mainnetOnly' });
  });

  it('marks RealFi unavailable where it is not offered', () => {
    avail.realfi = false;
    expect(byId('Cardano', 'Preview').realfi.state).toEqual({ kind: 'unavailable', reason: 'network' });
  });
});
