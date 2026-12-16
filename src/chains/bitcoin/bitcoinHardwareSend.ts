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
 *    build, and each prepared send is broadcast at most once.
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
}

let prepared: PreparedSend | null = null;

/** Remember the PSBT the worker built for this wallet; replaces any earlier one. */
export function rememberPreparedSend(walletId: string, psbtHex: string, now = Date.now()): void {
  prepared = { walletId, psbtHex, expiresAt: now + PREPARED_SEND_TTL_MS };
}

/**
 * The finalized transaction for a device-signed PSBT, if it is the one prepared
 * for this wallet and still fresh. Uses the slot up only once the PSBT matches
 * and finalizes, so a wrong or unfinished answer from the device can be retried.
 */
export function takePreparedSend(
  walletId: string,
  signedPsbt: string,
  network: string,
  now = Date.now(),
): { txHex: string; txId: string } {
  const slot = prepared;
  if (!slot || slot.walletId !== walletId || slot.expiresAt <= now) {
    if (slot && slot.expiresAt <= now) prepared = null;
    throw new Error(PREPARED_SEND_MISSING_ERROR);
  }
  if (typeof signedPsbt !== 'string' || !signedPsbt) throw new Error('No signed transaction');
  assertApprovedPsbt(slot.psbtHex, signedPsbt);
  const net = getBitcoinNetwork(network);
  const psbt = /^[\da-f]+$/i.test(signedPsbt)
    ? bitcoin.Psbt.fromHex(signedPsbt, { network: net })
    : bitcoin.Psbt.fromBase64(signedPsbt, { network: net });
  const result = finalizePsbt(psbt);
  prepared = null;
  return result;
}

/** Drop the slot. */
export function forgetPreparedSend(): void {
  prepared = null;
}
