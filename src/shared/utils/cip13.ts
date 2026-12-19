/**
 * CIP-13 payment links (`web+cardano:<address>?amount=<ADA>`, after BIP-21; issue #1875).
 *
 * A link carries an address and at most one ADA amount, nothing else: no tokens, memo, reference,
 * expiry or signature. Everything in it is the sender's claim, so a reader only pre-fills a form: the
 * address then meets every check a typed address meets, and nothing is built or sent from a link.
 *
 * Read strictly:
 * - the scheme is `web+cardano:` (any case); the `web+cardano://…` authorities (stake pools, claims:
 *   CIP-13 and CIP-99) are not payments and are refused;
 * - the address is one Cardano address of the expected network (a link for another network is
 *   refused, never re-read for this one);
 * - `amount` is a decimal number of ADA, a dot for decimals, at most six of them, above zero and
 *   written once. A comma, a sign, a seventh decimal or a second `amount` is refused with its reason;
 * - any other parameter is listed as ignored, shown to the user and never acted on.
 */
import { Cardano } from '@cardano-sdk/core';

export const CIP13_SCHEME = 'web+cardano:';

export type Cip13Refusal =
  | 'authority'
  | 'address'
  | 'wrongNetwork'
  | 'amountComma'
  | 'amountNegative'
  | 'amountDecimals'
  | 'amountRepeated'
  | 'amountFormat';

export interface Cip13Payment {
  /** The address as the link wrote it, checked readable and on the expected network. */
  readonly address: string;
  /** The ADA amount in lovelace, when the link names one. */
  readonly lovelace?: bigint;
  /** The same amount as a decimal ADA string, for a form field (`12.5`). */
  readonly amountAda?: string;
  /** Parameter names the link carries that are not read (shown, never acted on). */
  readonly ignored: readonly string[];
}

export type Cip13Result =
  | { readonly ok: true; readonly payment: Cip13Payment; readonly refusal?: undefined }
  | { readonly ok: false; readonly refusal: Cip13Refusal; readonly payment?: undefined };

/** At most this many ignored names are kept, each cut to `IGNORED_NAME_MAX` characters. */
export const IGNORED_MAX = 5;
export const IGNORED_NAME_MAX = 24;
/** A link is short; anything longer is not read at all. */
export const CIP13_MAX_LENGTH = 2048;

const ADDRESS_CHARS = /^[A-Za-z0-9_]+$/;
const AMOUNT = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,6}))?$/;
const MAX_LOVELACE = 45_000_000_000_000_000n;

/** Text that is meant as a CIP-13 link (the scheme, in any case), whether or not it reads. */
export function isCip13Link(text: string): boolean {
  return typeof text === 'string' && text.trim().toLowerCase().startsWith(CIP13_SCHEME);
}

const refuse = (refusal: Cip13Refusal): Cip13Result => ({ ok: false, refusal });

/** Mainnet or not, from the address itself. Undefined when it is no Cardano address. */
function addressIsMainnet(address: string): boolean | undefined {
  try {
    const parsed = Cardano.Address.fromString(address);
    if (!parsed) return undefined;
    return parsed.getNetworkId() === Cardano.NetworkId.Mainnet;
  } catch {
    return undefined;
  }
}

function decode(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

/** A parameter name as shown: control and format characters dropped, cut short. */
function shownName(name: string): string {
  const clean = name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  return clean.length > IGNORED_NAME_MAX ? `${clean.slice(0, IGNORED_NAME_MAX)}…` : clean;
}

function readAmount(raw: string): { lovelace: bigint; amountAda: string } | Cip13Refusal {
  const text = raw.trim();
  if (text.includes(',')) return 'amountComma';
  if (/^[-−]/.test(text)) return 'amountNegative';
  if (/^[0-9]+\.[0-9]{7,}$/.test(text)) return 'amountDecimals';
  const match = AMOUNT.exec(text);
  if (!match) return 'amountFormat';
  const lovelace = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'));
  if (lovelace <= 0n || lovelace > MAX_LOVELACE) return 'amountFormat';
  return { lovelace, amountAda: text };
}

/**
 * Reads a CIP-13 payment link for a wallet or vault on `mainnet` (true) or a testnet (false).
 * Pure: no lookup, no clock. The caller checks the address as it checks a typed one.
 */
export function parseCip13(text: string, mainnet: boolean): Cip13Result {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (!isCip13Link(trimmed) || trimmed.length > CIP13_MAX_LENGTH) return refuse('address');
  const rest = trimmed.slice(CIP13_SCHEME.length);
  if (rest.startsWith('//')) return refuse('authority');

  const q = rest.indexOf('?');
  const address = q === -1 ? rest : rest.slice(0, q);
  if (!ADDRESS_CHARS.test(address)) return refuse('address');
  const isMainnet = addressIsMainnet(address);
  if (isMainnet === undefined) return refuse('address');
  if (isMainnet !== mainnet) return refuse('wrongNetwork');

  let amount: { lovelace: bigint; amountAda: string } | undefined;
  const ignored: string[] = [];
  const query = q === -1 ? '' : rest.slice(q + 1);
  for (const pair of query.split('&')) {
    if (pair === '') continue;
    const eq = pair.indexOf('=');
    const name = decode(eq === -1 ? pair : pair.slice(0, eq));
    const value = decode(eq === -1 ? '' : pair.slice(eq + 1));
    if (name === 'amount') {
      if (amount) return refuse('amountRepeated');
      const read = readAmount(value ?? '');
      if (typeof read === 'string') return refuse(read);
      amount = read;
    } else {
      const shown = shownName(name ?? pair);
      if (shown && !ignored.includes(shown) && ignored.length < IGNORED_MAX) ignored.push(shown);
    }
  }

  return { ok: true, payment: { address, ...(amount ?? {}), ignored } };
}

/** A CIP-13 link for `address`, with an ADA amount when one is given (in lovelace, above zero). */
export function cip13Link(address: string, lovelace?: bigint): string {
  if (lovelace === undefined || lovelace <= 0n) return `${CIP13_SCHEME}${address}`;
  const whole = lovelace / 1_000_000n;
  const fraction = (lovelace % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return `${CIP13_SCHEME}${address}?amount=${whole}${fraction ? `.${fraction}` : ''}`;
}

/** i18n keys of the refusals, under the field that read the link. */
export const CIP13_REFUSAL_KEYS: Readonly<Record<Cip13Refusal, string>> = {
  authority: 'paymentLink.error.authority',
  address: 'paymentLink.error.address',
  wrongNetwork: 'paymentLink.error.wrongNetwork',
  amountComma: 'paymentLink.error.amountComma',
  amountNegative: 'paymentLink.error.amountNegative',
  amountDecimals: 'paymentLink.error.amountDecimals',
  amountRepeated: 'paymentLink.error.amountRepeated',
  amountFormat: 'paymentLink.error.amountFormat',
};
