import { describe, expect, it } from 'vitest';
import { Network } from '@/models/types';
import {
  SOLANA_WRAPPED_SOL_MINT,
  cleanSolanaTokenText,
  isMajorSolanaToken,
  parseSolanaTokenInfoRows,
  solanaTokenImage,
  solanaTokenLookalike,
  solanaTokenValueUsd,
} from './solanaTokenInfo';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const FAKE = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';

const row = (mint: string, extra: Record<string, unknown> = {}) => ({
  mint, symbol: 'JUP', name: 'Jupiter', decimals: 6, imageUrl: 'https://static.jup.ag/jup/icon.png',
  priceUsd: 0.52, stale: false, suspect: false, ...extra,
});

describe('parseSolanaTokenInfoRows', () => {
  it('reads one row per mint, in order, and null for a mint the engine does not know', () => {
    const rows = parseSolanaTokenInfoRows({ tokens: [row(JUP), null] }, [JUP, FAKE]);
    expect(rows[0]).toEqual({
      mint: JUP, symbol: 'JUP', name: 'Jupiter', decimals: 6,
      image: 'https://static.jup.ag/jup/icon.png', priceUsd: 0.52, stale: false,
    });
    expect(rows[1]).toBeNull();
  });

  it('throws when the answer is not one row per mint', () => {
    expect(() => parseSolanaTokenInfoRows({ tokens: [row(JUP)] }, [JUP, FAKE])).toThrow();
    expect(() => parseSolanaTokenInfoRows({}, [JUP])).toThrow();
    expect(() => parseSolanaTokenInfoRows(null, [JUP])).toThrow();
  });

  it('drops a row for another mint or without integer decimals (unreadable, asked again)', () => {
    expect(parseSolanaTokenInfoRows({ tokens: [row(FAKE)] }, [JUP])[0]).toBeUndefined();
    expect(parseSolanaTokenInfoRows({ tokens: [row(JUP, { decimals: 6.5 })] }, [JUP])[0]).toBeUndefined();
    expect(parseSolanaTokenInfoRows({ tokens: [row(JUP, { decimals: '6' })] }, [JUP])[0]).toBeUndefined();
    expect(parseSolanaTokenInfoRows({ tokens: ['JUP'] }, [JUP])[0]).toBeUndefined();
  });

  it('takes no price that the engine marks suspect, or that is not a positive number', () => {
    const price = (extra: Record<string, unknown>) => parseSolanaTokenInfoRows({ tokens: [row(JUP, extra)] }, [JUP])[0]?.priceUsd;
    expect(price({ suspect: true })).toBeNull();
    expect(price({ priceUsd: null })).toBeNull();
    expect(price({ priceUsd: 0 })).toBeNull();
    expect(price({ priceUsd: -1 })).toBeNull();
    expect(price({ priceUsd: 'NaN' })).toBeNull();
    expect(price({ priceUsd: '0.000012345' })).toBeCloseTo(0.000012345);
  });

  it('keeps only https logos', () => {
    const image = (imageUrl: unknown) => parseSolanaTokenInfoRows({ tokens: [row(JUP, { imageUrl })] }, [JUP])[0]?.image;
    expect(image('http://example.com/a.png')).toBeNull();
    expect(image('ipfs://bafy')).toBeNull();
    expect(image('javascript:alert(1)')).toBeNull();
    expect(image('https://user:pw@example.com/a.png')).toBeNull();
    expect(image('https://example.com/a b.png')).toBeNull();
    expect(image(42)).toBeNull();
  });
});

describe('cleanSolanaTokenText', () => {
  it('removes control, bidirectional and zero-width characters and cuts to size', () => {
    expect(cleanSolanaTokenText('US​DC', 16)).toBe('USDC');
    expect(cleanSolanaTokenText('‮CDSU', 16)).toBe('CDSU');
    expect(cleanSolanaTokenText('a\nb\tc', 16)).toBe('a b c');
    expect(cleanSolanaTokenText('  ', 16)).toBeNull();
    expect(cleanSolanaTokenText('x'.repeat(100), 16)).toHaveLength(16);
    expect(cleanSolanaTokenText(null, 16)).toBeNull();
  });
});

describe('solanaTokenImage', () => {
  it('accepts a plain https URL', () => {
    expect(solanaTokenImage(' https://arweave.net/abc ')).toBe('https://arweave.net/abc');
  });
});

describe('well-known tokens and lookalikes', () => {
  it('knows the majors by mint, on Mainnet only', () => {
    expect(isMajorSolanaToken(USDC, Network.MAINNET)).toBe(true);
    expect(isMajorSolanaToken(SOLANA_WRAPPED_SOL_MINT, Network.MAINNET)).toBe(true);
    expect(isMajorSolanaToken(USDC, Network.DEVNET)).toBe(false);
    expect(isMajorSolanaToken(JUP, Network.MAINNET)).toBe(false);
  });

  it('marks another mint that takes a major symbol or name, however it is written', () => {
    for (const symbol of ['USDC', 'usdc', 'U.S.D.C', 'ＵＳＤＣ', 'wSOL', 'SOL']) {
      expect(solanaTokenLookalike({ mint: FAKE, symbol, name: 'Something' }, Network.MAINNET)).toBe(true);
    }
    expect(solanaTokenLookalike({ mint: FAKE, symbol: 'X', name: 'USD Coin' }, Network.MAINNET)).toBe(true);
    expect(solanaTokenLookalike({ mint: FAKE, symbol: 'X', name: 'Tether USD' }, Network.MAINNET)).toBe(true);
  });

  it('never marks the real token, or a token with its own name', () => {
    expect(solanaTokenLookalike({ mint: USDC, symbol: 'USDC', name: 'USD Coin' }, Network.MAINNET)).toBe(false);
    expect(solanaTokenLookalike({ mint: JUP, symbol: 'JUP', name: 'Jupiter' }, Network.MAINNET)).toBe(false);
    expect(solanaTokenLookalike({ mint: FAKE, symbol: null, name: null }, Network.MAINNET)).toBe(false);
  });
});

describe('solanaTokenValueUsd', () => {
  const info = { mint: JUP, symbol: 'JUP', name: 'Jupiter', decimals: 6, image: null, priceUsd: 0.5, stale: false };

  it('values whole tokens at the price', () => {
    expect(solanaTokenValueUsd('2500000', 6, info)).toBeCloseTo(1.25);
  });

  it('is null without a price, without info, or when the decimals disagree', () => {
    expect(solanaTokenValueUsd('2500000', 6, { ...info, priceUsd: null })).toBeNull();
    expect(solanaTokenValueUsd('2500000', 6, null)).toBeNull();
    expect(solanaTokenValueUsd('2500000', 9, info)).toBeNull();
  });
});
