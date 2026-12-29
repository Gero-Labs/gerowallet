import {
  cashbackAvailable, dripDropzAvailable, earnNetworkOpen, fluidLendingAvailable, geroDropsAvailable, realFiAvailable, stakingAvailable,
} from './earnAvailability';
import { FLUID_LENDING_SAMPLE_MODE } from '@/modules/fluidLending/fluidLendingClient';

/**
 * A product the Earn hub lists. `tab` products open on the Earn page, `route` ones on a page of
 * their own, and `external` ones on a partner's site.
 */
export type EarnProductId = 'staking' | 'cashback' | 'realfi' | 'fluid' | 'drip' | 'drops';
export type EarnTab = 'realfi' | 'lending' | 'drip' | 'drops';

export type EarnProductState =
  | { kind: 'open'; tab: EarnTab }
  | { kind: 'route'; path: '/staking' | '/cashback' }
  | { kind: 'external'; url: string; site: string }
  | { kind: 'comingSoon' };

export interface EarnProduct {
  id: EarnProductId;
  /** A brand name, shown as it is; Gero's own pages have a translated `nameKey` instead. */
  name?: string;
  nameKey?: string;
  state: EarnProductState;
  /** Shown on screens that use sample figures (development builds). */
  preview?: boolean;
}

/**
 * DripDropz's own site, opened while claims inside the wallet are off (`dripDropzAvailable`).
 * Fixed here, never taken from a request or a page.
 */
export const DRIPDROPZ_URL = 'https://dripdropz.io';

/** What the hub shows this wallet: a product its network does not have is left out. */
export function earnProducts(chain: string | undefined, network: string | undefined, baseAddress?: string | null): EarnProduct[] {
  const products: EarnProduct[] = [];
  if (stakingAvailable(chain, network, baseAddress)) {
    products.push({ id: 'staking', nameKey: 'navigation.staking', state: { kind: 'route', path: '/staking' } });
  }
  if (cashbackAvailable(chain, network)) {
    products.push({ id: 'cashback', nameKey: 'navigation.cashback', state: { kind: 'route', path: '/cashback' } });
  }
  if (!earnNetworkOpen(chain, network)) return products;
  if (realFiAvailable(chain, network)) products.push({ id: 'realfi', name: 'RealFi', state: { kind: 'open', tab: 'realfi' } });
  const lending = fluidLendingAvailable(chain, network);
  products.push(
    {
      id: 'fluid',
      name: 'FluidTokens',
      state: lending ? { kind: 'open', tab: 'lending' } : { kind: 'comingSoon' },
      preview: FLUID_LENDING_SAMPLE_MODE && lending,
    },
    {
      id: 'drip',
      name: 'DripDropz',
      state: dripDropzAvailable(chain, network)
        ? { kind: 'open', tab: 'drip' }
        : { kind: 'external', url: DRIPDROPZ_URL, site: 'dripdropz.io' },
    },
    { id: 'drops', name: 'Gero Drops', state: geroDropsAvailable(chain, network) ? { kind: 'open', tab: 'drops' } : { kind: 'comingSoon' } },
  );
  return products;
}
