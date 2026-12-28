import { DappScore } from '@/models/cardano-shield-types';
import type { TxDetailsRiskBadge } from '@/shared/components/TransactionDetailsCard.vue';

/**
 * Cardano Shield's score as the badge in the header of the transaction details card, so the verdict
 * is on the first screen of an approval. The score may come back as the numeric enum, its name, or
 * 'unknown' after a failed scan; anything that is not low, medium or high reads as unverified.
 * Colours are CSS variables: the card uses them both as a v-icon colour and as inline CSS.
 */
export function shieldRiskBadge(score: unknown): TxDetailsRiskBadge {
  const name = String(score ?? '').toLowerCase();
  if (score === DappScore.high || name === 'high') return { color: 'var(--g-error)', icon: 'mdi-shield-alert', label: 'high' };
  if (score === DappScore.medium || name === 'medium') return { color: 'var(--g-warning)', icon: 'mdi-shield-half-full', label: 'medium' };
  if (score === DappScore.low || name === 'low') return { color: 'var(--g-success)', icon: 'mdi-shield-check', label: 'low' };
  return { color: 'var(--g-text-3)', icon: 'mdi-shield-outline', label: 'unverified' };
}

/**
 * The parts of an approval summary that warn: the blocking banners (TxApprovalIntents' and the
 * decode-failed one) and every effect row drawn in the warning or error tone, such as a
 * certificate for someone else's stake key, a withdrawal from another account, a vote as the
 * wallet's DRep or a signer the wallet does not hold. Most of those need no acknowledgement, so
 * nothing else stops Sign while they are scrolled out of view.
 */
export const APPROVAL_WARNING_SELECTOR = [
  '.tx-network-banner',
  '[data-testid="tx-decode-failed-banner"]',
  '.tx-intent-row:has(.error--text, .warning--text, .text-error, .text-warning)',
  // A token borrowing a verified name, in an output's asset list (in an effect row it counts too).
  '.tx-asset-line:has([data-testid="asset-lookalike"])',
  '.tx-intent-row:has([data-testid="asset-lookalike"])',
].join(', ');

/** The acknowledgement boxes that hold Sign: one in each blocking banner, nothing else. */
export const PENDING_ACKNOWLEDGEMENT_SELECTOR = [
  '.tx-network-banner input[type="checkbox"]:not(:checked)',
  '[data-testid="tx-decode-failed-banner"] input[type="checkbox"]:not(:checked)',
].join(', ');

/**
 * The warnings under `root` that start below `visibleBottom` (a viewport y), in document order.
 * A warning whose top edge is above it is taken as seen: its first line is on screen.
 */
export function warningsBelow(root: ParentNode, visibleBottom: number): Element[] {
  return Array.from(root.querySelectorAll(APPROVAL_WARNING_SELECTOR))
    .filter((warning) => warning.getBoundingClientRect().top >= visibleBottom);
}
