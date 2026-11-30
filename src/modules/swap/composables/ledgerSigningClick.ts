/**
 * Opens a USB Ledger on the click in the `<gero-swap>` widget that starts a signature.
 *
 * When Chrome has forgotten the Ledger (after a reboot, a replug or a firmware update), it has
 * to show its device picker, and it does that only within a few seconds of a click. Between
 * the widget's Swap click and the signature, the widget builds the order on the aggregator
 * and the wallet proves its inputs, both network round trips, so by the time the signer
 * reaches the device the click can be too old and the picker never opens. Opening the Ledger
 * on the click itself means the picker, when needed, opens right then.
 *
 * The signature takes this click's outcome (`take`) instead of connecting again: a picker the
 * user closed is not shown a second time, and its failure reaches the signature as a
 * DeviceConnectError with a message the user can act on.
 *
 * A connection no signature takes is closed (`release`), so the Ledger is not held away from
 * Ledger Live or another wallet: after UNCLAIMED_MS (the click never led to a signature, as
 * for a conditional order the widget could not place), when the signer refuses the order,
 * and when the widget goes away.
 *
 * A Ledger that can also use Bluetooth is left alone: the swap asks USB or Bluetooth before
 * every signature, and that answer is itself a click right before the device is reached.
 */
import ledgerUtils from '@/shared/utils/ledger';
import { WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { deviceConnectError } from '@/shared/composables/useHardwareTxSigner';

/**
 * The widget's buttons whose click goes straight to a signature: Swap, and Cancel order in
 * its history. Classes of the vendored bundle (src/vendor/gero-swap); a spec checks they are
 * still in it, so a re-vendor that renames them fails instead of silently dropping this.
 */
export const WIDGET_SIGNING_BUTTONS = ['gs-swap-btn', 'gs-hist-do-cancel'] as const;

/**
 * How long a click's connection waits for its signature before it is closed. The widget
 * builds the order in seconds; a signature that comes later reconnects, without the picker
 * once the user has picked the Ledger.
 */
export const UNCLAIMED_MS = 60_000;

/** Whether this click, from inside the widget's shadow root, is on one of its signing buttons. */
export function startsWidgetSigning(event: Event): boolean {
  return event.composedPath().some(
    (target) => target instanceof Element && WIDGET_SIGNING_BUTTONS.some((name) => target.classList.contains(name)),
  );
}

/** Whether the logged wallet is a Ledger reached over USB only. */
function isUsbOnlyLedger(): boolean {
  const wallet = walletStore.loggedWallet;
  return wallet?.type === WalletType.Ledger && !wallet.btSupported;
}

export function createLedgerSigningClick() {
  /** This click's connect, settled: null when the Ledger opened, the DeviceConnectError when not. */
  let pending: Promise<Error | null> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  /** Close the connection a click opened and no signature took. */
  function release(): void {
    const opened = pending;
    pending = null;
    clearTimer();
    if (!opened) return;
    // After a picker still open has been answered, so the Ledger picked is closed too.
    void opened.then((failed) => (failed ? undefined : ledgerUtils.releaseTransport()));
  }

  /** Click listener for the widget's host element (capture). */
  function onClick(event: Event): void {
    if (!isUsbOnlyLedger() || !startsWidgetSigning(event)) return;
    clearTimer();
    // Settled here, never rejected: the click does not wait for the device and leaves no
    // unhandled rejection; the signature reports the failure.
    pending = ledgerUtils.connectViaUSB().then(() => null, (e: unknown) => deviceConnectError(e));
    timer = setTimeout(release, UNCLAIMED_MS);
  }

  /** The signature's share: this click's outcome, once, or null when no click started one. */
  function take(): Promise<Error | null> | null {
    const opened = pending;
    pending = null;
    clearTimer();
    return opened;
  }

  return { onClick, take, release };
}
