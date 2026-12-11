import { ref } from 'vue';
import { Cardano, Serialization } from '@cardano-sdk/core';
import type { UR } from '@keystonehq/keystone-sdk';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import ledgerUtils from '@/shared/utils/ledger';
import { dispatchTrezor } from '@/shared/utils/trezorDispatch';
import { createKeystoneSignRequest, keystoneTxWitnessSet } from '@/shared/utils/keystone';
import networks from '@/utils/networks';
import { trackUsage, trackUsageOnce } from '@/services/usageCounters/trackUsage';
import i18n from '@/plugins/i18n';
import type Transport from '@ledgerhq/hw-transport';

/**
 * Signs exact transaction bytes on the logged wallet's hardware device and returns the
 * witness set CBOR. Shared by the swap widget's signer (useNativeSwapSigner) and Gero's own
 * Send of a CIP-113 token (useCip113Send).
 *
 * OPAQUE CBOR INVARIANT: the bytes passed in are the bytes that get submitted. Ledger and
 * Keystone parse them to build the device request; nothing here re-encodes the body.
 *
 * Each device path asks the worker first, as every hardware signature does: txToLedger and
 * createKeystoneSignRequest call the CIP-113 preflight, and Trezor goes through
 * dispatchTrezor or the worker's TREZOR handler. A refusal throws the worker's fixed message:
 * CIP113_SIGN_REFUSAL_MESSAGE, or MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE for a transaction marked to fail.
 *
 * Keystone is a QR round trip: `sign` waits until the host's KeystoneSignDialog, driven by
 * the `keystone` refs, scans the device's answer, fails or is cancelled.
 */
export interface HardwareTxSignerOptions {
  /**
   * Whether to use the Bluetooth Ledger transport instead of USB: the user's choice for this
   * signature, never `loggedWallet.btSupported` (that says the device CAN use Bluetooth, not
   * that it is connected that way). Defaults to USB.
   */
  getIsBT?: () => boolean;
}

const HARDWARE_TYPES: readonly string[] = [WalletType.Ledger, WalletType.Trezor, WalletType.Keystone];

/** Whether this wallet type signs on a device (Ledger, Trezor, Keystone). */
export function signsOnDevice(type: string | null | undefined): boolean {
  return typeof type === 'string' && HARDWARE_TYPES.includes(type);
}

/**
 * The Ledger could not be reached (picker closed, not plugged in, busy, Chrome needing a
 * click). Its message is the one a user can act on; a raw transport error never reaches a
 * page (classifyLedgerError). Nothing was signed.
 */
export class DeviceConnectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeviceConnectError';
  }
}

/**
 * Chrome's "User cancelled the requestDevice() chooser": the user closed the Bluetooth device
 * picker. Passed through as it is, so the flows that read it as a change of mind still do
 * (the swap widget matches /cancel/). Closing the USB picker reads "No device selected".
 */
function isChooserCancel(e: unknown): e is Error {
  return e instanceof Error && e.name === 'NotFoundError' && /cancel/i.test(e.message);
}

/**
 * A failure to reach the Ledger, as a DeviceConnectError with a message a user can act on.
 * A closed Bluetooth picker is returned unchanged: it is a cancel, not a failure.
 */
export function deviceConnectError(e: unknown): Error {
  if (e instanceof DeviceConnectError || isChooserCancel(e)) return e;
  const { message, recognized } = ledgerUtils.classifyLedgerError(e);
  ledgerUtils.countLedgerFailure(e);
  return new DeviceConnectError(recognized ? message : String(i18n.t('wallet.ledgerConnectionError')));
}

function cardanoUtxos(): Cardano.Utxo[] {
  return (walletStore.utxos || []) as Cardano.Utxo[];
}

export function useHardwareTxSigner(opts: HardwareTxSignerOptions = {}) {
  // Keystone QR state: the host renders KeystoneSignDialog off these refs.
  const keystoneType = ref('');
  const keystoneCbor = ref('');
  const keystoneShow = ref(false);
  let keystoneResolve: ((witnessHex: string) => void) | null = null;
  let keystoneReject: ((e: Error) => void) | null = null;
  // The request the dialog shows: the answer is checked against it (keystoneTxWitnessSet).
  let keystoneRequest: { requestId: string; txHash: string | null } | null = null;

  async function signLedger(cbor: string): Promise<string> {
    const w = walletStore.loggedWallet;
    // The Tx CORE comes from the SAME opaque cbor, for the signing request only; txToLedger
    // is handed the cbor itself so the device signs these bytes' body.
    const txSerialized = Serialization.Transaction.fromCbor(cbor as never);
    const txCore = txSerialized.toCore();

    const signatures: Cardano.Signatures = await ledgerUtils.txToLedger(
      txCore,
      walletStore.keys,
      cardanoUtxos(),
      !(opts.getIsBT?.() ?? false),
      networks.resolveNetwork(w?.chain, w?.network),
      cbor,
    );
    const transactionWitnessSet = Serialization.TransactionWitnessSet.fromCore({ signatures });
    return transactionWitnessSet.toCbor() as unknown as string;
  }

  async function signTrezor(cbor: string): Promise<string> {
    const data = { method: 'signTx', txCbor: cbor };
    const response = (featureFlagsStore.state.flags.isTrezorWebUsbEnabled
      ? await dispatchTrezor(data)
      : await Messaging.sendToBackgroundFromOptions({
        method: MessageTypes.TREZOR,
        data,
      })) as { data?: { success?: boolean; error?: string; signatures?: Array<[string, string]> } };

    if (!response?.data?.success) throw new Error(response?.data?.error || 'Trezor signing failed');

    const signatures: Cardano.Signatures = new Map(response.data.signatures || []);
    const transactionWitnessSet = Serialization.TransactionWitnessSet.fromCore({ signatures });
    return transactionWitnessSet.toCbor() as unknown as string;
  }

  async function signKeystone(cbor: string): Promise<string> {
    // Same opaque cbor, parsed (not re-encoded) for the QR sign request.
    const txSerialized = Serialization.Transaction.fromCbor(cbor as never);
    const signRequestResponse = await createKeystoneSignRequest(
      txSerialized,
      walletStore.loggedWallet,
      cardanoUtxos(),
      walletStore.keys,
    );
    keystoneType.value = signRequestResponse.ur.type;
    keystoneCbor.value = signRequestResponse.ur.cbor.toString('hex');
    keystoneRequest = { requestId: signRequestResponse.requestId, txHash: signRequestResponse.txHash ?? null };
    keystoneShow.value = true;

    return new Promise<string>((resolve, reject) => {
      keystoneResolve = resolve;
      keystoneReject = reject;
    });
  }

  async function onKeystoneScan(ur: UR) {
    const resolve = keystoneResolve;
    const reject = keystoneReject;
    const request = keystoneRequest;
    keystoneResolve = null;
    keystoneReject = null;
    keystoneRequest = null;
    try {
      if (!request) throw new Error('Invalid Keystone signature');
      // Wrapped answer: checked by request id. Hash-route answer (bare witness set): its
      // signatures must cover request.txHash.
      const witnessSet = await keystoneTxWitnessSet(ur, request);
      keystoneShow.value = false;
      resolve?.(witnessSet);
    } catch (e) {
      keystoneShow.value = false;
      reject?.(e as Error);
    }
  }

  function cancelKeystone() {
    keystoneShow.value = false;
    keystoneReject?.(new Error('Keystone signing cancelled'));
    keystoneResolve = null;
    keystoneReject = null;
    keystoneRequest = null;
  }

  function failKeystone(msg: string) {
    keystoneShow.value = false;
    keystoneReject?.(new Error(msg || 'Keystone signing failed'));
    keystoneResolve = null;
    keystoneReject = null;
  }

  /**
   * Open the logged Ledger's connection now, on the transport `sign` will use. A caller that
   * checks the transaction before signing calls this first: Chrome shows its device picker
   * (needed when it forgot the Ledger) only within a few seconds of a click, so the device is
   * reached before the checks' round trips. Signs nothing. Other wallets need no connection.
   * A failure is thrown as a DeviceConnectError. Resolves to the connection, for `release`,
   * or null for a wallet that needs none.
   */
  async function connect(): Promise<Transport | null> {
    if (walletStore.loggedWallet?.type !== WalletType.Ledger) return null;
    try {
      return (opts.getIsBT?.() ?? false) ? await ledgerUtils.connectViaBT() : await ledgerUtils.connectViaUSB();
    } catch (e) {
      throw deviceConnectError(e);
    }
  }

  /**
   * Close the logged Ledger's connection unless a signature is using it. Given the connection
   * `connect` opened, closes only that one, never a newer one. Other wallets hold none.
   */
  async function release(only?: Transport | null): Promise<void> {
    if (walletStore.loggedWallet?.type !== WalletType.Ledger) return;
    await ledgerUtils.releaseTransport(only ?? undefined);
  }

  function signOnLoggedDevice(cbor: string): Promise<string> {
    switch (walletStore.loggedWallet?.type) {
      case WalletType.Ledger: return signLedger(cbor);
      case WalletType.Trezor: return signTrezor(cbor);
      case WalletType.Keystone: return signKeystone(cbor);
      default: return Promise.reject(new Error('This wallet does not sign on a hardware device'));
    }
  }

  /** Sign on the logged wallet's device. Throws for a wallet that does not sign on one. */
  async function sign(cbor: string): Promise<string> {
    if (signsOnDevice(walletStore.loggedWallet?.type)) trackUsageOnce({ type: 'feature_open', subject: 'hardware_sign' });
    const witnessHex = await signOnLoggedDevice(cbor);
    trackUsage({ type: 'feature_done', subject: 'hardware_sign' });
    return witnessHex;
  }

  return {
    sign,
    connect,
    release,
    keystone: { keystoneType, keystoneCbor, keystoneShow, onKeystoneScan, cancelKeystone, failKeystone },
  };
}
