/**
 * Bitcoin Send from a hardware wallet, in two steps.
 *
 * The device is reachable only from a page (WebUSB / WebHID, Keystone's camera),
 * so the worker cannot sign as it does for a software wallet. Instead:
 *
 * 1. BITCOIN_PREPARE_SEND: the worker builds the PSBT exactly as SEND_BITCOIN
 *    would (same coin selection, small-coin protection and fee limits) and
 *    remembers it here, for this wallet, for a few minutes.
 * 2. The page has the device sign those bytes.
 * 3. BITCOIN_SUBMIT_SEND: the worker broadcasts the signed PSBT only if its
 *    unsigned transaction is byte for byte the one it prepared. A page can
 *    therefore not use this path to broadcast anything the worker did not
 *    build. The slot is used up once the broadcast went through; a failed
 *    broadcast keeps it, so the same signature can be sent again.
 *
 * State lives in worker memory only: one slot, replaced by every prepare.
 */

import * as bitcoin from 'bitcoinjs-lib';
import { WalletType } from '@/models/types';
import { assertApprovedPsbt } from './psbtApproval';
import { finalizePsbt, getBitcoinNetwork } from './bitcoinPsbtBuilder';

export const PREPARED_SEND_TTL_MS = 10 * 60_000;

export const PREPARED_SEND_MISSING_ERROR = 'This send expired or was already sent. Start it again.';

const HARDWARE_TYPES: readonly string[] = [WalletType.Ledger, WalletType.Trezor, WalletType.Keystone];

export function isBitcoinHardwareType(type: string | undefined): boolean {
  return !!type && HARDWARE_TYPES.includes(type);
}

interface PreparedSend {
  walletId: string;
  psbtHex: string;
  expiresAt: number;
  /** The pending send this one replaces (chrome/bitcoinSpeedUp.ts), if it is a speed up */
  replaces?: string;
  /** A submit of this send is broadcasting now. */
  inFlight?: boolean;
}

let prepared: PreparedSend | null = null;
/** The unsigned transaction of the send a newer prepare replaced, to say so. */
let replaced: { walletId: string; unsignedTx: string } | null = null;

export const PREPARED_SEND_IN_FLIGHT_ERROR = 'This send is already being sent.';

export const PREPARED_SEND_REPLACED_ERROR = 'A newer send replaced this one. Send it again from the newer one.';

const parsePsbt = (value: string, network?: bitcoin.networks.Network) => /^[\da-f]+$/i.test(value)
  ? bitcoin.Psbt.fromHex(value, { network })
  : bitcoin.Psbt.fromBase64(value, { network });

const unsignedTxOf = (psbt: string): string | null => {
  try {
    return parsePsbt(psbt).data.globalMap.unsignedTx.toBuffer().toString('hex');
  } catch {
    return null;
  }
};

/** Remember the PSBT the worker built for this wallet; replaces any earlier one. */
export function rememberPreparedSend(walletId: string, psbtHex: string, now = Date.now(), replaces?: string): void {
  const earlier = prepared && prepared.expiresAt > now ? prepared : null;
  const earlierTx = earlier ? unsignedTxOf(earlier.psbtHex) : null;
  replaced = earlier && earlierTx ? { walletId: earlier.walletId, unsignedTx: earlierTx } : null;
  prepared = { walletId, psbtHex, expiresAt: now + PREPARED_SEND_TTL_MS, ...(replaces && { replaces }) };
}

/**
 * The finalized transaction for a device-signed PSBT, if it is the one prepared
 * for this wallet and still fresh. Marks it in flight, so a second submit
 * cannot broadcast it at the same time; the caller then calls
 * `completePreparedSend` once the broadcast went through, or
 * `releasePreparedSend` when it failed, so the same signature can be retried.
 * A wrong answer from the device leaves the slot as it was.
 */
export function takePreparedSend(
  walletId: string,
  signedPsbt: string,
  network: string,
  now = Date.now(),
): { txHex: string; txId: string; psbtHex: string; replaces?: string } {
  if (typeof signedPsbt !== 'string' || !signedPsbt) throw new Error('No signed transaction');
  const slot = prepared;
  if (!slot || slot.walletId !== walletId || slot.expiresAt <= now) {
    if (slot && slot.expiresAt <= now) prepared = null;
    throw new Error(PREPARED_SEND_MISSING_ERROR);
  }
  try {
    assertApprovedPsbt(slot.psbtHex, signedPsbt);
  } catch (error) {
    if (replaced?.walletId === walletId && replaced.unsignedTx === unsignedTxOf(signedPsbt)) {
      throw new Error(PREPARED_SEND_REPLACED_ERROR);
    }
    throw error;
  }
  if (slot.inFlight) throw new Error(PREPARED_SEND_IN_FLIGHT_ERROR);
  const result = finalizePsbt(parsePsbt(signedPsbt, getBitcoinNetwork(network)));
  slot.inFlight = true;
  return { ...result, psbtHex: slot.psbtHex, ...(slot.replaces && { replaces: slot.replaces }) };
}

/** The broadcast failed: the same signature may be sent again. */
export function releasePreparedSend(psbtHex: string): void {
  if (prepared?.psbtHex === psbtHex) prepared.inFlight = false;
}

/** The prepared send went out: use the slot up, unless a newer prepare already replaced it. */
export function completePreparedSend(psbtHex: string): void {
  if (prepared?.psbtHex === psbtHex) prepared = null;
  replaced = null;
}

/** Drop the slot. */
export function forgetPreparedSend(): void {
  prepared = null;
  replaced = null;
}
