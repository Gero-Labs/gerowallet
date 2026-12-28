import { Buffer } from 'buffer';
import { describe, expect, it } from 'vitest';
import { assetFingerprint, lookalikeOf } from './assetIdentity';

const hex = (text: string) => Buffer.from(text, 'utf8').toString('hex');
const REAL = 'a'.repeat(56) + '0014df10' + hex('USDM');
const FAKE = 'b'.repeat(56) + hex('USDM');
const registry = {
  [REAL]: { ticker: 'USDM', name: 'USDM', verified: true },
  ['c'.repeat(56)]: { ticker: 'JUNK', verified: false },
};

describe('assetFingerprint', () => {
  it('follows CIP-14', () => {
    // Test vector from CIP-14.
    expect(assetFingerprint('7eae28af2208be856f7a119668ae52a49b73725e326dc16579dcc373')).toBe('asset1rjklcrnsdzqp65wjgrg55sy9723kw09mlgvlc3');
  });
  it('tells two tokens of one name apart, and returns what is no unit as it came', () => {
    expect(assetFingerprint(FAKE)).not.toBe(assetFingerprint(REAL));
    expect(assetFingerprint('nope')).toBe('nope');
  });
});

describe('lookalikeOf', () => {
  it('names the verified token another policy copies', () => {
    expect(lookalikeOf(FAKE, 'USDM', registry)).toBe('USDM');
  });
  it('sees through case and invisible characters', () => {
    expect(lookalikeOf('b'.repeat(56), 'us\u200Bdm ', registry)).toBe('USDM');
  });
  it('checks the unit’s own name when the screen shows none', () => {
    expect(lookalikeOf(FAKE, 'bbbb…444d', registry)).toBe('USDM');
  });
  it('says nothing of the verified token, an unverified namesake or another name', () => {
    expect(lookalikeOf(REAL, 'USDM', registry)).toBeNull();
    expect(lookalikeOf('b'.repeat(56) + hex('JUNK'), 'JUNK', registry)).toBeNull();
    expect(lookalikeOf('b'.repeat(56) + hex('Cat'), 'Cat', registry)).toBeNull();
  });
});
