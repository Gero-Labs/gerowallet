/**
 * BIP-353 payment names: `₿alice@example.com` (the ₿ is optional) names the `bitcoin:` payment link
 * held in the DNS TXT record at `alice.user._bitcoin-payment.example.com`.
 *
 * The record is believed only when its whole DNSSEC chain, from the root trust anchors down to the
 * TXT RRset, verifies HERE (`@namefi/dnssec-audit`, WebCrypto). The DNS-over-HTTPS resolver only
 * carries bytes: it can refuse to answer, never choose the answer. A resolver's own claim that an
 * answer is secure (the AD bit) is never read.
 *
 * `verifyChain` (./dnssec/chainWalk.ts, adapted from the library's walker) returns the verified TXT
 * records themselves; each lookup has its own caching resolver, so no name is asked twice.
 *
 * What the record says is a payment link and goes through `parseBip21`, like a pasted one: it only
 * pre-fills the Send form. Privacy: the resolver sees the name being paid.
 */
import { TYPE, canonicalName, decodeMessage, encodeQuery, type ResolvedResponse, type Resolver } from '@namefi/dnssec-audit';
import { verifyChain } from './dnssec/chainWalk';

export const BIP353_PREFIX = '₿';
/** Tried in order; the next one only when a request fails on the network, never for a bad answer. */
export const BIP353_RESOLVERS: readonly string[] = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'];
export const BIP353_QUERY_TIMEOUT_MS = 10_000;
/** A whole lookup (root to leaf, every query) gives up after this long. */
export const BIP353_LOOKUP_TIMEOUT_MS = 30_000;
/** Root to leaf is about two queries per label; past this a name is refused as unverifiable. */
const MAX_QUERIES = 64;
const MAX_RECORD_LENGTH = 4096;

export type Bip353Refusal = 'name' | 'notFound' | 'unverified' | 'noPayment' | 'manyPayments' | 'network';

export interface Bip353Name {
  readonly user: string;
  readonly domain: string;
  /** As shown to the user: `₿alice@example.com`. */
  readonly display: string;
  /** The DNS name of the record, fully qualified. */
  readonly qname: string;
}

export type Bip353Result =
  | { readonly ok: true; readonly name: Bip353Name; readonly uri: string; readonly refusal?: undefined }
  | { readonly ok: false; readonly refusal: Bip353Refusal; readonly uri?: undefined };

const LABEL = /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/;

/** Text typed as a payment name (`user@domain`, optional ₿), whether or not it is a valid one. */
export function isBip353Name(text: string): boolean {
  if (typeof text !== 'string') return false;
  const trimmed = text.trim();
  return /^₿?[^\s@:/]+@[^\s@:/]+$/u.test(trimmed);
}

/** Reads `₿user@domain` strictly: ASCII DNS labels, lowercased, total name within DNS limits. */
export function parseBip353Name(text: string): Bip353Name | null {
  if (!isBip353Name(text)) return null;
  const bare = text.trim().replace(/^₿/u, '').toLowerCase();
  const at = bare.indexOf('@');
  const user = bare.slice(0, at);
  const domain = bare.slice(at + 1).replace(/\.$/, '');
  const userLabels = user.split('.');
  const domainLabels = domain.split('.');
  if (domainLabels.length < 2) return null;
  if (![...userLabels, ...domainLabels].every((label) => LABEL.test(label))) return null;
  const qname = `${user}.user._bitcoin-payment.${domain}.`;
  if (qname.length > 254) return null;
  return { user, domain, display: `${BIP353_PREFIX}${user}@${domain}`, qname };
}

class NetworkError extends Error {}
/** The name needs more queries than a lookup may make: retrying would not help. */
class QueryBudgetError extends Error {}

/** One response per (name, type) for the whole lookup, over DoH POST, with a per-query timeout. */
export function cachingDohResolver(endpoints: readonly string[], fetchImpl: typeof fetch = fetch): Resolver {
  const cache = new Map<string, Promise<ResolvedResponse>>();
  let queries = 0;
  async function ask(qname: string, qtype: number): Promise<ResolvedResponse> {
    if (++queries > MAX_QUERIES) throw new QueryBudgetError('too many queries');
    const body = encodeQuery({ qname, qtype, doBit: true, cdBit: true });
    let lastError: unknown;
    for (const endpoint of endpoints) {
      let res: Response;
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/dns-message', accept: 'application/dns-message' },
          body: body as BodyInit,
          credentials: 'omit',
          signal: AbortSignal.timeout(BIP353_QUERY_TIMEOUT_MS),
        });
      } catch (error) {
        lastError = error;
        continue; // network failure: the next resolver
      }
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status}`);
        continue;
      }
      let wire: Uint8Array;
      try {
        wire = new Uint8Array(await res.arrayBuffer());
      } catch (error) {
        lastError = error; // the body timed out or broke off: a network failure
        continue;
      }
      // A malformed answer is not a network failure: it surfaces as an unverified lookup.
      const message = decodeMessage(wire);
      return { wire, message, source: 'doh', endpoint, timestamp: new Date().toISOString() };
    }
    throw new NetworkError(String(lastError));
  }
  return {
    query(qname: string, qtype: number) {
      const key = `${canonicalName(qname)}|${qtype}`;
      let hit = cache.get(key);
      if (!hit) {
        hit = ask(qname, qtype);
        cache.set(key, hit);
      }
      return hit;
    },
  };
}

/** The TXT strings of each record, each record's strings joined (RFC 1035 character-strings). */
export function txtRecords(rdatas: readonly Uint8Array[]): string[] | null {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const records: string[] = [];
  for (const rdata of rdatas) {
    const parts: Uint8Array[] = [];
    let o = 0;
    while (o < rdata.length) {
      const len = rdata[o];
      if (o + 1 + len > rdata.length) return null;
      parts.push(rdata.subarray(o + 1, o + 1 + len));
      o += 1 + len;
    }
    const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) {
      joined.set(part, at);
      at += part.length;
    }
    if (joined.length > MAX_RECORD_LENGTH) return null;
    try {
      records.push(decoder.decode(joined));
    } catch {
      return null;
    }
  }
  return records;
}

/** BIP-353: exactly one record that starts with `bitcoin:` (any case); other records are ignored. */
export function pickPaymentRecord(records: readonly string[]): string | 'noPayment' | 'manyPayments' {
  const payments = records.filter((record) => record.toLowerCase().startsWith('bitcoin:'));
  if (payments.length === 0) return 'noPayment';
  if (payments.length > 1) return 'manyPayments';
  return payments[0];
}

export interface Bip353Deps {
  readonly resolver?: Resolver;
  readonly at?: Date;
}

/**
 * Looks a name up and returns its `bitcoin:` link, or why it cannot be used. Never throws.
 * The returned `uri` is unread: the caller passes it to `parseBip21`.
 */
export async function resolveBip353(text: string, deps: Bip353Deps = {}): Promise<Bip353Result> {
  const name = parseBip353Name(text);
  if (!name) return { ok: false, refusal: 'name' };
  const resolver = deps.resolver ?? cachingDohResolver(BIP353_RESOLVERS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NetworkError('lookup timed out')), BIP353_LOOKUP_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([verifyChain(name.qname, TYPE.TXT, resolver, deps.at ?? new Date()), deadline]);
    if (result.verdict === 'secure-nxdomain' || result.verdict === 'secure-nodata') return { ok: false, refusal: 'notFound' };
    if (result.verdict !== 'secure-positive' || !result.records) return { ok: false, refusal: 'unverified' };
    const records = txtRecords(result.records.map((r) => r.rdata));
    if (!records) return { ok: false, refusal: 'unverified' };
    const payment = pickPaymentRecord(records);
    if (payment === 'noPayment' || payment === 'manyPayments') return { ok: false, refusal: payment };
    return { ok: true, name, uri: payment };
  } catch (error) {
    return { ok: false, refusal: error instanceof NetworkError ? 'network' : 'unverified' };
  } finally {
    clearTimeout(timer);
  }
}

/** i18n keys of the refusals, under the field that read the name. */
export const BIP353_REFUSAL_KEYS: Readonly<Record<Bip353Refusal, string>> = {
  name: 'paymentName.error.name',
  notFound: 'paymentName.error.notFound',
  unverified: 'paymentName.error.unverified',
  noPayment: 'paymentName.error.noPayment',
  manyPayments: 'paymentName.error.manyPayments',
  network: 'paymentName.error.network',
};
