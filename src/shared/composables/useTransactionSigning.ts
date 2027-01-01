import { Cardano, Serialization } from '@cardano-sdk/core';
import { passwordCheckFailure } from '@/shared/utils/passwordCheck';
import { Ref, ComputedRef, toRefs, ref, computed, watch, getCurrentScope, onScopeDispose, getCurrentInstance, provide } from 'vue';
import { authorizationScopeKey } from './authorizationScope';
import { serializeCardanoJsSdkTx } from '@/chrome/cardanoJsSdkCbor';
import { CIP113_SIGN_REFUSAL_MESSAGE, MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE, SUBMIT_API_ENDPOINT_PREFIX, TX_SUBMIT_UNCONFIRMED_MESSAGE } from '@/chrome/config';
import { BackgroundResponse, Messaging, SignTxResponse, VerifyPasswordResponse } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { Blockchain, WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { remoteSigningStore } from '@/stores/remoteSigningStore';
import { signRequestFailureKey } from '@/services/crossDevice/signRequestFailure';
import ledgerUtils from '@/shared/utils/ledger';
import { dispatchTrezor } from '@/shared/utils/trezorDispatch';
import { createKeystoneSignRequest, KeystoneSignRequestResponse, keystoneTxWitnessSet } from '@/shared/utils/keystone';
import networks from '@/utils/networks';
import rules from '@/utils/rules';
import hardwareLoading from '@/plugins/hardwareLoading';
import snackbar from '@/plugins/snackbar';
import { friendlyTxError, isMissingInputError } from '@/shared/utils/txErrors';
import { chainedPrerequisites, SweepChainError, type DecodedMerge, type SweepPrerequisites } from '@/api/sweepPlan';
import type { HexBlob } from '@cardano-sdk/util';
import { useTranslation } from './useTranslation';
import { UR } from '@keystonehq/keystone-sdk';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import { signsOnDevice } from './useHardwareTxSigner';

/** The subset of the password field component instance this composable drives. */
interface PasswordFieldRef {
  showError?: (message: string) => void;
}

/**
 * A value as runtime messages carry it, which is as JSON: one bigint fails the whole send
 * ("Could not serialize message") and a Map arrives empty. Bigints become strings and Maps
 * objects, as the stores broadcast them.
 */
function messageSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === 'bigint') return item.toString();
    if (item instanceof Map) return Object.fromEntries(item);
    if (item instanceof Set) return Array.from(item);
    return item;
  })) as T;
}

/** Payload for MessageTypes.SIGN_TX — assembled field by field below. */
interface SignTxRequestData {
  txCbor: string;
  partialSign: boolean;
  utxos?: unknown;
  addresses?: unknown;
  mergeWitnesses?: boolean;
  password?: string;
  privateKeyBytes?: number[];
  [key: string]: unknown;
}

export interface TransactionSigningOptions {
  tx: Ref<Cardano.Tx | undefined> | ComputedRef<Cardano.Tx | undefined>;
  successMessageKey: string;
  onSuccess?: (txId: string) => void;
  onClose?: () => void;
  active?: () => boolean;
  /**
   * A sweep's merges: transactions the payment (`tx`) spends outputs of. Signed under
   * the same approval and submitted, in order, before it. Software signers only.
   */
  prerequisites?: Ref<SweepPrerequisites | null> | ComputedRef<SweepPrerequisites | null>;
  /** Where a sweep is: the transaction being signed or sent, or waiting for the merges. Null once it ends. */
  onProgress?: (progress: SweepProgress | null) => void;
  /** A sweep's failed submission is reported here instead of a snackbar. */
  onInterrupted?: (stop: SweepStop) => void;
  /** Told, with nothing about the failure, when a submission failed (after the usual error handling). */
  onSubmitFailed?: () => void;
  /** Return false to keep the dialog open after a successful submit, e.g. to show a done state; defaults to closing. */
  closeOnSuccess?: () => boolean;
  /**
   * Asked right before every signature this composable requests (each local signer and another
   * device), with the transaction being signed: the reason it must not be signed, or null to go
   * on. Nothing is signed when it answers a reason or throws.
   */
  beforeSign?: (tx: Cardano.Tx) => Promise<string | null>;
  /** External transactions keep their original bytes. Return the witness to the
   * review screen for export. Even with auto-submit enabled this mode never broadcasts. */
  imported?: { readonly cbor: string; onWitnesses: (hex: string) => void };
}

export interface SweepProgress {
  phase: 'signing' | 'sending' | 'waiting';
  step: number;
  total: number;
}

/** Where a sweep stopped: the transaction that failed, how many there were, how many merges already went out, and the friendly reason. */
export interface SweepStop {
  step: number;
  total: number;
  mergesSent: number;
  reason: string;
  unconfirmedStep?: 'merge' | 'payment';
}

/** How long a sweep's payment waits for its merges to land after a node did not know them. */
const SWEEP_CONFIRM_TIMEOUT_MS = 5 * 60 * 1000;
const SWEEP_CONFIRM_POLL_MS = 2000;

/** A merge's id and where it pays, from its own bytes. */
const decodeMerge = (cbor: string): DecodedMerge => {
  const merge = Serialization.Transaction.fromCbor(cbor as HexBlob);
  return { id: String(merge.getId()), outputAddresses: merge.toCore().body.outputs.map((output) => String(output.address)) };
};

export interface SigningForm {
  validate: () => Promise<{ valid: boolean }>;
}

interface SigningAttempt {
  current: () => boolean;
  tx: Cardano.Tx;
  cbor: string;
  password: string;
  /** A sweep's merges as approved with `tx`, byte for byte as Nexus built them; empty for a single transaction. */
  prerequisites: { id: string; cbor: string }[];
  /** Their outputs, which `tx` spends. */
  prerequisiteOutputs: Cardano.Utxo[];
}

export interface TransactionSigningReturn {
  // State
  loading: Ref<boolean>;
  spendingPassword: Ref<string>;
  isSubmit: Ref<boolean>;
  isBT: Ref<boolean>;
  txCbor: Ref<string>;
  txWitnesses: Ref<string | null>;
  valid: Ref<boolean>;
  passwordRules: Ref<Array<(v: string) => boolean | string>>;
  privateKeyBytes: Ref<Uint8Array | null>;
  isPrfWallet: ComputedRef<boolean>;
  isBTSupported: ComputedRef<boolean>;
  canSignOnAnotherDevice: ComputedRef<boolean>;
  requiresRemoteForSend: ComputedRef<boolean>;
  // Keystone state
  overlay: Ref<boolean>;
  keystoneScan: Ref<boolean>;
  keystoneType: Ref<string>;
  keystoneCbor: Ref<string>;

  // Methods
  signTx: () => Promise<boolean>;
  signLedgerTx: () => Promise<boolean>;
  submitTx: () => Promise<void>;
  signOnAnotherDevice: () => Promise<void>;
  handleSign: (formRef?: SigningForm) => Promise<void>;
  captureAuthorization: () => () => boolean;
  resetState: () => void;
  handlePassKeySuccess: () => void;
  handlePassKeyError: (error: string) => void;
  handlePassKeyAuthSuccess: (pkBytes: Uint8Array) => void;
  handlePassKeyAuthError: (error: Error) => void;
  setPasswordFieldRef: (ref: PasswordFieldRef | null) => void;
  // Keystone methods
  onKeystoneScan: (ur: UR) => Promise<void>;
  onKeystoneError: (error: string) => void;
  onKeystoneProgress: (progress: number) => void;
  backScan: () => void;
}

export function useTransactionSigning(options: TransactionSigningOptions): TransactionSigningReturn {
  const { t } = useTranslation();
  const { loggedWallet, utxos, keys, config } = toRefs(walletStore);
  const imported = options.imported;
  const original = imported && Serialization.Transaction.fromCbor(Serialization.TxCBOR(imported.cbor));
  const signingBytes = (tx: Cardano.Tx) => {
    if (!original) return serializeCardanoJsSdkTx(tx);
    if (original.getId() !== tx.id || original.isValid() !== tx.isValid) throw new Error(t('txGuard.builtTxMismatch'));
    return original.toCbor();
  };

  // State
  const loading = ref(false);
  const spendingPassword = ref('');
  const passwordField = ref<PasswordFieldRef | null>(null);
  // Vuetify 4 writes the form model only once an input registers. Hardware wallets
  // render none, so start from the empty-form result instead of disabled actions.
  const valid = ref(true);
  const passwordRules = ref([rules.required()]);
  const isBT = ref(false);
  const txCbor = ref<string>('');
  const txWitnesses = ref<string | null>(null);
  const isSubmit = ref(false);
  const privateKeyBytes = ref<Uint8Array | null>(null);
  // Keystone state
  const overlay = ref(false);
  const keystoneScan = ref(false);
  const keystoneType = ref('');
  const keystoneCbor = ref('');
  let authorizationEpoch = 0;
  let disposed = false;
  let authorizedAttempt: SigningAttempt | null = null;
  let keystoneApproval: { attempt: SigningAttempt; requestId: string; txHash: string | null } | null = null;
  let submitting = false;
  // A sweep's merge witnesses, aligned with the attempt's prerequisites, and the merges
  // already submitted: signing again after a failure does not send those twice.
  let prerequisiteWitnesses: string[] = [];
  const submittedPrerequisites = new Set<string>();
  let unconfirmedMerge: string | null = null;
  let unconfirmedPayment: string | null = null;
  const deferredAuth = new Set<ReturnType<typeof setTimeout>>();
  const captureAuthorization = () => {
    const epoch = authorizationEpoch;
    const tx = options.tx.value;
    let cbor: string | undefined;
    try { cbor = tx ? signingBytes(tx) : undefined; }
    catch { return () => false; }
    return () => {
      if (disposed || epoch !== authorizationEpoch || !(options.active?.() ?? true) || options.tx.value !== tx) return false;
      // SDK objects can be deliberately marked raw. Verify the body as well
      // as the Vue epoch so mutation outside a reactive proxy cannot reuse it.
      try { return !tx || signingBytes(tx) === cbor; }
      catch { return false; }
    };
  };
  if (getCurrentInstance()) provide(authorizationScopeKey, { capture: captureAuthorization });

  /** Whether the screen's own check (`beforeSign`) lets the attempt be signed; says why not. */
  const passesBeforeSign = async (beforeSign: NonNullable<TransactionSigningOptions['beforeSign']>, attempt: SigningAttempt): Promise<boolean> => {
    let refusal: string | null;
    try {
      refusal = await beforeSign(attempt.tx);
    } catch {
      refusal = t('errors.unknownError');
    }
    if (!attempt.current()) return false;
    if (refusal) snackbar.setError(refusal);
    return !refusal;
  };

  /** The wallet's own payment and change addresses: the only places a merge may pay. */
  const ownAddresses = (): Set<string> => new Set(
    [...(keys.value?.payment ?? []), ...(keys.value?.change ?? [])]
      .map((key) => key.address)
      .filter((address): address is string => !!address),
  );

  function beginAttempt(): SigningAttempt | null {
    if (loading.value || disposed || !(options.active?.() ?? true) || !options.tx.value) return null;
    // A manual attempt supersedes delayed autofill callbacks and any other
    // authentication ceremony still pending for this same screen.
    authorizationEpoch++;
    for (const timer of deferredAuth) clearTimeout(timer);
    deferredAuth.clear();
    const current = captureAuthorization();
    const tx = options.tx.value;
    const sweep = options.prerequisites?.value ?? null;
    let cbor: string;
    let prerequisites: SigningAttempt['prerequisites'] = [];
    try {
      cbor = signingBytes(tx);
      if (original && sweep) throw new Error(t('txGuard.builtTxMismatch'));
      if (unconfirmedPayment === cbor) return null;
      if (sweep && sweep.cbors.length > 0) prerequisites = chainedPrerequisites(tx, sweep, decodeMerge, ownAddresses());
    }
    catch (error) {
      snackbar.setError(error instanceof SweepChainError ? t('txGuard.builtTxMismatch')
        : error instanceof Error ? friendlyTxError(error) : t('errors.unknownError'));
      return null;
    }
    const attempt = { tx: original?.toCore() ?? tx, cbor, password: spendingPassword.value, current, prerequisites, prerequisiteOutputs: sweep?.outputs ?? [] };
    authorizedAttempt = attempt;
    loading.value = true;
    return attempt;
  }

  // PRF wallet detection
  const isPrfWallet = computed(() => {
    return loggedWallet.value?.encryptionMethod === 'prf' ||
           (!!loggedWallet.value?.prfEncryptedPrivateKey && !!loggedWallet.value?.webAuthnCredentialId);
  });

  // MPC (Sign-in-with-Google) wallets sign with a root key that login already
  // reconstructed (Shamir 2-of-3) and cached for the session — no spending password
  // at sign time; the background resolves the key from the MPC session cache
  // (resolveSignPrivateKeyBytes). Treated like PRF for the password step below.
  const isMpcWallet = computed(() => loggedWallet.value?.encryptionMethod === 'mpc');

  // Bluetooth support detection for Ledger/Trezor
  const isBTSupported = computed(() => {
    return (loggedWallet.value?.type === WalletType.Ledger || loggedWallet.value?.type === WalletType.Trezor) &&
      !isSubmit.value &&
      loggedWallet.value?.btSupported;
  });

  // Keep the per-wallet remote-signing settings warm so the gates below are live.
  void remoteSigningStore.ensureLoaded();

  const isCardanoSoftwareWallet = computed(() =>
    loggedWallet.value?.chain === Blockchain.CARDANO &&
    loggedWallet.value?.type === WalletType.Normal,
  );

  // Cross-device signing button: server flag + this wallet's opt-in + at least one
  // trusted, signing-capable device to actually answer. Dark by default.
  const canSignOnAnotherDevice = computed(() => {
    return featureFlagsStore.isCrossDeviceSigningEnabled() &&
      isCardanoSoftwareWallet.value &&
      remoteSigningStore.isEnabled() &&
      remoteSigningStore.hasTrustedSigner();
  });

  // When the policy is "require remote", local signing for a Send is disabled and
  // the user must approve on a trusted device (a genuine second factor).
  const requiresRemoteForSend = computed(() => {
    return featureFlagsStore.isCrossDeviceSigningEnabled() &&
      isCardanoSoftwareWallet.value &&
      remoteSigningStore.requiresRemoteForSend();
  });

  const setPasswordFieldRef = (ref: PasswordFieldRef | null) => {
    passwordField.value = ref;
  };

  const resetState = () => {
    authorizationEpoch++;
    authorizedAttempt = null;
    prerequisiteWitnesses = [];
    submittedPrerequisites.clear();
    unconfirmedMerge = null;
    unconfirmedPayment = null;
    keystoneApproval = null;
    for (const timer of deferredAuth) clearTimeout(timer);
    deferredAuth.clear();
    spendingPassword.value = '';
    isSubmit.value = false;
    txCbor.value = '';
    txWitnesses.value = null;
    privateKeyBytes.value?.fill(0);
    privateKeyBytes.value = null;
    loading.value = false;
    overlay.value = false;
    keystoneScan.value = false;
  };

  watch(options.tx, resetState, { deep: true, flush: 'sync' });
  // Separate sources so only a changed value resets, not a re-broadcast of the same wallet.
  watch([() => loggedWallet.value?.id, () => loggedWallet.value?.chain, () => loggedWallet.value?.network,
    () => loggedWallet.value?.webAuthnCredentialId, () => walletStore.isLocked, () => options.active?.()], () => resetState(), { flush: 'sync' });
  if (getCurrentScope()) onScopeDispose(() => { disposed = true; resetState(); });

  /** One SIGN_TX under the attempt's approval; the worker decides which of the wallet's keys sign. */
  const requestWitnesses = async (attempt: SigningAttempt, cbor: string, signingUtxos: unknown): Promise<string | undefined> => {
    const signingData: SignTxRequestData = {
      txCbor: cbor,
      partialSign: false,
      password: attempt.password,
      utxos: signingUtxos,
      addresses: keys.value,
      mergeWitnesses: false,
    };
    // For PRF wallets, pass the already-decrypted privateKeyBytes
    if (isPrfWallet.value && privateKeyBytes.value) {
      signingData.privateKeyBytes = Array.from(privateKeyBytes.value);
    }
    const witnessResult = (await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.SIGN_TX,
      data: signingData,
    })) as { data?: { witnesses?: string; error?: string }; error?: string } | undefined;
    // A message the runtime could not send resolves as `{ error }`, with no `data`.
    if (!witnessResult?.data) throw new Error(witnessResult?.error || t('errors.unknownError'));
    if (witnessResult.data.error) throw new Error(witnessResult.data.error);
    return witnessResult.data.witnesses;
  };

  const signTx = async (attempt = beginAttempt()): Promise<boolean> => {
    if (!attempt?.current()) return false;
    loading.value = true;
    const total = attempt.prerequisites.length + 1;
    try {
      const tx = attempt.tx;
      if (!tx) {
        throw new Error(t('common.noTransactionToSign'));
      }

      // For password-based wallets, verify password via background message.
      // PRF + MPC skip this: PRF pre-decrypts the key, MPC uses the session-cached
      // reconstructed key — neither needs (or shows) a spending password.
      if (!isPrfWallet.value && !isMpcWallet.value) {
        const passwordVerification = (await Messaging.sendToBackgroundFromOptions({
          method: MessageTypes.VERIFY_SPENDING_PASSWORD,
          data: { password: attempt.password },
        })) as BackgroundResponse<VerifyPasswordResponse>;

        if (!attempt.current()) return false;
        if (!passwordVerification.data.success) {
          passwordField.value?.showError(passwordCheckFailure(passwordVerification, t('errors.wrongPassword')));
          loading.value = false;
          return false;
        }
      }

      // Serialize the Cardano.Tx to CBOR
      txCbor.value = attempt.cbor;

      // A sweep's merges first, under the same approval.
      const witnesses: string[] = [];
      for (const [index, prerequisite] of attempt.prerequisites.entries()) {
        if (!attempt.current()) return false;
        options.onProgress?.({ phase: 'signing', step: index + 1, total });
        const witness = await requestWitnesses(attempt, prerequisite.cbor, utxos.value);
        if (!attempt.current()) return false;
        // SUBMIT_TX takes a falsy witness as "already signed": never let a merge go out unsigned.
        if (!witness) throw new Error(t('errors.unknownError'));
        witnesses.push(witness);
      }
      prerequisiteWitnesses = witnesses;
      if (total > 1) options.onProgress?.({ phase: 'signing', step: total, total });

      if (!attempt.current()) return false;
      // The payment spends the merges' outputs, which the wallet's UTxO list does not
      // hold yet: the worker needs them to tell which key signs those inputs. They are
      // decoded from the merges' CBOR, bigint coins and all, so they go as the wallet's
      // own UTxOs arrive from the store.
      const signingUtxos = attempt.prerequisiteOutputs.length > 0
        ? [...(utxos.value as Cardano.Utxo[]), ...messageSafe(attempt.prerequisiteOutputs)]
        : utxos.value;
      const paymentWitnesses = await requestWitnesses(attempt, attempt.cbor, signingUtxos);
      if (!attempt.current()) return false;
      txWitnesses.value = paymentWitnesses;
      return true;
    } catch (e) {
      if (!attempt.current()) return false;
      console.error('Error signing transaction:', e);
      snackbar.setError(e instanceof Error ? friendlyTxError(e) : t('errors.unknownError'));
      return false;
    } finally {
      if (attempt.current()) loading.value = false;
      if (total > 1) options.onProgress?.(null);
    }
  };

  const signLedgerTx = async (attempt = beginAttempt()): Promise<boolean> => {
    if (!attempt?.current()) return false;
    loading.value = true;
    // The button spinner alone cannot resolve: the Ledger is holding the
    // transaction on its own screen waiting for a button press. Show the
    // "continue on your device" prompt for the whole device-bound stretch —
    // `txToLedger` overwrites the label as it moves through its stages.
    hardwareLoading.begin('Ledger', t('wallet.ledgerPreparingTransaction') as string);
    try {
      const tx = attempt.tx;
      if (!tx) {
        throw new Error(t('common.noTransactionToSign'));
      }

      txCbor.value = attempt.cbor;

      const signatures: Cardano.Signatures = await ledgerUtils.txToLedger(
        tx,
        keys.value,
        utxos.value as Cardano.Utxo[],
        !isBT.value, // isUsb flag (inverted from isBT)
        networks.resolveNetwork(loggedWallet.value.chain, loggedWallet.value.network),
        ...(original ? [attempt.cbor] : []),
      );

      const transactionWitnessSet: Serialization.TransactionWitnessSet = Serialization.TransactionWitnessSet.fromCore({
        signatures,
      });

      if (!attempt.current()) return false;
      txWitnesses.value = transactionWitnessSet.toCbor();
      return true;
    } catch (e) {
      if (!attempt.current()) return false;
      ledgerUtils.ledgerErrorHandling(e);
      return false;
    } finally {
      if (attempt.current()) loading.value = false;
      hardwareLoading.end();
    }
  };

  const signTrezorTx = async (attempt: SigningAttempt): Promise<boolean> => {
    if (!attempt.current()) return false;
    loading.value = true;
    // Trezor publishes no intermediate stages, so this label stands for the
    // whole call — from connecting to the confirmation the device is waiting on.
    hardwareLoading.begin('Trezor', t('wallet.confirmOnTrezor') as string);
    try {
      const tx = attempt.tx;
      if (!tx) {
        throw new Error(t('common.noTransactionToSign'));
      }

      txCbor.value = attempt.cbor;

      // Send serialized transaction to background for Trezor signing
      const data = {
        method: 'signTx',
        txCbor: txCbor.value
      };
      const response = (featureFlagsStore.state.flags.isTrezorWebUsbEnabled
        ? await dispatchTrezor(data)
        : await Messaging.sendToBackgroundFromOptions({
          method: MessageTypes.TREZOR,
          data,
        })) as BackgroundResponse<SignTxResponse>;

      if (!attempt.current()) return false;
      if (!response.data.success) {
        throw new Error(response.data.error || t('wallet.trezorSigningFailed'));
      }

      // Get signatures from Trezor response (comes as array from Chrome messaging)
      // Validate that signatures is an array before converting to Map
      if (!Array.isArray(response.data.signatures)) {
        throw new Error(t('wallet.trezorInvalidSignatureFormat'));
      }
      // Validate array contains valid tuples
      if (!response.data.signatures.every(
        item => Array.isArray(item) && item.length === 2 &&
                typeof item[0] === 'string' && typeof item[1] === 'string'
      )) {
        throw new Error(t('wallet.trezorInvalidSignatureFormat'));
      }
      const signatures: Cardano.Signatures = new Map(response.data.signatures);

      const transactionWitnessSet: Serialization.TransactionWitnessSet = Serialization.TransactionWitnessSet.fromCore({
        signatures,
      });

      txWitnesses.value = transactionWitnessSet.toCbor();
      return true;
    } catch (e) {
      if (!attempt.current()) return false;
      console.error('Error signing transaction with Trezor:', e);
      if (e instanceof Error) {
        if (e.message.includes('Failure_ActionCancelled') || e.message.includes('cancelled') || e.message.includes('aborted')) {
          snackbar.setError(t('wallet.trezorTransactionCancelled'));
        } else if (e.message.toLowerCase().includes('device')) {
          snackbar.setError(t('wallet.trezorDeviceError', { message: e.message }));
        } else {
          snackbar.setError(friendlyTxError(e));
        }
      } else {
        snackbar.setError(t('errors.unknownError'));
      }
      return false;
    } finally {
      if (attempt.current()) loading.value = false;
      hardwareLoading.end();
    }
  };

  const signKeystoneTx = async (attempt: SigningAttempt): Promise<boolean> => {
    if (!attempt.current()) return false;
    try {
      const tx = attempt.tx;
      if (!tx) {
        throw new Error(t('common.noTransactionToSign'));
      }

      // Validate that xfp exists for Keystone wallet
      if (!loggedWallet.value.xfp) {
        throw new Error(t('wallet.keystoneRequiresXfp'));
      }

      // Serialize transaction to CBOR
      txCbor.value = attempt.cbor;

      // Convert Cardano.Tx to Serialization.Transaction for Keystone
      const txSerialized = Serialization.Transaction.fromCbor(txCbor.value);

      // Create signing request UR from SDK (NOT stored in reactive ref to avoid Vue Observer wrapping)
      const signRequestResponse: KeystoneSignRequestResponse = await createKeystoneSignRequest(txSerialized, loggedWallet.value, utxos.value as Cardano.Utxo[], keys.value);
      if (!attempt.current()) return false;
      keystoneApproval = { attempt, requestId: signRequestResponse.requestId, txHash: signRequestResponse.txHash ?? null };

      // Extract type and cbor as plain strings to avoid Vue reactivity wrapping
      keystoneType.value = signRequestResponse.ur.type;
      keystoneCbor.value = signRequestResponse.ur.cbor.toString('hex');

      // Show overlay with animated QR code
      overlay.value = true;
      keystoneScan.value = false;

      return true; // Return true to indicate QR is ready (not signed yet)
    } catch (e) {
      console.error('Error creating Keystone sign request:', e);
      // friendlyTxError: the worker's fixed English refusals read in the user's language.
      snackbar.setError(e instanceof Error ? friendlyTxError(e) : t('errors.unknownError'));
      return false;
    }
  };

  const finishSigning = async (attempt: SigningAttempt) => {
    if (!attempt.current()) return;
    if (imported) {
      const witnesses = txWitnesses.value;
      resetState();
      imported.onWitnesses(witnesses ?? '');
    } else if (config.value?.txAutoSubmit) await submitTx(attempt);
    else isSubmit.value = true;
  };

  const onKeystoneScan = async (ur: UR) => {
    const qr = keystoneApproval;
    const attempt = qr?.attempt;
    if (!attempt?.current() || authorizedAttempt !== attempt || !overlay.value) return;
    try {
      if (!qr.requestId) throw new Error(t('wallet.invalidKeystoneSignature'));
      // Wrapped answer: checked by request id. Hash-route answer (bare witness set): its
      // signatures must cover qr.txHash (keystoneTxWitnessSet).
      let witnessSet: string;
      try {
        witnessSet = await keystoneTxWitnessSet(ur, { requestId: qr.requestId, txHash: qr.txHash });
      } catch {
        throw new Error(t('wallet.invalidKeystoneSignature'));
      }
      if (!attempt.current() || authorizedAttempt !== attempt) return;
      txWitnesses.value = witnessSet;
      keystoneApproval = null;

      // Close overlay
      overlay.value = false;
      keystoneScan.value = false;

      await finishSigning(attempt);
    } catch (error) {
      console.error('[Keystone] Error processing QR code:', error);
      snackbar.setError(error instanceof Error ? error.message : t('wallet.keystoneQRScanError'));
      overlay.value = false;
      keystoneScan.value = false;
    }
  };

  const onKeystoneError = (error: string) => {
    console.error('[Keystone] Scanner error:', error);
    snackbar.setError(error || t('wallet.keystoneScanError'));
  };

  const onKeystoneProgress = (_progress: number) => {
    // Progress tracking
  };

  const backScan = () => {
    if (keystoneScan.value) {
      keystoneScan.value = false;
    } else {
      resetState();
    }
  };

  const submitSigned = async (cbor: string, witnessHex: string | null | undefined): Promise<{ txId: string } | { error: string }> => {
    const reply = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.SUBMIT_TX,
      data: { txCbor: cbor, witnessHex, utxos: utxos.value },
    }).catch(() => undefined) as { data?: { txId?: string; error?: string } } | null | undefined;
    if (reply?.data?.error) return { error: reply.data.error };
    const txId = reply?.data?.txId;
    // A lost runtime reply can follow a successful broadcast. Only the worker can acknowledge it.
    if (typeof txId !== 'string' || !txId.trim()) throw new Error(TX_SUBMIT_UNCONFIRMED_MESSAGE);
    return { txId };
  };

  /** Wait until every merge output of the attempt is in the wallet's UTxO set, i.e. the merges are in a block. */
  const waitForMergeOutputs = async (attempt: SigningAttempt): Promise<boolean> => {
    const wanted = attempt.prerequisiteOutputs.map(([txIn]) => `${txIn.txId}#${txIn.index}`);
    const deadline = Date.now() + SWEEP_CONFIRM_TIMEOUT_MS;
    while (attempt.current() && Date.now() < deadline) {
      const held = new Set(((utxos.value ?? []) as Cardano.Utxo[]).map(([txIn]) => `${txIn.txId}#${txIn.index}`));
      if (wanted.every((ref) => held.has(ref))) return true;
      await new Promise((resolve) => setTimeout(resolve, SWEEP_CONFIRM_POLL_MS));
    }
    return false;
  };

  const submitTx = async (attempt = authorizedAttempt): Promise<void> => {
    if (imported) return;
    if (!attempt?.current() || submitting || !txWitnesses.value || unconfirmedPayment === attempt.cbor) return;
    submitting = true;
    const total = attempt.prerequisites.length + 1;
    let step = total;
    try {
      loading.value = true;

      // A sweep's merges first, in order. One an earlier attempt already sent is not sent again.
      for (const [index, prerequisite] of attempt.prerequisites.entries()) {
        step = index + 1;
        if (submittedPrerequisites.has(prerequisite.id)) continue;
        if (unconfirmedMerge === prerequisite.id) {
          // A lost receipt may belong to a merge already on chain. The exact outputs
          // bound to this payment are evidence that it landed; never rebroadcast it here.
          const held = (utxos.value ?? []) as Cardano.Utxo[];
          const expected = attempt.prerequisiteOutputs.filter(([input]) => input.txId === prerequisite.id);
          if (!expected.length || !expected.every(([input]) => held.some(([utxo]) => utxo.txId === input.txId && utxo.index === input.index))) {
            throw new Error(TX_SUBMIT_UNCONFIRMED_MESSAGE);
          }
          submittedPrerequisites.add(prerequisite.id);
          unconfirmedMerge = null;
          continue;
        }
        options.onProgress?.({ phase: 'sending', step, total });
        const result = await submitSigned(prerequisite.cbor, prerequisiteWitnesses[index]);
        if (!attempt.current()) return;
        if ('error' in result) throw new Error(result.error);
        submittedPrerequisites.add(prerequisite.id);
      }

      step = total;
      if (total > 1) options.onProgress?.({ phase: 'sending', step, total });
      let submitResult = await submitSigned(attempt.cbor, txWitnesses.value);
      if (!attempt.current()) return;
      if ('error' in submitResult && total > 1 && isMissingInputError(submitResult.error)) {
        // The node this reached has not seen the merges yet. Once they are in a block,
        // the same signed payment is valid everywhere: send it again.
        options.onProgress?.({ phase: 'waiting', step, total });
        if (await waitForMergeOutputs(attempt)) {
          submitResult = await submitSigned(attempt.cbor, txWitnesses.value);
          if (!attempt.current()) return;
        }
      }
      if ('error' in submitResult) {
        throw new Error(submitResult.error);
      }

      snackbar.fireSuccess(t(options.successMessageKey, { txId: submitResult.txId }));
      options.onSuccess?.(submitResult.txId);
      if (signsOnDevice(loggedWallet.value?.type)) trackUsage({ type: 'feature_done', subject: 'hardware_sign' });
      if (options.closeOnSuccess?.() ?? true) options.onClose?.();
    } catch (e) {
      if (!attempt.current()) return;
      console.error('Error submitting transaction:', e);
      const reason = e instanceof Error ? friendlyTxError(e) : t('errors.unknownError');
      const message = e instanceof Error ? e.message : '';
      const unconfirmed = message.startsWith(TX_SUBMIT_UNCONFIRMED_MESSAGE) ||
        message.startsWith(SUBMIT_API_ENDPOINT_PREFIX + TX_SUBMIT_UNCONFIRMED_MESSAGE);
      let unconfirmedStep: SweepStop['unconfirmedStep'];
      if (total > 1 && unconfirmed) {
        if (step === total) {
          unconfirmedPayment = attempt.cbor;
          unconfirmedStep = 'payment';
        } else {
          unconfirmedMerge = attempt.prerequisites[step - 1].id;
          unconfirmedStep = 'merge';
        }
      }
      if (total > 1 && options.onInterrupted) options.onInterrupted({ step, total, mergesSent: submittedPrerequisites.size, reason,
        ...(unconfirmedStep ? { unconfirmedStep } : {}),
      });
      else snackbar.setError(total > 1 ? t('send.sweepInterrupted', { step, total, reason }) : reason);
      options.onSubmitFailed?.();
    } finally {
      submitting = false;
      if (total > 1) options.onProgress?.(null);
      if (attempt.current()) {
        loading.value = false;
        isSubmit.value = false;
      }
    }
  };

  // Cross-device signing: this device proposes an unsigned tx and another
  // registered device approves + signs it locally. On approval the returned
  // witness set is routed into the existing submit path (which re-checks the
  // tx body hash before broadcasting).
  const signOnAnotherDevice = async (): Promise<void> => {
    if (imported) return;
    const attempt = beginAttempt();
    if (!attempt) return;
    try {
      if (options.beforeSign && !(await passesBeforeSign(options.beforeSign, attempt))) return;
      // Another device signs one transaction; a sweep is several.
      if (attempt.prerequisites.length > 0) {
        snackbar.setError(t('send.sweepSoftwareOnly'));
        return;
      }
      const tx = attempt.tx;
      if (!tx) {
        throw new Error(t('common.noTransactionToSign'));
      }

      // Serialize the ORIGINAL unsigned tx and hand it to the other device.
      txCbor.value = attempt.cbor;
      const result = (await Messaging.sendToBackgroundFromOptions({
        method: MessageTypes.REQUEST_CROSS_DEVICE_SIGNATURE,
        data: {
          unsignedCbor: txCbor.value,
          intent: t('crossDevice.intentSign'),
          stakeAddress: loggedWallet.value?.stakeAddress,
          ttlMs: 180000,
        },
      })) as { data: { decision?: string; witnessSetCbor?: string; reason?: string } };

      if (!attempt.current()) return;
      if (result.data.decision === 'approved' && result.data.witnessSetCbor) {
        txWitnesses.value = result.data.witnessSetCbor;
        await submitTx(attempt);
      } else if (result.data.reason === CIP113_SIGN_REFUSAL_MESSAGE || result.data.reason === MARKED_TO_FAIL_SIGN_REFUSAL_MESSAGE) {
        // Refused on THIS device, before the relay — the other device was never asked,
        // so the generic "rejected" would blame a co-signer that never saw the request.
        snackbar.setError(friendlyTxError(new Error(result.data.reason)));
      } else {
        // Expired, not sent because the relay does not count this browser, or rejected.
        snackbar.setError(t(signRequestFailureKey(result.data.reason)));
      }
    } catch (e) {
      if (!attempt.current()) return;
      console.error('Error signing on another device:', e);
      snackbar.setError(e instanceof Error ? e.message : t('crossDevice.requestRejected'));
    } finally {
      if (attempt.current()) loading.value = false;
    }
  };

  const handleSign = async (formRef?: SigningForm): Promise<void> => {
    if (loading.value) return;
    if (isSubmit.value) {
      await submitTx();
      return;
    }
    if (requiresRemoteForSend.value) {
      // Policy gate: local signing is disabled; the Send must be approved on a
      // trusted device. Covers every local path (password, PassKey/PRF, autofill)
      // since they all funnel through handleSign.
      snackbar.setError(t('crossDevice.settings.policyRequireHint'));
      return;
    }
    const attempt = beginAttempt();
    if (!attempt) return;
    try {
      if (options.beforeSign && !(await passesBeforeSign(options.beforeSign, attempt))) return;
      // A sweep is signed under one approval, which only the software signers give;
      // the UI never builds one for the others.
      const softwareSigner = loggedWallet.value?.type === WalletType.Normal || loggedWallet.value?.type === WalletType.Google;
      if (attempt.prerequisites.length > 0 && !softwareSigner) {
        snackbar.setError(t('send.sweepSoftwareOnly'));
        return;
      }
      // MPC (Sign-in-with-Google) wallets are WalletType.Google but sign locally
      // like a Normal wallet — via the session-cached reconstructed key. Without
      // this branch, clicking Sign on an MPC wallet fell through and did nothing.
      if (signsOnDevice(loggedWallet.value?.type)) trackUsage({ type: 'feature_open', subject: 'hardware_sign' });
      if (loggedWallet.value?.type === WalletType.Normal || loggedWallet.value?.type === WalletType.Google) {
        if (formRef && !(await formRef.validate()).valid) return;
        if (!attempt.current()) return;
        if (!(await signTx(attempt))) return;
      } else if (loggedWallet.value?.type === WalletType.Keystone) {
        await signKeystoneTx(attempt);
        // Keystone shows overlay - signing continues via QR scan
        return;
      } else if (loggedWallet.value?.type === WalletType.Ledger) {
        if (!(await signLedgerTx(attempt))) return;
      } else if (loggedWallet.value?.type === WalletType.Trezor) {
        if (!(await signTrezorTx(attempt))) return;
      } else {
        return;
      }
      await finishSigning(attempt);
    } catch (error) {
      if (attempt.current()) snackbar.setError(error instanceof Error ? friendlyTxError(error) : t('errors.unknownError'));
    } finally {
      if (attempt.current()) loading.value = false;
    }
  };

  const handlePassKeySuccess = () => {
    const current = captureAuthorization();
    const timer = setTimeout(() => {
      deferredAuth.delete(timer);
      if (current()) void handleSign();
    }, 300);
    deferredAuth.add(timer);
  };

  const handlePassKeyError = (error: string) => {
    console.error('PassKey autofill error:', error);
    snackbar.setError(error || t('security.passKeyAuthFailed'));
  };

  const handlePassKeyAuthSuccess = (pkBytes: Uint8Array) => {
    if (!(options.active?.() ?? true) || disposed) { pkBytes.fill(0); return; }
    privateKeyBytes.value = pkBytes;
    // Automatically proceed to sign after successful authentication
    handlePassKeySuccess();
  };

  const handlePassKeyAuthError = (error: Error) => {
    console.error('PassKey authentication error:', error);
    snackbar.setError(error.message || t('security.passKeyAuthFailed'));
    privateKeyBytes.value?.fill(0);
    privateKeyBytes.value = null;
  };

  return {
    // State
    loading,
    spendingPassword,
    isSubmit,
    isBT,
    txCbor,
    txWitnesses,
    valid,
    passwordRules,
    privateKeyBytes,
    isPrfWallet,
    isBTSupported,
    canSignOnAnotherDevice,
    requiresRemoteForSend,
    // Keystone state
    overlay,
    keystoneScan,
    keystoneType,
    keystoneCbor,

    // Methods
    signTx,
    signLedgerTx,
    submitTx,
    signOnAnotherDevice,
    handleSign,
    captureAuthorization,
    resetState,
    handlePassKeySuccess,
    handlePassKeyError,
    handlePassKeyAuthSuccess,
    handlePassKeyAuthError,
    setPasswordFieldRef,
    // Keystone methods
    onKeystoneScan,
    onKeystoneError,
    onKeystoneProgress,
    backScan,
  };
}
