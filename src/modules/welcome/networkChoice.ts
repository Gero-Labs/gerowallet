// Which network a chain offers when a wallet is set up: its live mainnet, or one of its testnets.
// Everything comes from the network registry and the release flags, never from a list kept here.
import networks, { type NetworkInfo } from '@/utils/networks';
import { Blockchain, Network } from '@/models/types';
import { networkAvailable } from '@/shared/utils/walletAvailability';
import { isMidnightReadOnlyNetwork } from '@/chains/midnight/midnightConfig';

export const isTestnet = (net?: NetworkInfo): boolean => !!net && net.network !== Network.MAINNET;

/** A Midnight network GeroWallet can only read for now (its sends and registrations are held). */
export const isReadOnlyNetwork = (net?: NetworkInfo): boolean =>
  net?.blockchain === Blockchain.MIDNIGHT && isMidnightReadOnlyNetwork(net.network);

const available = (chain: string): NetworkInfo[] =>
  networks.networks.filter((net) => net.blockchain === chain && networkAvailable(net));

/** A chain's testnets, the ones that work first. */
export const testnetsOf = (chain: string): NetworkInfo[] => available(chain).filter(isTestnet)
  .sort((a, b) => Number(isReadOnlyNetwork(a)) - Number(isReadOnlyNetwork(b)));

export const mainnetOf = (chain: string): NetworkInfo | undefined => available(chain).find((net) => !isTestnet(net));

/** The chain's mainnet, or the default one for a chain whose mainnet is not live yet. */
export const mainnetOrDefault = (chain: string): NetworkInfo => mainnetOf(chain) ?? networks.networks[0];

/**
 * The testnet a chain opens on: the one named `preferred` where the chain has it, else its first.
 * A read-only testnet is only ever picked by hand, unless the chain has no other.
 */
export function testnetFor(chain: string, preferred?: string): NetworkInfo | undefined {
  const all = testnetsOf(chain);
  return all.find((net) => net.network === preferred && !isReadOnlyNetwork(net)) ?? all[0];
}
