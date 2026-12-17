import { describe, expect, it } from 'vitest';
import { isSetupSpendingPassword } from './spendingPasswordRule';

describe('isSetupSpendingPassword', () => {
  it('accepts what wallet setup accepts', () => {
    expect(isSetupSpendingPassword('Synthetic-test-1')).toBe(true);
    expect(isSetupSpendingPassword('Aa1!aaaaaa')).toBe(true);
  });
  it.each([
    ['too short', 'Aa1!aaaaa'],
    ['no digit', 'Aaaaaaaaa!'],
    ['no capital', 'aa1!aaaaaa'],
    ['no lowercase', 'AA1!AAAAAA'],
    ['no symbol', 'Aa1aaaaaaa'],
    ['a space', 'Aa1! aaaaaa'],
    ['empty', ''],
  ])('refuses one with %s', (_reason, value) => {
    expect(isSetupSpendingPassword(value)).toBe(false);
  });
});
