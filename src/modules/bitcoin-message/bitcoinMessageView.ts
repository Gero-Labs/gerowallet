/**
 * What the Sign and verify screen shows: the wallet's own addresses to sign with, and the
 * words for each verdict. Pure, so the screen's choices are tested without mounting it.
 */
import { deriveBitcoinAddressSetFromXpubs, type BitcoinAddressTypeName } from '@/chains/bitcoin/bitcoinKeyManager';
import type { BitcoinWatchDepth } from '@/chains/bitcoin/bitcoinWatchDepth';
import type { MessageVerdict } from '@/chains/bitcoin/bitcoinMessage';

export interface SigningAddress {
  address: string;
  /** 0 = receive, 1 = change. */
  chain: 0 | 1;
  index: number;
}

/**
 * The addresses the worker signs for: the account's receive then change addresses, the first 20
 * of each or as deep as its history reaches (the worker's own set is never shallower).
 */
export function signingAddresses(accountXpub: string, addressType: BitcoinAddressTypeName, network: string, depth?: BitcoinWatchDepth): SigningAddress[] {
  const { addresses, derivationMap } = deriveBitcoinAddressSetFromXpubs({ [addressType]: accountXpub }, network, depth);
  return addresses
    .map(address => ({ address, chain: derivationMap[address].chain, index: derivationMap[address].index }))
    .sort((a, b) => a.chain - b.chain || a.index - b.index);
}

export type VerdictTone = 'success' | 'error' | 'neutral';

/** The i18n key and tone for a verdict. `unsupported` is never worded as invalid. */
export function verdictView(verdict: MessageVerdict): { key: string; tone: VerdictTone } {
  if (verdict.status === 'valid') return { key: 'bitcoinMessage.verdict.valid', tone: 'success' };
  if (verdict.status === 'unsupported') {
    return { key: verdict.reason === 'full' ? 'bitcoinMessage.verdict.unsupportedFull' : 'bitcoinMessage.verdict.unsupportedScript', tone: 'neutral' };
  }
  if (verdict.reason === 'address') return { key: 'bitcoinMessage.verdict.address', tone: 'error' };
  if (verdict.reason === 'malformed') return { key: 'bitcoinMessage.verdict.malformed', tone: 'error' };
  return { key: 'bitcoinMessage.verdict.invalid', tone: 'error' };
}

/** The label of a signature format, as Bitcoin tools name it. */
export function formatLabel(format: 'bip322-simple' | 'bip137'): string {
  return format === 'bip137' ? 'BIP-137' : 'BIP-322';
}
