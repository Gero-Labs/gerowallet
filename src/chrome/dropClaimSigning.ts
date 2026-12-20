// The one Gero Drops claim the wallet signs from verified data: registered by
// DROPS_PREPARE_CLAIM after dropClaimVerify.ts accepted Nexus's transaction, used up by the one
// signature WalletBg.signTx makes for it.
//
// Why it exists: a vkey witness for key K authorises EVERY input at K. The verifier only
// accepted the claim after resolving every input (the wallet's proven fee inputs, and
// hash-proven treasury outputs at no wallet key). The page that asks SIGN_TX hands over its own
// UTxO list and key set; for this exact claim the signer plans its witnesses from what was
// verified instead, and refuses a transaction whose inputs are not exactly the verified ones.
//
// Keyed on the transaction id, never on the message. One live record, held in the worker's
// memory: a new prepare replaces it, it expires after DROP_CLAIM_SIGN_TTL_MS, it is cleared on
// logout, lock and wallet switch, and a worker restart loses it. It is used up only once the
// witness set is built, so a signature that throws can be retried under the same restriction.
//
// A claim id never falls back to the ordinary signing path. Every id ever prepared is also
// remembered (the last DROP_CLAIM_TOMBSTONES of them) in chrome.storage.session, which survives
// a worker restart and which only the extension's own pages and worker can reach (its default
// access level, TRUSTED_CONTEXTS; this extension never widens it). signTx refuses such an id
// when it has no live record (DROP_CLAIM_EXPIRED_MESSAGE): the user builds the claim again.
// A record for another wallet is ignored (the signer is another wallet's, which holds none of
// this claim's keys); an id that is neither recorded nor remembered signs as before.

import type { Cardano } from '@cardano-sdk/core';
import type { Keys } from '@/models/types';
import { outputRef } from '@/shared/utils/provenInputs';

/** How long a verified claim may wait for its signature. */
export const DROP_CLAIM_SIGN_TTL_MS = 5 * 60_000;

/** The refusal when the claim being signed is not the one that was verified. */
export const DROP_CLAIM_SIGN_REFUSAL_MESSAGE = 'This claim changed after it was checked. Build it again.';

/** The refusal for a prepared claim whose record is gone (used, expired, replaced, or lost). */
export const DROP_CLAIM_EXPIRED_MESSAGE = 'This claim expired. Build it again.';

/** How many prepared claim ids are remembered. */
export const DROP_CLAIM_TOMBSTONES = 50;

/** chrome.storage.session key of the prepared claim ids. */
export const DROP_CLAIM_TOMBSTONE_KEY = 'dropClaimPreparedTxIds';

export interface DropClaimSigningInput {
  walletId: number;
  txId: string;
  /** The wallet's own inputs the claim spends, with their proven values. */
  walletInputs: readonly Cardano.Utxo[];
  /** `txHash#index` of every other input (the treasury's), hash-proven at no wallet key. */
  foreignInputRefs: Iterable<string>;
  /** The key set the claim was verified against. */
  keys: Keys;
}

export interface DropClaimSigning {
  walletId: number;
  txId: string;
  walletInputs: readonly Cardano.Utxo[];
  foreignInputRefs: ReadonlySet<string>;
  keys: Keys;
  expiresAt: number;
}

let record: DropClaimSigning | null = null;
/** This worker's copy of the remembered ids, used when session storage cannot be read. */
const memoryTombstones: string[] = [];

type SessionArea = Pick<chrome.storage.StorageArea, 'get' | 'set'>;

function sessionArea(): SessionArea | null {
  const area = (globalThis as { chrome?: { storage?: { session?: SessionArea } } }).chrome?.storage?.session;
  return area && typeof area.get === 'function' && typeof area.set === 'function' ? area : null;
}

function appendTombstone(list: string[], txId: string): string[] {
  return [...list.filter((id) => id !== txId), txId].slice(-DROP_CLAIM_TOMBSTONES);
}

async function readTombstones(area: SessionArea): Promise<string[]> {
  const stored = (await area.get(DROP_CLAIM_TOMBSTONE_KEY))?.[DROP_CLAIM_TOMBSTONE_KEY];
  return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
}

/**
 * Remember `txId` as a prepared claim, in memory and in chrome.storage.session. Throws when
 * session storage cannot be written: the prepare then fails rather than leave an id that could
 * fall back to the ordinary signing path after a worker restart.
 */
async function rememberPreparedClaim(txId: string): Promise<void> {
  const kept = appendTombstone(memoryTombstones, txId);
  memoryTombstones.splice(0, memoryTombstones.length, ...kept);
  const area = sessionArea();
  if (!area) throw new Error('Session storage is not available');
  await area.set({ [DROP_CLAIM_TOMBSTONE_KEY]: appendTombstone(await readTombstones(area), txId) });
}

/** Whether `txId` was ever prepared as a claim (this worker's memory or session storage). */
export async function isPreparedDropClaim(txId: string): Promise<boolean> {
  const id = String(txId).toLowerCase();
  if (memoryTombstones.includes(id)) return true;
  const area = sessionArea();
  if (!area) return false;
  try {
    return (await readTombstones(area)).includes(id);
  } catch {
    // Unreadable: this worker's own memory was asked above; nothing more is known.
    return false;
  }
}

/**
 * Register the verified claim `txId` of `walletId` (replacing any earlier record) and remember
 * its id for good. Rejects, registering nothing, when the id cannot be remembered.
 */
export async function registerDropClaimSigning(input: DropClaimSigningInput, now = Date.now()): Promise<void> {
  await rememberPreparedClaim(input.txId.toLowerCase());
  record = {
    walletId: input.walletId,
    txId: input.txId.toLowerCase(),
    walletInputs: [...input.walletInputs],
    foreignInputRefs: new Set([...input.foreignInputRefs].map((ref) => ref.toLowerCase())),
    // A copy: a later change to the store's key set must not change what was verified.
    keys: structuredClone(input.keys),
    expiresAt: now + DROP_CLAIM_SIGN_TTL_MS,
  };
}

/** The record for exactly this wallet and transaction, without using it up; null for none. */
export function peekDropClaimSigning(walletId: number, txId: string, now = Date.now()): DropClaimSigning | null {
  if (!record) return null;
  if (now >= record.expiresAt) {
    record = null;
    return null;
  }
  return record.walletId === walletId && record.txId === String(txId).toLowerCase() ? record : null;
}

/** As peekDropClaimSigning; a matching record is gone afterwards. */
export function consumeDropClaimSigning(walletId: number, txId: string, now = Date.now()): DropClaimSigning | null {
  const found = peekDropClaimSigning(walletId, txId, now);
  if (found) record = null;
  return found;
}

/** Drop the live record (logout, lock, wallet switch). The remembered ids stay. */
export function clearDropClaimSigning(): void {
  record = null;
}

/** Tests only: what a worker restart loses (the record and the in-memory ids). */
export function forgetDropClaimMemory(): void {
  record = null;
  memoryTombstones.length = 0;
}

/**
 * Whether `tx` spends exactly the record's inputs (its wallet inputs and its foreign ones, each
 * once) and nothing as collateral or by reference. Bound by the id already; checked again so
 * the witness plan can never meet an input that was not verified.
 */
export function spendsExactlyVerifiedInputs(found: DropClaimSigning, tx: Cardano.Tx): boolean {
  const verified = new Set([...found.walletInputs.map(([txIn]) => outputRef(txIn)), ...found.foreignInputRefs]);
  const inputs = (tx.body.inputs ?? []).map(outputRef);
  return inputs.length === verified.size
    && new Set(inputs).size === inputs.length
    && inputs.every((ref) => verified.has(ref))
    && (tx.body.collaterals ?? []).length === 0
    && (tx.body.referenceInputs ?? []).length === 0;
}
