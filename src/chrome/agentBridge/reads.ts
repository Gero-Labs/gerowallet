/**
 * The phase 1 tools: what a paired assistant may read (pure over a snapshot of the wallet store).
 *
 * Every answer is built field by field from the store, never by passing a store object through, so
 * no key, secret or record field the person did not agree to share can leave. Amounts are decimal
 * strings in base units (lovelace, token quantities). Token names and transaction messages are
 * other people's text: the helper hands them to the model as data, never as instructions.
 */
import { publicMessageText, readPublicMessage } from '@/shared/utils/cip20';
import { AGENT_MAX_TX_PAGE } from './config';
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
  /** Lovelace in the spendable, proven UTxOs. No rewards and no locked part is in it. */
  spendable: bigint;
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
   * stake address, so it is reported on its own.
   */
  locked: { programmable: bigint; programmableOutsideStake: bigint; listed: bigint; dappStaked: bigint; unconfirmed: bigint };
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

function txMessage(tx: TxLike): string | null {
  try {
    const aux = tx.auxiliaryData as { blob?: unknown } | null | undefined;
    const lines = readPublicMessage(aux?.blob);
    return lines ? publicMessageText(lines).slice(0, 2048) : null;
  } catch {
    return null;
  }
}

function txView(raw: unknown) {
  const tx = (raw ?? {}) as TxLike;
  const assets = Array.isArray(tx.assets) ? tx.assets : [];
  return {
    id: text(tx.tx_hash, 64),
    time: typeof tx.tx_timestamp === 'number' && tx.tx_timestamp > 0 && tx.tx_timestamp < 1e11 ? new Date(tx.tx_timestamp * 1000).toISOString() : null,
    pending: tx.pending === true,
    netLovelace: signed(tx.ada),
    assets: assets
      .map(asset => (asset ?? {}) as AssetLike)
      .filter(asset => typeof asset.unit === 'string' && asset.unit !== 'lovelace')
      .slice(0, 50)
      .map(asset => ({ unit: text(asset.unit, 120), netQuantity: signed(asset.quantity) })),
    message: txMessage(tx),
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
          // Spendable: the proven UTxOs a send could use. Rewards and every `lockedLovelace` part
          // are outside it, so the parts add up without counting anything twice.
          spendableLovelace: amount(wallet.spendable),
          withdrawableRewardsLovelace: amount(wallet.account?.withdrawable_amount),
          lockedLovelace: {
            programmableTokens: amount(wallet.locked.programmable),
            marketListings: amount(wallet.locked.listed),
            stakedInDapps: amount(wallet.locked.dappStaked),
            unconfirmed: amount(wallet.locked.unconfirmed),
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
      return {
        ok: true,
        result: { tokens: tokens.slice(0, MAX_TOKENS), truncated: tokens.length > MAX_TOKENS },
      };
    },
  },

  list_transactions: {
    scope: 'history',
    run(wallet, args) {
      const p = page(args, AGENT_MAX_TX_PAGE);
      if (!p) return { ok: false, code: 'BAD_REQUEST' };
      const sorted = newestFirst(wallet.transactions ?? []);
      const slice = sorted.slice(p.offset, p.offset + p.limit);
      const next = p.offset + slice.length;
      return {
        ok: true,
        result: { transactions: slice.map(txView), nextCursor: next < sorted.length ? String(next) : null },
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
          registered: wallet.account?.active === true,
          poolId: text(wallet.account?.pool_id, 80),
          drepId: text(wallet.account?.drep_id, 80),
          withdrawableRewardsLovelace: amount(wallet.account?.withdrawable_amount),
        },
      };
    },
  },
});
