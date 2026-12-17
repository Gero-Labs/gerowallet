import { describe, expect, it, vi } from 'vitest';

vi.mock('@/plugins/i18n', () => ({ default: { t: (key: string) => key } }));

import rules from './rules';
import { Blockchain, Network } from '@/models/types';

const INVALID = 'common.invalidPaymentAddress';

describe('recipientRules on Bitcoin', () => {
  const testnet = rules.recipientRules(Blockchain.BITCOIN, 'Testnet');
  const mainnet = rules.recipientRules(Blockchain.BITCOIN, Network.MAINNET);

  it('takes an address of the wallet\'s own network', () => {
    expect(testnet('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBe(true);
    expect(mainnet('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')).toBe(true);
  });

  it('refuses the other network\'s address, a Cardano address and an empty value', () => {
    expect(testnet('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')).toBe(INVALID);
    expect(mainnet('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx')).toBe(INVALID);
    expect(testnet('addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp')).toBe(INVALID);
    expect(testnet('')).toBe(INVALID);
  });

  it('refuses an address with surrounding spaces, as the value is saved and sent as typed', () => {
    expect(testnet(' tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx ')).toBe(INVALID);
  });
});
