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
import type Transport from '@ledgerhq/hw-transport';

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

/** One click's connect: its outcome (null when the Ledger opened) and the connection it opened. */
interface ClickConnect {
  outcome: Promise<Error | null>;
  opened: Transport | null;
}

export function createLedgerClickConnect() {
  let pending: ClickConnect | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  /** Close the connection a click opened and no signature took, and no other. */
  function release(): void {
    const click = pending;
    pending = null;
    clearTimer();
    if (!click) return;
    // After a picker still open has been answered, so the Ledger picked is closed too.
    void click.outcome.then((failed) => {
      if (failed || !click.opened) return undefined;
      return ledgerUtils.releaseTransport(click.opened);
    });
  }

  /**
   * Call synchronously from the click handler, before anything is awaited: Chrome allows the
   * picker only while the click is recent. Opens nothing for any other wallet.
   */
  function start(): void {
    if (!isUsbOnlyLedger()) return;
    clearTimer();
    const click: ClickConnect = { outcome: Promise.resolve(null), opened: null };
    // Settled here, never rejected: the click does not wait for the device and leaves no
    // unhandled rejection; the signature reports the failure.
    click.outcome = ledgerUtils.connectViaUSB().then(
      (transport) => { click.opened = transport; return null; },
      (e: unknown) => deviceConnectError(e),
    );
    pending = click;
    timer = setTimeout(release, UNCLAIMED_MS);
  }

  /** The signature's share: this click's outcome, once, or null when no click started one. */
  function take(): Promise<Error | null> | null {
    const click = pending;
    pending = null;
    clearTimer();
    return click?.outcome ?? null;
  }

  return { start, take, release };
}
