// A transaction's validity bound is counted from the slot NOW, not from whatever tip the store
// holds. The store's tip can be the wallet's last sync checkpoint for minutes after a login, and
// a bound counted from a week-old checkpoint has passed before the transaction is signed.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TX_TTL_SLOTS, currentSlotFrom, slotAtFrom, txExpirySlot } from './transaction';

// Mainnet, 2026-12-21: what the wallet held and what the node answered.
const CHECKPOINT = { slot: 205_707_609, time: 1_797_273_900_000 }; // 2026-12-14 18:45:00 UTC
const LEDGER_SLOT = 206_315_340; // "currentSlot" in the node's refusal
const SHELLEY_MAINNET_MS = 1_591_566_291_000; // slot 0 of this numbering
const nowAtSlot = (slot: number) => SHELLEY_MAINNET_MS + slot * 1_000;

describe('currentSlotFrom', () => {
  it('is the tip\'s own slot for a tip from this moment', () => {
    expect(currentSlotFrom(CHECKPOINT, CHECKPOINT.time)).toBe(CHECKPOINT.slot);
  });

  it('adds the seconds since the tip\'s block, one slot each', () => {
    expect(currentSlotFrom(CHECKPOINT, CHECKPOINT.time + 20_000)).toBe(CHECKPOINT.slot + 20);
    // Whole slots only: 999 ms into the next one is still this one.
    expect(currentSlotFrom(CHECKPOINT, CHECKPOINT.time + 20_999)).toBe(CHECKPOINT.slot + 20);
  });

  it('finds the chain\'s slot from a checkpoint that is a week old', () => {
    expect(currentSlotFrom(CHECKPOINT, nowAtSlot(LEDGER_SLOT))).toBe(LEDGER_SLOT);
  });

  it('never goes below the tip\'s slot when the clock runs behind', () => {
    expect(currentSlotFrom(CHECKPOINT, CHECKPOINT.time - 3_600_000)).toBe(CHECKPOINT.slot);
  });

  it.each([
    ['no time', { slot: 1_000 }],
    ['a time in seconds', { slot: 1_000, time: 1_797_273_900 }],
    ['a placeholder time', { slot: 1_000, time: 1 }],
    ['a time that is not a number', { slot: 1_000, time: Number.NaN }],
  ])('keeps the tip\'s slot for a tip with %s', (_label, tip) => {
    expect(currentSlotFrom(tip, nowAtSlot(LEDGER_SLOT))).toBe(1_000);
  });

  it('reads a slot written as text', () => {
    expect(currentSlotFrom({ slot: '205707609', time: CHECKPOINT.time }, CHECKPOINT.time + 5_000)).toBe(205_707_614);
  });

  it('keeps the tip\'s slot when the clock cannot be read', () => {
    expect(currentSlotFrom(CHECKPOINT, Number.NaN)).toBe(CHECKPOINT.slot);
  });
});

describe('txExpirySlot', () => {
  it('is an hour from the tip for a tip from this moment, as before', () => {
    expect(txExpirySlot(CHECKPOINT, undefined, CHECKPOINT.time)).toBe(CHECKPOINT.slot + DEFAULT_TX_TTL_SLOTS);
  });

  it('is still ahead of the chain when the tip is a week-old checkpoint', () => {
    // What the wallet built on 2026-12-21, and why the node refused it.
    const before = CHECKPOINT.slot + DEFAULT_TX_TTL_SLOTS;
    expect(before).toBe(205_711_209);
    expect(before).toBeLessThan(LEDGER_SLOT);

    const bound = txExpirySlot(CHECKPOINT, undefined, nowAtSlot(LEDGER_SLOT));
    expect(bound).toBe(LEDGER_SLOT + DEFAULT_TX_TTL_SLOTS);
    expect(bound).toBeGreaterThan(LEDGER_SLOT);
  });

  it('never allows more than the caller\'s cap, and the cap never extends it', () => {
    const now = CHECKPOINT.time;
    expect(txExpirySlot(CHECKPOINT, CHECKPOINT.slot + 600, now)).toBe(CHECKPOINT.slot + 600);
    expect(txExpirySlot(CHECKPOINT, CHECKPOINT.slot + 99_999, now)).toBe(CHECKPOINT.slot + DEFAULT_TX_TTL_SLOTS);
  });

  it('reads the clock when it is given no time', () => {
    const fresh = { slot: 500, time: Date.now() };
    const bound = txExpirySlot(fresh);
    expect(bound).toBeGreaterThanOrEqual(500 + DEFAULT_TX_TTL_SLOTS);
    expect(bound).toBeLessThan(500 + DEFAULT_TX_TTL_SLOTS + 60);
  });
});

describe('who counts a validity bound', () => {
  const read = (file: string) => readFileSync(resolve(__dirname, '..', file), 'utf8');

  it('the transaction builder and the pool signer both go through txExpirySlot', () => {
    expect(read('utils/builder.ts')).toContain('invalidHereafter: Cardano.Slot(txExpirySlot(tip, invalidHereafter))');
    expect(read('composables/usePoolSigning.ts')).toContain('invalidHereafter: Cardano.Slot(txExpirySlot(tip))');
  });

  it('neither adds an hour to the tip\'s own slot any more', () => {
    for (const file of ['utils/builder.ts', 'composables/usePoolSigning.ts']) {
      expect(read(file)).not.toMatch(/Number\(tip\.slot\)\s*\+/);
    }
  });
});

// `currentSlotFrom` answers the tip's own slot when the tip carries no usable time. That is right
// for "an hour from now", and wrong for the END of a validity that someone else will submit: a
// bound at the tip's own slot has passed before the transaction is signed.
describe('the slot at a time, for a bound that must never be guessed', () => {
  const tip = { slot: 1_000, time: 1_800_000_000_000 };

  it('counts whole slots from the time of the tip\'s block, forward and back', () => {
    expect(slotAtFrom(tip, tip.time)).toBe(1_000);
    expect(slotAtFrom(tip, tip.time + 30_999)).toBe(1_030);
    expect(slotAtFrom(tip, tip.time - 2_000)).toBe(998);
    expect(slotAtFrom({ slot: '1000', time: tip.time }, tip.time + 5_000)).toBe(1_005);
  });

  it.each([
    ['no tip', null],
    ['no tip at all', undefined],
    ['a tip with no time', { slot: 1_000 }],
    ['a tip whose time is undefined', { slot: 1_000, time: undefined }],
    ['a time in seconds', { slot: 1_000, time: 1_800_000_000 }],
    ['a time that is no number', { slot: 1_000, time: Number.NaN }],
    ['a tip with no slot', { time: 1_800_000_000_000 }],
    ['a slot that is no whole number', { slot: 10.5, time: 1_800_000_000_000 }],
    ['a slot that is no number', { slot: 'tip', time: 1_800_000_000_000 }],
  ])('answers nothing for %s', (_what, bad) => {
    expect(slotAtFrom(bad as never, 1_800_000_030_000)).toBeUndefined();
  });

  it('answers nothing when asked about a time that is no number', () => {
    expect(slotAtFrom(tip, Number.NaN)).toBeUndefined();
  });
});
