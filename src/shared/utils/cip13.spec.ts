import { describe, expect, it } from 'vitest';
import { CIP13_REFUSAL_KEYS, cip13Link, isCip13Link, parseCip13, type Cip13Result } from './cip13';
import us from '@/plugins/i18n/us';

const MAINNET = 'addr1q8l7hny7x96fadvq8cukyqkcfca5xmkrvfrrkt7hp76v3qvssm7fz9ajmtd58ksljgkyvqu6gl23hlcfgv7um5v0rn8qtnzlfk';
const TESTNET = 'addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp';

const refusal = (result: Cip13Result) => (result.ok ? null : result.refusal);

describe('parseCip13 (#1875)', () => {
  it('fills the recipient and 12.5 ADA', () => {
    const result = parseCip13(`web+cardano:${MAINNET}?amount=12.5`, true);
    expect(result).toEqual({ ok: true, payment: { address: MAINNET, lovelace: 12_500_000n, amountAda: '12.5', ignored: [] } });
  });

  it('reads a link with no amount, and the scheme in any case', () => {
    expect(parseCip13(`WEB+Cardano:${TESTNET}`, false)).toEqual({ ok: true, payment: { address: TESTNET, ignored: [] } });
  });

  it('reads six decimals and whole amounts', () => {
    const six = parseCip13(`web+cardano:${MAINNET}?amount=0.000001`, true);
    expect(six.ok && six.payment.lovelace).toBe(1n);
    const whole = parseCip13(`web+cardano:${MAINNET}?amount=42`, true);
    expect(whole.ok && whole.payment.lovelace).toBe(42_000_000n);
  });

  it.each([
    ['12,5', 'amountComma'],
    ['1,000.5', 'amountComma'],
    ['-12.5', 'amountNegative'],
    ['12.1234567', 'amountDecimals'],
    ['0', 'amountFormat'],
    ['0.000000', 'amountFormat'],
    ['', 'amountFormat'],
    ['1e6', 'amountFormat'],
    ['+5', 'amountFormat'],
    ['012', 'amountFormat'],
    ['.5', 'amountFormat'],
    ['99999999999', 'amountFormat'],
  ])('refuses amount=%s with its reason', (amount, reason) => {
    expect(refusal(parseCip13(`web+cardano:${MAINNET}?amount=${amount}`, true))).toBe(reason);
  });

  it('refuses a second amount, even an equal one', () => {
    expect(refusal(parseCip13(`web+cardano:${MAINNET}?amount=1&amount=1`, true))).toBe('amountRepeated');
  });

  it('refuses a link for another network, both ways', () => {
    expect(refusal(parseCip13(`web+cardano:${TESTNET}?amount=1`, true))).toBe('wrongNetwork');
    expect(refusal(parseCip13(`web+cardano:${MAINNET}?amount=1`, false))).toBe('wrongNetwork');
  });

  it('refuses the authorities, which are not payments', () => {
    expect(refusal(parseCip13('web+cardano://stake?c94e6fe1123bf111b77b57994bcd836af8ba2b3aa72cfcefbec2d3d4', true))).toBe('authority');
    expect(refusal(parseCip13('web+cardano://claim/v1?faucet_url=https%3A%2F%2Fexample.com', true))).toBe('authority');
  });

  it('refuses an unreadable address', () => {
    expect(refusal(parseCip13('web+cardano:', true))).toBe('address');
    expect(refusal(parseCip13('web+cardano:addr1notanaddress', true))).toBe('address');
    expect(refusal(parseCip13(`web+cardano:${MAINNET}%20`, true))).toBe('address');
    expect(refusal(parseCip13(`bitcoin:${MAINNET}`, true))).toBe('address');
    expect(refusal(parseCip13(`web+cardano:${MAINNET}?${'x'.repeat(2100)}`, true))).toBe('address');
  });

  it('lists other parameters as ignored, cleaned and bounded', () => {
    const result = parseCip13(`web+cardano:${MAINNET}?amount=1&memo=hi&memo=again&ref%E2%80%AE=x&${'n'.repeat(40)}=1&a=1&b=1&c=1`, true);
    expect(result.ok && result.payment.ignored).toEqual(['memo', 'ref', `${'n'.repeat(24)}…`, 'a', 'b']);
  });
});

describe('cip13Link', () => {
  it('writes the amount CIP-13 reads back', () => {
    expect(cip13Link(MAINNET, 12_500_000n)).toBe(`web+cardano:${MAINNET}?amount=12.5`);
    expect(cip13Link(MAINNET, 3_000_000n)).toBe(`web+cardano:${MAINNET}?amount=3`);
    expect(cip13Link(MAINNET, 1n)).toBe(`web+cardano:${MAINNET}?amount=0.000001`);
    expect(cip13Link(MAINNET)).toBe(`web+cardano:${MAINNET}`);
    const back = parseCip13(cip13Link(MAINNET, 7_654_321n), true);
    expect(back.ok && back.payment.lovelace).toBe(7_654_321n);
  });

  it('knows a link when it sees one', () => {
    expect(isCip13Link(`  web+cardano:${MAINNET}`)).toBe(true);
    expect(isCip13Link(MAINNET)).toBe(false);
  });
});

describe('refusal copy', () => {
  it('has an English message for every refusal', () => {
    const lookup = (key: string) => (us as Record<string, unknown>)[key];
    for (const key of Object.values(CIP13_REFUSAL_KEYS)) expect(typeof lookup(key)).toBe('string');
  });
});
