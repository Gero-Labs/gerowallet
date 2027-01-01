import { describe, expect, it } from 'vitest';
import { BIP21_REFUSAL_KEYS, isBip21Link, parseBip21, type Bip21Result } from './bip21';
import us from '@/plugins/i18n/us';
import { encodeSilentPaymentAddress } from '@/chains/bitcoin/silentPayments';

// BIP-173 / BIP-86 test vectors and a well-known legacy address.
const MAIN = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const MAIN_TAPROOT = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const MAIN_LEGACY = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2';
const TEST = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

const refusal = (result: Bip21Result) => (result.ok ? null : result.refusal);
const payment = (result: Bip21Result) => {
  if (!result.ok) throw new Error(`refused: ${result.refusal}`);
  return result.payment;
};

describe('isBip21Link', () => {
  it('knows the scheme in any case and nothing else', () => {
    expect(isBip21Link(`bitcoin:${MAIN}`)).toBe(true);
    expect(isBip21Link(`  BITCOIN:${MAIN}`)).toBe(true);
    expect(isBip21Link(MAIN)).toBe(false);
    expect(isBip21Link(`web+cardano:${MAIN}`)).toBe(false);
  });
});

describe('parseBip21', () => {
  it('fills the address and 0.0015 BTC', () => {
    expect(payment(parseBip21(`bitcoin:${MAIN}?amount=0.0015`, true))).toEqual({
      address: MAIN, sats: 150_000n, amountBtc: '0.0015', lightningSkipped: false, ignored: [],
    });
  });

  it('reads a link with no amount, any scheme case, taproot and legacy addresses', () => {
    expect(payment(parseBip21(`BITCOIN:${MAIN_TAPROOT}`, true)).address).toBe(MAIN_TAPROOT);
    expect(payment(parseBip21(`bitcoin:${MAIN_LEGACY}`, true)).address).toBe(MAIN_LEGACY);
    expect(payment(parseBip21(`bitcoin:${TEST}`, false)).sats).toBeUndefined();
  });

  it('lowers an upper-case bech32 address (QR alphanumeric mode)', () => {
    expect(payment(parseBip21(`BITCOIN:${MAIN.toUpperCase()}?amount=1`, true)).address).toBe(MAIN);
  });

  it('reads eight decimals, whole amounts and the 21M cap', () => {
    expect(payment(parseBip21(`bitcoin:${MAIN}?amount=0.00000001`, true)).sats).toBe(1n);
    expect(payment(parseBip21(`bitcoin:${MAIN}?amount=2`, true)).sats).toBe(200_000_000n);
    expect(payment(parseBip21(`bitcoin:${MAIN}?amount=21000000`, true)).sats).toBe(2_100_000_000_000_000n);
  });

  it.each([
    ['0,5', 'amountComma'],
    ['-1', 'amountNegative'],
    ['−1', 'amountNegative'],
    ['0.123456789', 'amountDecimals'],
    ['0', 'amountFormat'],
    ['0.00000000', 'amountFormat'],
    ['', 'amountFormat'],
    ['1e3', 'amountFormat'],
    ['+1', 'amountFormat'],
    ['01', 'amountFormat'],
    ['.5', 'amountFormat'],
    ['21000000.00000001', 'amountFormat'],
  ])('refuses amount=%s with its reason', (amount, reason) => {
    expect(refusal(parseBip21(`bitcoin:${MAIN}?amount=${amount}`, true))).toBe(reason);
  });

  it('refuses a second amount', () => {
    expect(refusal(parseBip21(`bitcoin:${MAIN}?amount=1&amount=2`, true))).toBe('amountRepeated');
  });

  it('refuses an address of the other network, and one that is no address', () => {
    expect(refusal(parseBip21(`bitcoin:${TEST}`, true))).toBe('wrongNetwork');
    expect(refusal(parseBip21(`bitcoin:${MAIN}`, false))).toBe('wrongNetwork');
    expect(refusal(parseBip21('bitcoin:notanaddress', true))).toBe('address');
    expect(refusal(parseBip21('bitcoin:', true))).toBe('address');
    expect(refusal(parseBip21(`bitcoin:${MAIN}x`, true))).toBe('address');
  });

  it('keeps label and message as cleaned text', () => {
    const read = payment(parseBip21(`bitcoin:${MAIN}?label=Luke%20Jr&message=Donation%0Afor%20project%E2%80%AE`, true));
    expect(read.label).toBe('Luke Jr');
    expect(read.message).toBe('Donationfor project');
  });

  it('cuts label and message to 120 characters', () => {
    const long = 'a'.repeat(300);
    const read = payment(parseBip21(`bitcoin:${MAIN}?label=${long}`, true));
    expect(read.label).toBe(`${'a'.repeat(120)}…`);
  });

  it('refuses any req- parameter (BIP-21)', () => {
    expect(refusal(parseBip21(`bitcoin:${MAIN}?amount=1&req-somethingyoudontunderstand=50`, true))).toBe('required');
    expect(refusal(parseBip21(`bitcoin:${MAIN}?REQ-pj=x`, true))).toBe('required');
  });

  it('lists other parameters as ignored', () => {
    const read = payment(parseBip21(`bitcoin:${MAIN}?somethingyoudontunderstand=50&pj=https://x.example`, true));
    expect(read.ignored).toEqual(['somethingyoudontundersta…']);
    expect(read.payjoin).toBe('https://x.example');
  });

  it('BIP-321: takes the bc= / tb= address when the path is empty', () => {
    expect(payment(parseBip21(`bitcoin:?bc=${MAIN}&amount=0.1`, true)).address).toBe(MAIN);
    expect(payment(parseBip21(`bitcoin:?tb=${TEST}`, false)).address).toBe(TEST);
    expect(payment(parseBip21(`bitcoin:?BC=${MAIN.toUpperCase()}`, true)).address).toBe(MAIN);
  });

  it('BIP-321: an on-chain address with a Lightning option is read, the Lightning option skipped', () => {
    const read = payment(parseBip21(`bitcoin:${MAIN}?amount=0.0001&lightning=lnbc10u1pdummy`, true));
    expect(read).toMatchObject({ address: MAIN, sats: 10_000n, lightningSkipped: true, ignored: [] });
    expect(payment(parseBip21(`bitcoin:${MAIN}?lno=lno1dummy`, true)).lightningSkipped).toBe(true);
  });

  it('BIP-321: a Lightning-only link is refused', () => {
    expect(refusal(parseBip21('bitcoin:?lightning=lnbc10u1pdummy', true))).toBe('lightningOnly');
    expect(refusal(parseBip21('bitcoin:?lno=lno1dummy', true))).toBe('lightningOnly');
  });

  it('refuses a link that is too long or not a bitcoin link', () => {
    expect(refusal(parseBip21(`bitcoin:${MAIN}?label=${'a'.repeat(3000)}`, true))).toBe('address');
    expect(refusal(parseBip21(MAIN, true))).toBe('address');
  });

  it('refuses a broken percent-encoding anywhere in the link', () => {
    expect(refusal(parseBip21(`bitcoin:${MAIN}?amount=%E0%A4%A`, true))).toBe('address');
    // A req- name that cannot be decoded must not slip past the requirement check.
    expect(refusal(parseBip21(`bitcoin:${MAIN}?amount=0.001&req-x%ZZ=1`, true))).toBe('address');
    expect(refusal(parseBip21(`bitcoin:${MAIN}?label=%ZZ`, true))).toBe('address');
    expect(refusal(parseBip21(`bitcoin:%ZZ?bc=${MAIN}`, true))).toBe('address');
  });
});

describe('BIP21_REFUSAL_KEYS', () => {
  it('names an English message for every refusal', () => {
    const strings = us as Record<string, string>;
    for (const key of Object.values(BIP21_REFUSAL_KEYS)) expect(strings[key], key).toBeTruthy();
  });
});

describe('silent payment addresses in a link (BIP-352, sp=)', () => {
  // The curve's generator as both keys: a valid address nobody should pay
  const G = Uint8Array.from('0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'.match(/../g)!, (h) => parseInt(h, 16));
  const SP = encodeSilentPaymentAddress(G, G, 'Mainnet');
  const TSP = encodeSilentPaymentAddress(G, G, 'Testnet');
  const can = { silentPayments: true };

  it('pays it when the wallet can, and the on-chain address when it cannot', () => {
    const link = `bitcoin:${MAIN}?sp=${SP}&amount=0.0015`;
    expect(payment(parseBip21(link, true, can))).toMatchObject({ address: SP, amountBtc: '0.0015', ignored: [] });
    expect(payment(parseBip21(link, true)).address).toBe(MAIN);
  });

  it('reads one given alone, as a parameter or as the address, in capitals too', () => {
    expect(payment(parseBip21(`bitcoin:?sp=${SP}`, true)).address).toBe(SP);
    expect(payment(parseBip21(`BITCOIN:?SP=${SP.toUpperCase()}`, true, can)).address).toBe(SP);
    expect(payment(parseBip21(`bitcoin:${SP}`, true, can)).address).toBe(SP);
    expect(payment(parseBip21(`bitcoin:?tsp=${TSP}`, false, can)).address).toBe(TSP);
    expect(payment(parseBip21(`bitcoin:?sp=${TSP}`, false, can)).address).toBe(TSP);
  });

  it('refuses one alone that is broken or of the other network', () => {
    expect(refusal(parseBip21(`bitcoin:?sp=${SP.slice(0, -1)}`, true, can))).toBe('address');
    expect(refusal(parseBip21(`bitcoin:?sp=${TSP}`, true, can))).toBe('wrongNetwork');
  });

  it('keeps the on-chain address when the silent one cannot be read, or the link offers Payjoin', () => {
    expect(payment(parseBip21(`bitcoin:${MAIN}?sp=${TSP}`, true, can)).address).toBe(MAIN);
    expect(payment(parseBip21(`bitcoin:${MAIN}?sp=${SP}&pj=https://example.com/pj`, true, can)).address).toBe(MAIN);
  });

  it('still refuses a link whose on-chain address is of the other network', () => {
    expect(refusal(parseBip21(`bitcoin:${TEST}?sp=${SP}`, true, can))).toBe('wrongNetwork');
  });
});
