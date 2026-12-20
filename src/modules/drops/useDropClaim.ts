import { computed, ref } from 'vue';
import { MessageTypes } from '@/models/MessageTypes';
import { walletStore } from '@/stores/walletStore';
import { cosignDropClaim, DropsApiError, getDropBalances, type DropBalances } from '@/api/drops-api';
import { DROP_CLAIM_EXPIRED_MESSAGE, DROP_CLAIM_SIGN_REFUSAL_MESSAGE } from '@/chrome/dropClaimSigning';
import { isInputAlreadySpentError } from '@/shared/utils/submitErrors';
import { usePreparedTxFlow, type PreparedTxFlowOptions } from '@/shared/composables/usePreparedTxFlow';

/**
 * Gero Drops, page side: read what the logged wallet can claim, then claim it.
 *
 *   load() → getDropBalances(stake address, network)
 *   claim(projectIds) → DROPS_PREPARE_CLAIM { projectIds }: the worker takes everything else from
 *     the logged wallet, has Nexus build, verifies the CBOR and answers `{ txCbor, txId, claimId,
 *     summary }`
 *   signAndSubmit(credentials) → SIGN_TX → cosignDropClaim(claimId, user witness) → the answer
 *     checked and merged (`mergeCosignWitness`) → SUBMIT_TX { txCbor, merged witness set }
 *
 * The CBOR is never re-encoded. Errors are a closed kind (`errorKind`), never text: the dialog
 * picks its own copy for each. Once the signed claim went to Nexus, Nexus holds every signature
 * and can send the claim itself, so every failure from then on is `cosignUnsure` (the claim may
 * have gone through), never a "nothing was sent" kind.
 */

/** What a failed claim means for the user. */
export type DropClaimErrorKind =
  /** The worker refused the built claim before signing: it did not pass the wallet's checks, nothing was signed. */
  | 'checksFailed'
  /**
   * Any failure after the signed claim went to Nexus for the treasury's co-signature (a refused or
   * unreadable co-signature, a co-sign error, a refused submit): the wallet submitted nothing, but
   * Nexus holds every signature and the claim may still go through.
   */
  | 'cosignUnsure'
  /** The prepared claim is gone or expired: build it again. */
  | 'buildAgain'
  /** Not enough spendable ADA for the fee (some may still be confirming). */
  | 'insufficientFunds'
  /** The wallet is still syncing its chain tip. */
  | 'syncing'
  /** Busy, rate-limited or unreachable: try again later. */
  | 'tryLater'
  | 'nothingToClaim'
  /** This wallet or network cannot claim. */
  | 'unsupported'
  | 'wrongPassword'
  | 'signFailed'
  /** The submit failed without a stated reason: the claim may have been sent. */
  | 'mayHaveBeenSent'
  | 'failed';

/** Codes of the worker's verifier (dropClaimVerify.ts): refusals before anything is signed. */
const CHECK_CODES: ReadonlySet<string> = new Set([
  'CONTEXT',
  'TX_ID',
  'QUOTE',
  'NETWORK',
  'FORBIDDEN_FIELD',
  'COLLATERAL',
  'WITNESS',
  'VALIDITY',
  'SIGNERS',
  'INPUTS',
  'NETWORK_FEE',
  'PROJECT_FEE',
  'OUTPUTS',
  'FEE_OUTPUT',
  'WALLET_TOKENS',
  'TOKENS',
  'ADA',
  'BALANCE',
]);

/** A submit the network refused because an input is gone: nothing was sent, build again. */
export const DROP_CLAIM_INPUT_SPENT = 'INPUT_SPENT';

const KIND_BY_CODE: Readonly<Record<string, DropClaimErrorKind>> = {
  CLAIM_EXPIRED: 'buildAgain',
  CLAIM_UNKNOWN: 'buildAgain',
  QUOTE_TTL: 'buildAgain',
  EXPIRED: 'buildAgain',
  [DROP_CLAIM_INPUT_SPENT]: 'buildAgain',
  INSUFFICIENT_FUNDS: 'insufficientFunds',
  TIP_UNKNOWN: 'syncing',
  RATE_LIMITED: 'tryLater',
  TREASURY_BUSY: 'tryLater',
  INPUT_IN_USE: 'tryLater',
  INPUTS_UNPROVEN: 'tryLater',
  UNAVAILABLE: 'tryLater',
  NOTHING_TO_CLAIM: 'nothingToClaim',
  WALLET_UNSUPPORTED: 'unsupported',
  NETWORK_UNSUPPORTED: 'unsupported',
  WRONG_PASSWORD: 'wrongPassword',
  SIGN_FAILED: 'signFailed',
  SUBMIT_FAILED: 'mayHaveBeenSent',
};

/**
 * The kind of a failure. Pure; a code nobody here knows is `failed`. Anything after the co-sign
 * request (`afterCosign`) is `cosignUnsure`, whatever its code.
 */
export function dropClaimErrorKind(code: string, afterCosign = false): DropClaimErrorKind {
  if (afterCosign) return 'cosignUnsure';
  if (CHECK_CODES.has(code)) return 'checksFailed';
  return Object.prototype.hasOwnProperty.call(KIND_BY_CODE, code) ? KIND_BY_CODE[code] : 'failed';
}

/** The verified summary as the worker serialises it (amounts as decimal strings). */
export interface DropClaimSummaryView {
  txId: string;
  networkFee: string;
  claimFeeLovelace: string;
  /** Null when no Gero fee is due. */
  feeAddress: string | null;
  tokensReceived: { unit: string; amount: string }[];
  walletLovelaceOut: string;
  /** A claim never borrows Nexus's pool collateral (the verifier refuses collateral). */
  sponsoredCollateralRef?: undefined;
}

export type DropClaimOptions = Pick<PreparedTxFlowOptions, 'getIsBT'>;

export function useDropClaim(options: DropClaimOptions = {}) {
  const flow = usePreparedTxFlow<DropClaimSummaryView>({
    getIsBT: options.getIsBT,
    refusalMessage: [DROP_CLAIM_EXPIRED_MESSAGE, DROP_CLAIM_SIGN_REFUSAL_MESSAGE],
    submitRefusalCode: (text) => (isInputAlreadySpentError(text) ? DROP_CLAIM_INPUT_SPENT : undefined),
    ownCodes: [DROP_CLAIM_INPUT_SPENT],
    preparedFields: ['claimId'],
    cosign: (prepared, userWitnessHex) => {
      const claimId = prepared.fields?.['claimId'];
      if (!claimId) return Promise.reject(new DropsApiError('BAD_RESPONSE'));
      return cosignDropClaim(claimId, userWitnessHex, String(walletStore.loggedWallet?.network ?? ''));
    },
    cosignFailureCode: (error) => (error instanceof DropsApiError ? error.code : undefined),
  });

  const balances = ref<DropBalances | null>(null);
  const loading = ref(false);
  const loadError = ref<DropClaimErrorKind | null>(null);
  const errorKind = computed<DropClaimErrorKind | null>(() => (flow.failure.value ? dropClaimErrorKind(flow.failure.value.code, flow.failure.value.afterCosign === true) : null));

  /** Read what the logged wallet can claim. True when `balances` is current. */
  async function load(): Promise<boolean> {
    const wallet = walletStore.loggedWallet;
    const stakeAddress = typeof wallet?.stakeAddress === 'string' ? wallet.stakeAddress : '';
    const network = typeof wallet?.network === 'string' ? wallet.network : '';
    loading.value = true;
    loadError.value = null;
    try {
      if (!stakeAddress || !network) throw new DropsApiError('UNAVAILABLE');
      balances.value = await getDropBalances(stakeAddress, network);
      return true;
    } catch (error) {
      balances.value = null;
      loadError.value = dropClaimErrorKind(error instanceof DropsApiError ? error.code : 'UNAVAILABLE');
      return false;
    } finally {
      loading.value = false;
    }
  }

  /** Have the worker build and verify a claim of these projects. True when a summary is ready to review. */
  function claim(projectIds: number[]): Promise<boolean> {
    return flow.prepare(MessageTypes.DROPS_PREPARE_CLAIM, { projectIds });
  }

  return { ...flow, balances, loading, loadError, errorKind, load, claim };
}
