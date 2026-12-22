import { ref, type Ref } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { WalletType } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { nexusCollateralApi } from '@/api/nexus-collateral-api';
import { toNexusNetwork } from '@/api/nexus-tx-api';
import { mergeWitnessSets } from '@/shared/utils/witnessSets';
import { mergeCosignWitness } from '@/shared/utils/cosignWitness';
import { signsOnDevice, useHardwareTxSigner } from '@/shared/composables/useHardwareTxSigner';
import hardwareLoading from '@/plugins/hardwareLoading';

/**
 * The page side of a transaction the background worker prepares. Three flows run it:
 * Gero's own Send of a programmable token (its own wrapper composable, which keeps that
 * protocol's names out of this file), the rescue of a closed marketplace's listings
 * (`useLegacyRescue`) and the Gero NFT market's list, reprice, cancel, buy and move
 * (`useNftMarketFlow`).
 *
 * The page never builds or handles inputs. It asks the worker to prepare (the caller picks the
 * message and its data: the worker chooses the inputs, has Nexus build, verifies the CBOR
 * against the request and answers `{ success, result: { txCbor, txId, summary } }` or
 * `{ success: false, errorCode }`), shows the verified summary, then signs and submits the
 * CBOR exactly as built:
 *
 *   PREPARE → VERIFY_SPENDING_PASSWORD (password wallets) → SIGN_TX → SUBMIT_TX {txCbor, witnessHex}
 *
 * A hardware wallet signs in the page instead of SIGN_TX (whether the worker's prepare lets a
 * device wallet through is its own call):
 *
 *   PREPARE → device (Ledger, Trezor, Keystone QR) → Nexus co-signs sponsored collateral → SUBMIT_TX
 *
 * A flow with a second signer (`cosign`: Gero Drops' treasury, through Nexus) sends the user's
 * witness set to it after signing and merges its answer before SUBMIT_TX, only once the answer
 * passed `mergeCosignWitness` (vkey witnesses only, each verifying over the transaction id, none
 * for a key the user already signs with, the user's witnesses unchanged):
 *
 *   … → SIGN_TX (or the device) → cosign → SUBMIT_TX {txCbor, merged witness set}
 *
 * From the moment the user's witness set is sent, the second signer can submit the transaction
 * on its own, so every later failure carries `afterCosign`: the wallet submitted nothing, but the
 * transaction may still reach the chain.
 *
 * The device paths ask the worker before signing. When the worker has made signing a one-shot
 * grant, `refusalMessage` is the text of its refusal once that grant is spent or expired: the
 * flow then reports EXPIRED and the user prepares again.
 *
 * OPAQUE CBOR INVARIANT: the prepared `txCbor` is never re-encoded here. SIGN_TX and the
 * devices return a witness set, and SUBMIT_TX merges it into these bytes under a body-hash
 * guard, as the DUST and swap flows do. A Plutus transaction re-encoded can stop matching
 * its script integrity hash.
 */

export type PreparedTxStage = 'idle' | 'preparing' | 'review' | 'signing' | 'submitting' | 'done';

export interface PreparedTxFailure {
  /** The worker's errorCode (or a Nexus 422 code it passed through), or one of this file's own codes. */
  code: string;
  /**
   * Set when the failure came after the user's witness set was handed to the second signer
   * (`cosign`). That party then holds every signature and may submit the transaction itself,
   * so the outcome is unknown whatever the code says.
   */
  afterCosign?: true;
}

/** Credentials for the signature: the spending password, or a PassKey wallet's decrypted root key. Google and hardware wallets need neither. */
export interface PreparedTxCredentials {
  password?: string;
  privateKeyBytes?: Uint8Array;
}

export interface PreparedTxFlowOptions<TFailure extends PreparedTxFailure = PreparedTxFailure, TSummary = unknown> {
  /** Ledger only: the user chose Bluetooth for this signature. USB otherwise. */
  getIsBT?: () => boolean;
  /**
   * The message(s) SIGN_TX and the device paths answer with once the worker no longer allows
   * the prepared transaction to be signed. Left out, no signing failure reads as expiry.
   */
  refusalMessage?: string | readonly string[];
  /**
   * Reads the text of a failed SUBMIT_TX. A code returned means the network refused the
   * transaction for that stated reason (a spent input, say): it was not sent, so the failure
   * carries that code instead of "may have been sent", and the prepared transaction is dropped.
   * Left out, or when it returns nothing, a failed submit stays unconfirmed.
   */
  submitRefusalCode?: (message: string) => string | undefined;
  /**
   * Codes this flow's own caller produces after a transaction is prepared (what `submitRefusalCode`
   * returns). A worker reply carrying one is not believed: it is a failed build, as a reply that
   * carries one of this file's own codes is.
   */
  ownCodes?: readonly string[];
  /**
   * Extra string fields of the worker's failure reply to copy onto `failure` beside the code
   * (the caller's own `TFailure` fields, e.g. a limit the user can act on).
   */
  failureFields?: readonly (Exclude<keyof TFailure, 'code'> & string)[];
  /**
   * Extra fields of the worker's prepare result to keep in `prepared.fields` (non-empty strings
   * only), for a later step that needs them (the claim id `cosign` names, say).
   */
  preparedFields?: readonly string[];
  /**
   * A second signer: called once, after the wallet signed, with the prepared transaction and the
   * user's witness set (hex). Answers its own witness set (hex), which is checked and merged
   * before SUBMIT_TX. Left out, the user's witness set is submitted as it is.
   */
  cosign?: (prepared: PreparedTx<TSummary>, userWitnessHex: string) => Promise<string>;
  /**
   * The code of a failed `cosign` the caller recognises (e.g. the server's own refusal code).
   * Left out, or when it returns nothing or a code this file uses itself, the failure is
   * COSIGN_FAILED.
   */
  cosignFailureCode?: (error: unknown) => string | undefined;
}

export interface PreparedTx<TSummary> {
  txCbor: string;
  txId: string;
  summary: TSummary;
  /** The `preparedFields` the worker's result carried. Absent when none were asked for or found. */
  fields?: Readonly<Record<string, string>>;
}

type Reply<T> = { data?: T } | undefined;

/** The page's own failure codes, beside the worker's and Nexus's. */
export const PREPARED_TX_WRONG_PASSWORD = 'WRONG_PASSWORD';
/** The worker no longer allows the prepared transaction to be signed (spent or expired): prepare again. */
export const PREPARED_TX_EXPIRED = 'EXPIRED';
export const PREPARED_TX_SIGN_FAILED = 'SIGN_FAILED';
export const PREPARED_TX_SUBMIT_FAILED = 'SUBMIT_FAILED';
/**
 * The second signer's answer failed a check (`mergeCosignWitness`): the wallet submitted nothing,
 * but the second signer holds the user's witness and may still send the transaction.
 */
export const PREPARED_TX_COSIGN_INVALID = 'COSIGN_INVALID';
/**
 * The second signer gave no answer the caller recognises: the wallet submitted nothing, but the
 * second signer may still send the transaction.
 */
export const PREPARED_TX_COSIGN_FAILED = 'COSIGN_FAILED';

/** What the worker answers when it could not build, and what a code the page itself uses becomes at prepare time. */
const PREPARE_BUILD_FAILED = 'BUILD_FAILED';
const PAGE_OWN_CODES: ReadonlySet<string> = new Set([
  PREPARED_TX_WRONG_PASSWORD,
  PREPARED_TX_EXPIRED,
  PREPARED_TX_SIGN_FAILED,
  PREPARED_TX_SUBMIT_FAILED,
  PREPARED_TX_COSIGN_INVALID,
  PREPARED_TX_COSIGN_FAILED,
]);

/** Raised inside `signAndSubmit` when the second signer fails: carries the failure code. */
class CosignFailure extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'CosignFailure';
  }
}

export function usePreparedTxFlow<
  TSummary extends { sponsoredCollateralRef?: string },
  TFailure extends PreparedTxFailure = PreparedTxFailure,
>(options: PreparedTxFlowOptions<TFailure, TSummary> = {}) {
  // Ledger, Trezor and Keystone sign in the page. The host renders KeystoneSignDialog off
  // `keystone`'s refs.
  const hardware = useHardwareTxSigner({ getIsBT: options.getIsBT });
  const stage = ref<PreparedTxStage>('idle');
  // Cast: `ref<T>` unwraps a generic T (UnwrapRef), which the compiler cannot reduce for a type parameter.
  const prepared = ref(null) as Ref<PreparedTx<TSummary> | null>;
  const failure = ref(null) as Ref<TFailure | null>;
  const submittedTxId = ref<string | null>(null);

  const refusals: readonly string[] =
    options.refusalMessage === undefined ? [] : typeof options.refusalMessage === 'string' ? [options.refusalMessage] : options.refusalMessage;
  const isRefusal = (message: unknown): boolean => typeof message === 'string' && refusals.includes(message);

  function fail(code: string, details: Partial<TFailure> = {}): false {
    failure.value = { code, ...details } as TFailure;
    return false;
  }

  /** The caller's extra failure fields that the worker's reply carries as non-empty strings. */
  function failureDetails(reply: Record<string, unknown>): Partial<TFailure> {
    const details: Record<string, string> = {};
    for (const field of options.failureFields ?? []) {
      const value = reply[field];
      if (typeof value === 'string' && value) details[field] = value;
    }
    return details as Partial<TFailure>;
  }

  /**
   * The code of a failed prepare. Nothing was signed or submitted yet, so a reply that carries a code
   * this flow uses for those later stages (a worker passing a builder's code through, say) cannot
   * mean what the code means there: it would read as a password prompt, an expiry, or "may have
   * been sent". Those are a failed build.
   */
  function prepareFailureCode(code: unknown): string {
    if (typeof code !== 'string') return PREPARE_BUILD_FAILED;
    return PAGE_OWN_CODES.has(code) || options.ownCodes?.includes(code) ? PREPARE_BUILD_FAILED : code;
  }

  /** The asked-for extra fields of a prepare result that are non-empty strings, or undefined. */
  function preparedFields(result: Record<string, unknown>): Record<string, string> | undefined {
    const fields: Record<string, string> = {};
    for (const field of options.preparedFields ?? []) {
      const value = result[field];
      if (typeof value === 'string' && value) fields[field] = value;
    }
    return Object.keys(fields).length ? fields : undefined;
  }

  /** Have the worker build and verify the transaction. True when a summary is ready to review. */
  async function prepare(method: MessageTypes, data: unknown): Promise<boolean> {
    failure.value = null;
    prepared.value = null;
    stage.value = 'preparing';
    const reply = (await Messaging.sendToBackgroundFromOptions({ method, data }).catch(() => undefined)) as Reply<
      Record<string, unknown> & { success?: boolean; result?: PreparedTx<TSummary>; errorCode?: string }
    >;
    const replyData = reply?.data;
    const result = replyData?.result;
    if (!replyData?.success || !result?.txCbor || !result.txId || !result.summary) {
      stage.value = 'idle';
      return fail(prepareFailureCode(replyData?.errorCode), replyData ? failureDetails(replyData) : {});
    }
    const fields = preparedFields(result as unknown as Record<string, unknown>);
    prepared.value = { txCbor: result.txCbor, txId: result.txId, summary: result.summary, ...(fields && { fields }) };
    stage.value = 'review';
    return true;
  }

  /** Sign the prepared transaction and submit it. True once the network accepted it. */
  async function signAndSubmit(credentials: PreparedTxCredentials = {}): Promise<boolean> {
    const transaction = prepared.value;
    if (!transaction) return fail(PREPARED_TX_EXPIRED);
    failure.value = null;
    stage.value = 'signing';
    // Once a signature exists the transaction may reach the network, so no later failure may
    // read as "nothing was sent", and a spent signing grant means a retry builds again.
    let signedOnce = false;
    // Once the user's witness set went to the second signer, it may submit on its own.
    let cosignSent = false;
    const failAfterSign = (code: string): false =>
      fail(code, (cosignSent ? { afterCosign: true } : {}) as Partial<TFailure>);
    const unconfirmed = (): false => {
      prepared.value = null;
      stage.value = 'idle';
      return failAfterSign(PREPARED_TX_SUBMIT_FAILED);
    };
    // The worker refuses once its signing grant is used or expired: the user builds again.
    const expired = (): false => {
      prepared.value = null;
      stage.value = 'idle';
      return fail(PREPARED_TX_EXPIRED);
    };
    try {
      let witnessHex: string;
      if (signsOnDevice(walletStore.loggedWallet?.type)) {
        try {
          witnessHex = await withSponsorCosignature(transaction, await signOnDevice(transaction.txCbor));
        } catch (e) {
          // Nothing has left the page: a device signature is only ever sent with SUBMIT_TX.
          if (e instanceof Error && isRefusal(e.message)) return expired();
          stage.value = 'review';
          return fail(PREPARED_TX_SIGN_FAILED);
        }
      } else {
        if (credentials.password !== undefined) {
          const verify = (await Messaging.sendToBackgroundFromOptions({
            method: MessageTypes.VERIFY_SPENDING_PASSWORD,
            data: { password: credentials.password },
          })) as Reply<{ success?: boolean }>;
          if (!verify?.data?.success) {
            stage.value = 'review';
            return fail(PREPARED_TX_WRONG_PASSWORD);
          }
        }

        const signed = (await Messaging.sendToBackgroundFromOptions({
          method: MessageTypes.SIGN_TX,
          data: {
            txCbor: transaction.txCbor,
            partialSign: false,
            utxos: (walletStore.utxos ?? []) as Cardano.Utxo[],
            addresses: walletStore.keys,
            mergeWitnesses: false,
            ...(credentials.password !== undefined ? { password: credentials.password } : {}),
            ...(credentials.privateKeyBytes ? { privateKeyBytes: Array.from(credentials.privateKeyBytes) } : {}),
          },
        })) as Reply<{ witnesses?: string; error?: string }>;
        if (signed?.data?.error || typeof signed?.data?.witnesses !== 'string' || !signed.data.witnesses.trim()) {
          if (isRefusal(signed?.data?.error)) return expired();
          stage.value = 'review';
          return fail(PREPARED_TX_SIGN_FAILED);
        }
        witnessHex = signed.data.witnesses;
      }

      if (options.cosign) {
        // The user's signature is spent either way (the worker's grant is used up), so any
        // failure here drops the prepared transaction. The wallet submits nothing, but the second
        // signer now holds the user's witness and may send the transaction itself.
        cosignSent = true;
        try {
          witnessHex = await withCosignature(options.cosign, transaction, witnessHex);
        } catch (e) {
          prepared.value = null;
          stage.value = 'idle';
          return failAfterSign(e instanceof CosignFailure ? e.code : PREPARED_TX_COSIGN_FAILED);
        }
      }

      signedOnce = true;
      stage.value = 'submitting';
      const submitted = (await Messaging.sendToBackgroundFromOptions({
        method: MessageTypes.SUBMIT_TX,
        data: { txCbor: transaction.txCbor, witnessHex },
      })) as Reply<{ txId?: string; error?: string }>;
      const txId = submitted?.data?.txId;
      if (submitted?.data?.error || typeof txId !== 'string' || !txId.trim()) {
        const refused = typeof submitted?.data?.error === 'string' ? options.submitRefusalCode?.(submitted.data.error) : undefined;
        if (!refused) return unconfirmed();
        // The network refused the wallet's submit for a reason the caller recognised (after a
        // co-signature, the second signer may still have sent the transaction).
        prepared.value = null;
        stage.value = 'idle';
        return failAfterSign(refused);
      }
      submittedTxId.value = txId.trim();
      stage.value = 'done';
      return true;
    } catch {
      if (signedOnce) return unconfirmed();
      stage.value = 'review';
      return fail(PREPARED_TX_SIGN_FAILED);
    } finally {
      credentials.privateKeyBytes?.fill(0);
    }
  }

  /** The second signer's witness, checked and merged into the user's. Throws CosignFailure. */
  async function withCosignature(
    cosign: NonNullable<PreparedTxFlowOptions<TFailure, TSummary>['cosign']>,
    transaction: PreparedTx<TSummary>,
    userWitnessHex: string,
  ): Promise<string> {
    let answer: string;
    try {
      answer = await cosign(transaction, userWitnessHex);
    } catch (e) {
      const named = options.cosignFailureCode?.(e);
      throw new CosignFailure(typeof named === 'string' && named && !PAGE_OWN_CODES.has(named) ? named : PREPARED_TX_COSIGN_FAILED);
    }
    if (typeof answer !== 'string' || !answer) throw new CosignFailure(PREPARED_TX_COSIGN_INVALID);
    try {
      return await mergeCosignWitness(transaction.txCbor, transaction.txId, userWitnessHex, answer);
    } catch {
      throw new CosignFailure(PREPARED_TX_COSIGN_INVALID);
    }
  }

  /** The witness set from the logged wallet's device. Ledger and Trezor show the "continue on your device" prompt; Keystone has its QR dialog. */
  async function signOnDevice(txCbor: string): Promise<string> {
    const type = walletStore.loggedWallet?.type;
    if (type === WalletType.Ledger || type === WalletType.Trezor) hardwareLoading.begin(type);
    try {
      return await hardware.sign(txCbor);
    } finally {
      hardwareLoading.end();
    }
  }

  /**
   * Collateral Nexus lent for this transaction needs the pool's witness too. SIGN_TX adds it
   * in the worker for software wallets; a device signs in the page, so it is fetched here.
   * The verifier reported the ref only when the transaction puts none of the wallet's own ADA
   * up as collateral.
   */
  async function withSponsorCosignature(transaction: PreparedTx<TSummary>, witnessHex: string): Promise<string> {
    const ref = transaction.summary.sponsoredCollateralRef;
    if (!ref) return witnessHex;
    const { witness } = await nexusCollateralApi.cosign(transaction.txCbor, ref, toNexusNetwork(walletStore.loggedWallet?.network));
    return mergeWitnessSets(witnessHex, witness);
  }

  function reset(): void {
    stage.value = 'idle';
    prepared.value = null;
    failure.value = null;
    submittedTxId.value = null;
  }

  return { stage, prepared, failure, submittedTxId, prepare, signAndSubmit, reset, keystone: hardware.keystone };
}
