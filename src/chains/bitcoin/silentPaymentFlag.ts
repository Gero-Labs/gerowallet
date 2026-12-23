/**
 * `isBtcSilentPaymentsEnabled` as the worker reads it: from the mirror the pages keep in the
 * extension-origin private store (featureFlagMirror.ts), which no content script can write.
 *
 * It only narrows: off, unreadable or not loaded yet, the worker neither turns receiving on nor
 * sends a scan key in the SUBSCRIBE. Sending to a silent payment address and spending outputs
 * already found never read it, so turning it off strands no coin.
 */
import { readFeatureFlagMirror } from '@/shared/utils/featureFlagMirror';

export const SILENT_PAYMENTS_FLAG = 'isBtcSilentPaymentsEnabled';

/** The worker's answer when silent payment receiving is not offered (flag off). */
export const SILENT_PAYMENTS_UNAVAILABLE = 'SILENT_PAYMENTS_UNAVAILABLE';

export async function silentPaymentsReceiveOffered(): Promise<boolean> {
  try {
    return (await readFeatureFlagMirror())[SILENT_PAYMENTS_FLAG] === true;
  } catch {
    return false;
  }
}

/**
 * How far back a "received since" date may start the scan (user decision 2b, 2026-12-21): 30 days,
 * the same as gero-sync's `max-catch-up-blocks` (4320 blocks at 10 minutes).
 */
export const SILENT_PAYMENT_MAX_LOOKBACK_DAYS = 30;
const BLOCK_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Blocks below the tip a scan starts at when receiving is turned on "now" (a payment just mined is found). */
export const SILENT_PAYMENT_BIRTHDAY_MARGIN = 6;

/** Whether a "received since" time is further back than the scan can start. */
export function silentPaymentSincePastCap(sinceMs: number, nowMs: number): boolean {
  return nowMs - sinceMs > SILENT_PAYMENT_MAX_LOOKBACK_DAYS * DAY_MS;
}

/**
 * The first height to scan for a "received since" time (null: now), estimated at 10 minutes a
 * block and capped at {@link SILENT_PAYMENT_MAX_LOOKBACK_DAYS} below the tip.
 */
export function silentPaymentBirthday(tipHeight: number, nowMs: number, sinceMs: number | null): number {
  const capBlocks = Math.ceil((SILENT_PAYMENT_MAX_LOOKBACK_DAYS * DAY_MS) / BLOCK_MS);
  const back = sinceMs === null ? 0 : Math.ceil(Math.max(0, nowMs - sinceMs) / BLOCK_MS);
  return Math.max(0, tipHeight - Math.min(capBlocks, Math.max(SILENT_PAYMENT_BIRTHDAY_MARGIN, back)));
}
