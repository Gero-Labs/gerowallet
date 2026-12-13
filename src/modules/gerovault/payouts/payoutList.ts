/**
 * A vault's batch payout (GV-94, the design canvas's "Vault as a DAO treasury"): a pasted or
 * imported list, one payment per line, every row checked before anything is built.
 *
 *   address, ADA[, QUANTITY TOKEN]...
 *
 * Fields are separated by commas, semicolons or tabs. A header line (first field `address`), blank
 * lines and lines starting `#` are skipped. ADA has at most six decimals; `0` with tokens pays the
 * minimum the output needs. A token is named by its asset id (policy id and asset name, hex) or by
 * its name when exactly one token the vault holds has it; its quantity is in base units, as on the
 * spend page. Rows are checked with the spend page's own rules (`readRecipientAddress`,
 * `parseAdaAmount`, `parseTokenQuantity`) and the protocol's minimum ADA per output; what the whole
 * list needs is checked against what the vault holds.
 *
 * Pure: the network, the vault's tokens and the minimum-ADA parameter come in.
 */
import { Cardano } from '@cardano-sdk/core';
import { computeMinimumCoinQuantity } from '@cardano-sdk/tx-construction';
import { parseAdaAmount, parseTokenQuantity, readRecipientAddress, type SpendRecipient } from '@/modules/gerovault/spend/buildSpend';
import { tokenName } from '@/modules/gerovault/spend/display';

/** At most this many rows in one list. */
export const MAX_PAYOUT_ROWS = 500;

export type PayoutProblem =
  | 'columns'
  | 'address'
  | 'wrong_network'
  | 'amount'
  | 'token_amount'
  | 'token_unknown'
  | 'token_ambiguous'
  | 'below_min_ada';

export interface PayoutRow {
  /** The line of the list it came from, from 1. */
  readonly line: number;
  readonly recipient: SpendRecipient;
}

export interface PayoutRowProblem {
  readonly line: number;
  /** The line as typed, shortened for display by the page. */
  readonly text: string;
  readonly problem: PayoutProblem;
  /** The token, for the token problems; the minimum ADA (lovelace) for `below_min_ada`. */
  readonly detail?: string;
}

export interface PayoutShortfall {
  /** `lovelace`, or an asset id. */
  readonly unit: string;
  readonly need: bigint;
  readonly have: bigint;
}

export interface PayoutList {
  readonly rows: readonly PayoutRow[];
  readonly problems: readonly PayoutRowProblem[];
  readonly totals: { readonly lovelace: bigint; readonly assets: ReadonlyMap<string, bigint> };
  /** What the list pays beyond what the vault holds (before fees). */
  readonly shortfalls: readonly PayoutShortfall[];
  /** More lines than `MAX_PAYOUT_ROWS`: the rest were not read. */
  readonly truncated: boolean;
}

export interface PayoutContext {
  readonly networkId: Cardano.NetworkId;
  /** The vault's tokens and quantities (asset id → quantity), and its lovelace. */
  readonly holdings: { readonly lovelace: bigint; readonly assets: ReadonlyMap<string, bigint> };
  readonly coinsPerUtxoByte: number;
}

const ASSET_ID = /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/;
const SEPARATOR = /[,;\t]/;

/** The asset id a token field names, or the problem. */
function readToken(unit: string, holdings: ReadonlyMap<string, bigint>): { id: string } | { problem: 'token_unknown' | 'token_ambiguous' } {
  const lower = unit.toLowerCase();
  if (ASSET_ID.test(lower)) return holdings.has(lower) ? { id: lower } : { problem: 'token_unknown' };
  const named = [...holdings.keys()].filter(id => tokenName({ assetNameHex: id.slice(56) }) === unit);
  if (named.length === 1) return { id: named[0] };
  return { problem: named.length > 1 ? 'token_ambiguous' : 'token_unknown' };
}

/** Reads and checks a payout list. Never throws. */
export function parsePayoutList(text: string, context: PayoutContext): PayoutList {
  const lines = (typeof text === 'string' ? text : '').split(/\r?\n/);
  const rows: PayoutRow[] = [];
  const problems: PayoutRowProblem[] = [];
  const minimum = computeMinimumCoinQuantity(context.coinsPerUtxoByte);
  let read = 0;
  let truncated = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;
    const fields = raw.split(SEPARATOR).map(f => f.trim());
    if (read === 0 && rows.length === 0 && problems.length === 0 && fields[0].toLowerCase() === 'address') continue;
    if (read >= MAX_PAYOUT_ROWS) {
      truncated = true;
      break;
    }
    read++;
    const line = i + 1;
    const fail = (problem: PayoutProblem, detail?: string): void => {
      problems.push({ line, text: raw, problem, ...(detail !== undefined ? { detail } : {}) });
    };
    if (fields.length < 2 || !fields[0]) {
      fail('columns');
      continue;
    }
    let address: string;
    try {
      address = readRecipientAddress(fields[0], context);
    } catch (error) {
      fail((error as { detail?: unknown }).detail === 'network_mismatch' ? 'wrong_network' : 'address');
      continue;
    }
    let lovelace: bigint;
    try {
      lovelace = parseAdaAmount(fields[1] || '0');
    } catch {
      fail('amount');
      continue;
    }
    const assets = new Map<Cardano.AssetId, bigint>();
    let bad = false;
    for (const field of fields.slice(2).filter(f => f !== '')) {
      const match = /^(\S+)\s+(\S+)$/.exec(field);
      if (!match) {
        fail('token_amount', field);
        bad = true;
        break;
      }
      let quantity: bigint;
      try {
        quantity = parseTokenQuantity(match[1]);
      } catch {
        fail('token_amount', field);
        bad = true;
        break;
      }
      const token = readToken(match[2], context.holdings.assets);
      if ('problem' in token) {
        fail(token.problem, match[2]);
        bad = true;
        break;
      }
      const id = Cardano.AssetId(token.id);
      assets.set(id, (assets.get(id) ?? 0n) + quantity);
    }
    if (bad) continue;
    if (lovelace === 0n && assets.size === 0) {
      fail('amount');
      continue;
    }
    const output: Cardano.TxOut = { address: Cardano.PaymentAddress(address), value: { coins: lovelace > 0n ? lovelace : 1n, assets } };
    const required = minimum(output);
    if (lovelace > 0n && lovelace < required) {
      fail('below_min_ada', required.toString());
      continue;
    }
    // ADA 0 with tokens: the output carries the minimum it needs, which the list then pays.
    rows.push({ line, recipient: { address, lovelace: lovelace > 0n ? lovelace : required, ...(assets.size > 0 ? { assets } : {}) } });
  }

  let lovelace = 0n;
  const assets = new Map<string, bigint>();
  for (const row of rows) {
    lovelace += row.recipient.lovelace;
    for (const [id, quantity] of row.recipient.assets ?? []) assets.set(String(id), (assets.get(String(id)) ?? 0n) + quantity);
  }
  const shortfalls: PayoutShortfall[] = [];
  if (lovelace > context.holdings.lovelace) shortfalls.push({ unit: 'lovelace', need: lovelace, have: context.holdings.lovelace });
  for (const [id, need] of assets) {
    const have = context.holdings.assets.get(id) ?? 0n;
    if (need > have) shortfalls.push({ unit: id, need, have });
  }
  return Object.freeze({ rows, problems, totals: { lovelace, assets }, shortfalls, truncated });
}
