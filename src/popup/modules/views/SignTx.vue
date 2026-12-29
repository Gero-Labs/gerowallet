<template>
  <v-form ref="form" v-model="valid" class="fill-height">
    <PopupHeader :title="t('navigation.transactionSummary')" ref="popupHeader" :show-website="!(route.query['website'] === 'undefined' || Object.keys(route.query).length === 0)">
      <!-- The approval's one scroll area. The password and the buttons below it stay put. It takes
           keyboard focus itself, so Page Down and the arrow keys move it without tabbing into it. -->
      <v-card-text ref="summaryBody" class="sign-tx-body d-flex flex-column justify-space-between pa-0" style="flex: 1 1 auto; overflow-y: auto; max-height: 100%; height: 0;" tabindex="0" role="region" :aria-label="t('navigation.transactionSummary')">
        <EmbeddedSiteWarning class="mb-2" :embedded-in="request?.embeddedIn" />
        <DappAddress class="mb-2" :address="recipient" :risk="typeof risks?.addressRisk === 'number' ? DappRisk[risks.addressRisk] : risks?.addressRisk" />
        <!-- Every output, not just the first recipient (same card as the side panel). Its header
             carries Cardano Shield's verdict, where the side panel shows it too: the gauge further
             down starts out of view at the popup's size. Here Sign does not wait for the score (the
             side panel holds it behind an acknowledgement on a high one). -->
        <TransactionDetailsCard
          v-if="approvalCard"
          :outputs="approvalCard.outputs"
          :withdrawal="approvalCard.withdrawal"
          :totals="approvalCard.totals"
          :risk-badge="txRiskBadge"
          :risk-loading="shieldScanRuns && loading"
          :risk-reasons="riskReasons"
          class="mb-2"
        />
        <!-- Same effects list and network guard as the side panel, in the same place, straight after
             the details: certificates, withdrawals, votes, proposals, mint/burn, collateral, reference
             inputs, required signers, validity, and the blocking banners. The cards and the gauge below
             no longer shrink, so anything after them starts out of view at the popup's size. -->
        <TxApprovalIntents
          v-if="approvalSummary"
          :summary="approvalSummary"
          v-model:network-ack="networkMismatchAck"
          v-model:foreign-value-ack="foreignValueAck"
          v-model:market-ack="marketAck"
          v-model:inputs-misreported-ack="inputsMisreportedAck"
          :inputs-misreported="inputsMisreported"
        />
        <!-- The summary could not be built from the transaction (blocking): Sign waits for the same
             explicit acknowledgement the side panel asks for. -->
        <v-alert
          v-if="txDecodeFailed"
          type="error"
          variant="tonal"
          density="compact"
          class="mb-2"
          data-testid="tx-decode-failed-banner"
        >
          <div class="font-weight-bold">{{ $t('signTx.decodeFailedTitle') }}</div>
          <div class="text-caption">{{ $t('signTx.decodeFailedBody') }}</div>
          <v-checkbox
            v-model="decodeFailedAck"
            color="error"
            hide-details
            density="compact"
            class="mt-2"
            :label="$t('signTx.decodeFailedAck')"
          />
        </v-alert>
        <TransactionCard v-if="swapDetails" :transaction="swapDetails.give" :risk="true">
          {{ $t('navigation.youreGiving') }}
          <v-tooltip location="bottom" >
            <template v-slot:activator="{ props: activatorProps }">
              <v-icon class="ml-1" size="small" color="var(--g-icon-muted)" v-bind="activatorProps" >
                mdi-information-outline
              </v-icon>
            </template>
            <div>
              <span>{{ $t('wallet.tokensWillBeSent', { currency: networks.resolveCurrencyTicker(loggedWallet?.chain, loggedWallet?.network) }) }}</span>
            </div>
          </v-tooltip>
        </TransactionCard>
        <TransactionCard v-if="swapDetails" :transaction="swapDetails.receive" :risk="risks?.receivingRisk">
          {{ $t('navigation.youreReceiving') }}
          <v-tooltip location="bottom"  content-class="custom-tooltip">
            <template v-slot:activator="{ props: activatorProps }">
              <v-icon class="ml-1" size="small" color="var(--g-icon-muted)" v-bind="activatorProps" >
                mdi-information-outline
              </v-icon>
            </template>
            <div>
              <span>{{ $t('wallet.tokensWillBeReceived', { currency: networks.resolveCurrencyTicker(loggedWallet?.chain, loggedWallet?.network) }) }}</span>
            </div>
          </v-tooltip>
        </TransactionCard>
        <v-row no-gutters style="flex: none; position: relative;">
          <v-col cols="12" class="justify-center text-center">
            <TransactionRisk
              :risk="ownFinding ? txRiskBadge?.label : typeof risks?.score === 'number' ? DappScore[risks.score] : risks?.score"
              :loading="loading && !ownFinding"
              :own="ownFinding"
            />
          </v-col>
          <div style="position: absolute; bottom: 0; right: 0;">
            <CopyButton x-small :value="request?.data ? request?.data.tx : ''" :title="'CBOR'"></CopyButton>
          </div>
        </v-row>
        <!-- Display only, after every warning above: inputs to outputs, an input the wallet can't
             resolve shown as unknown. Drawn only beside a summary: when the summary could not be built,
             the decode-failed warning stands alone rather than next to a simpler, confident picture. -->
        <TxApprovalFlow
          class="mt-2"
          :tx="approvalSummary ? (tx ?? null) : null"
          :own-addresses="flowOwnAddresses"
          :own-utxos="provenOwnUtxos"
          :deposits="approvalDeposits"
          :token-info="resolveAssetInfo"
          :currency-symbol="networks.resolveCurrencySymbol(loggedWallet?.chain, loggedWallet?.network)"
        />
        <!-- Pinned to the bottom edge of the scroll area, right above the controls, and drawn inside
             the scroll area so the controls never move when it comes or goes. While Sign is held it
             says why and brings the unticked box into view (a disabled button takes no click, and
             hardware and PassKey wallets have no password field to press Enter in). Otherwise it
             counts the warnings still below the visible part. -->
        <div class="sign-tx-cue" aria-live="polite" aria-atomic="true">
          <button
            v-if="signBlocked"
            type="button"
            class="sign-tx-cue-btn sign-tx-cue-btn--blocked t-caption"
            data-testid="sign-tx-ack-cue"
            @click="showPendingAcknowledgement()"
          >
            <v-icon size="14" color="error" class="mr-1">mdi-alert-circle-outline</v-icon>
            {{ $t('signTx.ackPendingCue') }}
          </button>
          <button
            v-else-if="hiddenWarnings.length > 0"
            type="button"
            class="sign-tx-cue-btn t-caption"
            data-testid="sign-tx-warnings-cue"
            @click="showHiddenWarning()"
          >
            <v-icon size="14" color="warning" class="mr-1">mdi-chevron-down</v-icon>
            {{ $t('signTx.warningsBelow', { count: hiddenWarnings.length }, hiddenWarnings.length) }}
          </button>
        </div>
      </v-card-text>
      <v-card-actions class="sign-tx-controls justify-center pa-0 pt-2">
        <div class="flex-grow-1">
          <v-row>
            <v-col cols="12" v-if="loggedWallet.type === WalletType.Normal && !isPrfWallet">
              <PassKeyPasswordField
                ref="passwordField"
                :model-value="spendingPassword"
                @update:model-value="spendingPassword = $event"
                outlined
                dense
                hide-details="auto"
                :placeholder="t('navigation.typeYourSpendingPassword')"
                :rules="[rules.required()]"
                required
                @enter="sign"
                @passkey-autofill-success="handlePassKeySuccess"
                @passkey-autofill-error="handlePassKeyError"
                class="w-100"
              />
            </v-col>
            <!-- PRF Wallet: PassKey Button or Submit Button -->
            <v-col cols="12" v-else-if="loggedWallet.type === WalletType.Normal && isPrfWallet" class="pt-3 pb-0">
              <!-- Before signing: PassKey button -->
              <PassKeyAuthButton
                v-if="!witnesses"
                :disabled="txSignLoading || signBlocked"
                @success="handlePassKeyAuthSuccess"
                @error="handlePassKeyAuthError"
                block
                class="mb-2"
              />
              <!-- After signing: Submit button -->
              <v-btn
                v-else
                block
                class="geroButton"
                @click="sign"
                :disabled="txSignLoading || signBlocked"
                :loading="txSignLoading"
              >
                {{ $t('common.confirm') }}
              </v-btn>
            </v-col>
            <v-col cols="12" v-else-if="loggedWallet.btSupported" class="py-0">
              <v-card-subtitle class="pa-0 text-center justify-center pt-0" style="color: var(--g-text-0)">
                <ToggleSwitch
                  :text-left="t('wallet.usb')"
                  icon-left="mdi-usb"
                  :text-right="t('wallet.bluetooth')"
                  icon-right="mdi-bluetooth"
                  v-model="isBT"
                  :disabled="txSignLoading"
                />
              </v-card-subtitle>
            </v-col>
            <v-col cols="12" v-else-if="loggedWallet.type === WalletType.Keystone" class="pt-3 pb-0">
              <v-alert type="info" color="primary" variant="text" border="start" density="compact" class="py-1 my-0" style="line-height: 1.2">
                <span style="color: var(--g-text-0); font-size: 12px">
                  {{ $t('wallet.scanQRWithKeystone') }}
                </span>
              </v-alert>
            </v-col>
            <v-col cols="12" v-else-if="loggedWallet.type === WalletType.Trezor" class="pt-3 pb-0">
              <v-alert type="info" color="primary" variant="text" border="start" density="compact" class="py-1 my-0" style="line-height: 1.2">
                <span style="color: var(--g-text-0); font-size: 12px">
                  {{ $t('wallet.signTxWithTrezor') }}
                </span>
              </v-alert>
            </v-col>
            <v-col :cols="isPrfWallet ? 12 : 6">
              <v-btn block variant="outlined" color="error" class="capitalize" @click="decline" :disabled="txSignLoading">
                {{ $t('wallet.decline') }}
              </v-btn>
            </v-col>
            <!-- Hide action button for PRF wallets (handled above) -->
            <v-col cols="6" v-if="!isPrfWallet">
              <v-btn block class="geroButton" @click="sign" :disabled="!valid || txSignLoading || signBlocked" :loading="txSignLoading">
                {{txAutoSubmit ? $t('wallet.signAndConfirm') : !witnesses ? $t('wallet.sign') : $t('common.confirm')}}
              </v-btn>
            </v-col>
          </v-row>
        </div>
      </v-card-actions>

      <!-- Keystone QR Code Overlay -->
      <v-overlay

        opacity="0.99"
        scrim="var(--g-scrim-cover)"
        :model-value="keystoneOverlay"
        persistent
        contained
        class="hardwareOverlay align-center justify-center"
      >
        <v-alert
          color="var(--g-text-0)"
          density="compact"
          variant="outlined"
          type="info"
          border="start"
          prominent
          v-if="!keystoneScan"
          class="mt-2 mb-2"
        >
          <b style="font-size: 16px;">{{ $t('wallet.instructions') }}</b>
          <ul class="text-left" style="line-height: 1.3; font-size: 11px; margin-top: 4px; padding-left: 10px;">
            <li>{{ $t('wallet.unlockKeystone') }}</li>
            <li>{{ $t('wallet.selectScanQR') }} <v-icon size="x-small">mdi-line-scan</v-icon></li>
            <li>{{ $t('wallet.useKeystoneToScan') }}</li>
            <li>{{ $t('wallet.approveAndScanNext') }}</li>
          </ul>
        </v-alert>

        <v-alert
          color="var(--g-text-0)"
          density="compact"
          variant="outlined"
          type="info"
          border="start"
          v-else
          class="mt-2 mb-2"
          prominent
        >
          <b style="font-size: 16px;">{{ $t('wallet.scanQRCode') }}</b>
          <ul class="text-left" style="line-height: 1.3; font-size: 11px; margin-top: 4px; padding-left: 10px;">
            <li>{{ $t('wallet.adjustDistance') }}</li>
            <li>{{ $t('wallet.useLowDensity') }}</li>
          </ul>
        </v-alert>

        <div v-if="!keystoneScan && keystoneCbor" style="max-width: 300px; margin: 0 auto;">
          <AnimatedQRCode :type="keystoneType" :cbor="keystoneCbor" :size="300" :capacity="100" />
        </div>
        <div v-else>
          <AnimatedQRScanner
            purpose="sign"
            :urTypes="['cardano-signature']"
            width="100%"
            height="260px"
            @scan="onKeystoneScan"
            @error="onKeystoneError"
            @progress="onKeystoneProgress"
          />
        </div>

        <div class="text-center pt-2">
          <v-btn variant="text" size="small" @click="backKeystoneScan" class="mr-2">
            {{ keystoneScan ? $t('common.back') : $t('common.cancel') }}
          </v-btn>
          <v-btn
            v-if="!keystoneScan"
            size="small"
            class="geroButton"
            @click="keystoneScan = true"
          >
            {{ $t('common.next') }}
          </v-btn>
        </div>
      </v-overlay>
    </PopupHeader>
  </v-form>
</template>
<script setup lang="ts">
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, shallowRef, toRefs, watch } from 'vue';
import { PENDING_ACKNOWLEDGEMENT_SELECTOR, shieldRiskBadge, warningsBelow } from '@/shared/utils/approvalCues';
import { ownOutputPositions, shieldReasons } from '@/shared/utils/shieldScan';
import { passwordCheckFailure } from '@/shared/utils/passwordCheck';
import { useApprovalFreshness, awaitFreshApproval, StaleApprovalError } from "@/shared/composables/useApprovalFreshness";
import type { Cip45Authorization } from '@/services/cip45/types';
import { DappRisk, DappScore, type TxScanResponse } from '@/models/cardano-shield-types';
import { getErrorMessage } from '@/shared/utils/errorHandler';
import { signRefusalText } from '@/shared/utils/txErrors';
import { validateCip45Signing } from '@/services/cip45/signingAuthorization';
import { useTranslation } from '@/shared/composables/useTranslation';
import PopupHeader from '@/popup/modules/components/PopupHeader.vue';
import EmbeddedSiteWarning from '@/shared/components/EmbeddedSiteWarning.vue';
import {
  BackgroundResponse,
  Messaging,
  SignTxResponse,
  VerifyPasswordResponse,
} from '@/chrome/messaging';
import { TxSignError } from '@/chrome/config';
import rules from '@/utils/rules';
import DappAddress from '@/popup/modules/components/DappAddress.vue';
import TransactionCard from '@/popup/modules/components/TransactionCard.vue';
import TransactionRisk from '@/popup/modules/components/TransactionRisk.vue';
import PassKeyPasswordField from '@/shared/components/PassKeyPasswordField.vue';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import {
  diffAssetsFromIncomingToOutgoing,
  getPayAndReceiveTokens,
} from '@/shared/utils/builder';
import networks from '@/utils/networks';
import { Blockchain, coin_type, purpose, WalletType, Network } from '@/models/types';
import snackbar from '@/plugins/snackbar';
import cardanoShieldApi from '@/api/cardano-shield-api';
import CopyButton from '@/shared/components/CopyButton.vue';
import TxApprovalIntents from '@/shared/components/TxApprovalIntents.vue';
import TransactionDetailsCard from '@/shared/components/TransactionDetailsCard.vue';
import TxApprovalFlow from '@/shared/components/TxApprovalFlow.vue';
import { approvalContextFromKeys, approvalDepositsFrom, approvalMarketContext, buildTxApprovalSummary, toTransactionDetailsCardProps, type TxApprovalSummary } from '@/shared/utils/txApprovalSummary';
import { useApprovalAssetInfo } from '@/shared/composables/useApprovalAssetInfo';
import { approvalRisk, approvalRiskBadge } from '@/shared/utils/approvalRisk';
import { useProvenApprovalUtxos } from '@/shared/composables/useProvenApprovalUtxos';
import filters from '@/shared/utils/filters';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import { walletStore } from '@/stores/walletStore';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import { signsOnDevice } from '@/shared/composables/useHardwareTxSigner';
import { networkStore } from '@/stores/networkStore';
import { tokenMetadataStore } from '@/stores/tokenMetadataStore';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { deserializeCardanoJsSdkTx } from '@/chrome/cardanoJsSdkCbor';
import { coalesceValueQuantities } from '@cardano-sdk/core';
import { MessageTypes } from '@/models/MessageTypes';
import ledgerUtils from '@/shared/utils/ledger';
import ledger from '@/shared/utils/ledger';
import { dispatchTrezor } from '@/shared/utils/trezorDispatch';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import hardwareLoading from '@/plugins/hardwareLoading';
import { createKeystoneSignRequest, KeystoneSignRequestResponse, keystoneTxWitnessSet } from '@/shared/utils/keystone';
import { UR } from '@keystonehq/keystone-sdk';
import AnimatedQRCode from '@/shared/components/AnimatedQRCode.vue';
import AnimatedQRScanner from '@/shared/components/AnimatedQRScanner.vue';
import { debugLog } from '@/utils/debug';

const { t } = useTranslation();
/**
 * A signing error as the user sees it: the worker's and the signers' fixed refusals in their language, anything else as it is.
 * `marketApproval`: on this screen the market refusal means a dApp's market approval ran out.
 */
const signErrorText = (e: unknown, fallback: string): string => {
  const message = getErrorMessage(e, '');
  return signRefusalText(message, { marketApproval: true }) ?? (message || fallback);
};
const { loggedWallet, config, keys } = toRefs(walletStore);
const utxos = computed(() => loggedWallet.value?.chain === Blockchain.CARDANO ? walletStore.utxos as Cardano.Utxo[] : []);

const isBT = ref(false);
const risks = ref<TxScanResponse | { addressRisk: 'unknown'; score: 'unknown'; receivingRisk?: boolean }>(undefined);
const spendingPassword = ref('');
const privateKeyBytes = ref<Uint8Array | null>(null);
interface SignTxRequest {
  /** Browser-derived embedding site, set by the background (see EmbeddedSiteWarning). */
  embeddedIn?: string | null;
  data?: {
    tx: string;
    partialSign?: boolean;
    mergeWitnesses?: boolean;
    cip45Authorization?: Cip45Authorization;
  };
}
const request = ref<SignTxRequest | null>(null);
const tx = ref<Cardano.Tx | undefined>(undefined);
// Vuetify 4 writes the form model only once an input registers. Hardware wallets
// render none, so start from the empty-form result instead of a disabled Sign.
const valid = ref(true);
const passwordField = ref<{ showError(message: string): void } | null>(null);
const txSignLoading = ref(false);
const loading = ref(true);
const controller = ref<ReturnType<typeof Messaging.createInternalController> | null>(null);
const witnesses = ref<string>(undefined);
const form = ref<{ validate(): Promise<{ valid: boolean }> } | null>(null);
// Keystone state
const keystoneOverlay = ref(false);
const keystoneScan = ref(false);
const keystoneType = ref('');
const keystoneCbor = ref('');
let keystoneApprovalCurrent: (() => boolean) | null = null;
let keystoneRequestId = '';
// The hash a tx-hash request asked the Keystone to sign (null for a full-transaction request).
let keystoneTxHash: string | null = null;

const addresses = computed(() => {
  return new Set([...keys.value.payment, ...keys.value.change].map(el => el.address));
})

// Every effect of the tx, from the same CBOR the signer hashes (shared with the
// side panel), assets named as they are there.
const resolveAssetInfo = useApprovalAssetInfo(() => walletStore);
// The wallet UTxOs "You pay" counts are checked against the transactions that
// created them (useProvenApprovalUtxos); a misstated one blocks Sign until acknowledged.
const claimedOwnUtxos = computed<readonly Cardano.Utxo[]>(() => {
  const collateral = walletStore.collateral;
  return [...utxos.value, ...(collateral ? [collateral] : [])];
});
const { ownUtxos: provenOwnUtxos, misreported: inputsMisreported } = useProvenApprovalUtxos(
  computed(() => tx.value ?? null),
  claimedOwnUtxos,
  computed(() => loggedWallet.value?.network),
  () => walletStore.transactions as unknown[],
);
// One object while the parameters stand: an inline call made a new one on every render (each
// keystroke), which rebuilt the diagram and folded its expanded columns again.
const approvalDeposits = computed(() => approvalDepositsFrom(networkStore.epochParams));
const approvalSummary = computed<TxApprovalSummary | null>(() => {
  if (!tx.value?.body) return null;
  try {
    const wallet = loggedWallet.value;
    const walletNetworkId = wallet
      ? (wallet.network === Network.MAINNET ? Cardano.NetworkId.Mainnet : Cardano.NetworkId.Testnet)
      : null;
    return buildTxApprovalSummary(
      tx.value,
      approvalContextFromKeys(keys.value, walletNetworkId, resolveAssetInfo, {
        ownUtxos: provenOwnUtxos.value,
        deposits: approvalDepositsFrom(networkStore.epochParams),
        // The bytes `tx` was decoded from: a public message is shown only when they hash to
        // the body's commitment.
        txCbor: request.value?.data?.tx,
        // The wallet's own Gero listings and the listing scripts, so a transaction that spends
        // one or creates one is called out (never gated on the isNftMarketEnabled flag).
        market: approvalMarketContext(
          walletStore.listedListings,
          wallet ? networks.resolveNftMarketDeployments(wallet.chain, wallet.network) : [],
        ),
      }),
    );
  } catch {
    return null;
  }
});
// The flow diagram's view of the same wallet (display only).
const flowOwnAddresses = computed(() => new Set(
  [...(keys.value?.payment ?? []), ...(keys.value?.change ?? [])].map((key) => key.address).filter((address): address is string => !!address),
));
const approvalCard = computed(() =>
  approvalSummary.value ? toTransactionDetailsCardProps(approvalSummary.value, filters.truncate) : null,
);
const networkMismatchAck = ref(false);
const foreignValueAck = ref(false);
// A Gero listing this transaction creates that pays someone else (or whose terms are unreadable or
// off), or a spent listing whose NFT does not come back to the wallet.
const marketAck = ref(false);
const inputsMisreportedAck = ref(false);
// A transaction was sent but its summary could not be built (a decode failure): the user would be
// signing blind, so Sign waits for an explicit acknowledgement, as in the side panel.
const txDecodeFailed = computed(() => !!request.value?.data?.tx && !approvalSummary.value);
const decodeFailedAck = ref(false);
// Sign is blocked until a network mismatch, a deposit refund or collateral return
// to someone else, a risky Gero listing, and a misstated input are explicitly acknowledged,
// and until an undecodable transaction is.
const signBlocked = computed(() =>
  (txDecodeFailed.value && !decodeFailedAck.value)
  || (!!approvalSummary.value
    && (((approvalSummary.value.bodyNetworkMismatch || approvalSummary.value.outputNetworkMismatch) && !networkMismatchAck.value)
      || (approvalSummary.value.requiresForeignValueAck && !foreignValueAck.value)
      || (approvalSummary.value.requiresMarketAck && !marketAck.value)
      || (inputsMisreported.value && !inputsMisreportedAck.value))),
);
// Sign is waiting for an acknowledgement that may be scrolled out of view: bring the first box
// still unticked into view and focus it. Reached from Enter in the password field and from the cue
// pinned above the controls.
const summaryBody = ref<{ $el?: Element } | null>(null);
const summaryBodyEl = (): HTMLElement | null => (summaryBody.value?.$el as HTMLElement | undefined) ?? null;
const showPendingAcknowledgement = () => {
  const box = summaryBodyEl()?.querySelector<HTMLInputElement>(PENDING_ACKNOWLEDGEMENT_SELECTOR);
  if (!box) return;
  box.scrollIntoView({ block: 'center' });
  box.focus({ preventScroll: true });
};

// The warnings that start below the visible part of the summary, for the cue above the controls.
// A warning starting under the cue itself counts as below.
const CUE_RESERVE_PX = 44;
const hiddenWarnings = shallowRef<Element[]>([]);
const updateHiddenWarnings = () => {
  const body = summaryBodyEl();
  const below = body ? warningsBelow(body, body.getBoundingClientRect().bottom - CUE_RESERVE_PX) : [];
  const current = hiddenWarnings.value;
  if (below.length !== current.length || below.some((warning, i) => warning !== current[i])) {
    hiddenWarnings.value = below;
  }
};
// The cue goes once the warning is in view, so keyboard focus moves to the scroll area (focusable
// itself) instead of falling to the page.
const showHiddenWarning = () => {
  hiddenWarnings.value[0]?.scrollIntoView({ block: 'center' });
  summaryBodyEl()?.focus({ preventScroll: true });
};
// Measured again on every scroll, whenever the area or one of its parts changes size (the summary
// arriving, an expanded asset list, the window), whenever a part comes or goes, and whenever what
// the summary says changes (a row can turn into a warning without changing size). Observer
// callbacks measure on the next frame: setting state inside them re-lays out the area they watch.
let summaryResize: ResizeObserver | null = null;
let summaryParts: MutationObserver | null = null;
let measureFrame = 0;
const measureNextFrame = () => {
  if (measureFrame) return;
  measureFrame = requestAnimationFrame(() => {
    measureFrame = 0;
    updateHiddenWarnings();
  });
};
const watchSummaryParts = (body: HTMLElement) => {
  if (!summaryResize) return;
  summaryResize.disconnect();
  summaryResize.observe(body);
  for (const part of Array.from(body.children)) summaryResize.observe(part);
};
onMounted(() => {
  const body = summaryBodyEl();
  if (!body) return;
  body.addEventListener('scroll', updateHiddenWarnings, { passive: true });
  if (typeof ResizeObserver !== 'undefined') summaryResize = new ResizeObserver(measureNextFrame);
  watchSummaryParts(body);
  if (typeof MutationObserver !== 'undefined') {
    summaryParts = new MutationObserver(() => { watchSummaryParts(body); measureNextFrame(); });
    summaryParts.observe(body, { childList: true });
  }
  updateHiddenWarnings();
});
watch([approvalSummary, inputsMisreported, signBlocked], () => updateHiddenWarnings(), { flush: 'post' });
onBeforeUnmount(() => {
  summaryBodyEl()?.removeEventListener('scroll', updateHiddenWarnings);
  summaryResize?.disconnect();
  summaryParts?.disconnect();
  if (measureFrame) cancelAnimationFrame(measureFrame);
});

// Cardano Shield's verdict for the details card's header. Only where a scan runs (Cardano mainnet):
// elsewhere none does, and "Unverified" would read as a scan that failed. A scan that answers with
// nothing reads as unverified, never as no verdict.
const shieldScanRuns = ref(false);
const shieldBadge = computed(() =>
  shieldScanRuns.value && !loading.value ? shieldRiskBadge(risks.value?.score) : null,
);
const riskReasons = computed(() => (shieldBadge.value ? shieldReasons(risks.value) : []));
// What the header and the gauge show: Shield's verdict, raised by what the wallet reads in the transaction.
const txRiskBadge = computed(() => approvalRiskBadge(shieldBadge.value, approvalRisk(approvalSummary.value, {
  inputsMisreported: inputsMisreported.value,
  ownUtxos: provenOwnUtxos.value,
  registry: tokenMetadataStore.tokens,
})));
const ownFinding = computed(() => txRiskBadge.value?.source === 'gero');

const txAutoSubmit = computed(() => {
  return config.value?.txAutoSubmit;
});

// Check if wallet uses PRF encryption (PassKey)
const isPrfWallet = computed(() => {
  return loggedWallet.value?.encryptionMethod === 'prf' ||
         (!!loggedWallet.value?.prfEncryptedPrivateKey && !!loggedWallet.value?.webAuthnCredentialId);
});

const txFee = computed<bigint | undefined>(() => {
  return txBody.value?.fee;
});

const txMetadata = computed(() => {
  return tx.value?.auxiliaryData?.blob;
});

const txBody = computed<Cardano.TxBody | undefined>(() => {
  return tx.value?.body;
})

const outputs = computed<Cardano.TxOut[]>(() => {
  return txBody.value?.outputs || [];
});

const inputs = computed<Cardano.TxIn[]>(() => {
  return txBody.value?.inputs || [];
});

const changeAddress = computed(() => {
  return loggedWallet.value?.baseAddress;
});

const recipient = computed(() => {
  let foundRecipients: string[] = [];
  if (outputs.value) {
    for (let i = 0; i < outputs.value.length; i++) {
      const outputAddress = outputs.value[i].address;
      if (!addresses.value.has(outputAddress)) {
        foundRecipients.push(outputAddress)
      }
    }
  }
  if (Array.isArray(foundRecipients) && foundRecipients.length > 0) {
    return foundRecipients[0];
  }
  return changeAddress.value;
});

const reconstructedUTxOs = computed(() => {
  return utxos.value?.map((utxo: Cardano.Utxo) => {
    // Reconstruct the value with proper Map for assets (needed after JSON deserialization)
    let value = utxo[1].value;
    if (value?.assets && !(value.assets instanceof Map)) {
      const assetsMap = new Map<Cardano.AssetId, bigint>();
      // Convert plain object back to Map
      Object.entries(value.assets).forEach(([assetId, quantity]) => {
        assetsMap.set(assetId as Cardano.AssetId, BigInt(quantity as string | number | bigint));
      });
      value = {
        coins: BigInt(value.coins),
        assets: assetsMap
      };
    } else if (value) {
      // Ensure coins is BigInt even if no assets
      value = {
        coins: BigInt(value.coins),
        assets: value.assets || undefined
      };
    }
    return [{
      txId: utxo[0].txId,
      index: utxo[0].index
    }, {
      address: utxo[1].address,
      value: value,
      datumHash: utxo[1].datumHash,
      datum: utxo[1].datum,
      scriptReference: utxo[1].scriptReference
    }] as Cardano.Utxo;
  })
})

const swapDetails = computed(() => {
  if (!tx.value || !reconstructedUTxOs.value || reconstructedUTxOs.value.length === 0) {
    return null;
  }

  let inputValues: Cardano.Value[] = inputs.value.map((input: Cardano.TxIn) => {
    return reconstructedUTxOs.value.find(utxo => input.txId === utxo[0].txId && utxo[0].index === input.index)
  }).filter(utxo => !!utxo).map((utxo: Cardano.Utxo) => utxo[1].value);
  const inputValue: Cardano.Value = coalesceValueQuantities(inputValues);

  let outputValues: Cardano.Value[] = outputs.value
    .filter((output: Cardano.TxOut) => addresses.value.has(output.address))
    .map((output: Cardano.TxOut) => output.value);
  const outputValue: Cardano.Value = coalesceValueQuantities(outputValues);

  const diff = diffAssetsFromIncomingToOutgoing(inputValue, outputValue);
  const { payTokens, receiveTokens } = getPayAndReceiveTokens(diff);

  const cardanoToken = payTokens.find(token => token.name === 'cardano');
  let totalGive = cardanoToken ? cardanoToken.amount : 0;

  const assetsGive = payTokens.filter(token => token.name !== 'cardano').map(token => {
    return { amount: token.amount, currency: token.name, id: token.id };
  });
  const foundAda = receiveTokens.find(token => token.name === 'cardano');
  const totalReceive = foundAda ? foundAda.amount : 0;
  const assetsReceive = receiveTokens.filter(token => token.name !== 'cardano').map(token => {
    return { amount: token.amount, currency: token.name, id: token.id };
  });

  return {
    give: {
      total: Number(0 - totalGive),
      txFee: Number(txFee.value ?? 0n),
      provider: networks.resolveCurrencySymbol(loggedWallet.value?.chain, loggedWallet.value?.network),
      assets: assetsGive,
    },
    receive: {
      total: totalReceive,
      provider: networks.resolveCurrencySymbol(loggedWallet.value?.chain, loggedWallet.value?.network),
      assets: assetsReceive,
    },
    recipient: recipient.value,
    txMetadata: txMetadata.value,
    queryParams: undefined,
  };
});


const approval = useApprovalFreshness(
  () => [request.value, loggedWallet.value?.id, loggedWallet.value?.chain, loggedWallet.value?.network, loggedWallet.value?.webAuthnCredentialId, loggedWallet.value?.encryptionMethod],
  () => !!request.value && !!loggedWallet.value && !walletStore.isLocked,
  () => { privateKeyBytes.value?.fill(0); privateKeyBytes.value = null; keystoneApprovalCurrent = null; keystoneOverlay.value = false; keystoneScan.value = false; keystoneCbor.value = ''; witnesses.value = undefined; },
);
const handlePassKeyError = (error: string) => {
  debugLog('[PassKey] Autofill error in SignTx:', error);
  snackbar.setError(error || t('security.passKeyAuthFailed'));
};

const handlePassKeySuccess = () => {
  const approvalCurrent = approval.capture();
  debugLog('[PassKey] Autofill successful in SignTx - triggering sign');
  // Automatically trigger sign after successful PassKey autofill
  setTimeout(() => {
    if (!approvalCurrent()) return;
    sign();
  }, 300); // Small delay for UX feedback
};

const handlePassKeyAuthSuccess = (pkBytes: Uint8Array) => {
  const approvalCurrent = approval.capture();
  privateKeyBytes.value = pkBytes;
  // Automatically proceed to sign after successful authentication
  setTimeout(() => {
    if (!approvalCurrent()) return;
    sign();
  }, 300);
};

const handlePassKeyAuthError = (error: Error) => {
  console.error('PassKey authentication error:', error);
  snackbar.setError(error.message || t('security.passKeyAuthFailed'));
  privateKeyBytes.value = null;
};

const decline = async () => {
  approval.invalidate();
  await controller.value.returnData({ data: undefined, error: TxSignError.UserDeclined });
  window.close();
};

const sign = () => approval.run(async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) return;
  // Enter in the password field calls sign() directly; honour the same gate.
  if (signBlocked.value) {
    showPendingAcknowledgement();
    return;
  }
  if (!txAutoSubmit.value && witnesses.value) {
    await awaitFreshApproval(async () => (confirm()), approvalCurrent);
  }
  const signAndReturnTx = async () => {
    txSignLoading.value = true;
    try {
      await awaitFreshApproval(async () => (validateCip45Signing(request.value?.data)), approvalCurrent);
      const txCbor = request.value?.data?.tx;
      const partialSign = request.value?.data?.partialSign;
      const mergeWitnesses = request.value?.data?.mergeWitnesses;
      if (loggedWallet.value.type === WalletType.Normal) {
        const witnessResult = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
          method: MessageTypes.SIGN_TX,
          data: {
            cip45Authorization: request.value?.data?.cip45Authorization,
            txCbor: txCbor,
            partialSign: partialSign,
            password: spendingPassword.value,
            utxos: utxos.value,
            addresses: keys.value,
            mergeWitnesses: mergeWitnesses || false,
            privateKeyBytes: privateKeyBytes.value ? Array.from(privateKeyBytes.value) : undefined,
          }
        })), approvalCurrent) as { data: { witnesses?: string; error?: string } };

        debugLog('[NORMAL-SIGN] Transaction signed successfully:', witnessResult);

        if (witnessResult.data.error) {
          throw new Error(witnessResult.data.error);
        }

        debugLog('[NORMAL-SIGN] Signed transaction witness:', witnessResult.data.witnesses);
        witnesses.value = witnessResult.data.witnesses;
        if (txAutoSubmit.value) {
          await awaitFreshApproval(async () => (confirm()), approvalCurrent);
        }
      } else if (loggedWallet.value.type === WalletType.Ledger) {
        hardwareLoading.begin('Ledger', t('wallet.ledgerPreparingTransaction') as string);
        const tx: Cardano.Tx = deserializeCardanoJsSdkTx(txCbor);

        // Extract existing witnesses if this is a partial sign (multisig transaction)
        let existingWitnesses: Serialization.TransactionWitnessSet | undefined;
        if (mergeWitnesses || partialSign) {
          try {
            let path;
            const index = 0
            if (loggedWallet.value.chain === Blockchain.CARDANO) {
              path = `m/${purpose.hdwallet}'/${coin_type.cardano}'/${index}'`
            }
            await awaitFreshApproval(async () => (ledger.initLedger(isBT.value, path)), approvalCurrent)
            const fullTx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(txCbor));
            existingWitnesses = fullTx.witnessSet();
          } catch (e) {
    if (e instanceof StaleApprovalError) return;
            debugLog('[LEDGER-SIGN] Could not extract existing witnesses:', e);
          }
        }

        const signatures: Cardano.Signatures = await awaitFreshApproval(async () => (ledgerUtils.txToLedger(
          tx,
          keys.value,
          utxos.value,
          !isBT.value, // isUsb flag (inverted from isBT)
          networks.resolveNetwork(loggedWallet.value.chain, loggedWallet.value.network),
          txCbor // Pass original CBOR for multisig transactions to preserve exact byte representation
        )), approvalCurrent);

        // Merge Ledger signatures with existing witnesses
        let finalWitnessSet: Serialization.TransactionWitnessSet;
        if (existingWitnesses) {
          // Convert existing witnesses to Core format
          const existingCore = existingWitnesses.toCore();

          // Merge signatures (combine both Maps)
          const mergedSignatures = new Map([
            ...(existingCore.signatures || new Map()),
            ...(signatures || new Map()),
          ]);

          // Create merged witness set - only include properties that are defined
          const mergedWitnessCore: Cardano.Witness = {
            signatures: mergedSignatures,
            ...(existingCore.bootstrap && { bootstrap: existingCore.bootstrap }),
            ...(existingCore.scripts && { scripts: existingCore.scripts }),
            ...(existingCore.redeemers && { redeemers: existingCore.redeemers }),
            ...(existingCore.datums && { datums: existingCore.datums }),
          };

          finalWitnessSet = Serialization.TransactionWitnessSet.fromCore(mergedWitnessCore);
        } else {
          finalWitnessSet = Serialization.TransactionWitnessSet.fromCore({
            signatures,
          });
        }

        witnesses.value = finalWitnessSet.toCbor();
        if (txAutoSubmit.value) {
          await awaitFreshApproval(async () => (confirm()), approvalCurrent);
        }
      } else if (loggedWallet.value.type === WalletType.Trezor) {
        // Extract existing witnesses if this is a partial sign (swap/multisig transaction)
        let existingWitnesses: Serialization.TransactionWitnessSet | undefined;
        if (mergeWitnesses || partialSign) {
          try {
            const fullTx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(txCbor));
            existingWitnesses = fullTx.witnessSet();
          } catch (e) {
    if (e instanceof StaleApprovalError) return;
            debugLog('[TREZOR-SIGN] Could not extract existing witnesses:', e);
          }
        }

        // Trezor reports no intermediate stages, so this one label covers the
        // whole call — connecting through the confirmation it is waiting on.
        hardwareLoading.begin('Trezor', t('wallet.confirmOnTrezor') as string);
        const data = {
          method: 'signTx',
          cip45Authorization: request.value?.data?.cip45Authorization,
          txCbor
        };
        const response = (featureFlagsStore.state.flags.isTrezorWebUsbEnabled
          ? await awaitFreshApproval(async () => (dispatchTrezor(data)), approvalCurrent)
          : await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
            method: MessageTypes.TREZOR,
            data,
          })), approvalCurrent)) as BackgroundResponse<SignTxResponse>;

        hardwareLoading.end();

        if (!response.data.success) {
          throw new Error(response.data.error || 'Trezor signing failed');
        }

        // Get signatures from Trezor response (comes as array from Chrome messaging)
        // Convert array back to Map (cast via unknown to satisfy TypeScript)
        const signaturesArray = response.data.signatures as unknown as Array<[string, string]>;
        const signatures: Cardano.Signatures = new Map(signaturesArray);

        // Merge Trezor signatures with existing witnesses if any
        let finalWitnessSet: Serialization.TransactionWitnessSet;
        if (existingWitnesses) {
          // Convert existing witnesses to Core format
          const existingCore = existingWitnesses.toCore();

          // Merge signatures (combine both Maps)
          const mergedSignatures = new Map([
            ...(existingCore.signatures || new Map()),
            ...(signatures || new Map()),
          ]);

          // Create merged witness set - only include properties that are defined
          const mergedWitnessCore: Cardano.Witness = {
            signatures: mergedSignatures,
            ...(existingCore.bootstrap && { bootstrap: existingCore.bootstrap }),
            ...(existingCore.scripts && { scripts: existingCore.scripts }),
            ...(existingCore.redeemers && { redeemers: existingCore.redeemers }),
            ...(existingCore.datums && { datums: existingCore.datums }),
          };

          finalWitnessSet = Serialization.TransactionWitnessSet.fromCore(mergedWitnessCore);
        } else {
          finalWitnessSet = Serialization.TransactionWitnessSet.fromCore({
            signatures,
          });
        }

        debugLog('[TREZOR-SIGN] Signing successful:', finalWitnessSet.toCbor());
        witnesses.value = finalWitnessSet.toCbor();
        if (txAutoSubmit.value) {
          await awaitFreshApproval(async () => (confirm()), approvalCurrent);
        }
      } else if (loggedWallet.value.type === WalletType.Keystone) {
        try {
          await awaitFreshApproval(async () => (validateCip45Signing(request.value?.data)), approvalCurrent);
          // Create transaction object from CBOR
          const fullTx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(txCbor));

          // Create Keystone signing request
          const walletData = {
            xfp: loggedWallet.value.xfp,
            firmwareVersion: loggedWallet.value.firmwareVersion,
          };

          const signRequestResponse: KeystoneSignRequestResponse = await awaitFreshApproval(
            () => createKeystoneSignRequest(fullTx, walletData, utxos.value, keys.value), approvalCurrent);

          // Store UR data for QR code and signing mode
          keystoneType.value = signRequestResponse.ur.type;
          keystoneCbor.value = signRequestResponse.ur.cbor.toString('hex');
          keystoneRequestId = signRequestResponse.requestId;
          keystoneTxHash = signRequestResponse.txHash ?? null;

          // Show overlay with animated QR code
          keystoneApprovalCurrent = approvalCurrent;
    keystoneOverlay.value = true;
          keystoneScan.value = false;
        } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
          debugLog('[KEYSTONE-SIGN] Error:', e);
          snackbar.setError(signErrorText(e, t('wallet.keystoneSigningFailed')));
        }
      }
    } catch (e: unknown) {
    if (e instanceof StaleApprovalError) return;
      hardwareLoading.setLoading(false);
      // A Ledger's own status (a rejection on the device, a locked device), however the SDK
      // wrapped it; anything else as the other signers' errors are shown.
      if (ledgerUtils.ledgerDeviceStatus(e)) {
        snackbar.setError(ledgerUtils.classifyLedgerError(e).message);
        ledgerUtils.countLedgerFailure(e);
      } else {
        debugLog('[SIGN] Transaction error:', e);
        snackbar.setError(signErrorText(e, t('errors.unknownError')));
      }
    } finally {
      txSignLoading.value = false;
      // Belt and braces: no device path may leave the prompt on screen.
      hardwareLoading.end();
    }
  };
  if (loggedWallet.value.type === WalletType.Normal) {
    // PRF wallets: Skip password verification, go directly to signing (will trigger PassKey in background)
    if (isPrfWallet.value) {
      await awaitFreshApproval(async () => (signAndReturnTx()), approvalCurrent);
    } else {
      // Normal password-based wallets: Verify password first
      if ((await awaitFreshApproval(async () => (form.value.validate()), approvalCurrent)).valid) {

        const passwordVerification = await awaitFreshApproval(async () => (Messaging.sendToBackgroundFromOptions({
          method: MessageTypes.VERIFY_SPENDING_PASSWORD,
          data: { password: spendingPassword.value }
        })), approvalCurrent) as BackgroundResponse<VerifyPasswordResponse>;

        if (passwordVerification.data.success) {
          await awaitFreshApproval(async () => (signAndReturnTx()), approvalCurrent);
        } else {
          passwordField.value?.showError(passwordCheckFailure(passwordVerification, t('wallet.invalidSpendingPassword')));
        }
      }
    }
  } else {
    await awaitFreshApproval(async () => (signAndReturnTx()), approvalCurrent);
  }
});

const onKeystoneScan = (ur: UR) => approval.run(async () => {
  const approvalCurrent = keystoneApprovalCurrent;
  if (!approvalCurrent?.() || !keystoneOverlay.value) return;
  keystoneApprovalCurrent = null;
  try {
    await awaitFreshApproval(async () => (validateCip45Signing(request.value?.data)), approvalCurrent);
    const txCbor = request.value?.data?.tx;
    const partialSign = request.value?.data?.partialSign;
    const mergeWitnesses = request.value?.data?.mergeWitnesses;

    debugLog('[Keystone] UR received with type:', ur.type);

    let existingWitnesses: Serialization.TransactionWitnessSet | undefined;
    if (mergeWitnesses || partialSign) {
      const fullTx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(txCbor));
      existingWitnesses = fullTx.witnessSet();
    }

    if (!keystoneRequestId) throw new Error('Keystone response does not match the approved request');
    // A full-transaction answer is wrapped with the request id; a hash-route answer is the bare
    // witness set, whose signatures must cover keystoneTxHash (keystoneTxWitnessSet).
    let witnessSetHex: string;
    try {
      witnessSetHex = await keystoneTxWitnessSet(ur, { requestId: keystoneRequestId, txHash: keystoneTxHash });
    } catch {
      throw new Error('Keystone response does not match the approved request');
    }

    let signatures: Cardano.Signatures;
    try {
      signatures = Serialization.TransactionWitnessSet.fromCbor(witnessSetHex).toCore().signatures;
    } catch (error) {
    if (error instanceof StaleApprovalError) return;
      console.error('[Keystone] Failed to parse witness set CBOR:', error);
      throw new Error(`Failed to parse Keystone signature: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }

    let finalWitnessSet: Serialization.TransactionWitnessSet;
    if (existingWitnesses) {
      // Convert existing witnesses to Core format
      const existingCore = existingWitnesses.toCore();

      // Merge signatures (combine both Maps)
      const mergedSignatures = new Map([
        ...(existingCore.signatures || new Map()),
        ...(signatures || new Map()),
      ]);

      // Create merged witness set - only include properties that are defined
      const mergedWitnessCore: Cardano.Witness = {
        signatures: mergedSignatures,
        ...(existingCore.bootstrap && { bootstrap: existingCore.bootstrap }),
        ...(existingCore.scripts && { scripts: existingCore.scripts }),
        ...(existingCore.redeemers && { redeemers: existingCore.redeemers }),
        ...(existingCore.datums && { datums: existingCore.datums }),
      };

      finalWitnessSet = Serialization.TransactionWitnessSet.fromCore(mergedWitnessCore);
    } else {
      finalWitnessSet = Serialization.TransactionWitnessSet.fromCore({
        signatures,
      });
    }

    witnesses.value = finalWitnessSet.toCbor();

    // Close overlay
    keystoneOverlay.value = false;
    keystoneScan.value = false;

    // Submit if txAutoSubmit is enabled
    if (txAutoSubmit.value) {
      await awaitFreshApproval(async () => (confirm()), approvalCurrent);
    }
  } catch (error) {
    if (error instanceof StaleApprovalError) return;
    debugLog('[Keystone] Error processing signature:', error);
    snackbar.setError(error instanceof Error ? error.message : t('wallet.keystoneQRScanError'));
    keystoneOverlay.value = false;
    keystoneScan.value = false;
  }
});

const onKeystoneError = (error: string) => {
  debugLog('[Keystone] Scanner error:', error);
  snackbar.setError(error || t('wallet.keystoneScanError'));
};

const onKeystoneProgress = (_progress: number) => {
  // Progress updates handled silently
};

const backKeystoneScan = () => {
  if (keystoneScan.value) {
    keystoneScan.value = false;
  } else {
    approval.invalidate();
    keystoneOverlay.value = false;
  }
};

const confirm = async () => {
  const approvalCurrent = approval.capture();
  if (!approvalCurrent()) return;
  try {
    await awaitFreshApproval(async () => (validateCip45Signing(request.value?.data)), approvalCurrent);
  } catch (error) {
    if (error instanceof StaleApprovalError) return;
    await decline();
    return;
  }
  await awaitFreshApproval(async () => (controller.value.returnData({ data: witnesses.value, error: undefined })), approvalCurrent);
  if (signsOnDevice(walletStore.loggedWallet?.type)) trackUsage({ type: 'feature_done', subject: 'hardware_sign' });
  trackUsage({ type: 'feature_done', subject: 'dapp_sign' });
  window.close();
};

const vmProxy = getCurrentInstance()!.proxy
const route = vmProxy.$route;

const init = async () => {
  let txCbor;
  request.value = await controller.value.requestData() as SignTxRequest;
  if (request.value?.data?.tx) {
    txCbor = request.value?.data?.tx;
  }
  if (txCbor) {
    loading.value = true;
    tx.value = deserializeCardanoJsSdkTx(txCbor);
    const queryParams = route.query;

    // Cardano Shield only covers Cardano MAINNET. On preprod/testnet or any
    // non-Cardano chain the scan endpoint has no data and just times out — skip
    // it and report unknown risk so the UI shows N/A (mirrors dashboard
    // SummaryStep + DAppOverlay gate, PR 805).
    const w = loggedWallet.value;
    if (w?.chain !== Blockchain.CARDANO || w?.network !== Network.MAINNET) {
      shieldScanRuns.value = false;
      risks.value = { addressRisk: 'unknown', score: 'unknown' };
      loading.value = false;
      return;
    }
    shieldScanRuns.value = true;

    // Make Cardano Shield scan non-blocking with 5-second timeout
    // Don't block the UI if the scan is slow or fails
    const scanWithTimeout = Promise.race([
      cardanoShieldApi.scanTx({
        cborHex: txCbor,
        toAddress: recipient.value,
        fromAddress: changeAddress.value,
        url: queryParams['website'] as string,
        ownOutputs: ownOutputPositions(approvalSummary.value?.outputs),
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Cardano Shield scan timeout')), 10000)
      )
    ]);

    try {
      risks.value = await scanWithTimeout;
      debugLog('[CardanoShield] Received response:', risks.value);
      debugLog('[CardanoShield] Risk score:', risks.value?.score);
    } catch (e) {
      debugLog('[CardanoShield] Scan failed or timed out:', e);
      risks.value = {
        addressRisk: 'unknown',
        score: 'unknown',  // Default score when scan fails
      };
    } finally {
      loading.value = false;
    }
  }
};

onMounted(async () => {
  trackUsage({ type: 'feature_open', subject: 'dapp_sign' });
  // This view is only ever opened inside a standalone popup window (see
  // openPopupForSignTx in background.ts, which always targets index.html) —
  // never inside the side panel, which renders DAppOverlay.vue instead. It
  // must always speak the popup port protocol. It used to branch on the
  // now-retired Prompt Display Mode setting instead, which connected the
  // wrong port name and hung forever whenever this fallback view was reached.
  controller.value = Messaging.createInternalController();

  await init();

  // Set document title
  document.title = `${t('navigation.geroDashboard')} | ${t('wallet.signTransaction')}`;
});
</script>

<style scoped>
/* Every part of the summary keeps its own height, and the body scrolls when they do not all fit.
   Without this the cards (flex items with hidden overflow) shrink below their content instead, and
   the recipient, the fee and the total are cut off with nothing to scroll. `none`, not only no
   shrinking: Vuetify gives an alert `flex: 1 1` (basis 0, hidden overflow), so the decode-failed
   warning would otherwise get only the space left over, down to nothing. */
.sign-tx-body > :deep(*) {
  flex: none;
}

/* Sticks to the bottom of the visible part of the summary while there is more below it, and sits
   after the flow diagram once scrolled to the end. Empty (only Vue's placeholder comment) when it
   has nothing to say, and then it takes no room. */
.sign-tx-cue {
  position: sticky;
  bottom: 0;
  display: flex;
  justify-content: center;
  padding-top: var(--g-s-2);
  /* Only the pill takes clicks: a checkbox or the CBOR button resting under the strip beside it
     stays usable. */
  pointer-events: none;
}
.sign-tx-cue:empty {
  display: none;
}
.sign-tx-cue-btn {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: var(--g-s-1) var(--g-s-3);
  border: 1px solid var(--g-warning);
  border-radius: var(--g-r-pill);
  /* Solid, not glass: a pill drawn over the summary scrolling under it has to stay legible. */
  background: var(--g-overlay);
  color: var(--g-text-1);
  text-align: center;
  cursor: pointer;
  pointer-events: auto;
}
.sign-tx-cue-btn--blocked {
  border-color: var(--g-error);
}

/* The edge the summary scrolls under (the side panel's sheet footer draws the same line). */
.sign-tx-controls {
  border-top: 1px solid var(--g-hairline-1);
}


.w-100 {
  width: 100%;
}
</style>
