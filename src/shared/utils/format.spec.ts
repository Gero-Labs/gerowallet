import { describe, it, expect } from 'vitest';
import { formatAda, formatBalance, formatLovelaceAsAda, formatMoney, formatPercentOfFraction, formatTokenQuantity } from './format';

describe('formatAda', () => {
  it('shows lovelace as grouped ADA with the symbol and up to six decimals', () => {
    expect(formatAda(1_200_489_603)).toBe('₳1,200.489603');
    expect(formatAda(1_234_567n)).toBe('₳1.234567');
  });

  it('drops trailing zeros and shows zero bare', () => {
    expect(formatAda(400_000)).toBe('₳0.4');
    expect(formatAda(0)).toBe('₳0');
  });
});

describe('formatTokenQuantity', () => {
  // The CIP-113 preprod holdings a tester reported as "2" and "2.57".
  it('keeps the token\'s own decimals under 1,000', () => {
    expect(formatTokenQuantity(2.00457, 6)).toBe('2.00457');
    expect(formatTokenQuantity(2.573973, 6)).toBe('2.573973');
    expect(formatTokenQuantity(999.123456, 6)).toBe('999.123456');
  });

  it('never shows more than six decimals', () => {
    expect(formatTokenQuantity(1.123456789, 8)).toBe('1.123457');
  });

  it('drops trailing zeros and shows whole numbers bare', () => {
    expect(formatTokenQuantity(2.5, 6)).toBe('2.5');
    expect(formatTokenQuantity(12, 0)).toBe('12');
  });

  it('uses two decimals from 1,000 up', () => {
    expect(formatTokenQuantity(21000021, 6)).toBe('21,000,021');
    expect(formatTokenQuantity(1234.56789, 6)).toBe('1,234.57');
  });

  it('keeps the small-amount floor', () => {
    expect(formatTokenQuantity(0.0005, 6)).toBe('<0.001');
    expect(formatTokenQuantity(0.123456, 6)).toBe('0.123456');
  });

  it('reads zero and non-numbers as 0', () => {
    expect(formatTokenQuantity(0, 6)).toBe('0');
    expect(formatTokenQuantity(Number.NaN, 6)).toBe('0');
  });
});

describe('formatPercentOfFraction', () => {
  it('shows a fraction as a percent with at most two decimals and no trailing zeros', () => {
    expect(formatPercentOfFraction(0.15)).toBe('15');
    expect(formatPercentOfFraction(0.128125)).toBe('12.81');
    expect(formatPercentOfFraction(0.1)).toBe('10');
    expect(formatPercentOfFraction(0)).toBe('0');
  });

  it("uses the locale's own decimal separator", () => {
    expect(formatPercentOfFraction(0.128125, 'de-DE')).toBe('12,81');
    expect(formatPercentOfFraction(0.128125, 'en-US')).toBe('12.81');
  });
});

describe('formatMoney', () => {
  it('writes two decimals, and none for yen', () => {
    expect(formatMoney(1234.5, '$')).toBe('$1,234.50');
    expect(formatMoney(1234.5, 'C$')).toBe('C$1,234.50');
    expect(formatMoney(1234.5, '₳')).toBe('₳1,234.50');
    expect(formatMoney(1234.4, '¥')).toBe('¥1,234');
  });

  it('says "less than" the smallest unit only when asked to', () => {
    expect(formatMoney(0.004, '$', { floor: true })).toBe('<$0.01');
    expect(formatMoney(0.4, '¥', { floor: true })).toBe('<¥1');
    expect(formatMoney(0.004, '$')).toBe('$0.00');
  });
});

describe('formatBalance', () => {
  it('takes the decimals of a small amount from the caller', () => {
    expect(formatBalance(12.345)).toBe('12.35');
    expect(formatBalance(812.4, 0)).toBe('812');
    expect(formatBalance(12_345, 0)).toBe('12.35K');
  });
});

describe('formatLovelaceAsAda', () => {
  it('writes an exact lovelace amount as ADA, with no trailing zeros', () => {
    expect(formatLovelaceAsAda(93_500_000n)).toBe('93.5');
    expect(formatLovelaceAsAda(1_500_000n)).toBe('1.5');
    expect(formatLovelaceAsAda(5_000_000n)).toBe('5');
    expect(formatLovelaceAsAda(1_155_080n)).toBe('1.15508');
  });

  it('keeps every digit down to one lovelace, however large the amount', () => {
    expect(formatLovelaceAsAda(1n)).toBe('0.000001');
    expect(formatLovelaceAsAda(1_000_123_456n)).toBe('1,000.123456');
    // Past 2^53 lovelace a float would round: this is the whole ADA supply plus one lovelace.
    expect(formatLovelaceAsAda(45_000_000_000_000_001n)).toBe('45,000,000,000.000001');
  });

  it('groups thousands of whole ADA and reads zero as 0', () => {
    expect(formatLovelaceAsAda(4_995_000_000n)).toBe('4,995');
    expect(formatLovelaceAsAda(0n)).toBe('0');
  });

  it('keeps the sign of a negative amount', () => {
    expect(formatLovelaceAsAda(-500_000n)).toBe('-0.5');
    expect(formatLovelaceAsAda(-3_000_000n)).toBe('-3');
  });
});
