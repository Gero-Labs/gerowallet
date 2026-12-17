import { afterEach, describe, expect, it, vi } from 'vitest';
import { Blockchain, Network } from '@/models/types';
import networks from '@/utils/networks';
import { chainAvailable, networkAvailable } from './walletAvailability';

const flags = vi.hoisted(() => ({ solana: false, solanaMainnet: false, bitcoin: false, bitcoinMainnet: false }));
vi.mock('@/stores/featureFlagsStore', () => ({
  featureFlagsStore: {
    isBitcoinEnabled: () => flags.bitcoin,
    isBitcoinMainnetEnabled: () => flags.bitcoinMainnet,
    isSolanaEnabled: () => flags.solana,
    isSolanaMainnetEnabled: () => flags.solanaMainnet,
  },
}));

const net = (chain: string, network: string) => networks.resolveNetwork(chain, network);

afterEach(() => {
  flags.solana = false;
  flags.solanaMainnet = false;
  flags.bitcoin = false;
  flags.bitcoinMainnet = false;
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

  it('each mainnet flag opens its own chain only', () => {
    flags.solana = true;
    flags.bitcoin = true;
    flags.solanaMainnet = true;
    expect(networkAvailable(net(Blockchain.BITCOIN, Network.MAINNET))).toBe(false);
    flags.solanaMainnet = false;
    flags.bitcoinMainnet = true;
    expect(networkAvailable(net(Blockchain.SOLANA, Network.MAINNET))).toBe(false);
    expect(networkAvailable(net(Blockchain.BITCOIN, Network.MAINNET))).toBe(true);
  });

  it('Cardano is never gated, and an unknown network is not available', () => {
    expect(chainAvailable(Blockchain.CARDANO)).toBe(true);
    expect(networkAvailable(net(Blockchain.CARDANO, Network.MAINNET))).toBe(true);
    expect(networkAvailable(undefined)).toBe(false);
  });
});
