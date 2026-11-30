/**
 * Exporting a vault's ledger (GV-45, phase 1): Gero CSV, Gero JSON and Koinly's universal CSV, from
 * this device's own reading of each transaction (`ledger.ts`). Pure.
 *
 * - A transaction this device could not read is exported as provider-only: its id and time, no
 *   amounts, never a guess. Koinly gets no row for it (it cannot be classified).
 * - Settled at 15 blocks, final at 2,160 (DECISION 13), from the chain tip's height.
 * - Notes and who signed are device-side: exported only when the owner asks for them.
 * - No price snapshot exists for vaults yet (GV-11): every row is unpriced and its value cells are
 *   empty, never zero.
 * - The wallet exports classified events and never computes tax (DECISION 11).
 * - A cell that a spreadsheet would read as a formula (`=`, `+`, `-`, `@`, a tab or a return first)
 *   is written with a leading `'`: notes are the owners' own text.
 */
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import type { TokenAmount } from '@/shared/gerovault/decode';
import type { HistoryProposal } from './historyDisplay';
import type { LedgerEntry } from './ledger';

/** Received (DECISION 13): 15 blocks deep. */
export const SETTLED_DEPTH = 15;
/** Final: 2,160 blocks deep. */
export const FINAL_DEPTH = 2160;

export type ExportFormat = 'gero_csv' | 'gero_json' | 'koinly_csv';
export type ExportStatus = 'pending' | 'settled' | 'final';
export type ExportKind = 'received' | 'sent' | 'moved' | 'provider_only';

export interface ExportOptions {
  /** The owners' notes, as this device holds them. */
  readonly memos: boolean;
  /** The owners whose signatures this device holds. */
  readonly signers: boolean;
  /** Transactions fewer than 2,160 blocks deep, marked as such. */
  readonly notFinal: boolean;
}

export interface ExportRow {
  readonly txHash: string;
  /** Unix seconds, or null when the provider did not say. */
  readonly blockTime: number | null;
  readonly blockHeight: number | null;
  readonly status: ExportStatus;
  /** Read on this device from the transaction itself. */
  readonly reconciled: boolean;
  readonly kind: ExportKind;
  readonly lovelaceIn: bigint;
  readonly lovelaceOut: bigint;
  readonly tokensIn: readonly TokenAmount[];
  readonly tokensOut: readonly TokenAmount[];
  /** The fee the vault paid: zero when another party spent. */
  readonly feeLovelace: bigint;
  /** Who sent it, or the first address paid. */
  readonly counterparty: string;
  readonly memo?: string;
  readonly signedBy?: readonly string[];
}

export interface ExportSummary {
  readonly total: number;
  readonly reconciled: number;
  readonly providerOnly: number;
  /** Fewer than 15 blocks deep. */
  readonly notSettled: number;
  readonly unpriced: number;
  readonly rolledBack: number;
}

export function statusOf(blockHeight: number | null, tipHeight: number | null): ExportStatus {
  if (blockHeight === null || tipHeight === null) return 'pending';
  const depth = tipHeight - blockHeight + 1;
  return depth >= FINAL_DEPTH ? 'final' : depth >= SETTLED_DEPTH ? 'settled' : 'pending';
}

/** The rows, newest first as History lists them. */
export function exportRows(
  history: readonly VaultHistoryEntry[],
  entries: ReadonlyMap<string, LedgerEntry>,
  proposals: ReadonlyMap<string, HistoryProposal>,
  tipHeight: number | null,
  options: ExportOptions,
  signerName: (credential: string) => string,
): ExportRow[] {
  const rows: ExportRow[] = [];
  for (const item of history) {
    const hash = item.txHash.toLowerCase();
    const status = statusOf(item.blockHeight, tipHeight);
    if (!options.notFinal && status !== 'final') continue;
    const entry = entries.get(hash);
    const proposal = proposals.get(hash);
    const extra = {
      ...(options.memos && proposal?.memo ? { memo: proposal.memo } : {}),
      ...(options.signers && proposal ? { signedBy: proposal.signed.map(signerName) } : {}),
    };
    const base = { txHash: hash, blockTime: item.blockTime, blockHeight: item.blockHeight, status };
    if (!entry || entry.kind === 'unknown' || !entry.amount) {
      rows.push({ ...base, reconciled: false, kind: 'provider_only', lovelaceIn: 0n, lovelaceOut: 0n, tokensIn: [], tokensOut: [], feeLovelace: 0n, counterparty: '', ...extra });
      continue;
    }
    const received = entry.kind === 'received';
    const sent = entry.kind === 'sent';
    rows.push({
      ...base,
      reconciled: true,
      kind: entry.kind,
      lovelaceIn: received ? entry.amount.lovelace : 0n,
      lovelaceOut: sent ? entry.amount.lovelace : 0n,
      tokensIn: received ? entry.amount.tokens : [],
      tokensOut: sent ? entry.amount.tokens : [],
      feeLovelace: entry.feeFromVault ? entry.fee : 0n,
      counterparty: entry.kind === 'moved' ? '' : entry.counterparty?.address ?? '',
      ...extra,
    });
  }
  return rows;
}

export function exportSummary(rows: readonly ExportRow[]): ExportSummary {
  return {
    total: rows.length,
    reconciled: rows.filter(r => r.reconciled).length,
    providerOnly: rows.filter(r => !r.reconciled).length,
    notSettled: rows.filter(r => r.status === 'pending').length,
    unpriced: rows.length,
    rolledBack: 0,
  };
}

// -------------------------------------------------------------------------------------------------
// Writing

/** Lovelace as ADA with all six decimals: "12.500000". */
export function adaText(lovelace: bigint): string {
  const negative = lovelace < 0n;
  const abs = negative ? -lovelace : lovelace;
  return `${negative ? '-' : ''}${abs / 1_000_000n}.${(abs % 1_000_000n).toString().padStart(6, '0')}`;
}

/** "2026-11-30 14:05:09 UTC", Koinly's date; empty without a time. */
export function utcText(blockTime: number | null): string {
  if (blockTime === null) return '';
  return `${new Date(blockTime * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/** A token as a file names it: the policy id, a dot, the asset name in hex. */
export const tokenUnit = (token: TokenAmount): string => `${token.policyId}.${token.assetNameHex}`;
const tokensText = (tokens: readonly TokenAmount[]): string => tokens.map(t => `${t.quantity.toString()} ${tokenUnit(t)}`).join('; ');

/** One CSV cell: quoted when needed, and never read as a formula. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
const csvLine = (cells: readonly string[]): string => cells.map(csvCell).join(',');

export function geroCsv(rows: readonly ExportRow[], options: ExportOptions): string {
  const header = [
    'date_utc', 'tx_hash', 'block_height', 'status', 'reconciled', 'kind',
    'ada_in', 'ada_out', 'tokens_in', 'tokens_out', 'fee_ada', 'counterparty',
    'value_fiat', 'fiat_currency', 'priced',
    ...(options.memos ? ['memo'] : []),
    ...(options.signers ? ['signed_by'] : []),
  ];
  const lines = rows.map(r => csvLine([
    utcText(r.blockTime), r.txHash, r.blockHeight === null ? '' : String(r.blockHeight), r.status, String(r.reconciled), r.kind,
    r.reconciled ? adaText(r.lovelaceIn) : '', r.reconciled ? adaText(r.lovelaceOut) : '',
    tokensText(r.tokensIn), tokensText(r.tokensOut), r.reconciled ? adaText(r.feeLovelace) : '', r.counterparty,
    '', '', 'false',
    ...(options.memos ? [r.memo ?? ''] : []),
    ...(options.signers ? [(r.signedBy ?? []).join('; ')] : []),
  ]));
  return `${[csvLine(header), ...lines].join('\r\n')}\r\n`;
}

export interface ExportMeta {
  readonly vaultId: string;
  readonly network: string;
  readonly exportedAt: number;
  readonly tipHeight: number | null;
}

export function geroJson(rows: readonly ExportRow[], meta: ExportMeta, options: ExportOptions): string {
  const tokens = (list: readonly TokenAmount[]) => list.map(t => ({ policyId: t.policyId, assetNameHex: t.assetNameHex, quantity: t.quantity.toString() }));
  return `${JSON.stringify({
    format: 'gero-vault-ledger/v1',
    vaultId: meta.vaultId,
    network: meta.network,
    exportedAt: new Date(meta.exportedAt).toISOString(),
    tipHeight: meta.tipHeight,
    settledDepth: SETTLED_DEPTH,
    finalDepth: FINAL_DEPTH,
    options,
    summary: exportSummary(rows),
    rows: rows.map(r => ({
      txHash: r.txHash,
      time: r.blockTime === null ? null : new Date(r.blockTime * 1000).toISOString(),
      blockHeight: r.blockHeight,
      status: r.status,
      reconciled: r.reconciled,
      kind: r.kind,
      lovelaceIn: r.lovelaceIn.toString(),
      lovelaceOut: r.lovelaceOut.toString(),
      tokensIn: tokens(r.tokensIn),
      tokensOut: tokens(r.tokensOut),
      feeLovelace: r.feeLovelace.toString(),
      counterparty: r.counterparty || null,
      fiat: null,
      ...(r.memo !== undefined ? { memo: r.memo } : {}),
      ...(r.signedBy !== undefined ? { signedBy: r.signedBy } : {}),
    })),
  }, null, 2)}\n`;
}

/** Koinly reads a token by its name when it has one, else by its unit. */
const koinlyCurrency = (token: TokenAmount, name: (token: TokenAmount) => string): string => name(token) || tokenUnit(token);

/**
 * Koinly's universal CSV: one row per asset that moved (ADA first), the vault's fee on the first row
 * of a transaction, a fee-only move as a cost. Net Worth is left empty: no price snapshot yet.
 */
export function koinlyCsv(rows: readonly ExportRow[], options: Pick<ExportOptions, 'memos'>, tokenName: (token: TokenAmount) => string): string {
  const header = ['Date', 'Sent Amount', 'Sent Currency', 'Received Amount', 'Received Currency', 'Fee Amount', 'Fee Currency', 'Net Worth Amount', 'Net Worth Currency', 'Label', 'Description', 'TxHash'];
  const lines: string[] = [csvLine(header)];
  // Oldest first, as Koinly imports.
  for (const r of [...rows].reverse()) {
    if (!r.reconciled) continue;
    const date = utcText(r.blockTime);
    const description = options.memos ? r.memo ?? '' : '';
    const fee = r.feeLovelace > 0n ? adaText(r.feeLovelace) : '';
    const legs: { sent?: [string, string]; received?: [string, string] }[] = [];
    if (r.lovelaceOut > 0n) legs.push({ sent: [adaText(r.lovelaceOut), 'ADA'] });
    for (const t of r.tokensOut) legs.push({ sent: [t.quantity.toString(), koinlyCurrency(t, tokenName)] });
    if (r.lovelaceIn > 0n) legs.push({ received: [adaText(r.lovelaceIn), 'ADA'] });
    for (const t of r.tokensIn) legs.push({ received: [t.quantity.toString(), koinlyCurrency(t, tokenName)] });
    if (legs.length === 0) {
      // A move within the vault: only its fee left.
      if (fee) lines.push(csvLine([date, fee, 'ADA', '', '', '', '', '', '', 'cost', description, r.txHash]));
      continue;
    }
    legs.forEach((leg, i) => lines.push(csvLine([
      date,
      leg.sent?.[0] ?? '', leg.sent?.[1] ?? '',
      leg.received?.[0] ?? '', leg.received?.[1] ?? '',
      i === 0 ? fee : '', i === 0 && fee ? 'ADA' : '',
      '', '',
      '', description, r.txHash,
    ])));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** The file name: the vault's short id, the format and the day. */
export function exportFileName(vaultId: string, format: ExportFormat, at: number): string {
  const day = new Date(at).toISOString().slice(0, 10);
  const kind = format === 'koinly_csv' ? 'koinly' : 'ledger';
  return `gerovault-${vaultId.slice(0, 8)}-${kind}-${day}.${format === 'gero_json' ? 'json' : 'csv'}`;
}
