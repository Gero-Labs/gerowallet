import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BITCOIN_WATCH_DEPTH,
  bitcoinWatchDepthGrew,
  maxBitcoinWatchDepth,
  parseBitcoinWatchDepth,
  requiredBitcoinWatchDepth,
  usedBitcoinDerivations,
} from './bitcoinWatchDepth';
import type { BitcoinDerivationInfo } from './bitcoinKeyManager';

const at = (chain: 0 | 1, index: number): BitcoinDerivationInfo => ({ addressType: 'segwit', chain, index });

describe('Bitcoin watched set depth (issue 1624)', () => {
  it('keeps the default while history stays well inside it', () => {
    const next = requiredBitcoinWatchDepth(DEFAULT_BITCOIN_WATCH_DEPTH, [at(0, 9), at(1, 0)], 1);
    expect(next).toEqual({ 0: 20, 1: 20 });
    expect(bitcoinWatchDepthGrew(DEFAULT_BITCOIN_WATCH_DEPTH, next)).toBe(false);
  });

  it('grows a chain to 20 unused addresses past the deepest used one once it nears the end', () => {
    const next = requiredBitcoinWatchDepth(DEFAULT_BITCOIN_WATCH_DEPTH, [at(0, 19), at(1, 5)], 1);
    expect(next).toEqual({ 0: 40, 1: 20 });
    expect(bitcoinWatchDepthGrew(DEFAULT_BITCOIN_WATCH_DEPTH, next)).toBe(true);
    expect(requiredBitcoinWatchDepth(DEFAULT_BITCOIN_WATCH_DEPTH, [at(1, 10)], 1)).toEqual({ 0: 20, 1: 31 });
  });

  it('never grows past gero-sync\'s 1000-address limit', () => {
    expect(maxBitcoinWatchDepth(1)).toBe(500);
    expect(maxBitcoinWatchDepth(3)).toBe(166);
    expect(requiredBitcoinWatchDepth(DEFAULT_BITCOIN_WATCH_DEPTH, [at(0, 495)], 1)[0]).toBe(500);
  });

  it('never shrinks, and ignores malformed derivations', () => {
    const next = requiredBitcoinWatchDepth({ 0: 60, 1: 40 }, [at(0, 2), { addressType: 'segwit', chain: 7 as 0, index: 300 }, at(1, -4)], 1);
    expect(next).toEqual({ 0: 60, 1: 40 });
  });

  it('finds used addresses in history and coins, skipping counterparties', () => {
    const map = { mine0: at(0, 0), mine25: at(0, 25), change3: at(1, 3) };
    const used = usedBitcoinDerivations(
      map,
      [{ inputs: [{ address: 'mine0' }, { address: 'stranger' }], outputs: [{ address: 'change3' }, { address: null }] }, null],
      ['mine25', 'mine0', undefined],
    );
    expect(used).toEqual([at(0, 0), at(1, 3), at(0, 25)]);
  });

  it('reads a stored depth, falling back to the default for anything malformed', () => {
    expect(parseBitcoinWatchDepth('{"0":45,"1":20}', 1)).toEqual({ 0: 45, 1: 20 });
    expect(parseBitcoinWatchDepth('{"0":9999,"1":3}', 1)).toEqual({ 0: 500, 1: 20 });
    expect(parseBitcoinWatchDepth('not json', 1)).toEqual({ 0: 20, 1: 20 });
    expect(parseBitcoinWatchDepth(undefined, 1)).toEqual({ 0: 20, 1: 20 });
    expect(parseBitcoinWatchDepth({ 0: 30.5, 1: '40' }, 1)).toEqual({ 0: 20, 1: 20 });
  });
});
