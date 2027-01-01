/**
 * Asks a receiver for a Payjoin proposal: BIP-78 (v1, one HTTPS POST to the receiver's server)
 * or BIP-77 (v2, through an OHTTP relay to the receiver's mailbox on a Payjoin directory).
 *
 * Returns the receiver's proposal PSBT, unchecked: `payjoinChecks.ts` decides whether it may be
 * signed. Every failure throws `PayjoinNegotiationError` with a fixed code; nothing the receiver
 * wrote is ever shown to the user or put in an error message.
 */
import * as bitcoin from 'bitcoinjs-lib';
import { decapsulateResponse, encapsulateRequest } from './ohttp';
import {
  PAYJOIN_V1_MAX_RESPONSE_BYTES,
  PAYJOIN_V1_TIMEOUT_MS,
  PAYJOIN_V2_MAX_RESPONSE_BYTES,
  PAYJOIN_V2_REQUEST_TIMEOUT_MS,
} from './payjoinConfig';
import type { FeeContribution } from './payjoinChecks';
import type { PayjoinEndpoint } from './payjoinEndpoint';
import { psbtFromPadded } from './payjoinPsbt';
import { payjoinFetch, PayjoinTransportError, type FetchLike } from './payjoinTransport';
import { openMessageB, publicKeyOf, sealMessageA, shortId } from './payjoinV2Messages';
import { randomSecretKey } from './hpke';

/** BIP-78's well-known error codes; anything else a receiver sends is `unknown`. */
const KNOWN_ERRORS = ['unavailable', 'not-enough-money', 'version-unsupported', 'original-psbt-rejected'] as const;

export type PayjoinNegotiationCode =
  | (typeof KNOWN_ERRORS)[number]
  | 'unknown'
  | 'badResponse'
  | 'expired'
  | 'timeout'
  | 'network';

export class PayjoinNegotiationError extends Error {
  constructor(readonly code: PayjoinNegotiationCode) {
    super(`Payjoin negotiation failed: ${code}`);
    this.name = 'PayjoinNegotiationError';
  }
}

export interface PayjoinParams {
  readonly feeContribution?: FeeContribution;
  /** sat/vB the payjoin must keep at least */
  readonly minFeeRate: number;
}

/** BIP-78 optional parameters. Output substitution is always disabled. */
export function payjoinQueryParams(params: PayjoinParams, version: 1 | 2): [string, string][] {
  const out: [string, string][] = [['v', String(version)], ['disableoutputsubstitution', 'true']];
  if (params.feeContribution) {
    out.push(['additionalfeeoutputindex', String(params.feeContribution.vout)]);
    out.push(['maxadditionalfeecontribution', params.feeContribution.maxAmount.toString()]);
  }
  if (params.minFeeRate > 0) out.push(['minfeerate', String(Math.floor(params.minFeeRate * 1000) / 1000)]);
  return out;
}

/** The receiver's JSON error (`{"errorCode": …}`), reduced to a known code. */
function errorFromJson(text: string): PayjoinNegotiationError {
  try {
    const parsed: unknown = JSON.parse(text);
    const code = parsed && typeof parsed === 'object' ? (parsed as { errorCode?: unknown }).errorCode : undefined;
    const known = KNOWN_ERRORS.find((k) => k === code);
    return new PayjoinNegotiationError(known ?? 'unknown');
  } catch {
    return new PayjoinNegotiationError('unknown');
  }
}

function transportFailure(error: unknown): PayjoinNegotiationError {
  if (error instanceof PayjoinNegotiationError) return error;
  if (error instanceof PayjoinTransportError) {
    return new PayjoinNegotiationError(error.kind === 'timeout' ? 'timeout' : error.kind === 'tooLarge' ? 'badResponse' : 'network');
  }
  return new PayjoinNegotiationError('badResponse');
}

export interface NegotiateOptions {
  readonly network: bitcoin.Network;
  readonly fetch: FetchLike;
  readonly signal?: AbortSignal;
}

/** BIP-78: POSTs the Original (base64) and reads the proposal from the same answer. */
export async function negotiateV1(
  url: string,
  originalBase64: string,
  params: PayjoinParams,
  options: NegotiateOptions,
): Promise<bitcoin.Psbt> {
  const target = new URL(url);
  for (const [k, v] of payjoinQueryParams(params, 1)) target.searchParams.set(k, v);
  let response;
  try {
    response = await payjoinFetch(options.fetch, target.toString(), {
      method: 'POST',
      contentType: 'text/plain',
      body: new TextEncoder().encode(originalBase64),
      timeoutMs: PAYJOIN_V1_TIMEOUT_MS,
      maxBytes: PAYJOIN_V1_MAX_RESPONSE_BYTES,
      signal: options.signal,
    });
  } catch (error) {
    throw transportFailure(error);
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(response.body).trim();
  if (response.status !== 200) throw errorFromJson(text);
  try {
    return bitcoin.Psbt.fromBase64(text, { network: options.network });
  } catch {
    throw new PayjoinNegotiationError('badResponse');
  }
}

export interface NegotiateV2Options extends NegotiateOptions {
  /** OHTTP relay origin, e.g. https://pj.benalleng.com */
  readonly relay: string;
  /** Epoch ms by which the receiver must have answered */
  readonly deadline: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Tests: a fixed reply key */
  readonly replySecretKey?: Uint8Array;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * BIP-77: seals the Original to the receiver key (message A), posts it to the receiver's mailbox
 * through the OHTTP relay, then polls the sender's own mailbox (named by the reply key) until the
 * receiver's message B arrives or `deadline` passes.
 */
export async function negotiateV2(
  endpoint: Extract<PayjoinEndpoint, { version: 2 }>,
  originalBase64: string,
  params: PayjoinParams,
  options: NegotiateV2Options,
): Promise<bitcoin.Psbt> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const deadline = Math.min(options.deadline, endpoint.expiresAt * 1000);
  if (deadline <= now()) throw new PayjoinNegotiationError('expired');

  const replySecretKey = options.replySecretKey ?? randomSecretKey();
  const replyPublicKey = publicKeyOf(replySecretKey);
  const relayUrl = `${options.relay.replace(/\/+$/, '')}/${endpoint.directory}/`;
  const query = new URLSearchParams(payjoinQueryParams(params, 2)).toString();
  const body = new TextEncoder().encode(`${originalBase64}\n${query}`);

  // One OHTTP round trip; answers the inner (directory's) status and body.
  const exchange = async (method: 'POST' | 'GET', target: string, message: Uint8Array) => {
    const remaining = deadline - now();
    if (remaining <= 0) throw new PayjoinNegotiationError('timeout');
    const { request, responseContext } = encapsulateRequest(endpoint.ohttpKey, method, new URL(target), message);
    let response;
    try {
      response = await payjoinFetch(options.fetch, relayUrl, {
        method: 'POST',
        contentType: 'message/ohttp-req',
        body: request,
        timeoutMs: Math.min(PAYJOIN_V2_REQUEST_TIMEOUT_MS, remaining),
        maxBytes: PAYJOIN_V2_MAX_RESPONSE_BYTES,
        signal: options.signal,
      });
    } catch (error) {
      throw transportFailure(error);
    }
    if (response.status !== 200) throw new PayjoinNegotiationError('unavailable');
    try {
      return decapsulateResponse(responseContext, response.body);
    } catch {
      throw new PayjoinNegotiationError('badResponse');
    }
  };

  const posted = await exchange('POST', endpoint.mailbox, sealMessageA(body, replyPublicKey, endpoint.receiverKey));
  if (posted.status !== 200) throw new PayjoinNegotiationError('unavailable');

  const replyMailbox = `${endpoint.directory}/${shortId(replyPublicKey)}`;
  for (;;) {
    const started = now();
    // A poll carries an empty message A, so it looks like any other request to the relay.
    const polled = await exchange('GET', replyMailbox, sealMessageA(new Uint8Array(0), replyPublicKey, endpoint.receiverKey));
    if (polled.status === 200) return readMessageB(polled.body, endpoint.receiverKey, replySecretKey, options.network);
    if (polled.status !== 202) throw new PayjoinNegotiationError('unavailable');
    // The directory holds a poll open; one that came back at once waits a little before the next.
    if (now() - started < 1000) await sleep(1000);
  }
}

function readMessageB(message: Uint8Array, receiverKey: Uint8Array, replySecretKey: Uint8Array, network: bitcoin.Network): bitcoin.Psbt {
  let plaintext: Uint8Array;
  try {
    plaintext = openMessageB(message, receiverKey, replySecretKey);
  } catch {
    throw new PayjoinNegotiationError('badResponse');
  }
  // A JSON error, zero padded, or a binary PSBT
  if (plaintext[0] === 0x7b) {
    const end = plaintext.indexOf(0);
    throw errorFromJson(new TextDecoder().decode(end < 0 ? plaintext : plaintext.subarray(0, end)));
  }
  try {
    return psbtFromPadded(plaintext, network);
  } catch {
    throw new PayjoinNegotiationError('badResponse');
  }
}
