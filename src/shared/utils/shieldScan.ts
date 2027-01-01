import type { TxScanResponse } from '@/models/cardano-shield-types';
import { shieldRiskBadge } from '@/shared/utils/approvalCues';

/**
 * Positions of the outputs that pay the wallet's own addresses, for a Cardano Shield scan: only the
 * wallet can tell change to an address never used before from an address someone else made with its
 * stake key. Pass every output of the transaction, in order. Undefined when there is none.
 */
export function ownOutputPositions(outputs: readonly { isOwn: boolean }[] | undefined): number[] | undefined {
  const own = (outputs ?? []).flatMap((output, index) => (output.isOwn ? [index] : []));
  return own.length > 0 ? own : undefined;
}

export interface ShieldReason {
  /** i18n key of the sentence. */
  key: string;
  params: { share?: number };
}

const REASON_KEYS: ReadonlyMap<unknown, { key: string; needsShare: boolean }> = new Map([
  ['drains_wallet', { key: 'signTx.reason.sendsShare', needsShare: true }],
  ['sends_large_share', { key: 'signTx.reason.sendsShare', needsShare: true }],
  ['sends_collectibles', { key: 'signTx.reason.sendsCollectibles', needsShare: false }],
  ['unproven_own_address', { key: 'signTx.reason.unprovenOwnAddress', needsShare: true }],
  ['unreadable_order', { key: 'signTx.reason.unreadableOrder', needsShare: true }],
  ['receives_little', { key: 'signTx.reason.receivesLittle', needsShare: true }],
  ['receives_nothing', { key: 'signTx.reason.receivesNothing', needsShare: false }],
]);

/**
 * Why Cardano Shield flagged a transaction, as sentences to show. Only for a medium or high score: an
 * ordinary payment also "receives nothing". A code or share this version cannot read is left out, so
 * Shield can add codes first.
 */
export function shieldReasons(scan: { score?: unknown; reasons?: TxScanResponse['reasons'] } | null | undefined): ShieldReason[] {
  if (!scan || !Array.isArray(scan.reasons) || !['medium', 'high'].includes(shieldRiskBadge(scan.score).label)) return [];
  const found = new Map<string, ShieldReason>();
  for (const reason of scan.reasons) {
    const known = REASON_KEYS.get(reason?.code);
    if (!known || found.has(known.key)) continue;
    const share = reason.share;
    if (!known.needsShare) found.set(known.key, { key: known.key, params: {} });
    else if (Number.isInteger(share) && share! > 0 && share! <= 100) found.set(known.key, { key: known.key, params: { share } });
  }
  return [...found.values()];
}

/** What the banner of a high score says: the reasons themselves are in the risk badge's tooltip. */
export function highRiskBannerKey(reasons: readonly ShieldReason[] | undefined): string {
  return reasons?.length ? 'signTx.risk.highReasonsBody' : 'signTx.risk.highTooltip';
}

/**
 * What a high score's tooltip says. The usual text blames the destination or the site, which is not what a
 * reason about the wallet's value found, so with reasons shown it only points at the risk.
 */
export function highRiskTextKey(reasons: readonly ShieldReason[] | undefined): string {
  return reasons?.length ? 'signTx.risk.highReasonsTooltip' : 'signTx.risk.highTooltip';
}
