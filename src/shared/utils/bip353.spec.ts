import { describe, expect, it, vi } from 'vitest';
import { decodeMessage, type ResolvedResponse, type Resolver } from '@namefi/dnssec-audit';
import {
  BIP353_REFUSAL_KEYS, cachingDohResolver, isBip353Name, parseBip353Name, pickPaymentRecord, resolveBip353, txtRecords,
} from './bip353';
import us from '@/plugins/i18n/us';
import chain from './dnssec/__fixtures__/mattcorallo-chain.json';
import { signsOwnerItself } from './dnssec/chainWalk';

// A real DNSSEC chain for matt@mattcorallo.com (the BIP-353 author's name), recorded from
// Cloudflare DoH; replayed at the time it was recorded so every signature is in its window.
const AT = new Date(chain.capturedAt);
const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function replay(edit?: (qname: string, qtype: number, wire: Uint8Array) => Uint8Array): Resolver {
  const byKey = new Map(chain.responses.map((r) => [`${r.qname}|${r.qtype}`, r.wire]));
  return {
    async query(qname: string, qtype: number): Promise<ResolvedResponse> {
      const key = `${qname.toLowerCase().replace(/\.?$/, '.')}|${qtype}`;
      const stored = byKey.get(key);
      if (!stored) throw new Error(`not recorded: ${key}`);
      const wire = edit ? edit(key.split('|')[0], qtype, b64(stored).slice()) : b64(stored);
      return { wire, message: decodeMessage(wire), source: 'cache', timestamp: chain.capturedAt };
    },
  };
}

/** Flips one byte of `needle` (ASCII) wherever it occurs in the wire. */
function flip(wire: Uint8Array, needle: string): Uint8Array {
  const bytes = new TextEncoder().encode(needle);
  outer: for (let i = 0; i + bytes.length <= wire.length; i++) {
    for (let j = 0; j < bytes.length; j++) if (wire[i + j] !== bytes[j]) continue outer;
    wire[i + bytes.length - 1] ^= 0x01;
    return wire;
  }
  throw new Error(`${needle} not in wire`);
}

describe('parseBip353Name', () => {
  it('reads user@domain with or without the ₿, lowercased', () => {
    expect(parseBip353Name('₿Matt@MattCorallo.com')).toEqual({
      user: 'matt', domain: 'mattcorallo.com', display: '₿matt@mattcorallo.com', qname: 'matt.user._bitcoin-payment.mattcorallo.com.',
    });
    expect(parseBip353Name(' matt@mattcorallo.com ')?.qname).toBe('matt.user._bitcoin-payment.mattcorallo.com.');
    expect(parseBip353Name('a.b@example.co.uk')?.qname).toBe('a.b.user._bitcoin-payment.example.co.uk.');
  });

  it.each(['matt@localhost', 'matt@', '@example.com', 'mat t@example.com', 'm@a@example.com', 'bitcoin:x@example.com',
    'm@exa mple.com', 'm@-bad.com', 'm@bad-.com', 'm@ex..com', 'ü@example.com', `m@${'a'.repeat(64)}.com`, `${'a.'.repeat(120)}b@example.com`])(
    'refuses %s', (text) => expect(parseBip353Name(text)).toBeNull());

  it('knows a name from an address or a link', () => {
    expect(isBip353Name('₿alice@example.com')).toBe(true);
    expect(isBip353Name('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')).toBe(false);
    expect(isBip353Name('bitcoin:bc1q?label=a@b')).toBe(false);
  });
});

describe('txtRecords and pickPaymentRecord', () => {
  it('joins the strings of a record and keeps records apart', () => {
    const rdata = Uint8Array.from([3, 0x61, 0x62, 0x63, 2, 0x64, 0x65]);
    expect(txtRecords([rdata, Uint8Array.from([1, 0x78])])).toEqual(['abcde', 'x']);
  });

  it('refuses a truncated string or bad UTF-8', () => {
    expect(txtRecords([Uint8Array.from([5, 0x61])])).toBeNull();
    expect(txtRecords([Uint8Array.from([1, 0xff])])).toBeNull();
  });

  it('wants exactly one bitcoin: record, in any case', () => {
    expect(pickPaymentRecord(['v=spf1', 'BITCOIN:bc1q'])).toBe('BITCOIN:bc1q');
    expect(pickPaymentRecord(['v=spf1'])).toBe('noPayment');
    expect(pickPaymentRecord(['bitcoin:a', 'bitcoin:b'])).toBe('manyPayments');
  });
});

describe('resolveBip353 over a recorded DNSSEC chain', () => {
  it('returns the signed payment link', async () => {
    const result = await resolveBip353('₿matt@mattcorallo.com', { resolver: replay(), at: AT });
    expect(result.ok).toBe(true);
    expect(result.uri).toMatch(/^bitcoin:bc1qztwy6xen3zdtt7z0vrgapmjtfz8acjkfp5fp7l\?lno=lno1/);
  });

  it('says a name that does not exist is not found, proven by signed denial', async () => {
    expect(await resolveBip353('nobody@mattcorallo.com', { resolver: replay(), at: AT })).toEqual({ ok: false, refusal: 'notFound' });
  });

  it('refuses a payment record changed on the way', async () => {
    const forged = replay((q, t, w) => (t === 16 ? flip(w, 'bc1qztwy') : w));
    expect(await resolveBip353('matt@mattcorallo.com', { resolver: forged, at: AT })).toEqual({ ok: false, refusal: 'unverified' });
  });

  it('refuses a chain whose signatures have expired', async () => {
    const later = new Date(AT.getTime() + 90 * 24 * 3600 * 1000);
    expect(await resolveBip353('matt@mattcorallo.com', { resolver: replay(), at: later })).toEqual({ ok: false, refusal: 'unverified' });
  });

  it('refuses when the answer has no signatures at all', async () => {
    const stripped: Resolver = {
      async query(qname, qtype) {
        const r = await replay().query(qname, qtype);
        if (qtype !== 16) return r;
        return { ...r, message: { ...r.message, answers: r.message.answers.filter((a) => a.type === 16) } };
      },
    };
    expect(await resolveBip353('matt@mattcorallo.com', { resolver: stripped, at: AT })).toEqual({ ok: false, refusal: 'unverified' });
  });

  it('says so when the network fails', async () => {
    const down = cachingDohResolver(['https://a.example/dns-query'], vi.fn().mockRejectedValue(new TypeError('offline')));
    expect(await resolveBip353('matt@mattcorallo.com', { resolver: down, at: AT })).toEqual({ ok: false, refusal: 'network' });
  });

  it('refuses a name that needs more queries than a lookup may make, as unverified', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => new Response(b64(chain.responses[0].wire), { status: 200 }));
    const resolver = cachingDohResolver(['https://a.example'], fetchImpl);
    const deep = `${Array.from({ length: 70 }, () => `a`).join('.')}@example.com`;
    expect(await resolveBip353(deep, { resolver, at: AT })).toEqual({ ok: false, refusal: 'unverified' });
  });

  it('refuses a malformed name without a lookup', async () => {
    const resolver = { query: vi.fn() };
    expect(await resolveBip353('matt@localhost', { resolver })).toEqual({ ok: false, refusal: 'name' });
    expect(resolver.query).not.toHaveBeenCalled();
  });
});

describe('signsOwnerItself (no wildcard answers)', () => {
  it('takes a signature made for the name itself, and the root', () => {
    expect(signsOwnerItself(5, 'alice.user._bitcoin-payment.example.com.')).toBe(true);
    expect(signsOwnerItself(0, '.')).toBe(true);
  });

  it('refuses one made for a wildcard above the name, or a malformed count', () => {
    expect(signsOwnerItself(4, 'alice.user._bitcoin-payment.example.com.')).toBe(false);
    expect(signsOwnerItself(2, 'alice.user._bitcoin-payment.example.com.')).toBe(false);
    expect(signsOwnerItself(6, 'alice.user._bitcoin-payment.example.com.')).toBe(false);
  });
});

describe('cachingDohResolver', () => {
  const wire = b64(chain.responses[0].wire);
  const okResponse = () => new Response(wire, { status: 200 });

  it('asks each name once, POSTs wire format without credentials', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => okResponse());
    const resolver = cachingDohResolver(['https://a.example/dns-query'], fetchImpl);
    await resolver.query('.', 48);
    await resolver.query('.', 48);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0];
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/dns-message' } });
  });

  it('counts a body that breaks off as a network failure', async () => {
    const broken = { ok: true, status: 200, arrayBuffer: () => Promise.reject(new DOMException('timed out', 'TimeoutError')) };
    const resolver = cachingDohResolver(['https://a.example'], vi.fn().mockResolvedValue(broken));
    expect(await resolveBip353('matt@mattcorallo.com', { resolver, at: AT })).toEqual({ ok: false, refusal: 'network' });
  });

  it('moves to the next resolver only on a network or HTTP failure', async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockImplementation(async () => okResponse());
    const resolver = cachingDohResolver(['https://a.example', 'https://b.example', 'https://c.example'], fetchImpl);
    const res = await resolver.query('.', 48);
    expect(res.endpoint).toBe('https://c.example');
  });
});

describe('BIP353_REFUSAL_KEYS', () => {
  it('names an English message for every refusal', () => {
    const strings = us as Record<string, string>;
    for (const key of Object.values(BIP353_REFUSAL_KEYS)) expect(strings[key], key).toBeTruthy();
  });
});
