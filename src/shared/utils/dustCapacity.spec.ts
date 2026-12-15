import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDustCapacity } from './dustCapacity';

// The reported wallet: 37,634.592817 NIGHT registered, cap 188,172.964085 DUST.
const CAP = '188172964085000000000';

describe('formatDustCapacity', () => {
  afterEach(() => vi.restoreAllMocks());

  it('writes whole DUST with comma grouping', () => {
    expect(formatDustCapacity(CAP)).toBe('188,172');
  });

  it('cuts the fraction to the digits asked for', () => {
    expect(formatDustCapacity(CAP, 2)).toBe('188,172.96');
    expect(formatDustCapacity('1000000000000001', 2)).toBe('1.00');
    expect(formatDustCapacity('668000000000000000', 2)).toBe('668.00');
  });

  it('ignores the browser locale', () => {
    // A locale that groups with "." (de-DE) is what turned 188,172 into "188.172".
    type BigIntToLocale = (this: bigint, ...args: Parameters<bigint['toLocaleString']>) => string;
    const nativeBig = BigInt.prototype.toLocaleString as BigIntToLocale;
    vi.spyOn(BigInt.prototype, 'toLocaleString').mockImplementation(function (this: bigint, ...args) {
      const [locales, options] = args as Parameters<bigint['toLocaleString']>;
      return nativeBig.call(this, locales ?? 'de-DE', options);
    } as BigIntToLocale);
    expect((188172n).toLocaleString()).toBe('188.172');
    expect(formatDustCapacity(CAP)).toBe('188,172');
    expect(formatDustCapacity(CAP, 2)).toBe('188,172.96');
  });

  it('is empty for nothing to show', () => {
    for (const raw of [undefined, null, '', '0', '-5', 'not a number']) {
      expect(formatDustCapacity(raw as string)).toBe('');
    }
  });
});
