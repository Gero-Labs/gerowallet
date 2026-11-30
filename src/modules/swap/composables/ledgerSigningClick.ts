/**
 * Opens a USB Ledger on the click in the `<gero-swap>` widget that starts a signature: the
 * widget builds the order on the aggregator between that click and the signature, so the
 * signature itself would be too late for Chrome's device picker. The connect, its hand-off to
 * the signature and its release are ledgerClickConnect.ts's; this file decides which clicks.
 *
 * On a conditional order the widget cannot place (no conditional route), the Swap click can
 * still open the picker with no signature after it; the connection is then closed after
 * UNCLAIMED_MS. The widget does not expose its order mode, so the click cannot tell.
 */
import { createLedgerClickConnect } from '@/shared/composables/ledgerClickConnect';

export { UNCLAIMED_MS } from '@/shared/composables/ledgerClickConnect';

/**
 * The widget's buttons whose click goes straight to a signature: Swap, and Cancel order in
 * its history. Classes of the vendored bundle (src/vendor/gero-swap); a spec checks they are
 * still in it, so a re-vendor that renames them fails instead of silently dropping this.
 */
export const WIDGET_SIGNING_BUTTONS = ['gs-swap-btn', 'gs-hist-do-cancel'] as const;

/** Whether this click, from inside the widget's shadow root, is on one of its signing buttons. */
export function startsWidgetSigning(event: Event): boolean {
  return event.composedPath().some(
    (target) => target instanceof Element && WIDGET_SIGNING_BUTTONS.some((name) => target.classList.contains(name)),
  );
}

export function createLedgerSigningClick() {
  const { start, take, release } = createLedgerClickConnect();

  /** Click listener for the widget's host element (capture). */
  function onClick(event: Event): void {
    if (startsWidgetSigning(event)) start();
  }

  return { onClick, take, release };
}
