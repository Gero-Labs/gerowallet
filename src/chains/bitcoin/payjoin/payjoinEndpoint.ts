/**
 * The Payjoin endpoint a payment link names (`pj=`), read strictly.
 *
 * - BIP-78 (v1): an `https://` URL the sender POSTs its Original PSBT to. Plain `http`, `.onion`,
 *   credentials in the URL, IP literals and local names are refused: the link is the sender's
 *   claim, and the worker must not be pointed at the user's own network.
 * - BIP-77 (v2): a mailbox URL on a Payjoin directory, whose fragment carries the session
 *   parameters `EX1…` (expiry), `OH1…` (the directory's OHTTP key) and `RK1…` (the receiver key),
 *   bech32 characters without checksum, separated by `-` (or `+`, the older form). A link that also
 *   offers the post-quantum layer (`PQ1`) is not read: Gero does not speak it.
 *
 * Pure: no lookup, no clock except the `now` passed in. Used by the Send page (to show the hint)
 * and by the worker (which reads the endpoint again before using it).
 */
import { secp256k1 } from '@noble/curves/secp256k1';
import { ohttpKeyFromCompact, type OhttpKey } from './ohttp';
import { bech32NoChecksumDecode } from './payjoinV2Messages';

/** A `pj=` value longer than this is not read. */
export const PAYJOIN_ENDPOINT_MAX_LENGTH = 1024;

export type PayjoinEndpoint =
  | { readonly version: 1; readonly url: string }
  | {
      readonly version: 2;
      /** The mailbox URL, without its fragment */
      readonly mailbox: string;
      /** The directory's origin, e.g. https://payjo.in */
      readonly directory: string;
      /** 33-byte compressed receiver key */
      readonly receiverKey: Uint8Array;
      readonly ohttpKey: OhttpKey;
      /** Unix seconds */
      readonly expiresAt: number;
    };

export type PayjoinEndpointRefusal = 'url' | 'scheme' | 'host' | 'v2Params' | 'expired' | 'unsupported';

export type PayjoinEndpointResult =
  | { readonly ok: true; readonly endpoint: PayjoinEndpoint }
  | { readonly ok: false; readonly refusal: PayjoinEndpointRefusal };

const refuse = (refusal: PayjoinEndpointRefusal): PayjoinEndpointResult => ({ ok: false, refusal });

/**
 * A host the worker may contact: a DNS name with a dot, not local, not .onion, not an IP literal.
 * Best effort and lexical only: a public name that resolves to a private address (`x.nip.io`, DNS
 * rebinding) passes, and the extension cannot resolve names itself. What such a host gets is an
 * https POST of an already-signed Original, with no credentials and no redirects followed.
 */
export function isPublicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253) return false;
  if (host.startsWith('[') || /^[\d.]+$/.test(host) || /^0x/i.test(host)) return false; // IP literals
  if (!host.includes('.')) return false;
  if (/(^|\.)(localhost|local|internal|lan|home|onion|test|invalid|example)$/.test(host)) return false;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host);
}

function readFragment(fragment: string): Map<string, string> | null {
  const params = new Map<string, string>();
  for (const part of fragment.split(/[-+]/)) {
    if (!part) continue;
    const upper = part.toUpperCase();
    const sep = upper.indexOf('1');
    if (sep !== 2) return null;
    const key = upper.slice(0, 2);
    if (params.has(key)) return null;
    params.set(key, upper.slice(3));
  }
  return params;
}

function readV2(url: URL, fragment: string, now: number): PayjoinEndpointResult {
  const params = readFragment(fragment);
  if (!params) return refuse('v2Params');
  if (params.has('PQ')) return refuse('unsupported');
  const ex = params.get('EX');
  const oh = params.get('OH');
  const rk = params.get('RK');
  if (ex === undefined || oh === undefined || rk === undefined) return refuse('v2Params');
  try {
    const exBytes = bech32NoChecksumDecode(ex);
    if (exBytes.length !== 4) return refuse('v2Params');
    const expiresAt = ((exBytes[0] << 24) >>> 0) + (exBytes[1] << 16) + (exBytes[2] << 8) + exBytes[3];
    const receiverKey = bech32NoChecksumDecode(rk);
    if (receiverKey.length !== 33) return refuse('v2Params');
    secp256k1.ProjectivePoint.fromHex(receiverKey); // on the curve
    const ohttpKey = ohttpKeyFromCompact(bech32NoChecksumDecode(oh));
    // The mailbox is the path's only segment: a Short ID (13 bech32 characters)
    if (!/^\/[02-9ac-hj-np-zAC-HJ-NP-Z]{13}$/.test(url.pathname) || url.search) return refuse('v2Params');
    if (expiresAt <= now) return refuse('expired');
    return {
      ok: true,
      endpoint: {
        version: 2,
        mailbox: `${url.origin}${url.pathname}`,
        directory: url.origin,
        receiverKey,
        ohttpKey,
        expiresAt,
      },
    };
  } catch {
    return refuse('v2Params');
  }
}

/** Reads a `pj=` value (already percent-decoded once by the link reader). `now` in unix seconds. */
export function parsePayjoinEndpoint(value: string, now: number = Math.floor(Date.now() / 1000)): PayjoinEndpointResult {
  if (typeof value !== 'string' || !value || value.length > PAYJOIN_ENDPOINT_MAX_LENGTH) return refuse('url');
  // The fragment separator may still be percent-encoded once more (`%23`). Every one is decoded:
  // a link with more than one then has `#` inside its fragment, which readFragment refuses.
  const text = value.trim().replace(/%23/gi, '#');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse('url');
  }
  if (url.protocol !== 'https:') return refuse('scheme');
  if (url.username || url.password) return refuse('url');
  if (!isPublicHostname(url.hostname)) return refuse('host');
  const fragment = url.hash.replace(/^#/, '');
  url.hash = '';
  if (fragment) return readV2(url, fragment, now);
  return { ok: true, endpoint: { version: 1, url: url.toString() } };
}
