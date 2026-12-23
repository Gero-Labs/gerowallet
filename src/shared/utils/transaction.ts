export const SLOTS_PER_EPOCH = 432000;
export const DEFAULT_TX_TTL_SLOTS = 3600;

/** One Cardano slot, on every network the wallet has (`slotTiming` in utils/networks.ts). */
const SLOT_MS = 1_000;
/**
 * The smallest `time` read as Unix MILLISECONDS (1973). Anything below is seconds, a test's
 * placeholder or junk, and is not used: counting from it would put a bound decades away.
 */
const MIN_TIP_TIME_MS = 100_000_000_000;

/** The part of a tip a validity bound is counted from: its slot, and the time of its block (ms). */
export interface TipForValidity {
  slot?: number | string;
  time?: number;
}

/**
 * The chain's slot NOW, from a tip the wallet holds and the clock.
 *
 * `networkStore.tip` is not always the chain's tip. After a login or a wallet switch it is the
 * wallet's own last sync checkpoint (walletManager seeds it, so the header has a tip to show),
 * and it stays that until Gero Sync sends the next block: measured at two minutes, and four on a
 * slow block. For a wallet that was quiet for a week the checkpoint is a week old, and a
 * transaction whose validity is counted from it has expired before it is signed. The node then
 * refuses it as "outside of its validity interval" (seen on mainnet, 2026-12-21: bound 205711209,
 * ledger at 206315340).
 *
 * A slot is one second, and the tip carries the time of its block, so the slot now is the tip's
 * slot plus the seconds since. Never LESS than the tip's own slot: with a clock that runs behind,
 * a tip with no usable time, or a tip from a moment ago, the answer is the tip's slot, as before.
 */
export function currentSlotFrom(tip: TipForValidity, now: number = Date.now()): number {
  const slot = Number(tip.slot);
  const time = Number(tip.time);
  if (!Number.isFinite(time) || time < MIN_TIP_TIME_MS || !Number.isFinite(now)) return slot;
  const elapsed = Math.floor((now - time) / SLOT_MS);
  return elapsed > 0 ? slot + elapsed : slot;
}

/**
 * The chain's slot at the time `atMs`, counted from a tip that carries the time of its block, or
 * undefined when the tip cannot tell it: no tip, no whole slot, or no usable time.
 *
 * For a bound that must never be guessed. `currentSlotFrom` answers the tip's own slot when the
 * tip has no usable time, and every `setTip` stores `time: undefined` for a block that came
 * without one. That is right for "an hour from the slot now", and wrong for the END of a validity
 * counted to a moment and handed to someone else to submit: a transaction that ends at the tip's
 * own slot has expired before it is signed.
 */
export function slotAtFrom(tip: TipForValidity | null | undefined, atMs: number): number | undefined {
  if (!tip || tip.slot === undefined || tip.slot === null) return undefined;
  const slot = typeof tip.slot === 'string' && !tip.slot.trim() ? Number.NaN : Number(tip.slot);
  const time = Number(tip.time);
  if (!Number.isSafeInteger(slot) || tip.time === undefined || !Number.isFinite(time) || time < MIN_TIP_TIME_MS
    || !Number.isFinite(atMs)) return undefined;
  return slot + Math.floor((atMs - time) / SLOT_MS);
}

/**
 * The last slot a transaction built now is valid in: the usual hour from the slot now
 * (`currentSlotFrom`, not the tip's own slot), or `cap` when the caller allows less.
 */
export function txExpirySlot(tip: TipForValidity, cap?: number, now: number = Date.now()): number {
  return Math.min(currentSlotFrom(tip, now) + DEFAULT_TX_TTL_SLOTS, cap ?? Infinity);
}

/**
 * The slot `ms` from now, counted from the slot now (`currentSlotFrom`): the validity end of a
 * transaction that should live for a chosen time instead of the usual hour.
 */
export function slotAfter(tip: TipForValidity, ms: number, now: number = Date.now()): number {
  return currentSlotFrom(tip, now) + Math.ceil(ms / SLOT_MS);
}

export function getTransactionEpoch(txInfo: { epoch?: number | null; slot?: number | null; block_height?: number | null }): number | null {
    const epochLengthInSlots = SLOTS_PER_EPOCH;
    const epochLengthInBlocks = 21600;

    // Method 1: Direct epoch field (if available)
    if (txInfo.epoch) {
      return txInfo.epoch;
    }
    
    // Method 2: Calculate from slot
    if (txInfo.slot) {
      return Math.floor(txInfo.slot / epochLengthInSlots);
    }
    
    // Method 3: Calculate from block height
    if (txInfo.block_height) {
      return Math.floor(txInfo.block_height / epochLengthInBlocks);
    }
    return null; // Return null if no epoch-related data is available
  }
