/**
 * Human-readable mapping for the transaction failures users hit most and understand
 * least: missing Plutus collateral, insufficient ADA, funds that are not available, and
 * a transaction the network refused because its time window had passed. Every on-chain
 * flow (send, staking, governance, swap, dApp approval, DUST) can route its raw
 * build/submit error through {@link friendlyTxError} so the user sees an actionable
 * message instead of a raw Nexus/ledger string.
 *
 * A refusal by the node that has no message of its own here is never shown bare: it is
 * led by what happened in plain words ("The network didn't accept this transaction.
 * Nothing was sent."), with the node's sentence after it as the reason.
 *
 * Localized via the shared i18n instance (all callers run in a UI context, so
 * the user's locale is active). Anything else not recognized is returned unchanged.
 */
import i18n from '@/plugins/i18n';
import {
  CIP113_SIGN_REFUSAL_MESSAGE,
  MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE,
  SUBMIT_API_ENDPOINT_PREFIX,
  SUBMIT_API_HASH_MISMATCH_MESSAGE,
  SUBMIT_API_INVALID_MESSAGE,
  SUBMIT_API_STORAGE_MESSAGE,
  TREZOR_GOVERNANCE_REFUSAL_MESSAGE,
  TX_SUBMIT_UNCONFIRMED_MESSAGE,
  VAULT_SIGN_REFUSAL_MESSAGE,
} from '@/chrome/config';
import { InputLimitError } from '@/api/nexusInputSelection';
import { marketSignRefusalKey } from '@/shared/utils/nftMarketSignRefusal';

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tryParseJsonObject(text: string): JsonRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function firstSentence(text: string): string {
  const trimmed = text.trim();
  const match = /^(.*?[.!?])(?:\s|$)/.exec(trimmed);
  return match ? match[1] : trimmed;
}

/**
 * "Ogmios rejected transaction (400 BAD_REQUEST): {json}" → the node's own
 * `error.message`, cut to its first sentence (the rest is a protocol essay and,
 * for value-size rejections, every asset in the offending output).
 */
function unwrapOgmiosRejection(message: string): string {
  const brace = message.indexOf('{');
  if (brace < 0) return message;
  const inner = tryParseJsonObject(message.slice(brace));
  const error = inner ? inner['error'] : undefined;
  const nodeMessage = isRecord(error) ? error['message'] : undefined;
  return typeof nodeMessage === 'string' && nodeMessage.trim() ? firstSentence(nodeMessage) : message;
}

/**
 * The backend answers a rejected submission with plain text, not JSON:
 * `Ogmios rejected tx: Invalid transaction; It looks like ...`. Keep the node's own
 * sentence and drop our prefix; only cut to the first sentence when the remainder is
 * one of Ogmios's protocol essays, so a short rejection keeps the numbers in it.
 */
const OGMIOS_PLAIN_PREFIX = 'Ogmios rejected tx:';
const OGMIOS_FULL_TEXT_LIMIT = 300;

function unwrapPlainOgmiosRejection(message: string): string {
  const at = message.indexOf(OGMIOS_PLAIN_PREFIX);
  if (at < 0) return message;
  const reason = message.slice(at + OGMIOS_PLAIN_PREFIX.length).trim();
  if (!reason) return message;
  return reason.length <= OGMIOS_FULL_TEXT_LIMIT ? reason : firstSentence(reason);
}

/** Any refusal by the node, in either of the two shapes the backend passes it on in. */
const NODE_REJECTION = /Ogmios rejected (?:tx|transaction)/i;

/** The node's refusal of a transaction outside its validity interval (Ogmios 3118). */
const VALIDITY_REJECTION = /outside of its validity interval|OutsideValidityInterval/i;

/**
 * Which way a transaction missed its validity interval, or undefined when the refusal is
 * about something else. The node sends its numbers with the refusal (`| data={"validityInterval":
 * {"invalidAfter":N},"currentSlot":M}`, or the same inside JSON a proxy wrapped it in, quotes
 * escaped): only a lower bound still ahead of the node's slot means "not valid yet". Without the
 * numbers it is read as expired, which is what a transaction built by the wallet can be: the
 * wallet sets no lower bound.
 */
function validityRejectionKey(raw: string): 'errors.txExpired' | 'errors.txNotYetValid' | undefined {
  if (!VALIDITY_REJECTION.test(raw)) return undefined;
  const read = (name: string): number | undefined => {
    const found = new RegExp(`\\\\?"${name}\\\\?"\\s*:\\s*(\\d+)`).exec(raw);
    return found ? Number(found[1]) : undefined;
  };
  const notBefore = read('invalidBefore');
  const nodeSlot = read('currentSlot');
  return notBefore !== undefined && nodeSlot !== undefined && nodeSlot < notBefore
    ? 'errors.txNotYetValid'
    : 'errors.txExpired';
}

/** The node's sentence without the data it appends (`| data={...}`), which is for logs. */
function withoutNodeData(message: string): string {
  return message.replace(/\s*\|\s*data=[\s\S]*$/, '').trim();
}

/** Ogmios's catch-all for a mempool refusal: it points at the node's reason instead of giving it. */
const JUSTIFICATION_POINTER = /A justification is given as 'data\.error'/i;

/**
 * The node's own reason for a mempool refusal, out of `| data={"error":"..."}`. Ogmios's sentence
 * for it only says where the reason is ("A justification is given as 'data.error'"), so with the
 * data cut off a user read a sentence about a field. Read from the raw text, which still has the
 * data; undefined when the refusal carries no reason it can read, and the sentence then stands.
 */
function mempoolJustification(raw: string): string | undefined {
  if (!JUSTIFICATION_POINTER.test(raw)) return undefined;
  const data = /\|\s*data=([\s\S]*)$/.exec(raw);
  const reason = data ? tryParseJsonObject(data[1].trim())?.['error'] : undefined;
  if (typeof reason !== 'string' || !reason.trim()) return undefined;
  const text = reason.trim();
  return text.length <= OGMIOS_FULL_TEXT_LIMIT ? text : firstSentence(text);
}

/**
 * Recover the human sentence from a Nexus error that reached the UI as raw JSON.
 *
 * `parseHttpError` stringifies the whole axios response (`{data, headers, status}`)
 * and Nexus wraps provider errors in its own envelope, so a node rejection can reach
 * a dialog as kilobytes of nested JSON — a customer registering for DUST on
 * 2026-09-15 saw Ogmios 3120 ("Some output values in the transaction are too large")
 * followed by every asset in the rejected output. Walk back down to the message:
 * the Nexus `message` (or a plain-text body), then the embedded node message for an
 * Ogmios rejection. Anything that isn't such an envelope is returned unchanged.
 */
export function extractNexusErrorMessage(raw: string): string {
  const envelope = tryParseJsonObject(raw);
  if (!envelope) return raw;
  const data = envelope['data'];
  if (typeof data === 'string' && data.trim()) return data;
  const body = isRecord(data) ? data : envelope;
  const message = [body['message'], body['error'], envelope['message']]
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  return message ? unwrapOgmiosRejection(message) : raw;
}

/**
 * True when the error is the user lacking a pure-ADA UTxO for script collateral.
 * Single source of truth for the pattern — DUST's mapDustBuildError() delegates
 * here so the two paths can't drift on what counts as a collateral error.
 */
export function isCollateralError(message: string): boolean {
  const l = message.toLowerCase();
  // "pool empty" is a Nexus shared-pool infra state, not the user's wallet.
  if (l.includes('collateral pool')) return false;
  // Nexus's insufficient-ADA message NAMES the bucket it counted ("available in
  // non-collateral UTxOs: 2.1 ADA"), so a bare 'collateral' substring match hijacks
  // it and tells the user to create an ADA-only UTxO when what they actually need is
  // more ADA. Defer to the more specific classifier — mapErrorMessage checks this
  // function first, so without the guard the insufficient-ADA branch is unreachable
  // for that message.
  if (isInsufficientAdaError(l)) return false;
  return l.includes('collateral') || l.includes('pure-ada') || l.includes('pure ada');
}

/** True when the tx can't be covered by the wallet's ADA (fees / min-UTxO / inputs). */
export function isInsufficientAdaError(message: string): boolean {
  const l = message.toLowerCase();
  // Don't hijack native-token shortfalls — those are a separate, self-explanatory case.
  if (l.includes('token')) return false;
  return /insufficient ada|insufficient input|utxo balance insufficient|not enough ada|minimum utxo|value ?not ?conserved/.test(l);
}

/**
 * How much lovelace a rejected build was short, read from the three Nexus shortfall
 * messages the send flow parses: "{ada in inputs: X, ada in outputs: Y, fee Z"
 * (outputs plus fee, minus inputs), "Available: X lovelace, required: Y lovelace"
 * (required minus available), and the transfer builder's "Required: … ADA (Y lovelace),
 * available: … ADA (X lovelace)" (required minus available). Undefined for anything else.
 */
export function shortfallLovelaceFromMessage(message: string): bigint | undefined {
  const inputs = message.match(/ada in inputs:\s*(\d+),\s*ada in outputs:\s*(\d+),\s*fee\s*(\d+)/);
  if (inputs) return BigInt(inputs[2]) + BigInt(inputs[3]) - BigInt(inputs[1]);
  const change = message.match(/Available:\s*(\d+)\s*lovelace,\s*required:\s*(\d+)\s*lovelace/);
  if (change) return BigInt(change[2]) - BigInt(change[1]);
  const transfer = message.match(/Required:\s*[\d.]+\s*ADA\s*\((\d+)\s*lovelace\),\s*available:\s*[\d.]+\s*ADA\s*\((\d+)\s*lovelace\)/);
  if (transfer) return BigInt(transfer[1]) - BigInt(transfer[2]);
  return undefined;
}

export interface FriendlyTxErrorOptions {
  /**
   * The screen is a dApp's market approval (the side panel overlay, the popup): the worker's market
   * signing refusal means the approval the transaction was previewed under has run out.
   */
  marketApproval?: boolean;
  /**
   * The answer is going inside another sentence (the Submit API's "Your submit endpoint: …"), so a
   * node refusal with no message of its own stays the node's sentence, without a lead of its own.
   */
  asReason?: boolean;
}

/** True for a 429 from gero-backend's request limiter, by status on the error or by the words in its message. */
function isRateLimitError(raw: unknown, message: string): boolean {
  const status = (raw as { response?: { status?: unknown } } | null)?.response?.status;
  return status === 429 || /rate_limit_exceeded|too many requests/i.test(message);
}

/**
 * A signing refusal in the user's language, or undefined for any other message. The worker
 * and the hardware signers refuse with fixed English strings (`src/chrome/config.ts`), which
 * a non-English user would otherwise see raw. A signer screen that shows device errors as they
 * are (the popup) uses this alone; friendlyTxError applies it before its build/submit mappings.
 */
export function signRefusalText(message: string, options: FriendlyTxErrorOptions = {}): string | undefined {
  if (message === CIP113_SIGN_REFUSAL_MESSAGE) return i18n.t('programmableTokens.signRefused') as string;
  if (message === MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE) return i18n.t('errors.markedToFailRefused') as string;
  if (message === TREZOR_GOVERNANCE_REFUSAL_MESSAGE) return i18n.t('errors.trezorGovernanceRefused') as string;
  if (message === VAULT_SIGN_REFUSAL_MESSAGE) return i18n.t('errors.vaultSignRefused') as string;
  // A dApp's market transaction reaches the market's refusal when the approval it was previewed under
  // has run out (`marketApproval`; useNftMarketFlow maps the same text for Gero's own market flows).
  // Any other screen (a plain Send to a listing script, staking, ...) gets the honest "only from the
  // market screens".
  const marketRefusal = marketSignRefusalKey(message, options.marketApproval ? 'market' : 'other');
  return marketRefusal ? i18n.t(marketRefusal) as string : undefined;
}

/**
 * Map a raw tx build/submit error to a friendly, localized message. Returns the
 * original message unchanged when it is none of the errors mapped here.
 */
export function friendlyTxError(raw: unknown, options: FriendlyTxErrorOptions = {}): string {
  // Raised by the wallet before any request goes out: the assets to send sit on
  // more UTxOs than one transaction may spend, so only consolidating helps.
  if (raw instanceof InputLimitError) {
    return i18n.t('send.inputLimitFragmented', { count: raw.total, max: raw.limit }) as string;
  }

  // Submit API failures are fixed English strings from the background router. The
  // prefix is checked on the raw text: the Ogmios unwrapping below would drop it.
  const rawMessage = raw instanceof Error ? raw.message : String(raw ?? '');
  if (rawMessage === SUBMIT_API_INVALID_MESSAGE) return i18n.t('settings.submitApi.errors.invalidSaved') as string;
  if (rawMessage === SUBMIT_API_HASH_MISMATCH_MESSAGE) return i18n.t('settings.submitApi.errors.hashMismatch') as string;
  if (rawMessage === SUBMIT_API_STORAGE_MESSAGE) return i18n.t('settings.submitApi.errors.storageUnavailable') as string;
  if (rawMessage.startsWith(SUBMIT_API_ENDPOINT_PREFIX)) {
    const reason = friendlyTxError(rawMessage.slice(SUBMIT_API_ENDPOINT_PREFIX.length), { ...options, asReason: true });
    return i18n.t('settings.submitApi.errors.endpointFailed', { reason }) as string;
  }

  const message = unwrapPlainOgmiosRejection(
    extractNexusErrorMessage(rawMessage),
  );
  const l = message.toLowerCase();

  // gero-backend's per-IP request limit on /api/tx/*: a 429, kept on the enriched error
  // by the Nexus client, or its body ("rate_limit_exceeded" / "Too many requests — slow
  // down") when only the text reached the UI. Never shown raw.
  if (isRateLimitError(raw, rawMessage)) return i18n.t('errors.rateLimited') as string;

  const refusal = signRefusalText(message, options);
  if (refusal) return refusal;

  // We never learned the transaction's fate (5xx / no response), which is NOT the
  // same as it being rejected -- the localized copy has to keep that uncertainty.
  // Same fixed-English-string contract as the signing refusals above.
  if (message.startsWith(TX_SUBMIT_UNCONFIRMED_MESSAGE)) return i18n.t('errors.submitUnconfirmed') as string;

  // The node refused it for its time window: built from a stale tip, or signed long after it was
  // built. Read from the raw text, which still has the node's numbers (the unwrapping above cuts
  // the node's essay to its first sentence).
  const validity = validityRejectionKey(rawMessage);
  if (validity) return i18n.t(validity) as string;

  // The node that took the transaction does not know one of its inputs: spent already, or never
  // on chain (reachable on purpose since "Spend anyway" on unconfirmed funds, issue 1515). Ahead
  // of the insufficient-ADA mapping: the node names the value imbalance beside it, which is the
  // consequence, not the cause. A mempool refusal says so only in its data.
  const justification = mempoolJustification(rawMessage);
  if (isMissingInputError(message) || (justification !== undefined && isMissingInputError(justification))) {
    return i18n.t('errors.inputsUnavailable') as string;
  }

  // Nexus's shared collateral pool is exhausted — transient infra, retryable.
  if (l.includes('collateral pool')) return i18n.t('errors.collateralPoolEmpty') as string;
  if (isCollateralError(message)) return i18n.t('errors.noCollateral') as string;
  if (isInsufficientAdaError(message)) return i18n.t('errors.insufficientAdaForTx') as string;

  // Nexus bean validation: the envelope is always "Validation failed"; the field
  // reasons the client appends to it (nexusErrorMessage) are the useful part.
  const validation = message.match(/^Validation failed:\s*(.+)$/s);
  if (validation) return i18n.t('errors.txRequestRejected', { reason: validation[1].trim() }) as string;

  // Any other refusal by the node: what happened first, in the user's language, and the node's
  // own sentence after it. On its own that sentence ("The transaction is outside of its validity
  // interval.") tells a user neither what happened to their money nor what to do.
  if (NODE_REJECTION.test(rawMessage)) {
    const reason = justification ?? withoutNodeData(message);
    return options.asReason ? reason : i18n.t('errors.txRejectedByNetwork', { reason }) as string;
  }

  return message;
}

/**
 * What to show when a transaction could not be BUILT. A failure the wallet has its own words for
 * (too little ADA, no collateral, a busy server, ...) is shown in those words alone: "Failed to
 * build transaction: UTxO Balance Insufficient" tells a user nothing they can act on. Anything
 * else keeps the plain lead with the reason after it.
 */
export function buildFailureText(error: unknown): string {
  const raw = error instanceof Error ? error.message : '';
  if (!raw) {
    return i18n.t('errors.buildTransactionFailedReason', { reason: i18n.t('errors.unknownError') }) as string;
  }
  const friendly = friendlyTxError(error);
  return friendly !== raw ? friendly : i18n.t('errors.buildTransactionFailedReason', { reason: raw }) as string;
}

/**
 * `friendlyTxError` for the dApp approval screens (the side panel overlay and the popup), where the
 * worker's market signing refusal means a dApp's market approval ran out.
 */
export const friendlyDappTxError = (raw: unknown): string => friendlyTxError(raw, { marketApproval: true });

/**
 * Whether a submit failed because an input is unknown to the node that took it: spent
 * already, or the output of a transaction that node has not seen yet (a sweep's
 * payment reaching a node before the merges it spends). When NONE of the inputs is known,
 * the node's mempool refuses first, in its own words ("All inputs are spent. Transaction
 * has probably already been included"), which Ogmios passes on in the refusal's data.
 */
export function isMissingInputError(message: string): boolean {
  return /BadInputsUTxO|unknown utxo reference|all inputs are spent/i.test(message);
}
