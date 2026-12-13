/**
 * The tax CSV files, written on this device from every page of a read. Pure.
 *
 * - Nexus tax CSV: the add-on's own `format=csv` (its docs' "CSV" section): the same 25 columns in
 *   the same order, one row per leg (an event with no legs has none), the JSON page's own strings,
 *   `valueFiat` with exactly two decimals rounded half to even, an empty field for a missing value,
 *   CRLF line ends, and a leading `'` on a field a spreadsheet would read as a formula. So a tool
 *   that reads Nexus's file reads this one.
 * - Koinly CSV: Koinly's universal format from the same events, for ONE wallet: Koinly keeps one
 *   wallet per file and matches moves between wallets itself, so a read of several wallets gives
 *   the file of the wallet asked for (a move to another one is a plain send there). A reward is
 *   labelled `reward`, a fee `cost`; a reward withdrawal gets no row (the reward was already
 *   received); Net Worth is the leg's value at the time when Nexus has one. A token is named by its
 *   unit, never its ticker: a ticker is anyone's text, and one reading BTC must not import as
 *   bitcoin. The ticker goes in the description.
 * Public messages and any opted-in owner notes are joined on this device after the read.
 * Files without these fields retain the base Nexus header. Koinly keeps its fixed columns.
 */
import { publicMessageText } from '@/shared/utils/cip20';
import { csvCell } from '@/shared/utils/csvCell';
import { metadataDescription, notesText, referencesText, type TransactionMetadata } from '@/modules/gerovault/history/transactionMetadata';
import type { TaxEvent, TaxLeg } from './taxPage';
import { roundHalfEven } from './taxDecimal';

export type TaxCsvFormat = 'nexus' | 'koinly';

/** A transfer can have the same hash in several vaults. Only annotate the matching wallet. */
export interface TaxMetadata {
  readonly wallet: string;
  /** Only supplied to the exporter after an owner opts in. */
  readonly byTx?: ReadonlyMap<string, TransactionMetadata>;
  readonly publicMessages?: ReadonlyMap<string, readonly string[]>;
}

export function taxMetadataFor(event: Pick<TaxEvent, 'wallet' | 'txHash'>, metadata?: TaxMetadata): TransactionMetadata | undefined {
  if (!event.txHash || !metadata || metadata.wallet !== event.wallet) return undefined;
  const hash = event.txHash.toLowerCase();
  const owner = metadata.byTx?.get(hash);
  const publicMessage = metadata.publicMessages?.get(hash);
  return publicMessage ? { ...owner, publicMessage } : owner;
}

export const NEXUS_TAX_CSV_HEADER = [
  'id', 'wallet', 'txHash', 'blockTime', 'type', 'role', 'direction', 'unit', 'ticker', 'decimals', 'quantityRaw', 'quantity',
  'valueAda', 'valueFiat', 'currency', 'priceQuality', 'priceTime', 'tradeKind', 'venues', 'earnedEpoch', 'spendableEpoch',
  'rewardType', 'poolId', 'fromWallet', 'toWallet',
] as const;

export const KOINLY_TAX_HEADER = [
  'Date', 'Sent Amount', 'Sent Currency', 'Received Amount', 'Received Currency', 'Fee Amount', 'Fee Currency',
  'Net Worth Amount', 'Net Worth Currency', 'Label', 'Description', 'TxHash',
] as const;

export const NEXUS_METADATA_HEADER = [...NEXUS_TAX_CSV_HEADER, 'memo', 'reference', 'notes', 'tags'] as const;

export function nexusTaxHeader(events: readonly TaxEvent[], metadata?: TaxMetadata): readonly string[] {
  const base = metadata?.byTx ? NEXUS_METADATA_HEADER : NEXUS_TAX_CSV_HEADER;
  return metadata?.publicMessages?.size && events.some(e => taxMetadataFor(e, metadata)?.publicMessage?.length)
    ? [...base, 'public_message'] : base;
}

const line = (cells: readonly string[]): string => cells.map(csvCell).join(',');
const text = (value: string | number | null | undefined): string => (value === null || value === undefined ? '' : String(value));

function nexusLines(events: readonly TaxEvent[], currency: string, metadata?: TaxMetadata): string[] {
  const header = nexusTaxHeader(events, metadata);
  const withMessages = header.includes('public_message');
  const lines = [line(header)];
  for (const e of events) {
    const data = taxMetadataFor(e, metadata);
    const extra = metadata?.byTx ? [data?.memo ?? '', data ? referencesText(data) : '', data ? notesText(data) : '', data?.tags?.join('; ') ?? ''] : [];
    if (withMessages) extra.push(publicMessageText(data?.publicMessage));
    for (const leg of e.legs) {
      lines.push(line([
        e.id, e.wallet, text(e.txHash), e.blockTime, e.type, e.role, leg.direction, leg.unit, text(leg.ticker), text(leg.decimals),
        leg.quantityRaw, leg.quantity, text(leg.valueAda), leg.valueFiat === null ? '' : roundHalfEven(leg.valueFiat, 2), currency,
        text(leg.priceQuality), text(leg.priceTime), text(e.trade?.tradeKind), e.trade ? e.trade.venues.join(';') : '',
        text(e.reward?.earnedEpoch), text(e.reward?.spendableEpoch), text(e.reward?.rewardType), text(e.reward?.poolId),
        text(e.transfer?.fromWallet), text(e.transfer?.toWallet), ...extra,
      ]));
    }
  }
  return lines;
}

/** "2025-04-08 09:12:00 UTC", Koinly's date. */
function koinlyDate(unix: number): string {
  return `${new Date(unix * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/** ADA, or a token's unit (policy id and asset name): unique, where a ticker is not. */
const koinlyCurrency = (leg: TaxLeg): string => (leg.unit === 'lovelace' ? 'ADA' : leg.unit);

function koinlyLabel(type: string): string {
  return type === 'REWARD' ? 'reward' : type === 'FEE' ? 'cost' : '';
}

function description(e: TaxEvent, legs: readonly TaxLeg[], details: string): string {
  const base = e.reward ? `${e.type} epoch ${e.reward.earnedEpoch}` : e.type;
  const tickers = [...new Set(legs.filter(l => l.unit !== 'lovelace' && l.ticker).map(l => l.ticker as string))];
  return [base, tickers.join(', '), details].filter(Boolean).join(' · ');
}

/** Koinly's file for one wallet (`wallet`, its stake address): that wallet's events only. */
function koinlyLines(events: readonly TaxEvent[], currency: string, wallet: string, metadata?: TaxMetadata): string[] {
  const lines: string[] = [line(KOINLY_TAX_HEADER)];
  const worth = (legs: readonly TaxLeg[]): [string, string] => {
    if (legs.length === 0 || legs.some(l => l.valueFiat === null)) return ['', ''];
    // One leg's own value; a trade's two legs are worth the same, so its sent leg is used.
    return [roundHalfEven(legs[0].valueFiat as string, 2), currency];
  };
  for (const e of events) {
    if (e.wallet !== wallet || e.type === 'REWARD_WITHDRAWAL' || e.legs.length === 0) continue;
    const date = koinlyDate(e.blockTimeUnix);
    const label = koinlyLabel(e.type);
    const data = taxMetadataFor(e, metadata);
    const details = data ? metadataDescription(data) : '';
    const sent = e.legs.filter(l => l.direction === 'out');
    const received = e.legs.filter(l => l.direction === 'in');
    if (e.type === 'TRADE' && sent.length === 1 && received.length === 1) {
      const [amount, ccy] = worth(sent);
      lines.push(line([date, sent[0].quantity, koinlyCurrency(sent[0]), received[0].quantity, koinlyCurrency(received[0]), '', '', amount, ccy, label, description(e, e.legs, details), text(e.txHash)]));
      continue;
    }
    for (const leg of e.legs) {
      const [amount, ccy] = worth([leg]);
      const out = leg.direction === 'out';
      lines.push(line([
        date,
        out ? leg.quantity : '', out ? koinlyCurrency(leg) : '',
        out ? '' : leg.quantity, out ? '' : koinlyCurrency(leg),
        '', '', amount, ccy, label, description(e, [leg], details), text(e.txHash),
      ]));
    }
  }
  return lines;
}

/** Count records before joining them. A quoted memo can itself contain line breaks. */
export function taxCsvFile(format: TaxCsvFormat, events: readonly TaxEvent[], currency: string, wallet: string, metadata?: TaxMetadata) {
  const lines = format === 'koinly' ? koinlyLines(events, currency, wallet, metadata) : nexusLines(events, currency, metadata);
  return { text: `${lines.join('\r\n')}\r\n`, rowCount: lines.length - 1 };
}

export function taxCsv(format: TaxCsvFormat, events: readonly TaxEvent[], currency: string, wallet: string, metadata?: TaxMetadata): string {
  return taxCsvFile(format, events, currency, wallet, metadata).text;
}

export function nexusTaxCsv(events: readonly TaxEvent[], currency: string, metadata?: TaxMetadata): string {
  return taxCsv('nexus', events, currency, '', metadata);
}

export function koinlyTaxCsv(events: readonly TaxEvent[], currency: string, wallet: string, metadata?: TaxMetadata): string {
  return taxCsv('koinly', events, currency, wallet, metadata);
}

/** A moment's day in the window's time zone, "2025-04-06". */
function dayIn(timezone: string, at: number): string {
  const format = (zone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
  try {
    return format(timezone);
  } catch {
    return format('UTC');
  }
}

/**
 * The file name: the prefix (`gerovault` for a vault, `gero` for an account), the wallet's short id
 * (and how many more wallets a Nexus file holds), the preset and year, and the window's first and
 * last day in its own time zone.
 */
export function taxFileName(
  walletId: string,
  label: string,
  window: { from: string; toExclusive: string; timezone: string },
  format: TaxCsvFormat,
  moreWallets = 0,
  prefix: 'gerovault' | 'gero' = 'gerovault',
): string {
  const safe = label.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  const id = walletId.slice(0, 8).replace(/[^A-Za-z0-9]/g, '');
  const wallets = format === 'nexus' && moreWallets > 0 ? `${id}-and-${moreWallets}` : id;
  const first = dayIn(window.timezone, Date.parse(window.from));
  const last = dayIn(window.timezone, Date.parse(window.toExclusive) - 1);
  return `${prefix}-${wallets}-tax-${safe}-${first}_${last}${format === 'koinly' ? '-koinly' : ''}.csv`;
}
