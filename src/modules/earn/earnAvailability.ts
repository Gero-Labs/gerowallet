import { Blockchain, Network } from '@/models/types';
import featureFlagsStore from '@/stores/featureFlagsStore';
import networks from '@/utils/networks';
import { FLUID_LENDING_SAMPLE_MODE } from '@/modules/fluidLending/fluidLendingClient';

/**
 * Which products the Earn page (`/realfi`) offers a wallet. The router guard and the
 * navigation item both call `earnAvailable()`, so the row is never shown for a page the
 * guard would redirect away from.
 */

/**
 * Folds to `false` in a production or beta build. Earn is a Cardano mainnet page for users;
 * a development build (and the specs) also opens it on preprod, where Gero Drops and the
 * RealFi deployment are tested.
 */
const DEV_BUILD: boolean = import.meta.env.MODE === 'development' || import.meta.env.MODE === 'test';

/**
 * Whether the Earn page may open at all on this chain and network: Cardano mainnet, and in a
 * development build Cardano preprod too. Every product below is held to it, so the hub, the
 * tabs, the route and the navigation item agree. `devBuild` is for specs.
 */
export function earnNetworkOpen(chain: string | undefined, network: string | undefined, devBuild: boolean = DEV_BUILD): boolean {
  if (chain !== Blockchain.CARDANO) return false;
  return network === Network.MAINNET || (devBuild && network === Network.PREPROD);
}

/** RealFi: network support AND its master flag. */
export function realFiAvailable(chain: string | undefined, network: string | undefined): boolean {
  return earnNetworkOpen(chain, network)
    && networks.resolveRealFiSupport(chain ?? '', network ?? '') && featureFlagsStore.isRealFiEnabled();
}

/**
 * FluidTokens lending: a Cardano mainnet wallet AND its flag. A development build also
 * shows it on preprod, filled with sample data (`FLUID_LENDING_SAMPLE_MODE`), so the screens
 * can be reviewed before FluidTokens' partner API exists.
 */
export function fluidLendingAvailable(chain: string | undefined, network: string | undefined): boolean {
  if (!earnNetworkOpen(chain, network)) return false;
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
 * Gero Drops (claim GERO rewards earned by delegating to the GERO pool): a Cardano mainnet wallet
 * (preprod too in a development build, `earnNetworkOpen`) AND its flag. The flag only gates the
 * card; Nexus has its own `drops.enabled`.
 */
export function geroDropsAvailable(chain: string | undefined, network: string | undefined): boolean {
  return earnNetworkOpen(chain, network) && featureFlagsStore.isGeroDropsEnabled();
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
