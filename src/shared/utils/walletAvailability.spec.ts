import { afterEach, describe, expect, it, vi } from 'vitest';
import { Blockchain, Network } from '@/models/types';
import networks from '@/utils/networks';
import { chainAvailable, networkAvailable } from './walletAvailability';

const flags = vi.hoisted(() => ({ solana: false, solanaMainnet: false }));
vi.mock('@/stores/featureFlagsStore', () => ({
  featureFlagsStore: {
    isSolanaEnabled: () => flags.solana,
    isSolanaMainnetEnabled: () => flags.solanaMainnet,
  },
}));

const net = (chain: string, network: string) => networks.resolveNetwork(chain, network);

afterEach(() => {
  flags.solana = false;
  flags.solanaMainnet = false;
});

describe('networkAvailable', () => {
  it('Solana Mainnet needs both isSolanaEnabled and isSolanaMainnetEnabled', () => {
    const mainnet = net(Blockchain.SOLANA, Network.MAINNET);
    expect(networkAvailable(mainnet)).toBe(false);
    flags.solanaMainnet = true;
    expect(networkAvailable(mainnet)).toBe(false);
    flags.solana = true;
    expect(networkAvailable(mainnet)).toBe(true);
    flags.solanaMainnet = false;
    expect(networkAvailable(mainnet)).toBe(false);
  });

  it('Solana Devnet needs isSolanaEnabled only', () => {
    const devnet = net(Blockchain.SOLANA, Network.DEVNET);
    expect(networkAvailable(devnet)).toBe(false);
    flags.solana = true;
    expect(networkAvailable(devnet)).toBe(true);
  });

  it('Bitcoin is always available, Mainnet and Testnet, whatever the flags say', () => {
    expect(chainAvailable(Blockchain.BITCOIN)).toBe(true);
    expect(networkAvailable(net(Blockchain.BITCOIN, Network.MAINNET))).toBe(true);
    expect(networkAvailable(net(Blockchain.BITCOIN, Network.TESTNET))).toBe(true);
  });

  it('Cardano is never gated, and an unknown network is not available', () => {
    expect(chainAvailable(Blockchain.CARDANO)).toBe(true);
    expect(networkAvailable(net(Blockchain.CARDANO, Network.MAINNET))).toBe(true);
    expect(networkAvailable(undefined)).toBe(false);
  });
});
