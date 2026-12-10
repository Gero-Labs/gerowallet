import type { DappStakedHoldings } from '@/chrome/dappStaked';
import { stakedLovelaceParts, stakedOnlyToken, type StakedOnlySources } from '@/shared/utils/dappStakedUnits';
import type { StakedPart } from '@/shared/utils/holdingRow';

/** The fields that decide whether a token gets a row in the side panel's token list. */
export interface ListableToken {
  unit?: string;
  policy_id?: string;
  isScam?: boolean;
  verified?: boolean;
  isProgrammable?: boolean;
  /** Locked at the PLB address AND listed in the CIP-113 registry (issue 1267). */
  cip113Registered?: boolean;
}

/** A listed row: the token, with the raw quantities of it staked in dApps when there are any. */
export type StakedRow<T> = T & { stakedInDapps?: StakedPart[] };

/** Where a side-panel token row can state its decimals. */
export interface DecimalsRow {
  decimals?: unknown;
  metadata?: { decimals?: unknown } | null;
}

function decimalsCount(value: unknown): number | undefined {
  const n = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/**
 * A side-panel token row's decimals, or undefined when the row states none. The pinned ADA row
 * carries them at the top level; a wallet token only in its metadata. The list, the token sheet
 * and the sheet's Send all read them here (issue 1441: the sheet read the top level alone and
 * divided every token by 10^6), and each caller picks its own default for undefined.
 */
export function tokenRowDecimals(row: DecimalsRow | null | undefined): number | undefined {
  return decimalsCount(row?.decimals) ?? decimalsCount(row?.metadata?.decimals);
}

/**
 * A raw quantity of this row's token in whole units: the one conversion the list and the token
 * sheet use. A row that states no decimals is shown in base units, as it always was.
 */
export function wholeUnits(row: DecimalsRow | null | undefined, raw: number): number {
  const decimals = tokenRowDecimals(row) ?? 0;
  return decimals > 0 ? raw / Math.pow(10, decimals) : raw;
}

/**
 * The tokens the side panel lists below the pinned ADA row: the wallet's spendable tokens and
 * its CIP-113 holdings, minus ADA itself, scams and unverified tokens. A registered CIP-113
 * token is exempt from verified-only (it is inherently unverified); a token merely sent to the
 * PLB address, whose policy the registry does not list, is not (issue 1267).
 *
 * `staked` (stakedPartsByUnit of walletStore.dappStaked) folds tokens staked in allowlisted dApps
 * in: a spendable row of the unit carries them as `stakedInDapps` (a copy: `quantity` stays the
 * record's, the available part, which is all a Send can spend), and a unit held only staked gets
 * a row of its own with nothing available. Such a row is exempt from verified-only, as the
 * dashboard's is: the allowlist is a reviewed constant. It has no wallet record, so it takes the
 * unit's metadata from `sources` (stakedOnlyToken), decimals included.
 *
 * The one rule for both the list and the header's count above it, so the two never disagree.
 */
export function listedTokens<T extends ListableToken>(
  tokens: Record<string, T> | null | undefined,
  programmableTokens: Record<string, T> | null | undefined,
  staked?: ReadonlyMap<string, StakedPart[]>,
  sources?: StakedOnlySources,
): StakedRow<T>[] {
  if (!tokens) return [];
  const rows: StakedRow<T>[] = Object.entries(tokens).map(([unit, token]) => {
    const parts = staked?.get(unit);
    return parts?.length ? { ...token, stakedInDapps: parts } : token;
  });
  for (const [unit, parts] of staked ?? []) {
    if (parts.length === 0 || unit in tokens) continue;
    // No record to copy: the row carries only what a listed row reads (every T field is optional
    // where this is called: the side panel's token rows).
    rows.push({ ...stakedOnlyToken(unit, sources), stakedInDapps: parts } as unknown as StakedRow<T>);
  }
  const programmable: StakedRow<T>[] = Object.values(programmableTokens || {});
  return [...rows, ...programmable].filter((token) => {
    if (token.policy_id === '') return false;
    if (token.isScam) return false;
    const exempt = (token.isProgrammable && token.cip113Registered) || (token.stakedInDapps?.length ?? 0) > 0;
    if (!token.verified && !exempt) return false;
    return true;
  });
}

/**
 * A listed row's raw quantity as the list and the token sheet show it: the record's own (the
 * available part) plus what is staked in dApps. A Send never reads this; it sizes from the record.
 */
export function rowTotalQuantity(row: { quantity?: unknown; stakedInDapps?: StakedPart[] }): number {
  const available = Number(row.quantity ?? 0);
  const staked = (row.stakedInDapps ?? []).reduce((sum, part) => sum + part.quantity, 0);
  return (Number.isFinite(available) ? available : 0) + staked;
}

/**
 * The pinned ADA row with the lovelace staked in dApps folded in (stakedLovelaceParts), as the
 * dashboard's ADA row folds it (useHoldingsValuation): the parts go in `stakedInDapps` on a copy,
 * `quantity` stays the spendable lovelace, which is all a Send can spend. The row itself when
 * nothing is staked.
 */
export function withStakedLovelace<T extends object>(row: T, holdings: DappStakedHoldings | null | undefined): StakedRow<T> {
  const parts = stakedLovelaceParts(holdings);
  return parts.length ? { ...row, stakedInDapps: parts } : row;
}
