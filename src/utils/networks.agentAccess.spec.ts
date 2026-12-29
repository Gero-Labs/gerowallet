import { describe, expect, it } from 'vitest';
import { Blockchain, Network } from '@/models/types';
import networks from './networks';

// The AI assistant connector and its x402 checkout keep no list of networks of their own: what
// they serve, and what a network is called, is asked here.
describe('what the network registry says about the AI assistant connector', () => {
  it('serves every Cardano network it holds, and no other chain yet', () => {
    for (const info of networks.networks) {
      expect(networks.resolveAgentAccessSupport(info.blockchain, info.network), info.blockchain + ' ' + info.network)
        .toBe(info.blockchain === Blockchain.CARDANO);
    }
    expect(networks.agentAccessNetworks()).toEqual([Network.MAINNET, Network.PREPROD, Network.PREVIEW]);
    expect(networks.agentAccessNetworks(Blockchain.CARDANO)).toEqual([Network.MAINNET, Network.PREPROD, Network.PREVIEW]);
    expect(networks.agentAccessNetworks(Blockchain.BITCOIN)).toEqual([]);
  });

  // The menu entry, the page and the route ask this: none of them names a chain.
  it('says which chains have a served network at all', () => {
    const chains = [...new Set(networks.networks.map(info => info.blockchain))];
    expect(chains.filter(chain => networks.resolveAgentAccessChain(chain))).toEqual([Blockchain.CARDANO]);
    for (const none of ['', 'cardano', 'constructor']) expect(networks.resolveAgentAccessChain(none)).toBe(false);
  });

  it('gives each served network the name x402 services use for it', () => {
    expect(networks.resolveX402Network(Blockchain.CARDANO, Network.MAINNET)).toBe('cardano:mainnet');
    expect(networks.resolveX402Network(Blockchain.CARDANO, Network.PREPROD)).toBe('cardano:preprod');
    expect(networks.resolveX402Network(Blockchain.CARDANO, Network.PREVIEW)).toBe('cardano:preview');
    // One name per network: a service's offer for one is never read as another's.
    const names = networks.networks.map(info => info.x402Network).filter(Boolean);
    expect(new Set(names).size).toBe(names.length);
  });

  it('answers no for a chain or a network it does not hold', () => {
    for (const [chain, network] of [[Blockchain.BITCOIN, Network.MAINNET], [Blockchain.CARDANO, Network.TESTNET], ['', ''], ['Cardano', 'constructor']]) {
      expect(networks.resolveAgentAccessSupport(chain, network)).toBe(false);
      expect(networks.resolveX402Network(chain, network)).toBeUndefined();
    }
  });
});
