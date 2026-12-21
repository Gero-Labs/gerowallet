import { Blockchain, Network } from '@/models/types';
import { dripDropzAvailable, fluidLendingAvailable, geroDropsAvailable, realFiAvailable } from './earnAvailability';
import { FLUID_LENDING_SAMPLE_MODE } from '@/modules/fluidLending/fluidLendingClient';

/** A product the Earn hub lists. `tab` products open inside Gero; `url` ones open a partner's site. */
export type EarnProductId = 'realfi' | 'fluid' | 'drip' | 'drops';
export type EarnTab = 'realfi' | 'lending' | 'drip' | 'drops';

export type EarnProductState =
  | { kind: 'open'; tab: EarnTab }
  | { kind: 'external'; url: string; site: string }
  | { kind: 'comingSoon' }
  | { kind: 'unavailable'; reason: 'network' | 'mainnetOnly' };

export interface EarnProduct {
  id: EarnProductId;
  name: string;
  state: EarnProductState;
  /** Shown on screens that use sample figures (development builds). */
  preview: boolean;
}

/**
 * DripDropz's own site, opened while claims inside the wallet are off (`dripDropzAvailable`).
 * Fixed here, never taken from a request or a page.
 */
export const DRIPDROPZ_URL = 'https://dripdropz.io';

export function earnProducts(chain: string | undefined, network: string | undefined): EarnProduct[] {
  const cardano = chain === Blockchain.CARDANO;
  const mainnet = cardano && network === Network.MAINNET;
  return [
    {
      id: 'realfi',
      name: 'RealFi',
      state: realFiAvailable(chain, network) ? { kind: 'open', tab: 'realfi' } : { kind: 'unavailable', reason: 'network' },
      preview: false,
    },
    {
      id: 'fluid',
      name: 'FluidTokens',
      state: fluidLendingAvailable(chain, network)
        ? { kind: 'open', tab: 'lending' }
        : cardano ? { kind: 'comingSoon' } : { kind: 'unavailable', reason: 'network' },
      preview: FLUID_LENDING_SAMPLE_MODE && fluidLendingAvailable(chain, network),
    },
    {
      id: 'drip',
      name: 'DripDropz',
      state: dripDropzAvailable(chain, network)
        ? { kind: 'open', tab: 'drip' }
        : mainnet ? { kind: 'external', url: DRIPDROPZ_URL, site: 'dripdropz.io' } : { kind: 'unavailable', reason: 'mainnetOnly' },
      preview: false,
    },
    {
      id: 'drops',
      name: 'Gero Drops',
      // On a network Gero Drops serves, a card that is not open yet (its flag off) is coming soon, not unavailable.
      state: geroDropsAvailable(chain, network)
        ? { kind: 'open', tab: 'drops' }
        : cardano && (network === Network.MAINNET || network === Network.PREPROD)
          ? { kind: 'comingSoon' }
          : { kind: 'unavailable', reason: 'network' },
      preview: false,
    },
  ];
}
