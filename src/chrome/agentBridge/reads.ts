/**
 * The phase 1 tools: what a paired assistant may read (pure over a snapshot of the wallet store).
 *
 * Every answer is built field by field from the store, never by passing a store object through, so
 * no key, secret or record field the person did not agree to share can leave. Amounts are decimal
 * strings in base units (lovelace, token quantities). Token names and transaction messages are
 * other people's text: the helper hands them to the model as data, never as instructions.
 */
import { publicMessageText, readPublicMessage } from '@/shared/utils/cip20';
import { isStakeKeyRegistered } from '@/shared/utils/stakeRegistration';
import { AGENT_MAX_LIST_CHARS, AGENT_MAX_TX_PAGE } from './config';
import type { AgentScope } from './pairings';

export interface AgentToken {
  unit?: unknown;
  quantity?: unknown;
  name?: unknown;
  metadata?: { ticker?: unknown; name?: unknown; decimals?: unknown } | null;
  /** On a programmable (CIP-113) holding: whether the registry lists its policy. */
  cip113Registered?: unknown;
}

export interface AgentKey {
  address?: unknown;
  path?: unknown;
  used?: unknown;
}

/** The parts of the worker's wallet store the tools read. */
export interface AgentWalletSnapshot {
  /**
   * Lovelace in the wallet's spendable UTxOs (`walletStore.utxos`): the proven outputs and the ones
   * still being confirmed. No rewards and no locked part is in it.
   */
  spendable: bigint;
  /** The part of `spendable` in outputs Gero is still confirming against their own transaction. */
  confirming: bigint;
  /** The wallet's first sync is still running: the figures can be incomplete. */
  syncing: boolean;
  account: {
    controlled_amount?: unknown;
    withdrawable_amount?: unknown;
    pool_id?: unknown;
    drep_id?: unknown;
    active?: unknown;
  } | null;
  tokens: Record<string, AgentToken>;
  /**
   * Tokens held at the CIP-113 programmable-logic script: the wallet's, but not sendable like an
   * ordinary token. The dashboard shows them, so the assistant must not answer that they are not held.
   */
  programmableTokens: Record<string, AgentToken>;
  transactions: unknown[];
  paymentKeys: AgentKey[];
  /**
   * ADA the wallet holds but cannot spend now, by reason. None of it is in `spendable`.
   * `programmableOutsideStake` sits under one of the wallet's payment keys as owner, outside its
   * stake address, so it is reported on its own. An output the wallet refused (its own
   * transaction contradicts the report, `unconfirmedFunds.lovelace`) is not the wallet's and is in
   * none of these.
   */
  locked: { programmable: bigint; programmableOutsideStake: bigint; listed: bigint; dappStaked: bigint };
}

export type ReadOutcome = { ok: true; result: unknown } | { ok: false; code: 'BAD_REQUEST' };

export interface ReadTool {
  /** The pairing scope the tool needs. */
  scope: AgentScope;
  run(wallet: AgentWalletSnapshot, args: unknown): ReadOutcome;
}

const MAX_TOKENS = 500;

function amount(value: unknown): string {
  if (typeof value === 'bigint') return value >= 0n ? value.toString() : '0';
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.max(0, Math.trunc(value))).toString();
  if (typeof value === 'string' && /^\d+$/.test(value)) return value.replace(/^0+(?=\d)/, '');
  return '0';
}

/** A signed whole number as text, for net amounts. */
function signed(value: unknown): string {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value)).toString();
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value).toString();
  return '0';
}

function text(value: unknown, max = 128): string | null {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : null;
}

function decimals(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 30 ? value : 0;
}

/** `{ limit?, cursor? }`, both small non-negative integers. */
function page(args: unknown, max: number): { limit: number; offset: number } | null {
  if (args === undefined || args === null) return { limit: max, offset: 0 };
  if (typeof args !== 'object' || Array.isArray(args)) return null;
  const { limit = max, cursor = 0, ...rest } = args as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > max) return null;
  const offset = typeof cursor === 'string' && /^\d{1,6}$/.test(cursor) ? Number(cursor) : cursor;
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > 1_000_000) return null;
  return { limit, offset };
}

/**
 * The history, newest first. Sorted once per array: walletStore's bulk setters replace the array,
 * never change it in place, so the same array always sorts the same way.
 */
const sortedHistory = new WeakMap<readonly unknown[], unknown[]>();

function txTime(tx: unknown): number {
  return Number((tx as { tx_timestamp?: number } | null)?.tx_timestamp ?? 0);
}

export function newestFirst(transactions: readonly unknown[]): unknown[] {
  let sorted = sortedHistory.get(transactions);
  if (!sorted) {
    sorted = [...transactions].sort((a, b) => txTime(b) - txTime(a));
    sortedHistory.set(transactions, sorted);
  }
  return sorted;
}

function noArgs(args: unknown): boolean {
  return args === undefined || args === null || (typeof args === 'object' && !Array.isArray(args) && Object.keys(args).length === 0);
}

/**
 * The leading items that fit one answer (`AGENT_MAX_LIST_CHARS`), each measured as the JSON the
 * frame will carry. Every item here is bounded well below the budget (a token view, a transaction
 * view with at most 50 assets and a 2048-character message), so a non-empty list always yields at
 * least one item and a cursor always moves.
 */
function fitting<T>(items: readonly T[]): T[] {
  const out: T[] = [];
  let used = 0;
  for (const item of items) {
    const size = JSON.stringify(item).length + 1;
    if (used + size > AGENT_MAX_LIST_CHARS) break;
    used += size;
    out.push(item);
  }
  return out;
}

const stringOrNull = (value: unknown): string | null => typeof value === 'string' && value.length > 0 ? value : null;

/** Role and index of a CIP-1852 path such as `m/1852'/1815'/0'/0/4`. */
function roleAndIndex(path: unknown): { role: number; index: number } | null {
  if (typeof path !== 'string') return null;
  const parts = path.split('/');
  if (parts.length < 2) return null;
  const role = Number(parts.at(-2));
  const index = Number(parts.at(-1));
  return Number.isInteger(role) && Number.isInteger(index) ? { role, index } : null;
}

type TxLike = Partial<Record<'tx_hash' | 'tx_timestamp' | 'pending' | 'ada' | 'assets' | 'auxiliaryData', unknown>>;
type AssetLike = Partial<Record<'unit' | 'quantity', unknown>>;

/** The most token lines and message characters one transaction's entry carries. */
const MAX_TX_ASSETS = 50;
const MAX_TX_MESSAGE_CHARS = 2048;

function txMessage(tx: TxLike): string | null {
  try {
    const aux = tx.auxiliaryData as { blob?: unknown } | null | undefined;
    const lines = readPublicMessage(aux?.blob);
    return lines ? publicMessageText(lines) : null;
  } catch {
    return null;
  }
}

/**
 * One transaction. Its token list and its message are cut to keep an entry small, and each says
 * so (`assetsTruncated`, `messageTruncated`): an assistant told nothing would report a transaction
 * that moved 51 tokens as one that moved 50. The bridge's `list_transactions` description names
 * both, so a flag added here must be named there.
 */
function txView(raw: unknown) {
  const tx = (raw ?? {}) as TxLike;
  const assets = (Array.isArray(tx.assets) ? tx.assets : [])
    .map(asset => (asset ?? {}) as AssetLike)
    .filter(asset => typeof asset.unit === 'string' && asset.unit !== 'lovelace');
  const message = txMessage(tx);
  return {
    id: text(tx.tx_hash, 64),
    time: typeof tx.tx_timestamp === 'number' && tx.tx_timestamp > 0 && tx.tx_timestamp < 1e11 ? new Date(tx.tx_timestamp * 1000).toISOString() : null,
    pending: tx.pending === true,
    netLovelace: signed(tx.ada),
    assets: assets
      .slice(0, MAX_TX_ASSETS)
      .map(asset => ({ unit: text(asset.unit, 120), netQuantity: signed(asset.quantity) })),
    assetsTruncated: assets.length > MAX_TX_ASSETS,
    message: message === null ? null : message.slice(0, MAX_TX_MESSAGE_CHARS),
    messageTruncated: message !== null && message.length > MAX_TX_MESSAGE_CHARS,
  };
}

export const READ_TOOLS: Readonly<Record<string, ReadTool>> = Object.freeze({
  get_balance: {
    scope: 'balance',
    run(wallet, args) {
      if (!noArgs(args)) return { ok: false, code: 'BAD_REQUEST' };
      return {
        ok: true,
        result: {
          // Spendable: the UTxOs a send could use. Rewards and all locked ADA are outside it, so
          // spendable + rewards + the `lockedLovelace` parts + the outside-stake figure below is
          // what the wallet holds, with nothing counted twice. The bridge tells the assistant that
          // sum in its `get_balance` description: a figure added here must be named there.
          spendableLovelace: amount(wallet.spendable),
          // Already INSIDE spendableLovelace: the part still being confirmed. Never added to it.
          confirmingLovelace: amount(wallet.confirming),
          withdrawableRewardsLovelace: amount(wallet.account?.withdrawable_amount),
          lockedLovelace: {
            programmableTokens: amount(wallet.locked.programmable),
            marketListings: amount(wallet.locked.listed),
            stakedInDapps: amount(wallet.locked.dappStaked),
          },
          programmableTokensOutsideStakeLovelace: amount(wallet.locked.programmableOutsideStake),
          syncing: wallet.syncing,
        },
      };
    },
  },

  list_tokens: {
    scope: 'tokens',
    run(wallet, args) {
      if (!noArgs(args)) return { ok: false, code: 'BAD_REQUEST' };
      const held = (group: Record<string, AgentToken> | undefined) => Object.values(group ?? {})
        .filter(token => typeof token?.unit === 'string' && token.unit !== 'lovelace');
      const view = (token: AgentToken) => ({
        unit: text(token.unit, 120),
        name: text(token.metadata?.name) ?? text(token.name),
        ticker: text(token.metadata?.ticker, 16),
        quantity: amount(token.quantity),
        decimals: decimals(token.metadata?.decimals),
      });
      // Programmable holdings first: there are few, and they must not fall off a long list.
      const tokens = [
        ...held(wallet.programmableTokens).map(token => ({ ...view(token), programmable: true, registered: token.cip113Registered === true })),
        ...held(wallet.tokens).map(token => ({ ...view(token), programmable: false })),
      ];
      const shown = fitting(tokens.slice(0, MAX_TOKENS));
      return {
        ok: true,
        result: { tokens: shown, truncated: shown.length < tokens.length },
      };
    },
  },

  list_transactions: {
    scope: 'history',
    run(wallet, args) {
      const p = page(args, AGENT_MAX_TX_PAGE);
      if (!p) return { ok: false, code: 'BAD_REQUEST' };
      const sorted = newestFirst(wallet.transactions ?? []);
      // A page is cut where the answer would grow past what the bridge takes; the cursor then
      // points at the first transaction left out, so nothing is skipped.
      const shown = fitting(sorted.slice(p.offset, p.offset + p.limit).map(txView));
      const next = p.offset + shown.length;
      return {
        ok: true,
        result: { transactions: shown, nextCursor: next < sorted.length ? String(next) : null },
      };
    },
  },

  get_receive_address: {
    scope: 'address',
    run(wallet, args) {
      if (!noArgs(args)) return { ok: false, code: 'BAD_REQUEST' };
      const candidates = (wallet.paymentKeys ?? [])
        .map(key => ({ key, at: roleAndIndex(key.path) }))
        .filter(({ key, at }) => key.used === false && at?.role === 0 && typeof key.address === 'string')
        .sort((a, b) => (a.at?.index ?? 0) - (b.at?.index ?? 0));
      return { ok: true, result: { address: candidates.length ? text(candidates[0].key.address, 200) : null } };
    },
  },

  get_staking: {
    scope: 'staking',
    run(wallet, args) {
      if (!noArgs(args)) return { ok: false, code: 'BAD_REQUEST' };
      return {
        ok: true,
        result: {
          // The synced account often carries no `active`, or a stale false beside a delegation:
          // the wallet's own rule reads a pool or DRep delegation as registered.
          registered: isStakeKeyRegistered({
            active: typeof wallet.account?.active === 'boolean' ? wallet.account.active : null,
            pool_id: stringOrNull(wallet.account?.pool_id),
            drep_id: stringOrNull(wallet.account?.drep_id),
          }),
          poolId: text(wallet.account?.pool_id, 80),
          drepId: text(wallet.account?.drep_id, 80),
          withdrawableRewardsLovelace: amount(wallet.account?.withdrawable_amount),
        },
      };
    },
  },
});
