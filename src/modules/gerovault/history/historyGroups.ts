/**
 * The arithmetic of the History screen: the month's summary tiles, the day groups with what each
 * day moved, and by how much one transaction changed the vault's balance. All of it from ledger
 * entries this device worked out (`ledger.ts`); a row it could not read adds to nothing. Pure.
 */
import type { ValueView } from '@/shared/gerovault/decode';
import { secondsText, type Translate } from '@/modules/gerovault/proposals/proposalDisplay';
import { HISTORY_SETTLED_DEPTH, historyStatus } from './historyDisplay';
import type { LedgerEntry } from './ledger';

export interface HistorySummary {
  /** Deposits: the ADA that arrived, how many different assets came with it, and how many deposits. */
  readonly in: { readonly lovelace: bigint; readonly assets: number; readonly count: number };
  /** Payments: the ADA that went to others, how many different assets went with it, and how many payments. */
  readonly out: { readonly lovelace: bigint; readonly assets: number; readonly count: number };
  /** Fees the vault paid, and in how many of its transactions. */
  readonly fees: { readonly lovelace: bigint; readonly count: number };
  /** Rewards the vault's own transactions withdrew, and in how many. */
  readonly rewards: { readonly lovelace: bigint; readonly count: number };
  /** Rows not counted: not read on this device, or with an input it could not check. */
  readonly excluded: number;
}

const unitOf = (token: { readonly policyId: string; readonly assetNameHex: string }): string => `${token.policyId}.${token.assetNameHex}`;

/** Rewards count as the vault's only when the vault spent in the transaction: somebody else's deposit may withdraw their own. */
const vaultRewards = (entry: LedgerEntry): bigint => (entry.feeFromVault ? entry.withdrawnLovelace ?? 0n : 0n);

/** The tiles, over `entries` (one per shown row; undefined for a row this device has no entry for). */
export function summarize(entries: readonly (LedgerEntry | undefined)[]): HistorySummary {
  let inLovelace = 0n;
  let outLovelace = 0n;
  let fees = 0n;
  let rewards = 0n;
  let deposits = 0;
  let payments = 0;
  let feeCount = 0;
  let rewardCount = 0;
  let excluded = 0;
  const inAssets = new Set<string>();
  const outAssets = new Set<string>();
  for (const entry of entries) {
    if (!entry || entry.kind === 'unknown') {
      excluded += 1;
      continue;
    }
    if (entry.kind === 'received' && entry.amount) {
      inLovelace += entry.amount.lovelace;
      deposits += 1;
      for (const token of entry.amount.tokens) inAssets.add(unitOf(token));
    }
    if (entry.kind === 'sent' && entry.amount) {
      outLovelace += entry.amount.lovelace;
      payments += 1;
      for (const token of entry.amount.tokens) outAssets.add(unitOf(token));
    }
    if (entry.feeFromVault) {
      fees += entry.fee;
      feeCount += 1;
    }
    const withdrawn = vaultRewards(entry);
    if (withdrawn > 0n) {
      rewards += withdrawn;
      rewardCount += 1;
    }
  }
  return {
    in: { lovelace: inLovelace, assets: inAssets.size, count: deposits },
    out: { lovelace: outLovelace, assets: outAssets.size, count: payments },
    fees: { lovelace: fees, count: feeCount },
    rewards: { lovelace: rewards, count: rewardCount },
    excluded,
  };
}

/** What a day's rows moved: paid to others, and arrived (deposits and the vault's withdrawn rewards). */
export function dayNet(entries: readonly (LedgerEntry | undefined)[]): { readonly out: bigint; readonly in: bigint } {
  let out = 0n;
  let inn = 0n;
  for (const entry of entries) {
    if (!entry || entry.kind === 'unknown') continue;
    if (entry.kind === 'sent' && entry.amount) out += entry.amount.lovelace;
    if (entry.kind === 'received' && entry.amount) inn += entry.amount.lovelace;
    inn += vaultRewards(entry);
  }
  return { out, in: inn };
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** The local calendar day a block time falls on, `YYYY-MM-DD`; `''` when the provider gave no time. */
export function dayKey(blockTime: number | null): string {
  if (blockTime === null) return '';
  const d = new Date(blockTime * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The local month of a block time, `YYYY-MM`. */
export const monthKey = (blockTime: number): string => dayKey(blockTime).slice(0, 7);

export interface DayGroup<Row> {
  /** `YYYY-MM-DD`, or `''` for rows without a time. */
  readonly key: string;
  readonly relative: 'today' | 'yesterday' | null;
  readonly rows: Row[];
}

/** Rows in the order given, cut into runs of the same local day. Rows without a time form their own run. */
export function groupByDay<Row>(rows: readonly Row[], blockTimeOf: (row: Row) => number | null, nowMs: number): DayGroup<Row>[] {
  const today = dayKey(Math.floor(nowMs / 1000));
  const before = new Date(nowMs);
  before.setDate(before.getDate() - 1);
  const yesterday = dayKey(Math.floor(before.getTime() / 1000));
  const groups: DayGroup<Row>[] = [];
  for (const row of rows) {
    const key = dayKey(blockTimeOf(row));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.rows.push(row);
    else groups.push({ key, relative: key !== '' && key === today ? 'today' : key !== '' && key === yesterday ? 'yesterday' : null, rows: [row] });
  }
  return groups;
}

export interface BalanceChange {
  /** Signed: what the vault holds after, less what it held before. */
  readonly lovelace: bigint;
  readonly tokens: readonly { readonly policyId: string; readonly assetNameHex: string; readonly quantity: bigint }[];
}

/**
 * By how much the transaction changed the vault's balance: what its outputs to the vault hold,
 * less what its inputs from the vault held. Undefined when an input could not be checked: the
 * vault may have spent there, and nothing is guessed.
 */
export function balanceChange(entry: LedgerEntry): BalanceChange | undefined {
  if (entry.kind === 'unknown') return undefined;
  const tokens = new Map<string, { policyId: string; assetNameHex: string; quantity: bigint }>();
  const add = (value: ValueView, sign: 1n | -1n): void => {
    for (const token of value.tokens) {
      const key = unitOf(token);
      const held = tokens.get(key);
      tokens.set(key, { policyId: token.policyId, assetNameHex: token.assetNameHex, quantity: (held?.quantity ?? 0n) + sign * token.quantity });
    }
  };
  add(entry.arrived, 1n);
  add(entry.left, -1n);
  return { lovelace: entry.arrived.lovelace - entry.left.lovelace, tokens: [...tokens.values()].filter(token => token.quantity !== 0n) };
}

/** Final at 2,160 blocks (DECISION 13); a block every 20 seconds on average. */
export const HISTORY_FINAL_DEPTH = 2160;
const SECONDS_PER_BLOCK = 20;

/**
 * Where a transaction stands, in words: still being received (so many of 15 blocks), received and
 * final in about so long, final, or not known without a height or a tip.
 */
export function settlementText(blockHeight: number | null, tipHeight: number | null, t: Translate): string {
  const status = historyStatus(blockHeight, tipHeight);
  if (status.key === 'pending' || status.depth === undefined) return t('gerovault.history.status.pending');
  if (status.key === 'settling') return t('gerovault.history.receiving', { depth: status.depth, total: HISTORY_SETTLED_DEPTH });
  if (status.depth >= HISTORY_FINAL_DEPTH) return t('gerovault.history.final');
  return t('gerovault.history.finalIn', {
    time: secondsText((HISTORY_FINAL_DEPTH - status.depth) * SECONDS_PER_BLOCK, t),
    blocks: HISTORY_FINAL_DEPTH.toLocaleString('en-US'),
  });
}

/** Two letters for a signer's avatar: the first letters of the first two words, past the isolate marks of a claimed label. */
export function nameInitials(name: string): string {
  const words = name.replace(/[⁦-⁩]/g, '').replace(/\(.*?\)/g, ' ').trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? `${[...words[0]][0] ?? ''}${[...words[1]][0] ?? ''}` : [...(words[0] ?? '')].slice(0, 2).join('');
  return (letters || '?').toUpperCase();
}
