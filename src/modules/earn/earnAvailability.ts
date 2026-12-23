import { Cardano } from '@cardano-sdk/core';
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
 * Where Earn's partner products and Gero Drops are offered: Cardano mainnet only, in every build
 * (a development build shows what production shows). Staking is not held to it: it is offered on
 * every network that has it, so the page also opens on the Cardano testnets, with Staking alone.
 */
export function earnNetworkOpen(chain: string | undefined, network: string | undefined): boolean {
  return chain === Blockchain.CARDANO && network === Network.MAINNET;
}

/** RealFi: network support AND its master flag. */
export function realFiAvailable(chain: string | undefined, network: string | undefined): boolean {
  return earnNetworkOpen(chain, network)
    && networks.resolveRealFiSupport(chain ?? '', network ?? '') && featureFlagsStore.isRealFiEnabled();
}

/**
 * FluidTokens lending: a Cardano mainnet wallet AND its flag, or the local sample mode
 * (`FLUID_LENDING_SAMPLE_MODE`, off unless set by hand to review the screens).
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
 * (`earnNetworkOpen`) AND its flag. The flag only gates the
 * card; Nexus has its own `drops.enabled`.
 */
export function geroDropsAvailable(chain: string | undefined, network: string | undefined): boolean {
  return earnNetworkOpen(chain, network) && featureFlagsStore.isGeroDropsEnabled();
}

/**
 * Staking: a network with delegated staking. With the wallet's address (null when it has none), also
 * that the address can delegate: a script address without a stake part cannot.
 */
export function stakingAvailable(chain: string | undefined, network: string | undefined, baseAddress?: string | null): boolean {
  if (!networks.resolveStakingSupport(chain ?? '', network ?? '')) return false;
  if (baseAddress === undefined) return true;
  if (!baseAddress) return false;
  try {
    return Cardano.Address.fromBech32(baseAddress).getType() !== Cardano.AddressType.EnterpriseScript;
  } catch {
    return false;
  }
}

/** Cashback from Bring: network support. */
export function cashbackAvailable(chain: string | undefined, network: string | undefined): boolean {
  return !!networks.resolveCashbackSupport(chain ?? '', network ?? '');
}

/** Whether the Earn page has anything for this wallet. The menu passes the address; the route guard asks per network. */
export function earnAvailable(chain: string | undefined, network: string | undefined, baseAddress?: string | null): boolean {
  return stakingAvailable(chain, network, baseAddress) || cashbackAvailable(chain, network)
    || realFiAvailable(chain, network) || fluidLendingAvailable(chain, network) || dripDropzAvailable(chain, network)
    || geroDropsAvailable(chain, network);
}
