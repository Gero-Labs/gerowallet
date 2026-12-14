/**
 * Exporting a vault's ledger (GV-45, phase 1): Gero JSON, Gero CSV and Koinly's universal CSV, from
 * this device's own reading of each transaction (`ledger.ts`), as the design canvas's "Export
 * ledger" draws it. Pure.
 *
 * - Gero CSV is one row per event and per asset leg, under the design's header (`GERO_CSV_HEADER`).
 *   Columns this device cannot fill yet (the fiat value at the time, its rate, the slot, the
 *   executor) are left empty: a value is never invented, and unpriced is never zero.
 * - `signers` are the vault's participants whose witness in the transaction itself verifies over its
 *   id (`verifiedSigners`): chain data, so always filled, by their payment key hash; by the names
 *   this device gives them only when the options ask for who approved. `approvers` and `proposer`
 *   are this device's record of the request (GV-112), kept after the request's working data is gone.
 * - A transaction this device could not read is a provider-only row: its id and time, no amounts,
 *   marked. Koinly gets no row for it.
 * - Settled at 15 blocks, final at 2,160 (DECISION 13): every row carries its depth and status, and
 *   a row not yet settled is marked, never left out.
 * - Memos and who approved come from this device only (DECISION 12): exported only when asked. So do
 *   a request's reference (`order_id`) and the owners' notes on a transaction (`notes`, GV-114):
 *   the owners' own text, with the memos.
 * - CIP-20 messages come from the transaction. They are included independently of the owners' notes.
 * - The wallet exports classified events and never computes tax (DECISION 11).
 * - A cell that a spreadsheet would read as a formula (`=`, `+`, `-`, `@`, a tab or a return first)
 *   is written with a leading `'`: memos are the owners' own text.
 */
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import type { TokenAmount } from '@/shared/gerovault/decode';
import type { HistoryProposal } from './historyDisplay';
import type { LedgerEntry } from './ledger';
import { metadataDescription, metadataOf, notesText, type MetadataNote, type TransactionMetadata } from './transactionMetadata';
import { publicMessageText } from '@/shared/utils/cip20';
import { csvCell } from '@/shared/utils/csvCell';

/** Received (DECISION 13): 15 blocks deep. */
export const SETTLED_DEPTH = 15;
/** Final: 2,160 blocks deep. */
export const FINAL_DEPTH = 2160;

export type ExportFormat = 'gero_json' | 'gero_csv' | 'koinly_csv';
export type ExportStatus = 'pending' | 'settled' | 'final';
export type ExportKind = 'received' | 'sent' | 'moved' | 'provider_only';

export interface ExportOptions {
  /** The owners' memos, references and notes, as this device holds them. */
  readonly memos: boolean;
  /** Who approved: the owners whose signatures this device holds (device-side). */
  readonly approvers: boolean;
}

export interface ExportRow extends TransactionMetadata {
  readonly dustEvent?: LedgerEntry['dustEvent'];
  readonly txHash: string;
  /** Unix seconds, or null when the provider did not say. */
  readonly blockTime: number | null;
  readonly blockHeight: number | null;
  /** Blocks deep, or null without a height or a tip. */
  readonly depth: number | null;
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
  readonly proposer?: string;
  readonly approvers?: readonly string[];
  /** The vault's participants who signed the transaction on chain: named, or by key hash without approvers. Absent: none known. */
  readonly signers?: readonly string[];
}

export interface ExportSummary {
  readonly total: number;
  readonly reconciled: number;
  readonly providerOnly: number;
  /** Fewer than 15 blocks deep. */
  readonly notSettled: number;
  readonly rolledBack: number;
}

export function depthOf(blockHeight: number | null, tipHeight: number | null): number | null {
  return blockHeight === null || tipHeight === null ? null : Math.max(0, tipHeight - blockHeight + 1);
}

export function statusOf(blockHeight: number | null, tipHeight: number | null): ExportStatus {
  const depth = depthOf(blockHeight, tipHeight);
  if (depth === null) return 'pending';
  return depth >= FINAL_DEPTH ? 'final' : depth >= SETTLED_DEPTH ? 'settled' : 'pending';
}

/**
 * Who proposed a request, as the export writes it: the owner's name, or a proposer device's label
 * with its role (GV-111), so a reader sees it was prepared by a device that cannot sign.
 */
function proposerOf(proposal: HistoryProposal, ownerName: (credential: string) => string): string | undefined {
  if (proposal.preparedBy) return `${proposal.preparedBy.label} (proposer)`;
  return proposal.proposer ? ownerName(proposal.proposer) : undefined;
}

/** The rows, newest first as History lists them. */
export function exportRows(
  history: readonly VaultHistoryEntry[],
  entries: ReadonlyMap<string, LedgerEntry>,
  proposals: ReadonlyMap<string, HistoryProposal>,
  tipHeight: number | null,
  options: ExportOptions,
  ownerName: (credential: string) => string,
  /** The participant a signing key belongs to (by its payment or stake key hash); undefined for any other key. */
  participantOf: (keyHash: string) => string | undefined = () => undefined,
  /** The owners' notes by transaction id (GV-114). */
  notes: ReadonlyMap<string, readonly MetadataNote[]> = new Map(),
): ExportRow[] {
  return history.map(item => {
    const hash = item.txHash.toLowerCase();
    const entry = entries.get(hash);
    const proposal = proposals.get(hash);
    // Names are this device's: written only when asked for, as for the approvers; the key hashes are the chain's.
    const signers = [...new Set((entry?.signers ?? []).map(participantOf).filter((c): c is string => c !== undefined))].map(c => (options.approvers ? ownerName(c) : c));
    const extra = {
      ...(entry?.dustEvent && { dustEvent: entry.dustEvent }),
      ...(entry?.publicMessage && { publicMessage: entry.publicMessage }),
      ...(options.memos ? metadataOf(proposal, notes.get(hash), ownerName) : {}),
      ...(options.approvers && proposal ? { approvers: proposal.signed.map(ownerName), ...(proposerOf(proposal, ownerName) ? { proposer: proposerOf(proposal, ownerName) } : {}) } : {}),
      ...(signers.length > 0 ? { signers } : {}),
    };
    const base = {
      txHash: hash,
      blockTime: item.blockTime,
      blockHeight: item.blockHeight,
      depth: depthOf(item.blockHeight, tipHeight),
      status: statusOf(item.blockHeight, tipHeight),
    };
    if (!entry || entry.kind === 'unknown' || !entry.amount) {
      return { ...base, reconciled: false, kind: 'provider_only' as const, lovelaceIn: 0n, lovelaceOut: 0n, tokensIn: [], tokensOut: [], feeLovelace: 0n, counterparty: '', ...extra };
    }
    const received = entry.kind === 'received';
    const sent = entry.kind === 'sent';
    return {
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
    };
  });
}

export function exportSummary(rows: readonly ExportRow[]): ExportSummary {
  return {
    total: rows.length,
    reconciled: rows.filter(r => r.reconciled).length,
    providerOnly: rows.filter(r => !r.reconciled).length,
    notSettled: rows.filter(r => r.status === 'pending').length,
    rolledBack: 0,
  };
}

/** The tokens the rows move: none has a price on this device yet, so each is an empty fiat cell. */
export function unpricedTokens(rows: readonly ExportRow[]): TokenAmount[] {
  const seen = new Map<string, TokenAmount>();
  for (const r of rows) for (const t of [...r.tokensIn, ...r.tokensOut]) seen.set(tokenUnit(t), t);
  return [...seen.values()];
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

const isoText = (blockTime: number | null): string => (blockTime === null ? '' : new Date(blockTime * 1000).toISOString());

/** A token as a file names it: the policy id, a dot, the asset name in hex. */
export const tokenUnit = (token: TokenAmount): string => `${token.policyId}.${token.assetNameHex}`;

const csvLine = (cells: readonly string[]): string => cells.map(csvCell).join(',');

/** Gero CSV's header, as the design's Details layer shows it. */
export const GERO_CSV_HEADER = [
  'id', 'vault_id', 'time', 'block', 'slot', 'depth', 'status', 'supersedes', 'type', 'category', 'counterparty', 'label',
  'asset', 'amount', 'fee_ada', 'fiat_at_tx', 'fiat_ccy', 'rate_source', 'rate_time', 'proposer', 'approvers', 'signers',
  'executor', 'delegate_key', 'order_id', 'memo', 'notes',
] as const;

/** Koinly's universal CSV header. */
export const KOINLY_HEADER = ['Date', 'Sent Amount', 'Sent Currency', 'Received Amount', 'Received Currency', 'Fee Amount', 'Fee Currency', 'Net Worth Amount', 'Net Worth Currency', 'Label', 'Description', 'TxHash'] as const;

/** The category of an event: what a tax tool reads it as. Classification, never tax. */
function categoryOf(kind: ExportKind): string {
  return kind === 'received' ? 'deposit' : kind === 'sent' ? 'payment' : kind === 'moved' ? 'internal' : '';
}

/** One event's legs: ADA first, then each token, signed (in +, out −). */
function legsOf(r: ExportRow): { asset: string; amount: string }[] {
  const legs: { asset: string; amount: string }[] = [];
  if (r.lovelaceIn > 0n) legs.push({ asset: 'ADA', amount: adaText(r.lovelaceIn) });
  if (r.lovelaceOut > 0n) legs.push({ asset: 'ADA', amount: `-${adaText(r.lovelaceOut)}` });
  for (const t of r.tokensIn) legs.push({ asset: tokenUnit(t), amount: t.quantity.toString() });
  for (const t of r.tokensOut) legs.push({ asset: tokenUnit(t), amount: `-${t.quantity.toString()}` });
  return legs;
}

/** Keep the original columns in place, appending extra fields only when present. */
export function geroCsvHeader(rows: readonly ExportRow[], options: ExportOptions): readonly string[] {
  return [
    ...GERO_CSV_HEADER,
    ...(options.memos && rows.some(r => r.tags?.length) ? ['tags'] : []),
    ...(rows.some(r => r.publicMessage?.length) ? ['public_message'] : []),
    ...(rows.some(r => r.dustEvent) ? ['policy_event', 'dust_address', 'mapping_ada'] : []),
  ];
}

export function geroCsv(rows: readonly ExportRow[], vaultId: string, options: ExportOptions): string {
  const header = geroCsvHeader(rows, options);
  const withTags = header.includes('tags');
  const withMessages = header.includes('public_message');
  const lines: string[] = [csvLine(header)];
  for (const r of rows) {
    // A fee-only move and a provider-only row still get one row, with no asset leg.
    const legs = legsOf(r);
    (legs.length > 0 ? legs : [{ asset: '', amount: '' }]).forEach((leg, i) => lines.push(csvLine([
      `${r.txHash}#${i}`, vaultId, isoText(r.blockTime), r.blockHeight === null ? '' : String(r.blockHeight), '',
      r.depth === null ? '' : String(r.depth), r.reconciled ? r.status : 'provider_only', '', r.kind, r.dustEvent ? 'policy' : categoryOf(r.kind), r.counterparty, '',
      leg.asset, leg.amount, i === 0 && r.feeLovelace > 0n ? adaText(r.feeLovelace) : '', '', '', '', '',
      options.approvers ? r.proposer ?? '' : '', options.approvers ? (r.approvers ?? []).join('; ') : '', (r.signers ?? []).join('; '),
      '', '', options.memos ? r.reference ?? '' : '', options.memos ? r.memo ?? '' : '',
      options.memos ? notesText(r) : '',
      ...(withTags ? [r.tags?.join('; ') ?? ''] : []),
      ...(withMessages ? [publicMessageText(r.publicMessage)] : []),
      ...(header.includes('policy_event') ? (i === 0 && r.dustEvent
        ? [r.dustEvent.kind, r.dustEvent.dustAddress, adaText(r.dustEvent.mappingLovelace)]
        : ['', '', '']) : []),
    ])));
  }
  return `${lines.join('\r\n')}\r\n`;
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
      time: isoText(r.blockTime) || null,
      blockHeight: r.blockHeight,
      depth: r.depth,
      status: r.reconciled ? r.status : 'provider_only',
      reconciled: r.reconciled,
      kind: r.kind,
      category: r.dustEvent ? 'policy' : categoryOf(r.kind) || null,
      ...(r.dustEvent && { policyEvent: r.dustEvent.kind, dustAddress: r.dustEvent.dustAddress, mappingLovelace: r.dustEvent.mappingLovelace.toString() }),
      lovelaceIn: r.lovelaceIn.toString(),
      lovelaceOut: r.lovelaceOut.toString(),
      tokensIn: tokens(r.tokensIn),
      tokensOut: tokens(r.tokensOut),
      feeLovelace: r.feeLovelace.toString(),
      counterparty: r.counterparty || null,
      fiat: null,
      publicMessage: r.publicMessage,
      ...(options.memos ? { memo: r.memo, reference: r.reference, notes: r.notes, tags: r.tags } : {}),
      ...(r.proposer !== undefined ? { proposer: r.proposer } : {}),
      ...(r.approvers !== undefined ? { approvers: r.approvers } : {}),
      ...(r.signers !== undefined ? { signers: r.signers } : {}),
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
  const lines: string[] = [csvLine(KOINLY_HEADER)];
  // Oldest first, as Koinly imports.
  for (const r of [...rows].reverse()) {
    if (!r.reconciled) continue;
    const date = utcText(r.blockTime);
    // Like the Koinly header and cost label, the event wording is stable across UI locales.
    const description = [
      r.dustEvent ? [r.dustEvent.kind === 'dust_registered' ? 'DUST registered' : 'DUST deregistered', r.dustEvent.dustAddress].join(' ') : '',
      metadataDescription(options.memos ? r : { publicMessage: r.publicMessage }),
    ].filter(Boolean).join(' | ');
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
