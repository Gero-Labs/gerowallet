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
// Keyed on the transaction id, never on the message. One slot, held in the worker's memory: a
// new prepare replaces it, a worker restart loses it (the user builds again), and it expires
// after DROP_CLAIM_SIGN_TTL_MS. A record for another wallet or another id is ignored, and the
// ordinary signing path applies (only the wallet's own pages can call SIGN_TX).

import type { Cardano } from '@cardano-sdk/core';
import type { Keys } from '@/models/types';
import { outputRef } from '@/shared/utils/provenInputs';

/** How long a verified claim may wait for its signature. */
export const DROP_CLAIM_SIGN_TTL_MS = 5 * 60_000;

/** The refusal when the claim being signed is not the one that was verified. */
export const DROP_CLAIM_SIGN_REFUSAL_MESSAGE = 'This claim changed after it was checked. Build it again.';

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

/** Register the verified claim `txId` of `walletId`. Replaces any earlier record. */
export function registerDropClaimSigning(input: DropClaimSigningInput, now = Date.now()): void {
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

export function clearDropClaimSigning(): void {
  record = null;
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
