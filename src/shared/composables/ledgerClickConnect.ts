/**
 * Opens a USB Ledger on the click that starts a signature, for flows that build the
 * transaction on a server between that click and the signature (the swap widget, RealFi).
 *
 * When Chrome has forgotten the Ledger (after a reboot, a replug or a firmware update), it has
 * to show its device picker, and it does that only within a few seconds of a click. A build
 * and the signer's checks are network round trips, so by the time the signer reaches the
 * device the click can be too old and the picker never opens. Opening the Ledger on the click
 * itself means the picker, when needed, opens right then.
 *
 * The signature takes this click's outcome (`take`) instead of connecting again: a picker the
 * user closed is not shown a second time, and its failure reaches the signature as a
 * DeviceConnectError with a message the user can act on.
 *
 * A connection no signature takes is closed (`release`), so the Ledger is not held away from
 * Ledger Live or another wallet: after UNCLAIMED_MS, and whenever the host calls it (the
 * signer refused the order, the flow went away).
 *
 * A Ledger that can also use Bluetooth is left alone: these flows ask USB or Bluetooth before
 * every signature, and that answer is itself a click right before the device is reached.
 */
import ledgerUtils from '@/shared/utils/ledger';
import { WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { deviceConnectError } from '@/shared/composables/useHardwareTxSigner';

/**
 * How long a click's connection waits for its signature before it is closed. A build takes
 * seconds; a signature that comes later reconnects, without the picker once the user has
 * picked the Ledger.
 */
export const UNCLAIMED_MS = 60_000;

/** Whether the logged wallet is a Ledger reached over USB only. */
function isUsbOnlyLedger(): boolean {
  const wallet = walletStore.loggedWallet;
  return wallet?.type === WalletType.Ledger && !wallet.btSupported;
}

export function createLedgerClickConnect() {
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

  /**
   * Call synchronously from the click handler, before anything is awaited: Chrome allows the
   * picker only while the click is recent. Opens nothing for any other wallet.
   */
  function start(): void {
    if (!isUsbOnlyLedger()) return;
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

  return { start, take, release };
}
