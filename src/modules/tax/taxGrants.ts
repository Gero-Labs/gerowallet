/**
 * Grants to read an account's tax data. gero-backend reads a key stake address (`stake1u…`) only
 * for someone who proves they hold its stake key, so a stranger cannot read anyone's year on Gero's
 * Nexus key and capacity. The proof (the backend's contract):
 * 1. `GET /auth/challenge` answers a single-use nonce (64 hex), valid 120 s;
 * 2. the account's stake key signs `gero-tax/v1|<stake1u…>|<nonce>` (UTF-8, unhashed) as a CIP-30
 *    data signature on the reward address, so the COSE `address` header is that address. The
 *    backend rebuilds the subject from that header and the nonce it gave, so a signature for
 *    another address, another nonce or the bare nonce is refused; `gero-tax/` is a reserved
 *    signing domain (`reservedSigningDomains.ts`), so no dApp can get one signed;
 * 3. `POST /auth/tax-grant` with `X-Wallet-Auth-Nonce`, `-Signature` (COSE_Sign1) and `-Key`
 *    (COSE_Key) answers `{ stakeAddress, grant, expiresInSeconds }`.
 * A grant is an opaque bearer token for one stake address, sent on every read in `X-Tax-Grant`.
 *
 * Grants live in this page's memory only: never in storage, a message to the worker, a URL or a
 * log. One is dropped a minute before it ends, and as soon as the backend says it no longer holds
 * (`TAX_GRANT_REQUIRED`). A script stake address (`stake17…`, a vault) needs none.
 */
import { shallowReactive } from 'vue';
import { axiosTaxTransport, errorCode, retryAfterMs, type TaxTransport, type TaxTransportResponse } from './taxClient';

/** A mainnet key stake address: header byte `e1`, 29 bytes. */
const KEY_STAKE_ADDRESS = /^stake1u[02-9ac-hj-np-z]{52}$/;
const NONCE = /^[0-9a-f]{64}$/i;
const HEX = /^(?:[0-9a-f]{2})+$/i;
/** Opaque, but it travels comma-joined in one header: no comma, no space. */
const GRANT = /^[A-Za-z0-9_-]{16,256}$/;
/** A grant is used until this long before the backend's end. */
export const GRANT_MARGIN_MS = 60_000;
const MIN_GRANT_SECONDS = 120;
const MAX_GRANT_SECONDS = 86_400;
const DEFAULT_BUSY_MS = 10_000;

/** True for an address the backend reads only with a grant. */
export function needsGrant(stakeAddress: string): boolean {
  return KEY_STAKE_ADDRESS.test(stakeAddress);
}

interface Held {
  readonly grant: string;
  readonly until: number;
}

/** Reactive, so the pages see a grant arrive or end. */
const held = shallowReactive(new Map<string, Held>());
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** The grant this page holds for a stake address, while it holds. */
export function heldGrant(stakeAddress: string, now: number = Date.now()): string | null {
  const h = held.get(stakeAddress);
  return h && now < h.until ? h.grant : null;
}

/** True while a read of this address needs no new proof: a vault, or an account with a grant. */
export function readable(stakeAddress: string, now: number = Date.now()): boolean {
  return !needsGrant(stakeAddress) || heldGrant(stakeAddress, now) !== null;
}

export function forgetGrants(stakeAddresses: readonly string[]): void {
  for (const a of stakeAddresses) {
    const timer = timers.get(a);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(a);
    held.delete(a);
  }
}

export function clearTaxGrants(): void {
  forgetGrants([...held.keys()]);
}

export function rememberGrant(stakeAddress: string, grant: string, expiresInSeconds: number, now: number = Date.now()): void {
  forgetGrants([stakeAddress]);
  const until = now + expiresInSeconds * 1000 - GRANT_MARGIN_MS;
  if (until <= now) return;
  held.set(stakeAddress, { grant, until });
  timers.set(stakeAddress, setTimeout(() => forgetGrants([stakeAddress]), until - now));
}

/** What a read of these addresses sends: one grant per key stake address, in their order, or which are missing. */
export function grantsFor(stakeAddresses: readonly string[], now: number = Date.now()): { readonly grants: string[]; readonly missing: string[] } {
  const grants: string[] = [];
  const missing: string[] = [];
  for (const a of stakeAddresses) {
    if (!needsGrant(a)) continue;
    const g = heldGrant(a, now);
    if (g === null) missing.push(a);
    else grants.push(g);
  }
  return { grants, missing };
}

/** The signing domain of the tax proof (reserved: no dApp gets a payload under it signed). */
export const TAX_PROOF_DOMAIN = 'gero-tax/v1';

/** What the stake key signs: `gero-tax/v1|<stake address>|<nonce>`, the nonce exactly as given. */
export function taxProofSubject(stakeAddress: string, nonce: string): string {
  return `${TAX_PROOF_DOMAIN}|${stakeAddress}|${nonce}`;
}

/** The subject as a CIP-30 payload: its UTF-8 bytes, hex. */
export function taxProofPayload(stakeAddress: string, nonce: string): string {
  return Array.from(new TextEncoder().encode(taxProofSubject(stakeAddress, nonce)), b => b.toString(16).padStart(2, '0')).join('');
}

/** A CIP-30 `DataSignature`. */
export interface TaxProofSignature {
  /** COSE_Sign1, hex. */
  readonly signature: string;
  /** COSE_Key, hex. */
  readonly key: string;
}

/**
 * Signs the payload with the stake key of `stakeAddress`. Answers null when the user declined or
 * the request went stale; throws when signing failed.
 */
export type TaxProofSigner = (stakeAddress: string, payloadHex: string) => Promise<TaxProofSignature | null>;

export type TaxGrantOutcome =
  | { readonly kind: 'granted' }
  /** The user did not sign. */
  | { readonly kind: 'declined' }
  /** The backend did not accept the signature: a new nonce and a new signature may. */
  | { readonly kind: 'authFailed' }
  /** The signature does not name a mainnet key stake address: this wallet cannot prove it. */
  | { readonly kind: 'badStakeAddress' }
  /** Switched off on the backend. */
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'busy'; readonly retryAfterMs: number }
  | { readonly kind: 'failed' };

function refusal(response: TaxTransportResponse): TaxGrantOutcome {
  const { status, headers, data } = response;
  if (status === 404) return { kind: 'unavailable' };
  if (status === 429) return { kind: 'busy', retryAfterMs: retryAfterMs(headers['retry-after'], DEFAULT_BUSY_MS) };
  if (status === 401) return { kind: 'authFailed' };
  if (status === 400 && errorCode(data) === 'TAX_BAD_STAKE_ADDRESS') return { kind: 'badStakeAddress' };
  return { kind: 'failed' };
}

async function send(transport: TaxTransport, request: Parameters<TaxTransport>[0]): Promise<TaxTransportResponse | null> {
  try {
    return await transport(request);
  } catch {
    return null;
  }
}

/**
 * Proves the stake key of `stakeAddress` to the backend and keeps the grant it answers. `sign` runs
 * only once a nonce is in hand; the grant is kept only for the address that was signed for.
 */
export async function requestTaxGrant(
  stakeAddress: string,
  sign: TaxProofSigner,
  transport: TaxTransport = axiosTaxTransport,
  now: () => number = Date.now,
): Promise<TaxGrantOutcome> {
  if (!needsGrant(stakeAddress)) return { kind: 'badStakeAddress' };

  const challenge = await send(transport, { method: 'GET', path: '/auth/challenge' });
  if (challenge === null) return { kind: 'failed' };
  if (challenge.status !== 200) return refusal(challenge);
  const nonce = (challenge.data as Record<string, unknown> | null)?.['nonce'];
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) return { kind: 'failed' };

  const signed = await sign(stakeAddress, taxProofPayload(stakeAddress, nonce));
  if (signed === null) return { kind: 'declined' };
  if (!HEX.test(signed.signature) || !HEX.test(signed.key)) return { kind: 'failed' };

  const answer = await send(transport, {
    method: 'POST',
    path: '/auth/tax-grant',
    headers: { 'X-Wallet-Auth-Nonce': nonce, 'X-Wallet-Auth-Signature': signed.signature, 'X-Wallet-Auth-Key': signed.key },
  });
  if (answer === null) return { kind: 'failed' };
  if (answer.status !== 200) return refusal(answer);
  const body = (typeof answer.data === 'object' && answer.data !== null ? answer.data : {}) as Record<string, unknown>;
  const grant = body['grant'];
  const seconds = body['expiresInSeconds'];
  if (body['stakeAddress'] !== stakeAddress || typeof grant !== 'string' || !GRANT.test(grant)) return { kind: 'failed' };
  if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < MIN_GRANT_SECONDS || seconds > MAX_GRANT_SECONDS) return { kind: 'failed' };
  rememberGrant(stakeAddress, grant, seconds, now());
  return { kind: 'granted' };
}
