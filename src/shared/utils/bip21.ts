/**
 * Bitcoin payment links: BIP-21 (`bitcoin:<address>?amount=<BTC>&label=…&message=…`) as updated by
 * BIP-321 (the address may be empty and given as `bc=` / `tb=`, and a link may offer Lightning).
 *
 * Everything in a link is the sender's claim, so a reader only pre-fills a form: the address then
 * meets every check a typed address meets, and nothing is built or sent from a link.
 *
 * Read strictly:
 * - the scheme is `bitcoin:` (any case), the link at most `BIP21_MAX_LENGTH` characters;
 * - the address is the path, or when that is empty the first `bc=` (mainnet) / `tb=` (testnet)
 *   parameter. Bech32 written in capitals (QR alphanumeric mode) is lowered. An address of the other
 *   network is refused, never re-read for this one;
 * - `sp=` (`tsp=` too) is a BIP-352 silent payment address. It is the one paid when the caller can
 *   pay it (`silentPayments`) or the link has no on-chain address: the recipient offers it so that
 *   payments cannot be linked. A link that also offers Payjoin keeps its on-chain address, which the
 *   Payjoin belongs to. One Gero cannot read is skipped when there is an on-chain address;
 * - `amount` is decimal BTC, a dot for decimals, at most eight of them, above zero, at most 21M,
 *   written once. A comma, a sign, a ninth decimal or a second `amount` is refused with its reason;
 * - `label` and `message` are kept as cleaned, shortened text, shown as the link's words;
 * - `lightning` / `lno` are Lightning offers, which Gero cannot pay: skipped when the link also has
 *   an on-chain address, refused when it has none;
 * - `pj` is a Payjoin endpoint (BIP-78, BIP-77), kept as written (the first one) for the Send screen,
 *   which reads it with `parsePayjoinEndpoint`; `pjos` is read as known and needs nothing, because
 *   Gero always asks the receiver not to substitute the payment output;
 * - a `req-` parameter is a requirement Gero does not understand, so the whole link is refused
 *   (BIP-21); any other parameter is listed as ignored, shown to the user and never acted on.
 */
import { validateBitcoinAddress } from '@/chains/bitcoin/bitcoinKeyManager';
import { isValidSilentPaymentAddress, looksLikeSilentPaymentAddress } from '@/chains/bitcoin/silentPayments';

export const BIP21_SCHEME = 'bitcoin:';
/** A link is short; anything longer is not read at all. */
export const BIP21_MAX_LENGTH = 2048;
/** `label` and `message` are cut to this many characters. */
export const BIP21_TEXT_MAX = 120;
export const IGNORED_MAX = 5;
export const IGNORED_NAME_MAX = 24;

export type Bip21Refusal =
  | 'address'
  | 'wrongNetwork'
  | 'amountComma'
  | 'amountNegative'
  | 'amountDecimals'
  | 'amountRepeated'
  | 'amountFormat'
  | 'required'
  | 'lightningOnly';

export interface Bip21Payment {
  /** The address to pay, on-chain or silent payment, checked valid for the expected network. */
  readonly address: string;
  /** The amount in satoshis, when the link names one. */
  readonly sats?: bigint;
  /** The same amount as the link wrote it, in BTC, for a form field (`0.0015`). */
  readonly amountBtc?: string;
  /** The link's label and message, cleaned and shortened. Never trusted. */
  readonly label?: string;
  readonly message?: string;
  /** The link also offered Lightning, which was not used. */
  readonly lightningSkipped: boolean;
  /** Parameter names the link carries that are not read (shown, never acted on). */
  readonly ignored: readonly string[];
  /** The `pj=` value, decoded once and not yet checked (`parsePayjoinEndpoint`). */
  readonly payjoin?: string;
}

export type Bip21Result =
  | { readonly ok: true; readonly payment: Bip21Payment; readonly refusal?: undefined }
  | { readonly ok: false; readonly refusal: Bip21Refusal; readonly payment?: undefined };

const AMOUNT = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,8}))?$/;
const MAX_SATS = 2_100_000_000_000_000n;
const KNOWN = new Set(['amount', 'label', 'message', 'bc', 'tb', 'lightning', 'lno', 'pj', 'pjos', 'sp', 'tsp']);

/** Text that is meant as a Bitcoin payment link (the scheme, in any case), whether or not it reads. */
export function isBip21Link(text: string): boolean {
  return typeof text === 'string' && text.trim().toLowerCase().startsWith(BIP21_SCHEME);
}

const refuse = (refusal: Bip21Refusal): Bip21Result => ({ ok: false, refusal });

function decode(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

function clean(text: string, max: number): string {
  const stripped = text.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  return stripped.length > max ? `${stripped.slice(0, max)}…` : stripped;
}

/** Through the same check as a typed address, which also loads the curve Taproot needs. */
function validOn(address: string, mainnet: boolean): boolean {
  return validateBitcoinAddress(address, mainnet ? 'Mainnet' : 'Testnet');
}

/** Bech32 in capitals (QR alphanumeric mode) is lowered; anything else stays as written. */
function normalised(address: string): string {
  return /^(bc|tb)1/i.test(address) && address === address.toUpperCase() ? address.toLowerCase() : address;
}

function readAmount(raw: string): { sats: bigint; amountBtc: string } | Bip21Refusal {
  const text = raw.trim();
  if (text.includes(',')) return 'amountComma';
  if (/^[-−]/.test(text)) return 'amountNegative';
  if (/^[0-9]+\.[0-9]{9,}$/.test(text)) return 'amountDecimals';
  const match = AMOUNT.exec(text);
  if (!match) return 'amountFormat';
  const sats = BigInt(match[1]) * 100_000_000n + BigInt((match[2] ?? '').padEnd(8, '0'));
  if (sats <= 0n || sats > MAX_SATS) return 'amountFormat';
  return { sats, amountBtc: text };
}

/**
 * Reads a Bitcoin payment link for a wallet on `mainnet` (true) or a testnet (false).
 * Pure: no lookup, no clock. The caller checks the address as it checks a typed one.
 * `silentPayments`: this wallet can pay a silent payment address (a software wallet).
 */
export function parseBip21(text: string, mainnet: boolean, { silentPayments = false } = {}): Bip21Result {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!isBip21Link(trimmed) || trimmed.length > BIP21_MAX_LENGTH) return refuse('address');
  const rest = trimmed.slice(BIP21_SCHEME.length);
  const q = rest.indexOf('?');
  // A part that cannot be decoded is never read as something else: the whole link is refused.
  const pathAddress = decode(q === -1 ? rest : rest.slice(0, q));
  if (pathAddress === undefined) return refuse('address');

  let amount: { sats: bigint; amountBtc: string } | undefined;
  let label: string | undefined;
  let message: string | undefined;
  let paramAddress: string | undefined;
  let silent: string | undefined;
  let lightning = false;
  let payjoin: string | undefined;
  const ignored: string[] = [];
  const query = q === -1 ? '' : rest.slice(q + 1);

  for (const pair of query.split('&')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    const rawName = decode(eq === -1 ? pair : pair.slice(0, eq));
    const value = decode(eq === -1 ? '' : pair.slice(eq + 1));
    if (rawName === undefined || value === undefined) return refuse('address');
    const name = rawName.toLowerCase();
    if (name.startsWith('req-')) return refuse('required');
    if (name === 'amount') {
      if (amount) return refuse('amountRepeated');
      const read = readAmount(value);
      if (typeof read === 'string') return refuse(read);
      amount = read;
    } else if (name === 'label') {
      label = clean(value, BIP21_TEXT_MAX) || undefined;
    } else if (name === 'message') {
      message = clean(value, BIP21_TEXT_MAX) || undefined;
    } else if (name === 'lightning' || name === 'lno') {
      lightning = true;
    } else if (name === 'pj') {
      if (payjoin === undefined && value) payjoin = value;
    } else if (name === 'sp' || name === 'tsp') {
      if (silent === undefined && value) silent = value;
    } else if ((name === 'bc' && mainnet) || (name === 'tb' && !mainnet)) {
      if (paramAddress === undefined && value) paramAddress = value;
    } else if (!KNOWN.has(name)) {
      const shown = clean(rawName || pair, IGNORED_NAME_MAX);
      if (shown && !ignored.includes(shown) && ignored.length < IGNORED_MAX) ignored.push(shown);
    }
  }

  let written = pathAddress || paramAddress;
  if (written && looksLikeSilentPaymentAddress(written)) {
    silent ??= written;
    written = undefined;
  }
  const silentAddress = silent?.trim().toLowerCase();
  const silentOn = (main: boolean) => !!silentAddress && isValidSilentPaymentAddress(silentAddress, main ? 'Mainnet' : 'Testnet');
  let address: string;
  if (written) {
    address = normalised(written);
    if (!validOn(address, mainnet)) return refuse(validOn(address, !mainnet) ? 'wrongNetwork' : 'address');
    if (silentAddress && silentPayments && !payjoin && silentOn(mainnet)) address = silentAddress;
  } else if (silentAddress) {
    if (!silentOn(mainnet)) return refuse(silentOn(!mainnet) ? 'wrongNetwork' : 'address');
    address = silentAddress;
  } else {
    return refuse(lightning ? 'lightningOnly' : 'address');
  }

  return {
    ok: true,
    payment: {
      address,
      ...(amount ?? {}),
      ...(label ? { label } : {}),
      ...(message ? { message } : {}),
      lightningSkipped: lightning,
      ignored,
      ...(payjoin ? { payjoin } : {}),
    },
  };
}

/** i18n keys of the refusals, under the field that read the link. */
export const BIP21_REFUSAL_KEYS: Readonly<Record<Bip21Refusal, string>> = {
  address: 'paymentLink.error.address',
  wrongNetwork: 'paymentLink.error.wrongNetwork',
  amountComma: 'paymentLink.error.amountComma',
  amountNegative: 'paymentLink.error.amountNegative',
  amountDecimals: 'paymentLink.error.btcAmountDecimals',
  amountRepeated: 'paymentLink.error.amountRepeated',
  amountFormat: 'paymentLink.error.btcAmountFormat',
  required: 'paymentLink.error.required',
  lightningOnly: 'paymentLink.error.lightningOnly',
};
