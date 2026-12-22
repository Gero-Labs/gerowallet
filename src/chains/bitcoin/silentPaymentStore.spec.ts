import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { resetPrivateStoreForTest, getPrivate, setPrivate } from '@/utils/privateStore';
import {
  MAX_FOUND_OUTPUTS, applySilentPaymentOutputs, disableSilentPayments, enableSilentPayments, foundSilentPaymentAddresses, foundSilentPaymentTweaks,
  lowerSilentPaymentCursor, readSilentPaymentState, silentPaymentAddressOfState, subscribeFieldOf,
} from './silentPaymentStore';
import { bytesToHex, publicKeyOf, silentPaymentSpendKey } from './silentPayments';

bitcoin.initEccLib(ecc);
const { Buffer: NodeBuffer } = createRequire(import.meta.url)('node:buffer') as typeof import('node:buffer');

// The private store keeps its data between tests: each test takes a wallet of its own
let WALLET = 0;
const scan = new Uint8Array(32).fill(3);
const spend = new Uint8Array(32).fill(4);

function wireOutput(tweakByte: number, vout = 0) {
  const tweak = new Uint8Array(32).fill(tweakByte);
  const outputKey = ecc.pointFromScalar(silentPaymentSpendKey(spend, tweak), true)!.slice(1);
  const address = bitcoin.address.fromOutputScript(
    NodeBuffer.concat([NodeBuffer.from([0x51, 0x20]), NodeBuffer.from(outputKey)]),
    bitcoin.networks.testnet,
  );
  return {
    txid: 'ab'.repeat(32), vout, value: 1000, address, output_key: bytesToHex(outputKey), tweak: bytesToHex(tweak),
    label: null, block_height: 120, block_hash: 'cd'.repeat(32),
  };
}

beforeEach(() => {
  resetPrivateStoreForTest();
  WALLET++;
});

describe('silent payment store', () => {
  it('keeps the scan key in the private store and builds the SUBSCRIBE field from it', async () => {
    const state = await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(spend) }, 100);
    expect(state.scannedTo).toBe(99);
    expect(subscribeFieldOf(state)).toEqual({ scan_key: bytesToHex(scan), spend_pub_key: bytesToHex(publicKeyOf(spend)), birthday: 100, scanned_to: 99 });
    expect(silentPaymentAddressOfState(state).startsWith('tsp1')).toBe(true);
    expect(await getPrivate(`btcSilentPayments:${WALLET}`)).toEqual(state);
  });

  it('stores outputs whose tweak checks out, moves the cursor, and watches their address', async () => {
    await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(spend) }, 100);
    const out = wireOutput(9);
    const applied = await applySilentPaymentOutputs(WALLET, { outputs: [out, out], scanned_to: { height: 130, hash: 'ee'.repeat(32) } });
    expect(applied.added).toHaveLength(1);
    expect(applied.refused).toBe(0);
    expect(await foundSilentPaymentAddresses(WALLET)).toEqual([out.address]);
    expect(await foundSilentPaymentTweaks(WALLET)).toEqual({ [out.address]: out.tweak });
    expect((await readSilentPaymentState(WALLET))?.scannedTo).toBe(130);
    // The same frame again adds nothing
    expect((await applySilentPaymentOutputs(WALLET, { outputs: [out], scanned_to: { height: 130 } })).added).toHaveLength(0);
  });

  it('refuses an output whose tweak does not give its key, or whose address is not that key', async () => {
    await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(spend) }, 100);
    const good = wireOutput(9);
    const wrongTweak = { ...wireOutput(9), tweak: bytesToHex(new Uint8Array(32).fill(8)) };
    const wrongAddress = { ...wireOutput(10, 1), address: good.address };
    const applied = await applySilentPaymentOutputs(WALLET, { outputs: [wrongTweak, wrongAddress], scanned_to: { height: 130 } });
    expect(applied.added).toHaveLength(0);
    expect(applied.refused).toBe(2);
    // A refused output keeps the cursor where it was: those blocks are read again
    expect((await readSilentPaymentState(WALLET))?.scannedTo).toBe(99);
  });

  it('lowers the cursor on a rollback, never below the birthday', async () => {
    await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(spend) }, 100);
    await applySilentPaymentOutputs(WALLET, { outputs: [], scanned_to: { height: 150 } });
    await lowerSilentPaymentCursor(WALLET, 140);
    expect((await readSilentPaymentState(WALLET))?.scannedTo).toBe(140);
    await lowerSilentPaymentCursor(WALLET, 10);
    expect((await readSilentPaymentState(WALLET))?.scannedTo).toBe(99);
    await lowerSilentPaymentCursor(WALLET, 145);
    expect((await readSilentPaymentState(WALLET))?.scannedTo).toBe(99);
  });

  it('keeps found outputs, and their tweaks, when receiving is turned off and on again', async () => {
    const keys = { scan, spendPublicKey: publicKeyOf(spend) };
    await enableSilentPayments(WALLET, 'Testnet', keys, 100);
    const out = wireOutput(9);
    await applySilentPaymentOutputs(WALLET, { outputs: [out], scanned_to: { height: 130 } });
    await disableSilentPayments(WALLET);
    await enableSilentPayments(WALLET, 'Testnet', keys, 500);
    expect(await foundSilentPaymentTweaks(WALLET)).toEqual({ [out.address]: out.tweak });
    expect(await foundSilentPaymentAddresses(WALLET)).toEqual([out.address]);
  });

  it('drops outputs the keys turned on cannot spend', async () => {
    await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(spend) }, 100);
    await applySilentPaymentOutputs(WALLET, { outputs: [wireOutput(9)], scanned_to: { height: 130 } });
    await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(new Uint8Array(32).fill(5)) }, 100);
    expect(await foundSilentPaymentAddresses(WALLET)).toEqual([]);
  });

  it('drops outputs found above a rollback height, so the rescan finds them again or not at all', async () => {
    await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(spend) }, 100);
    const kept = wireOutput(9);
    const reorged = { ...wireOutput(10, 1), block_height: 145 };
    await applySilentPaymentOutputs(WALLET, { outputs: [kept, reorged], scanned_to: { height: 150 } });
    await lowerSilentPaymentCursor(WALLET, 140);
    expect(await foundSilentPaymentAddresses(WALLET)).toEqual([kept.address]);
    expect((await applySilentPaymentOutputs(WALLET, { outputs: [reorged], scanned_to: { height: 150 } })).added).toHaveLength(1);
  });

  it('holds the cursor when the store is full, so no payment is skipped for good', async () => {
    await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(spend) }, 100);
    const filler = { ...wireOutput(9), txid: 'ef'.repeat(32), tweak: '01'.repeat(32), height: 110, outputKey: '02'.repeat(32), blockHash: 'cd'.repeat(32) };
    await setPrivate(`btcSilentPayments:${WALLET}:outputs`, Array.from({ length: MAX_FOUND_OUTPUTS }, (_, vout) => ({ ...filler, vout })));
    const applied = await applySilentPaymentOutputs(WALLET, { outputs: [wireOutput(9)], scanned_to: { height: 130 } });
    expect(applied.added).toHaveLength(0);
    expect(applied.full).toBe(true);
    expect((await readSilentPaymentState(WALLET))?.scannedTo).toBe(99);
  });

  it('asks for the last blocks again, never below the birthday, and keeps its own cursor', async () => {
    await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(spend) }, 100);
    const asked = async () => subscribeFieldOf((await readSilentPaymentState(WALLET))!).scanned_to;
    await applySilentPaymentOutputs(WALLET, { outputs: [], scanned_to: { height: 102 } });
    expect(await asked()).toBe(99);
    await applySilentPaymentOutputs(WALLET, { outputs: [], scanned_to: { height: 150 } });
    expect(await asked()).toBe(144);
    await applySilentPaymentOutputs(WALLET, { outputs: [], scanned_to: { height: 146 } });
    expect((await readSilentPaymentState(WALLET))?.scannedTo).toBe(150);
  });

  it('takes the new block of an output that was mined again', async () => {
    await enableSilentPayments(WALLET, 'Testnet', { scan, spendPublicKey: publicKeyOf(spend) }, 100);
    const orphaned = { ...wireOutput(9), block_height: 149, block_hash: 'cd'.repeat(32) };
    await applySilentPaymentOutputs(WALLET, { outputs: [orphaned], scanned_to: { height: 150 } });
    const again = await applySilentPaymentOutputs(WALLET, { outputs: [{ ...orphaned, block_height: 147, block_hash: 'ef'.repeat(32) }], scanned_to: { height: 151 } });
    expect(again.added).toHaveLength(0);
    // Its block is under the rollback height, so it stays
    await lowerSilentPaymentCursor(WALLET, 148);
    expect(await foundSilentPaymentAddresses(WALLET)).toEqual([orphaned.address]);
  });

  it('changes nothing for a wallet with receiving off', async () => {
    const applied = await applySilentPaymentOutputs(WALLET, { outputs: [wireOutput(9)], scanned_to: { height: 130 } });
    expect(applied.added).toHaveLength(0);
    expect(await foundSilentPaymentAddresses(WALLET)).toEqual([]);
  });
});

describe('silent payment birthday (user decision 2b)', () => {
  it('starts a few blocks below the tip by default, at a chosen date, and never past 30 days', async () => {
    const { silentPaymentBirthday, silentPaymentSincePastCap } = await import('./silentPaymentFlag');
    const now = Date.UTC(2026, 11, 21);
    const day = 24 * 60 * 60 * 1000;
    expect(silentPaymentBirthday(900_000, now, null)).toBe(899_994);
    expect(silentPaymentBirthday(900_000, now, now - day)).toBe(900_000 - 144);
    expect(silentPaymentBirthday(900_000, now, now - 365 * day)).toBe(900_000 - 4320);
    expect(silentPaymentSincePastCap(now - 31 * day, now)).toBe(true);
    expect(silentPaymentSincePastCap(now - 29 * day, now)).toBe(false);
  });
});
