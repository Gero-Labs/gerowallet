import { beforeEach, describe, expect, it, vi } from 'vitest';

const avail = { staking: true, realfi: true, fluid: false, drip: false, drops: false };
const isMainnet = (chain: string, network: string) => chain === 'Cardano' && network === 'Mainnet';
vi.mock('./earnAvailability', () => ({
  stakingAvailable: (chain: string) => chain === 'Cardano' && avail.staking,
  cashbackAvailable: isMainnet,
  realFiAvailable: () => avail.realfi,
  fluidLendingAvailable: () => avail.fluid,
  dripDropzAvailable: () => avail.drip,
  geroDropsAvailable: () => avail.drops,
  earnNetworkOpen: isMainnet,
}));
const sample = { on: false };
vi.mock('@/modules/fluidLending/fluidLendingClient', () => ({
  get FLUID_LENDING_SAMPLE_MODE() {
    return sample.on;
  },
}));

const { earnProducts, DRIPDROPZ_URL } = await import('./earnProducts');

const ids = (chain: string, network: string) => earnProducts(chain, network).map((p) => p.id);
const mainnet = (id: string) => earnProducts('Cardano', 'Mainnet').find((p) => p.id === id);

describe('earnProducts', () => {
  beforeEach(() => {
    Object.assign(avail, { staking: true, realfi: true, fluid: false, drip: false, drops: false });
    sample.on = false;
  });

  it('lists Staking and Cashback first on mainnet, each on its own page', () => {
    expect(ids('Cardano', 'Mainnet')).toEqual(['staking', 'cashback', 'realfi', 'fluid', 'drip', 'drops']);
    expect(mainnet('staking')?.state).toEqual({ kind: 'route', path: '/staking' });
    expect(mainnet('cashback')?.state).toEqual({ kind: 'route', path: '/cashback' });
  });

  it('lists Staking alone on the testnets, and nothing on another chain', () => {
    expect(ids('Cardano', 'Preprod')).toEqual(['staking']);
    expect(ids('Cardano', 'Preview')).toEqual(['staking']);
    expect(ids('Bitcoin', 'Mainnet')).toEqual([]);
  });

  it('leaves out Staking for an address that cannot delegate, and RealFi while its flag is off', () => {
    avail.staking = false;
    avail.realfi = false;
    expect(ids('Cardano', 'Mainnet')).toEqual(['cashback', 'fluid', 'drip', 'drops']);
  });

  it('shows Gero Drops and FluidTokens as coming soon until each is available', () => {
    expect(mainnet('drops')?.state).toEqual({ kind: 'comingSoon' });
    expect(mainnet('fluid')?.state).toEqual({ kind: 'comingSoon' });
    avail.drops = true;
    avail.fluid = true;
    expect(mainnet('drops')?.state).toEqual({ kind: 'open', tab: 'drops' });
    expect(mainnet('fluid')?.state).toEqual({ kind: 'open', tab: 'lending' });
    expect(mainnet('realfi')?.state).toEqual({ kind: 'open', tab: 'realfi' });
  });

  it('marks FluidTokens as a preview only when it shows sample data', () => {
    avail.fluid = true;
    expect(mainnet('fluid')?.preview).toBe(false);
    sample.on = true;
    expect(mainnet('fluid')?.preview).toBe(true);
  });

  it('links DripDropz to its fixed site, and opens it inside the wallet when its claims are available', () => {
    expect(mainnet('drip')?.state).toEqual({ kind: 'external', url: DRIPDROPZ_URL, site: 'dripdropz.io' });
    expect(DRIPDROPZ_URL).toBe('https://dripdropz.io');
    avail.drip = true;
    expect(mainnet('drip')?.state).toEqual({ kind: 'open', tab: 'drip' });
  });
});
