/**
 * What arrived at the vault lately, for its Receive dialog (GV-98): the newest incoming payments of
 * the vault's ledger, with what they brought and how far they are from final. Received at 15
 * blocks, final at 2,160 (DECISION 13), the thresholds the History tab and the export use.
 */
import type { ValueView } from '@/shared/gerovault/decode';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import type { LedgerEntry, LedgerParty } from '@/modules/gerovault/history/ledger';
import { categoryOf, HISTORY_SETTLED_DEPTH } from '@/modules/gerovault/history/historyDisplay';
import { FINAL_DEPTH } from '@/modules/gerovault/history/ledgerExport';

export type ArrivalStatus =
  | { readonly key: 'pending' }
  | { readonly key: 'counting'; readonly depth: number }
  | { readonly key: 'received'; readonly depth: number }
  | { readonly key: 'final'; readonly depth: number };

export interface Arrival {
  readonly txHash: string;
  readonly value: ValueView;
  readonly from?: { readonly address: string; readonly party: LedgerParty };
  /** Unix seconds, null when the provider did not say. */
  readonly blockTime: number | null;
  readonly status: ArrivalStatus;
}

export function arrivalStatus(blockHeight: number | null, tipHeight: number | null): ArrivalStatus {
  if (blockHeight === null || tipHeight === null) return { key: 'pending' };
  const depth = Math.max(0, tipHeight - blockHeight + 1);
  if (depth >= FINAL_DEPTH) return { key: 'final', depth };
  return depth >= HISTORY_SETTLED_DEPTH ? { key: 'received', depth } : { key: 'counting', depth };
}

/** The newest incoming payments the ledger has read, newest first, at most `max`. */
export function recentArrivals(
  history: readonly VaultHistoryEntry[],
  ledger: ReadonlyMap<string, LedgerEntry>,
  tipHeight: number | null,
  max = 3,
): Arrival[] {
  const out: Arrival[] = [];
  for (const item of history) {
    const entry = ledger.get(item.txHash);
    if (!entry || categoryOf(entry) !== 'incoming' || !entry.amount) continue;
    out.push({
      txHash: item.txHash,
      value: entry.amount,
      ...(entry.counterparty ? { from: entry.counterparty } : {}),
      blockTime: item.blockTime,
      status: arrivalStatus(item.blockHeight, tipHeight),
    });
    if (out.length >= max) break;
  }
  return out;
}
