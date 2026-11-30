/**
 * The words of the vault's History: what each row says happened, the signed amount, who the other
 * side is, and the one line of the "Last activity" tile. Worked out from `ledger.ts`'s entries and
 * the proposals this device holds; pure, every word through the translator handed in.
 */
import { formatLovelaceAsAda2 } from '@/shared/utils/format';
import { displayLabel } from '@/shared/gerovault';
import type { ValueView } from '@/shared/gerovault/decode';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import { ageText, shortAddress, type Translate } from '@/modules/gerovault/proposals/proposalDisplay';
import type { LedgerEntry, LedgerKind, LedgerParty } from './ledger';

/** A ledger kind, or one of the two a row has without an entry: still being read, or not readable on this device. */
export type HistoryRowKind = LedgerKind | 'reading' | 'unread';

/** The proposal a transaction came from, as far as the row needs it. */
export interface HistoryProposal {
  readonly proposalId: string;
  /** The proposer's note: a claim. Shown only through `displayLabel`. */
  readonly memo: string;
  /** Owners whose valid signature this device holds, by payment key hash. */
  readonly signed: readonly string[];
  readonly proposer?: string;
}

export interface HistoryNames {
  /** The vault's own name, already safe to show. */
  readonly vault: string;
  /** The open wallet's name, already safe to show. */
  readonly wallet: string;
  /** Old vaults that migrated to this one (GV-32): their full address (bech32) to their name, safe to show. */
  readonly migratedFrom?: ReadonlyMap<string, string>;
  /** The vault this one migrated to: its full address and name. */
  readonly migratedTo?: { readonly address: string; readonly name: string };
}

export interface HistoryRowView {
  readonly txHash: string;
  readonly kind: HistoryRowKind;
  /** The proposal's note when the transaction came from one, else what happened in words. */
  readonly title: string;
  /** Received / Sent / Moved, for the chip; empty while nothing is known. */
  readonly kindText: string;
  readonly tone: 'success' | 'error' | 'neutral';
  /** `+1,000.00 ADA`, `−200.00 ADA`, `0.00 ADA`; empty when not known. */
  readonly amountText: string;
  /** `+2 assets`; empty without tokens. */
  readonly assetsText: string;
  /** The other side: a name when it is the vault or this wallet, else a shortened address; empty when not known. */
  readonly counterparty: string;
  readonly proposalId?: string;
  /** A tag beside the chip: "Legacy address" for a move in from a migrated vault. */
  readonly tag?: string;
}

const KIND_KEYS: Readonly<Record<LedgerKind, string>> = {
  received: 'transactions.received',
  sent: 'transactions.sent',
  moved: 'gerovault.history.kind.moved',
  unknown: '',
};
const TITLE_KEYS: Readonly<Record<HistoryRowKind, string>> = {
  received: 'gerovault.history.title.received',
  sent: 'gerovault.history.title.sent',
  moved: 'gerovault.history.title.moved',
  unknown: 'gerovault.history.title.unknown',
  unread: 'gerovault.history.title.unknown',
  reading: 'gerovault.proposals.row.reading',
};

/** ADA with two decimals, as the rows and the tiles write it; the exact figure is in the details. */
export function adaAmount(lovelace: bigint, t: Translate, sign: '' | '+' | '−' = ''): string {
  return t('gerovault.spend.ada', { amount: `${sign}${formatLovelaceAsAda2(lovelace)}` });
}

export function partyName(address: string, party: LedgerParty, names: HistoryNames): string {
  if (party === 'vault') return names.vault;
  if (party === 'wallet') return names.wallet;
  return shortAddress(address);
}

const signOf = (kind: LedgerKind): '' | '+' | '−' => (kind === 'received' ? '+' : kind === 'sent' ? '−' : '');

export function historyRow(
  item: Pick<VaultHistoryEntry, 'txHash'>,
  entry: LedgerEntry | undefined,
  reading: boolean,
  proposal: HistoryProposal | undefined,
  names: HistoryNames,
  t: Translate,
): HistoryRowView {
  const kind: HistoryRowKind = entry ? entry.kind : reading ? 'reading' : 'unread';
  const memo = proposal?.memo ? displayLabel(proposal.memo) : '';
  const base = {
    txHash: item.txHash,
    kind,
    title: memo || t(TITLE_KEYS[kind]),
    ...(proposal ? { proposalId: proposal.proposalId } : {}),
  };
  if (!entry || entry.kind === 'unknown' || !entry.amount) {
    return { ...base, kindText: '', tone: 'neutral', amountText: '', assetsText: '', counterparty: '' };
  }
  const tokens = entry.amount.tokens.length;
  // A migration (GV-32): a move in from the legacy address, or the move out to the new vault.
  const from = entry.kind === 'received' && entry.counterparty ? names.migratedFrom?.get(entry.counterparty.address) : undefined;
  const to = entry.kind === 'sent' && entry.counterparty && names.migratedTo?.address === entry.counterparty.address && entry.more === 0 ? names.migratedTo.name : undefined;
  const first = from ?? to ?? (entry.counterparty ? partyName(entry.counterparty.address, entry.counterparty.party, names) : '');
  return {
    ...base,
    ...(from !== undefined ? { title: memo || t('gerovault.history.title.migratedIn'), tag: t('gerovault.history.legacyAddress') } : {}),
    ...(to !== undefined ? { title: memo || t('gerovault.history.title.migratedOut', { name: to }) } : {}),
    kindText: t(KIND_KEYS[entry.kind]),
    tone: entry.kind === 'received' ? 'success' : entry.kind === 'sent' ? 'error' : 'neutral',
    amountText: adaAmount(entry.amount.lovelace, t, signOf(entry.kind)),
    assetsText: tokens > 0 ? t('gerovault.history.assets', { count: tokens }) : '',
    counterparty: first && entry.more > 0 ? `${first} ${t('gerovault.proposals.row.more', { count: entry.more })}` : first,
  };
}

/** The newest transaction whose effect on the vault this device worked out: what "Last activity" shows. */
export function lastActivity(history: readonly VaultHistoryEntry[], entries: ReadonlyMap<string, LedgerEntry>): { item: VaultHistoryEntry; entry: LedgerEntry } | undefined {
  const item = history[0];
  const entry = item ? entries.get(item.txHash.toLowerCase()) : undefined;
  return item && entry && entry.kind !== 'unknown' ? { item, entry } : undefined;
}

/** "Received 1,000.00 ADA", "Sent 200.00 ADA", "Moved within the vault". */
export function lastActivityText(entry: LedgerEntry, t: Translate): string {
  if (entry.kind === 'received' || entry.kind === 'sent') {
    return t(`gerovault.history.last.${entry.kind}`, { amount: adaAmount((entry.amount as ValueView).lovelace, t) });
  }
  return t('gerovault.history.title.moved');
}

/** "2h ago", or nothing when the provider gave no time. */
export function agoLine(blockTime: number | null, nowMs: number, t: Translate): string {
  if (blockTime === null) return '';
  const age = ageText(blockTime * 1000, nowMs, t);
  return nowMs - blockTime * 1000 < 60_000 ? age : t('gerovault.history.ago', { time: age });
}
