/**
 * Opens a USB Ledger on the click in the `<gero-swap>` widget that starts a signature.
 *
 * When Chrome has forgotten the Ledger (after a reboot, a replug or a firmware update), it has
 * to show its device picker, and it does that only within a few seconds of a click. Between
 * the widget's Swap click and the signature, the widget builds the order on the aggregator
 * and the wallet proves its inputs, both network round trips, so by the time the signer
 * reaches the device the click can be too old and the picker never opens. Opening the Ledger
 * on the click itself means the picker, when needed, opens right then; the signature then
 * finds the connection open (`ledger.connectViaUSB` shares one connect in progress).
 *
 * A Ledger that can also use Bluetooth is left alone: the swap asks USB or Bluetooth before
 * every signature, and that answer is itself a click right before the device is reached.
 */
import ledgerUtils from '@/shared/utils/ledger';
import { WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { debugLog } from '@/utils/debug';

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

/** Click listener for the widget's host element. Opens nothing for any other wallet or click. */
export function openLedgerOnSigningClick(event: Event): void {
  const wallet = walletStore.loggedWallet;
  if (wallet?.type !== WalletType.Ledger || wallet.btSupported) return;
  if (!startsWidgetSigning(event)) return;
  // Not awaited: the click must not wait for the device. A failure is reported by the
  // signature, which connects again.
  ledgerUtils.connectViaUSB().catch((e: unknown) => debugLog('Swap: could not open the Ledger on the click', e));
}
