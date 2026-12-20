import { Blockchain, Network } from '@/models/types';
import featureFlagsStore from '@/stores/featureFlagsStore';
import networks from '@/utils/networks';
import { FLUID_LENDING_SAMPLE_MODE } from '@/modules/fluidLending/fluidLendingClient';

/**
 * Which products the Earn page (`/realfi`) offers a wallet. The router guard and the
 * navigation item both call `earnAvailable()`, so the row is never shown for a page the
 * guard would redirect away from.
 */

/** RealFi: network support AND its master flag. */
export function realFiAvailable(chain: string | undefined, network: string | undefined): boolean {
  return networks.resolveRealFiSupport(chain ?? '', network ?? '') && featureFlagsStore.isRealFiEnabled();
}

/**
 * FluidTokens lending: a Cardano mainnet wallet AND its flag. A development build also
 * shows it on any Cardano network, filled with sample data (`FLUID_LENDING_SAMPLE_MODE`),
 * so the screens can be reviewed before FluidTokens' partner API exists.
 */
export function fluidLendingAvailable(chain: string | undefined, network: string | undefined): boolean {
  if (chain !== Blockchain.CARDANO) return false;
  if (FLUID_LENDING_SAMPLE_MODE) return true;
  return network === Network.MAINNET && featureFlagsStore.isFluidLendingEnabled();
}

/**
 * DripDropz claims inside the wallet: a Cardano mainnet wallet AND its flag (the claim goes through
 * gero-backend's DripDropz proxy, which needs the partner credentials). Off, the Earn card links
 * to dripdropz.io instead.
 */
export function dripDropzAvailable(chain: string | undefined, network: string | undefined): boolean {
  return chain === Blockchain.CARDANO && network === Network.MAINNET && featureFlagsStore.isDripDropzEnabled();
}

/**
 * Gero Drops (claim GERO rewards earned by delegating to the GERO pool): a Cardano mainnet or
 * preprod wallet AND its flag. The flag only gates the card; Nexus has its own `drops.enabled`.
 */
export function geroDropsAvailable(chain: string | undefined, network: string | undefined): boolean {
  return chain === Blockchain.CARDANO
    && (network === Network.MAINNET || network === Network.PREPROD)
    && featureFlagsStore.isGeroDropsEnabled();
}

export function earnAvailable(chain: string | undefined, network: string | undefined): boolean {
  return realFiAvailable(chain, network) || fluidLendingAvailable(chain, network) || dripDropzAvailable(chain, network)
    || geroDropsAvailable(chain, network);
}

/** The route's maintenance switch: closed only when every product's flag is off. */
export function earnFlagsAllOff(): boolean {
  return !featureFlagsStore.isRealFiEnabled() && !featureFlagsStore.isFluidLendingEnabled()
    && !featureFlagsStore.isDripDropzEnabled() && !featureFlagsStore.isGeroDropsEnabled() && !FLUID_LENDING_SAMPLE_MODE;
}
