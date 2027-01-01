/**
 * A Bitcoin send with Payjoin (BIP-78 v1, BIP-77 v2), worker side.
 *
 * The Original is built and signed exactly as a plain send. Then the receiver is asked for a
 * proposal; a proposal that passes every BIP-78 sender check has only the sender's own inputs
 * signed and is broadcast. Anything else (no answer, an error, a refused proposal, a payjoin the
 * network refuses) broadcasts the Original instead, as BIP-78 asks: the payment is made either way,
 * with the amount, recipient and fee rules the user reviewed.
 */
import * as bitcoin from 'bitcoinjs-lib';
import { assertFeeRateWithinLimits, assertFeeWithinLimits } from '../bitcoinSendGuards';
import { checkProposal, checkSignedProposal, inputVsize, PayjoinCheckError, psbtFee, scriptKind, type FeeContribution } from './payjoinChecks';
import { negotiateV1, negotiateV2, PayjoinNegotiationError, type PayjoinParams } from './payjoinClient';
import { PAYJOIN_OHTTP_RELAYS, PAYJOIN_V2_TOTAL_MS } from './payjoinConfig';
import type { PayjoinEndpoint } from './payjoinEndpoint';
import { originalForReceiver } from './payjoinPsbt';
import type { FetchLike } from './payjoinTransport';

/** Change below this after the largest contribution is not offered as a fee source. */
const MIN_CHANGE_AFTER_CONTRIBUTION = 546n;

export type PayjoinResult =
  | { readonly payjoin: 'used'; readonly txId: string; readonly txHex: string }
  | { readonly payjoin: 'fallback'; readonly txId: string; readonly txHex: string; readonly reason: string };

export interface PayjoinSendInput {
  readonly endpoint: PayjoinEndpoint;
  /** The Original as built, before signing */
  readonly unsigned: bitcoin.Psbt;
  /** The Original, signed and final */
  readonly signedOriginal: bitcoin.Transaction;
  readonly payeeScript: Uint8Array;
  /** sat/vB the user chose */
  readonly feeRate: number;
  readonly network: bitcoin.Network;
  readonly isOwnScript: (script: Uint8Array) => boolean;
  /** Signs and finalizes the listed inputs only; answers the whole transaction */
  readonly signInputs: (psbt: bitcoin.Psbt, inputIndices: readonly number[]) => Promise<bitcoin.Transaction>;
  readonly broadcast: (txHex: string) => Promise<string>;
  readonly fetch: FetchLike;
  readonly now?: () => number;
  readonly pickRelay?: (relays: readonly string[]) => string;
}

/** The fee output and the largest amount it may give up: what one more input of the sender's type costs. */
export function feeContributionFor(unsigned: bitcoin.Psbt, originalFee: bigint, originalVsize: number, isOwnScript: (s: Uint8Array) => boolean, payeeScript: Uint8Array): FeeContribution | undefined {
  // A payment to one of the wallet's own scripts offers nothing: the change could not be told from the payment
  const payee = Buffer.from(payeeScript);
  if (isOwnScript(payeeScript)) return undefined;
  const first = unsigned.data.inputs[0]?.witnessUtxo?.script;
  const perInput = first ? inputVsize(scriptKind(first)) : null;
  if (!perInput || originalVsize <= 0) return undefined;
  const vout = unsigned.txOutputs.findIndex((o) => isOwnScript(o.script) && !Buffer.from(o.script).equals(payee));
  if (vout < 0) return undefined;
  const maxAmount = (originalFee * BigInt(perInput) + BigInt(originalVsize) - 1n) / BigInt(originalVsize);
  if (BigInt(unsigned.txOutputs[vout].value) - maxAmount < MIN_CHANGE_AFTER_CONTRIBUTION) return undefined;
  return { vout, maxAmount };
}

const randomRelay = (relays: readonly string[]) => {
  const pick = new Uint32Array(1);
  crypto.getRandomValues(pick);
  return relays[pick[0] % relays.length];
};

function reasonOf(error: unknown): string {
  if (error instanceof PayjoinCheckError) return `check:${error.code}`;
  if (error instanceof PayjoinNegotiationError) return `receiver:${error.code}`;
  return 'other';
}

/** Negotiates, checks and signs the payjoin; throws when it cannot be used. */
async function payjoinTransaction(input: PayjoinSendInput): Promise<bitcoin.Transaction> {
  const original = originalForReceiver(input.unsigned, input.signedOriginal, input.network);
  const originalVsize = input.signedOriginal.virtualSize();
  const originalFee = psbtFee(input.unsigned);
  const actualRate = Number(originalFee) / originalVsize;
  const params: PayjoinParams = {
    feeContribution: feeContributionFor(input.unsigned, originalFee, originalVsize, input.isOwnScript, input.payeeScript),
    minFeeRate: Math.min(input.feeRate, actualRate),
  };

  const base64 = original.toBase64();
  const proposal = input.endpoint.version === 1
    ? await negotiateV1(input.endpoint.url, base64, params, { network: input.network, fetch: input.fetch })
    : await negotiateV2(input.endpoint, base64, params, {
        network: input.network,
        fetch: input.fetch,
        relay: (input.pickRelay ?? randomRelay)(PAYJOIN_OHTTP_RELAYS),
        deadline: (input.now ?? Date.now)() + PAYJOIN_V2_TOTAL_MS,
        now: input.now,
      });

  // OX Agent: [javascript-authorization-security] only a proposal that passes every BIP-78 sender check is signed
  const checked = checkProposal({
    original: input.unsigned,
    payeeScript: input.payeeScript,
    feeContribution: params.feeContribution,
    originalVsize,
    isOwnScript: input.isOwnScript,
    network: input.network,
  }, proposal);
  const tx = await input.signInputs(checked.psbt, checked.senderInputs);
  checkSignedProposal(checked, tx, params.minFeeRate);
  assertFeeWithinLimits(checked.proposalFee);
  assertFeeRateWithinLimits(Number(checked.proposalFee) / tx.virtualSize());
  return tx;
}

/** Thrown when neither transaction could be broadcast after the payjoin's own broadcast failed. */
export const PAYJOIN_MAYBE_SENT_ERROR =
  'The payment may have been sent with Payjoin. Check your transaction history before sending again.';

/** Sends with Payjoin when the receiver gives a proposal the checks accept, else the Original. */
export async function sendWithPayjoin(input: PayjoinSendInput): Promise<PayjoinResult> {
  let reason: string;
  try {
    const tx = await payjoinTransaction(input);
    const txHex = tx.toHex();
    try {
      const txId = await input.broadcast(txHex);
      return { payjoin: 'used', txId, txHex };
    } catch {
      reason = 'broadcast';
    }
  } catch (error) {
    reason = reasonOf(error);
  }
  // OX Agent: [javascript-authorization-security] any failure falls back to the Original the user reviewed
  const txHex = input.signedOriginal.toHex();
  let txId: string;
  try {
    txId = await input.broadcast(txHex);
  } catch (error) {
    // A payjoin broadcast that failed for us may still have reached the network, and then the
    // Original is refused as a conflict: say so instead of reporting a failed payment.
    if (reason === 'broadcast') throw new Error(PAYJOIN_MAYBE_SENT_ERROR);
    throw error;
  }
  return { payjoin: 'fallback', txId, txHex, reason };
}
