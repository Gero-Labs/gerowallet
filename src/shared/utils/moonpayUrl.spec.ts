import { describe, expect, it } from 'vitest';
import { accentFor } from '@/config/themes';
import { Blockchain } from '@/models/types';
import { buildMoonPayUrl, moonPayAddress, moonPayCurrencyCode } from './moonpayUrl';

const params = (u: string) => new URL(u).searchParams;

describe('moonPayCurrencyCode', () => {
  it('is btc for a Bitcoin wallet and ada otherwise', () => {
    expect(moonPayCurrencyCode(Blockchain.BITCOIN)).toBe('btc');
    expect(moonPayCurrencyCode(Blockchain.CARDANO)).toBe('ada');
    expect(moonPayCurrencyCode(undefined)).toBe('ada');
  });
});

describe('moonPayAddress', () => {
  it('reads a string address or a Cardano address object', () => {
    expect(moonPayAddress('bc1qexample')).toBe('bc1qexample');
    expect(moonPayAddress({ value: 'addr1example' })).toBe('addr1example');
    expect(moonPayAddress(undefined)).toBe('');
    expect(moonPayAddress({ value: 42 })).toBe('');
  });
});

describe('buildMoonPayUrl', () => {
  const base = { address: 'bc1qexample', apiKey: 'pk_test_x' };

  it('follows the theme and the chain accent for that theme', () => {
    for (const theme of ['dark', 'light'] as const) {
      const p = params(buildMoonPayUrl({ ...base, side: 'buy', chain: Blockchain.BITCOIN, theme }));
      expect(p.get('theme')).toBe(theme);
      expect(p.get('colorCode')).toBe(accentFor(Blockchain.BITCOIN, theme).accent);
    }
    const light = params(buildMoonPayUrl({ ...base, side: 'buy', chain: Blockchain.CARDANO, theme: 'light' }));
    expect(light.get('colorCode')).toBe(accentFor(Blockchain.CARDANO, 'light').accent);
  });

  it('buys BTC to the wallet address with MoonPay picking the payment method', () => {
    const u = buildMoonPayUrl({ ...base, side: 'buy', chain: Blockchain.BITCOIN, theme: 'dark' });
    const p = params(u);
    expect(u.startsWith('https://buy.moonpay.com/?')).toBe(true);
    expect(p.get('currencyCode')).toBe('btc');
    expect(p.get('walletAddress')).toBe('bc1qexample');
    expect(p.get('baseCurrencyCode')).toBe('usd');
    expect(p.has('enabledPaymentMethods')).toBe(false);
  });

  it('sells BTC with the coin as base currency', () => {
    const sell = params(buildMoonPayUrl({ ...base, address: 'bc1qx', side: 'sell', chain: Blockchain.BITCOIN, theme: 'dark' }));
    expect(sell.get('baseCurrencyCode')).toBe('btc');
    expect(sell.get('quoteCurrencyCode')).toBe('eur');
  });

  it('buys ADA by card and sells with a refund address in EUR', () => {
    const buy = params(buildMoonPayUrl({ ...base, address: 'addr1x', side: 'buy', chain: Blockchain.CARDANO, theme: 'dark' }));
    expect(buy.get('enabledPaymentMethods')).toBe('credit_debit_card');
    const sellUrl = buildMoonPayUrl({ ...base, address: 'addr1x', side: 'sell', chain: Blockchain.CARDANO, theme: 'dark' });
    const sell = params(sellUrl);
    expect(sellUrl.startsWith('https://sell.moonpay.com/?')).toBe(true);
    expect(sell.get('refundWalletAddress')).toBe('addr1x');
    expect(sell.get('paymentMethod')).toBe('credit_debit_card');
    expect(sell.get('baseCurrencyCode')).toBe('ada');
    expect(sell.get('quoteCurrencyCode')).toBe('eur');
    expect(sell.has('currencyCode')).toBe(false);
    expect(sell.has('walletAddress')).toBe(false);
  });

  it('encodes the address so it cannot add parameters', () => {
    const p = params(buildMoonPayUrl({ ...base, address: 'x&walletAddress=evil', side: 'buy', chain: Blockchain.BITCOIN, theme: 'dark' }));
    expect(p.getAll('walletAddress')).toEqual(['x&walletAddress=evil']);
  });
});
