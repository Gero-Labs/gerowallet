import { describe, expect, it } from 'vitest';
import { parseBip21 } from '@/shared/utils/bip21';
import { isPublicHostname, parsePayjoinEndpoint } from './payjoinEndpoint';

// BIP-77's example link (testnet).
const BIP77_LINK = 'bitcoin:tb1q6q6de88mj8qkg0q5lupmpfexwnqjsr4d2gvx2p?amount=0.00666666&pjos=0&pj=HTTPS://PAYJO.IN/TXJCGKTKXLUUZ%23EX1WKV8CEC-OH1QYPM59NK2LXXS4890SUAXXYT25Z2VAPHP0X7YEYCJXGWAG6UG9ZU6NQ-RK1Q0DJS3VVDXWQQTLQ8022QGXSX7ML9PHZ6EDSF6AKEWQG758JPS2EV';
const V2 = 'HTTPS://PAYJO.IN/TXJCGKTKXLUUZ#EX1WKV8CEC-OH1QYPM59NK2LXXS4890SUAXXYT25Z2VAPHP0X7YEYCJXGWAG6UG9ZU6NQ-RK1Q0DJS3VVDXWQQTLQ8022QGXSX7ML9PHZ6EDSF6AKEWQG758JPS2EV';
const BEFORE_EXPIRY = 1_700_000_000;

describe('parsePayjoinEndpoint: v2 (BIP-77)', () => {
  it('reads the BIP-77 example link through the payment link reader', () => {
    const read = parseBip21(BIP77_LINK, false);
    expect(read.ok).toBe(true);
    const pj = read.payment!.payjoin!;
    expect(read.payment!.ignored).toEqual([]);
    const parsed = parsePayjoinEndpoint(pj, BEFORE_EXPIRY);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.endpoint.version !== 2) throw new Error('not v2');
    expect(parsed.endpoint.mailbox).toBe('https://payjo.in/TXJCGKTKXLUUZ');
    expect(parsed.endpoint.directory).toBe('https://payjo.in');
    expect(parsed.endpoint.receiverKey.length).toBe(33);
    expect(parsed.endpoint.ohttpKey.keyId).toBe(1);
    expect(parsed.endpoint.ohttpKey.publicKey.length).toBe(65);
    expect(parsed.endpoint.expiresAt).toBeGreaterThan(BEFORE_EXPIRY);
  });

  it('accepts the separator still percent-encoded, and the older `+` separator', () => {
    expect(parsePayjoinEndpoint(V2.replace(/#/g, '%23'), BEFORE_EXPIRY).ok).toBe(true);
    expect(parsePayjoinEndpoint(V2.replace(/-/g, '+'), BEFORE_EXPIRY).ok).toBe(true);
  });

  it('refuses an expired session, missing or broken parameters, and the post-quantum layer', () => {
    const parsed = parsePayjoinEndpoint(V2, BEFORE_EXPIRY);
    if (!parsed.ok || parsed.endpoint.version !== 2) throw new Error('not v2');
    expect(parsePayjoinEndpoint(V2, parsed.endpoint.expiresAt + 1)).toEqual({ ok: false, refusal: 'expired' });
    expect(parsePayjoinEndpoint(V2.replace(/-RK1[^-]+$/, ''), BEFORE_EXPIRY)).toEqual({ ok: false, refusal: 'v2Params' });
    expect(parsePayjoinEndpoint(V2.replace('RK1Q0', 'RK1QB'), BEFORE_EXPIRY)).toEqual({ ok: false, refusal: 'v2Params' });
    expect(parsePayjoinEndpoint(V2.replace('OH1QYPM', 'OH1QYP'), BEFORE_EXPIRY)).toEqual({ ok: false, refusal: 'v2Params' });
    expect(parsePayjoinEndpoint(`${V2}-PQ1QQQQ`, BEFORE_EXPIRY)).toEqual({ ok: false, refusal: 'unsupported' });
    expect(parsePayjoinEndpoint(V2.replace('TXJCGKTKXLUUZ', 'TXJCGKTKXLUU'), BEFORE_EXPIRY).ok).toBe(false);
  });
});

describe('parsePayjoinEndpoint: v1 (BIP-78)', () => {
  it('accepts an https endpoint on a public host, its own query kept', () => {
    expect(parsePayjoinEndpoint('https://btcpay.example.org/BTC/pj?store=1')).toEqual({
      ok: true,
      endpoint: { version: 1, url: 'https://btcpay.example.org/BTC/pj?store=1' },
    });
  });

  it.each([
    ['http://btcpay.example.org/pj', 'scheme'],
    ['ftp://btcpay.example.org/pj', 'scheme'],
    ['https://user:pass@btcpay.example.org/pj', 'url'],
    ['https://abcdefghijklmnop.onion/pj', 'host'],
    ['https://127.0.0.1/pj', 'host'],
    ['https://[::1]/pj', 'host'],
    ['https://localhost/pj', 'host'],
    ['https://router.lan/pj', 'host'],
    ['https://intranet/pj', 'host'],
    ['not a url', 'url'],
    ['', 'url'],
    [`https://btcpay.example.org/${'a'.repeat(1100)}`, 'url'],
  ])('refuses %s', (value, refusal) => {
    expect(parsePayjoinEndpoint(value)).toEqual({ ok: false, refusal });
  });

  it('knows a public host from an IP literal or a local name', () => {
    expect(isPublicHostname('payjo.in')).toBe(true);
    expect(isPublicHostname('10.0.0.1')).toBe(false);
    expect(isPublicHostname('0x7f000001')).toBe(false);
    expect(isPublicHostname('printer.local')).toBe(false);
  });
});
