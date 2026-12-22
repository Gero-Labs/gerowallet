/**
 * The worker's record of a wallet's BIP-352 silent payment receiving: its scan key, spend public
 * key, birthday and scan cursor, and the outputs gero-sync found for it (gero-sync
 * docs/bitcoin-wire.md, "Silent Payments").
 *
 * OX Agent: the scan key is a secret (whoever holds it sees every payment to the address). It lives
 * in the extension's private store only, never chrome.storage.local, a page, a broadcast or a log;
 * the worker hands it to the SUBSCRIBE and nowhere else. A found output is kept only when its tweak
 * gives its output key from the wallet's own spend key and its address is that key's: gero-sync is
 * not trusted to say what the wallet can spend.
 */

import * as bitcoin from 'bitcoinjs-lib';
import { getPrivate, removePrivate, setPrivate } from '@/utils/privateStore';
import { getBitcoinNetwork } from './bitcoinPsbtBuilder';
import { silentPaymentOutputsKey as outputsKey, silentPaymentStateKey as stateKey } from './silentPaymentStorage';
import { bytesToHex, encodeSilentPaymentAddress, hexToBytes, publicKeyOf, verifyFoundOutput } from './silentPayments';
import { taprootScriptOf } from './silentPaymentPsbt';

export interface SilentPaymentState {
  network: string;
  /** b_scan, 64 hex. Secret */
  scanKey: string;
  /** B_spend, 66 hex */
  spendPubKey: string;
  /** No payment below this height */
  birthday: number;
  /** Every match up to this height is in the outputs record */
  scannedTo: number;
}

export interface FoundSilentPayment {
  txid: string;
  vout: number;
  value: number;
  address: string;
  outputKey: string;
  tweak: string;
  label: number | null;
  height: number;
  blockHash: string;
}

/** What the SUBSCRIBE carries (wire names). */
export interface SilentPaymentSubscribeField {
  scan_key: string;
  spend_pub_key: string;
  birthday: number;
  scanned_to: number;
}

const HEX32 = /^[0-9a-f]{64}$/;
const HEX33 = /^0[23][0-9a-f]{64}$/;
/** More outputs than this are not kept (a hostile server could otherwise grow the record forever). */
export const MAX_FOUND_OUTPUTS = 5000;


const isHeight = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

function readState(value: unknown): SilentPaymentState | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Partial<Record<keyof SilentPaymentState, unknown>>;
  if (typeof s.network !== 'string' || typeof s.scanKey !== 'string' || !HEX32.test(s.scanKey)) return null;
  if (typeof s.spendPubKey !== 'string' || !HEX33.test(s.spendPubKey)) return null;
  if (!isHeight(s.birthday) || !isHeight(s.scannedTo)) return null;
  return { network: s.network, scanKey: s.scanKey, spendPubKey: s.spendPubKey, birthday: s.birthday, scannedTo: s.scannedTo };
}

/** Writes per wallet run one after another, so a frame never overwrites another's outputs. */
const queues = new Map<number, Promise<unknown>>();
function serial<T>(walletId: number, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(walletId) ?? Promise.resolve()).then(task, task);
  queues.set(walletId, run.catch(() => undefined));
  return run;
}

export async function readSilentPaymentState(walletId: number): Promise<SilentPaymentState | null> {
  return readState(await getPrivate(stateKey(walletId)));
}

export async function readFoundSilentPayments(walletId: number): Promise<FoundSilentPayment[]> {
  const value = await getPrivate<FoundSilentPayment[]>(outputsKey(walletId));
  return Array.isArray(value) ? value : [];
}

/** The receiving address of a stored state. */
export function silentPaymentAddressOfState(state: SilentPaymentState): string {
  return encodeSilentPaymentAddress(publicKeyOf(hexToBytes(state.scanKey)), hexToBytes(state.spendPubKey), state.network);
}

/**
 * Turns receiving on: stores the keys with the birthday as the first height to scan. Turning it on
 * again with the same keys keeps the cursor. Found outputs these keys can spend are never removed
 * here (turning receiving off and on again must not lose their tweaks); one they cannot spend, left
 * by other keys or another network, is dropped.
 */
export function enableSilentPayments(
  walletId: number,
  network: string,
  keys: { scan: Uint8Array; spendPublicKey: Uint8Array },
  birthday: number,
): Promise<SilentPaymentState> {
  return serial(walletId, async () => {
    if (!isHeight(birthday)) throw new Error('Invalid birthday');
    const scanKey = bytesToHex(keys.scan);
    const spendPubKey = bytesToHex(keys.spendPublicKey);
    const existing = readState(await getPrivate(stateKey(walletId)));
    if (existing && existing.scanKey === scanKey && existing.spendPubKey === spendPubKey && existing.network === network) {
      return existing;
    }
    const state: SilentPaymentState = { network, scanKey, spendPubKey, birthday, scannedTo: Math.max(0, birthday - 1) };
    await setPrivate(stateKey(walletId), state);
    const held = await readFoundSilentPayments(walletId);
    const kept = held.filter((o) => o.address === taprootAddress(o.outputKey, network)
      && verifyFoundOutput(keys.spendPublicKey, hexToBytes(o.tweak), hexToBytes(o.outputKey)));
    if (kept.length !== held.length) await setPrivate(outputsKey(walletId), kept);
    return state;
  });
}

export function disableSilentPayments(walletId: number): Promise<void> {
  return serial(walletId, async () => {
    await removePrivate(stateKey(walletId));
  });
}

/**
 * Blocks under the cursor a new subscription reads again. gero-sync sees a reorg only within one
 * connection, so a payment mined again at or below the cursor while the wallet was away would
 * otherwise never be found.
 */
export const RESCAN_BLOCKS = 6;

/** The SUBSCRIBE field for a stored state. The stored cursor itself stays. */
export function subscribeFieldOf(state: SilentPaymentState): SilentPaymentSubscribeField {
  const scannedTo = Math.max(0, Math.min(state.scannedTo, Math.max(state.birthday - 1, state.scannedTo - RESCAN_BLOCKS)));
  return { scan_key: state.scanKey, spend_pub_key: state.spendPubKey, birthday: state.birthday, scanned_to: scannedTo };
}

/** The address of a Taproot output key on `network`. */
function taprootAddress(outputKey: string, network: string): string {
  return bitcoin.address.fromOutputScript(taprootScriptOf(hexToBytes(outputKey)), getBitcoinNetwork(network));
}

/** One wire output, checked; null when anything about it is wrong. */
export function checkFoundOutput(raw: unknown, state: SilentPaymentState): FoundSilentPayment | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Partial<Record<'txid' | 'vout' | 'value' | 'address' | 'output_key' | 'tweak' | 'label' | 'block_height' | 'block_hash', unknown>>;
  const txid = typeof o.txid === 'string' ? o.txid.toLowerCase() : '';
  const outputKey = typeof o.output_key === 'string' ? o.output_key.toLowerCase() : '';
  const tweak = typeof o.tweak === 'string' ? o.tweak.toLowerCase() : '';
  const blockHash = typeof o.block_hash === 'string' ? o.block_hash.toLowerCase() : '';
  if (!HEX32.test(txid) || !HEX32.test(outputKey) || !HEX32.test(tweak) || !HEX32.test(blockHash)) return null;
  if (!isHeight(o.vout) || o.vout > 0xffffffff || !isHeight(o.value) || !isHeight(o.block_height)) return null;
  if (o.label !== null && o.label !== 0) return null;
  if (!verifyFoundOutput(hexToBytes(state.spendPubKey), hexToBytes(tweak), hexToBytes(outputKey))) return null;
  const address = taprootAddress(outputKey, state.network);
  if (o.address !== address) return null;
  return { txid, vout: o.vout, value: o.value, address, outputKey, tweak, label: o.label === 0 ? 0 : null, height: o.block_height, blockHash };
}

export interface AppliedSilentPayments {
  /** Outputs not held before */
  added: FoundSilentPayment[];
  /** Outputs the frame carried that did not check out */
  refused: number;
  /** The store held MAX_FOUND_OUTPUTS, so some outputs were not kept (and the cursor did not move) */
  full: boolean;
  /** Every found address, to watch */
  addresses: string[];
}

/**
 * Stores an SP_OUTPUTS frame: the outputs that check out, then the cursor (only forward). A frame
 * for keys the wallet no longer holds changes nothing.
 */
export function applySilentPaymentOutputs(walletId: number, frame: Record<string, unknown>): Promise<AppliedSilentPayments> {
  return serial(walletId, async () => {
    const state = readState(await getPrivate(stateKey(walletId)));
    if (!state) return { added: [], refused: 0, full: false, addresses: [] };
    const held = await readFoundSilentPayments(walletId);
    const seen = new Set(held.map((o) => `${o.txid}:${o.vout}`));
    let moved = false;
    const added: FoundSilentPayment[] = [];
    let refused = 0;
    let full = false;
    for (const raw of Array.isArray(frame['outputs']) ? frame['outputs'] : []) {
      const output = checkFoundOutput(raw, state);
      if (!output) {
        refused++;
        continue;
      }
      const id = `${output.txid}:${output.vout}`;
      if (seen.has(id)) {
        // Mined again in another block: a rollback drops outputs by the height kept here
        const at = held.findIndex((o) => o.txid === output.txid && o.vout === output.vout);
        if (at >= 0 && held[at].blockHash !== output.blockHash) {
          held[at] = { ...held[at], height: output.height, blockHash: output.blockHash };
          moved = true;
        }
        continue;
      }
      if (held.length + added.length >= MAX_FOUND_OUTPUTS) {
        full = true;
        continue;
      }
      seen.add(id);
      added.push(output);
    }
    if (added.length || moved) await setPrivate(outputsKey(walletId), [...held, ...added]);
    const scanned = (frame['scanned_to'] as { height?: unknown } | undefined)?.height;
    // A frame with a refused output, or one that did not fit, does not move the cursor: the blocks
    // are read again later, so no payment is skipped for good
    if (refused === 0 && !full && isHeight(scanned) && scanned > state.scannedTo) {
      await setPrivate(stateKey(walletId), { ...state, scannedTo: scanned });
    }
    const addresses = [...new Set([...held, ...added].map((o) => o.address))];
    return { added, refused, full, addresses };
  });
}

/**
 * A ROLLBACK to `height`: blocks above it are scanned again, and outputs found in them are dropped
 * (a payment that is still on the chain is found again by that scan). Never moves the cursor forward.
 */
export function lowerSilentPaymentCursor(walletId: number, height: number): Promise<void> {
  return serial(walletId, async () => {
    if (!isHeight(height)) return;
    const held = await readFoundSilentPayments(walletId);
    const kept = held.filter((o) => o.height <= height);
    if (kept.length !== held.length) await setPrivate(outputsKey(walletId), kept);
    const state = readState(await getPrivate(stateKey(walletId)));
    if (!state || height >= state.scannedTo) return;
    await setPrivate(stateKey(walletId), { ...state, scannedTo: Math.max(height, state.birthday > 0 ? state.birthday - 1 : 0) });
  });
}

/**
 * Found outputs' tweaks by address, for the signer. Read whether or not receiving is still on:
 * turning it off never strands a coin already found.
 */
export async function foundSilentPaymentTweaks(walletId: number): Promise<Record<string, string>> {
  const tweaks: Record<string, string> = {};
  for (const o of await readFoundSilentPayments(walletId)) tweaks[o.address] = o.tweak;
  return tweaks;
}

export async function foundSilentPaymentAddresses(walletId: number): Promise<string[]> {
  return [...new Set((await readFoundSilentPayments(walletId)).map((o) => o.address))];
}
