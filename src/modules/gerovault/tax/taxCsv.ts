/**
 * The tax CSV files, written on this device from every page of a read. Pure.
 *
 * - Nexus tax CSV: the add-on's own `format=csv` (its docs' "CSV" section): the same 25 columns in
 *   the same order, one row per leg (an event with no legs has none), the JSON page's own strings,
 *   `valueFiat` with exactly two decimals rounded half to even, an empty field for a missing value,
 *   CRLF line ends, and a leading `'` on a field a spreadsheet would read as a formula. So a tool
 *   that reads Nexus's file reads this one.
 * - Koinly CSV: Koinly's universal format from the same events. A reward is labelled `reward`, a
 *   fee `cost`; a reward withdrawal gets no row (the reward was already received); Net Worth is the
 *   leg's value at the time when Nexus has one.
 * Neither carries memos or proposal titles: those stay on this device.
 */
import { csvCell } from '@/modules/gerovault/history/ledgerExport';
import type { TaxEvent, TaxLeg } from './taxPage';
import { roundHalfEven } from './taxDecimal';

export type TaxCsvFormat = 'nexus' | 'koinly';

export const NEXUS_TAX_CSV_HEADER = [
  'id', 'wallet', 'txHash', 'blockTime', 'type', 'role', 'direction', 'unit', 'ticker', 'decimals', 'quantityRaw', 'quantity',
  'valueAda', 'valueFiat', 'currency', 'priceQuality', 'priceTime', 'tradeKind', 'venues', 'earnedEpoch', 'spendableEpoch',
  'rewardType', 'poolId', 'fromWallet', 'toWallet',
] as const;

export const KOINLY_TAX_HEADER = [
  'Date', 'Sent Amount', 'Sent Currency', 'Received Amount', 'Received Currency', 'Fee Amount', 'Fee Currency',
  'Net Worth Amount', 'Net Worth Currency', 'Label', 'Description', 'TxHash',
] as const;

const line = (cells: readonly string[]): string => cells.map(csvCell).join(',');
const text = (value: string | number | null | undefined): string => (value === null || value === undefined ? '' : String(value));

export function nexusTaxCsv(events: readonly TaxEvent[], currency: string): string {
  const lines: string[] = [line(NEXUS_TAX_CSV_HEADER)];
  for (const e of events) {
    for (const leg of e.legs) {
      lines.push(line([
        e.id, e.wallet, text(e.txHash), e.blockTime, e.type, e.role, leg.direction, leg.unit, text(leg.ticker), text(leg.decimals),
        leg.quantityRaw, leg.quantity, text(leg.valueAda), leg.valueFiat === null ? '' : roundHalfEven(leg.valueFiat, 2), currency,
        text(leg.priceQuality), text(leg.priceTime), text(e.trade?.tradeKind), e.trade ? e.trade.venues.join(';') : '',
        text(e.reward?.earnedEpoch), text(e.reward?.spendableEpoch), text(e.reward?.rewardType), text(e.reward?.poolId),
        text(e.transfer?.fromWallet), text(e.transfer?.toWallet),
      ]));
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** "2025-04-08 09:12:00 UTC", Koinly's date. */
function koinlyDate(unix: number): string {
  return `${new Date(unix * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/** Koinly reads a token by its ticker when it has one, else by its unit. */
const koinlyCurrency = (leg: TaxLeg): string => (leg.unit === 'lovelace' ? 'ADA' : leg.ticker ?? leg.unit);

function koinlyLabel(type: string): string {
  return type === 'REWARD' ? 'reward' : type === 'FEE' ? 'cost' : '';
}

function description(e: TaxEvent): string {
  return e.reward ? `${e.type} epoch ${e.reward.earnedEpoch}` : e.type;
}

export function koinlyTaxCsv(events: readonly TaxEvent[], currency: string): string {
  const lines: string[] = [line(KOINLY_TAX_HEADER)];
  const worth = (legs: readonly TaxLeg[]): [string, string] => {
    if (legs.length === 0 || legs.some(l => l.valueFiat === null)) return ['', ''];
    // One leg's own value; a trade's two legs are worth the same, so its sent leg is used.
    return [roundHalfEven(legs[0].valueFiat as string, 2), currency];
  };
  for (const e of events) {
    if (e.type === 'REWARD_WITHDRAWAL' || e.legs.length === 0) continue;
    const date = koinlyDate(e.blockTimeUnix);
    const label = koinlyLabel(e.type);
    const sent = e.legs.filter(l => l.direction === 'out');
    const received = e.legs.filter(l => l.direction === 'in');
    if (e.type === 'TRADE' && sent.length === 1 && received.length === 1) {
      const [amount, ccy] = worth(sent);
      lines.push(line([date, sent[0].quantity, koinlyCurrency(sent[0]), received[0].quantity, koinlyCurrency(received[0]), '', '', amount, ccy, label, description(e), text(e.txHash)]));
      continue;
    }
    for (const leg of e.legs) {
      const [amount, ccy] = worth([leg]);
      const out = leg.direction === 'out';
      lines.push(line([
        date,
        out ? leg.quantity : '', out ? koinlyCurrency(leg) : '',
        out ? '' : leg.quantity, out ? '' : koinlyCurrency(leg),
        '', '', amount, ccy, label, description(e), text(e.txHash),
      ]));
    }
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function taxCsv(format: TaxCsvFormat, events: readonly TaxEvent[], currency: string): string {
  return format === 'koinly' ? koinlyTaxCsv(events, currency) : nexusTaxCsv(events, currency);
}

/** The file name: the vault's short id, the window and the format. */
export function taxFileName(vaultId: string, label: string, window: { from: string; toExclusive: string }, format: TaxCsvFormat): string {
  const day = (iso: string): string => new Date(iso).toISOString().slice(0, 10);
  const safe = label.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return `gerovault-${vaultId.slice(0, 8)}-tax-${safe}-${day(window.from)}_${day(window.toExclusive)}${format === 'koinly' ? '-koinly' : ''}.csv`;
}
