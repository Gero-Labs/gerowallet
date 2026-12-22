<template>
  <div class="midnight-send-root">
    <BaseDialog
      :isOpen="isOpen"
      @close="onDialogClose"
      :title="t('wallet.quickSend')"
      :loading="false"
      :min-height="MIDNIGHT_SEND_HEIGHT"
      :height="MIDNIGHT_SEND_HEIGHT"
      :subtitle="t('wallet.quickSendSubtitle', { currency: selectedTicker })"
      :persistent="sendDispatched"
      :img="assets.sendSvg"
      :width="sending ? 468 : 428"
      imgStyle="filter: brightness(0) saturate(100%) invert(100%) sepia(49%) saturate(2%) hue-rotate(47deg) brightness(118%) contrast(101%);"
    >
      <!-- Stepper indicator — identical markup/styling to the Cardano SendDialog.
           Hidden while sending; the progress timeline takes over. -->
      <v-card-title v-if="!sending" style="display: block;" class="pa-0">
        <v-stepper v-model="currentStep" flat class="stepper-container" non-linear alt-labels>
          <v-stepper-header>
            <template :key="item.name" v-for="(item, index) in steps">
              <div
                class="custom-step"

                :class="{ active: currentStep === index + 1, done: currentStep > index + 1, next: currentStep < index + 1 }"
              >
                <div class="icon-container">
                  <v-icon
                    class="step-icon"
                    :color="currentStep < index + 1 ? 'var(--g-accent)' : 'var(--g-canvas)'"
                    size="16"
                  >{{ currentStep > index + 1 ? 'mdi-check' : 'mdi-circle-medium' }}
                  </v-icon>
                </div>
                <span class="step-label">{{ item.label }}</span>
              </div>
              <div class="divider" :class="{ 'active-divider': currentStep > index + 1 }"
                   v-if="index < steps.length - 1"></div>
            </template>
          </v-stepper-header>
        </v-stepper>
      </v-card-title>

      <v-card-text class="send-dialog-content px-3 pb-0">
        <!-- One polite live region for the whole dialog, mounted before any send so
             its first message is read: proving steps and their hints. -->
        <div class="g-sr-only" aria-live="polite" aria-atomic="true" data-test="midnight-send-live">{{ liveMessage }}</div>
        <!-- ── Send-in-progress: left summary + right stage timeline (stacked in a narrow card) ── -->
        <div v-if="sending" class="mpv-container">
        <div class="midnight-progress-view">
          <div class="mpv-summary">
            <div class="mpv-summary-amount">{{ amount || '0' }} {{ selectedTicker }}</div>
            <div class="mpv-summary-to">
              <span class="mpv-summary-to-label">{{ t('common.to') }}</span>
              <span class="mpv-summary-to-addr">{{ truncate(recipient.trim()) }}</span>
            </div>
            <div v-if="dustBattery" class="mpv-summary-dust">
              <div class="mpv-summary-dust-head">
                <v-icon size="12" color="var(--g-accent)" class="mr-1">mdi-lightning-bolt</v-icon>
                <span>{{ dustCurrency }}</span>
                <span class="mpv-summary-dust-pct">{{ dustBattery.percent }}%</span>
              </div>
              <div class="mpv-summary-dust-track">
                <div class="mpv-summary-dust-fill" :style="{ width: dustBattery.percent + '%' }"></div>
              </div>
              <div class="mpv-summary-dust-note">{{ t('midnight.send.dustResetShort') }}</div>
            </div>
          </div>

          <MidnightSendTimeline class="mpv-timeline" :nodes="timelineNodes" />
          <!-- While the proof is made on this computer (the browser, Gero Prover or a
               local proof server): what that means for the proof inputs. -->
          <p v-if="provingOnThisComputer" class="t-caption mpv-local-note" data-test="midnight-send-local-note">
            <v-icon size="14" aria-hidden="true">mdi-lock-outline</v-icon>
            <span>{{ t('midnight.send.provingLocalNote') }}</span>
          </p>
        </div>
        <!-- Gero Cloud stayed busy after the automatic resubmits: the transaction is
             signed and kept in memory; Try again resends the same bytes, no password.
             Full width under the progress view; the buttons wrap in a narrow card. -->
        <template v-if="busyPrompt">
          <GNote icon="mdi-clock-outline" role="status" class="mt-1" data-test="midnight-send-still-busy">
            {{ t('midnight.busy.stillBusy') }}
          </GNote>
          <div ref="busyActionsEl" class="mpv-busy-actions mt-2 mb-3">
            <GButton tier="secondary" compact data-test="midnight-send-busy-cancel" @click="answerBusy('cancel')">{{ t('common.cancel') }}</GButton>
            <GButton tier="primary" compact data-test="midnight-send-busy-retry" @click="answerBusy('retry')">{{ t('common.tryAgain') }}</GButton>
          </div>
        </template>
        </div>

        <CustomStepper v-else :currentStep="currentStep" :steps="steps">
          <!-- ── Step 1: Recipient + amount ── -->
          <v-stepper-window-item :value="1">
            <div class="step-recipients-wrapper">
              <div class="step-recipients-inner" :class="{ shake: shakeError }">
                <!-- Balance selector, NOT a privacy mode toggle. Shielded and unshielded
                     are separate ledger systems (spec/zswap.md vs spec/night.md) and the
                     ledger states they "are not usually interchangeable" — the issuing
                     contract fixes a token's shieldedness, the sender never chooses it.
                     So this picks WHICH BALANCE is being spent, and the label has to say
                     so or it reads as "send this privately", which is not a thing. -->
                <div v-if="shieldedAvailable" class="balance-source-label t-label">
                  {{ t('midnight.send.spendFrom') }}
                </div>
                <v-tabs
                  v-if="shieldedAvailable"
                  v-model="activeTab"
                  bg-color="transparent"
            align-tabs="center"
                  grow
                  hide-slider
                  class="mb-1 midnight-send-tabs"
                >
                  <v-tab :disabled="sending" class="midnight-send-tab">
                    {{ t('midnight.send.tabUnshielded') }}
                  </v-tab>
                  <v-tab :disabled="sending" class="midnight-send-tab">
                    {{ t('midnight.send.tabShielded') }}
                  </v-tab>
                </v-tabs>
                <div v-if="shieldedAvailable" class="balance-source-hint mb-3">
                  {{ t('midnight.send.shieldednessIsIssuerSet') }}
                </div>

                <!-- Recipient card — same panel + address-field + pill asset-row
                     layout as the Cardano SendRecipientCard, adapted to a single
                     NIGHT recipient (no ADA-Handle / NFT / multi-recipient). -->
                <v-form ref="step1FormRef" v-model="step1Valid">
                  <div class="recipient-card">
                    <div class="address-row">
                      <v-text-field
                        v-model="recipient"
                        :placeholder="recipientPlaceholder"
                        variant="outlined"
                        density="compact"
                        hide-details="auto"
                        class="address-input"
                        :rules="addressRules"
                        :disabled="sending"
                        color="var(--g-accent)"
                      >
                        <template v-slot:append-inner>
                          <v-icon
                            v-if="recipient"
                            style="font-size: 14px; cursor: pointer; opacity: 0.6;"
                            color="var(--g-text-1)"
                            @click="recipient = ''"
                          >mdi-close</v-icon>
                        </template>
                      </v-text-field>
                      <v-btn
                        icon variant="text"
                        size="small"
                        class="address-row__icon-btn"
                        :disabled="sending"
                        @click="qrScanDialog = true"
                      >
                        <v-icon size="small" color="var(--g-accent)">mdi-qrcode</v-icon>
                      </v-btn>
                      <QRAddressScannerDialog
                        :isOpen="qrScanDialog"
                        :chain="loggedWallet && loggedWallet.chain"
                        :network="loggedWallet && loggedWallet.network"
                        @close="qrScanDialog = false"
                        @scan="onQRScan"
                      />
                    </div>

                    <!-- Asset row: NIGHT token + balance | amount + MAX -->
                    <div class="assets-section">
                      <div class="token-row">
                        <div class="token-row__left">
                          <!-- Only a picker once there is a genuine choice; a
                               NIGHT-only wallet keeps the original chip. -->
                          <v-select
                            v-if="assetOptions.length > 1"
                            v-model="selectedToken"
                            :items="assetOptions"
                            item-value="value"
                            item-title="ticker"
                            density="compact"
                            variant="outlined"
                            hide-details
                            attach
                            class="asset-select"
                            :disabled="sending"
                            :aria-label="t('common.asset')"
                          />
                          <template v-else>
                            <v-avatar size="20" class="mr-1">
                              <img :src="midnightLogo" :alt="nightCurrency" />
                            </v-avatar>
                            <span class="token-ticker">{{ selectedTicker }}</span>
                            <v-icon
                              size="x-small"
                              color="var(--g-accent)"
                              class="ml-1"
                              style="margin-top: -1px; font-size: 11px;"
                            >mdi-check-decagram</v-icon>
                          </template>
                          <span class="token-balance">{{ formattedAvailable }}</span>
                        </div>
                        <div class="token-row__right">
                          <v-text-field
                            v-model="amount"
                            type="number"
                            min="0"
                            :step="amountStep"
                            variant="outlined"
                            density="compact"
                            hide-details="auto"
                            class="amount-input"
                            placeholder="0"
                            :rules="amountRules"
                            :disabled="sending"
                          />
                          <v-btn
                            variant="text"
                            size="x-small"
                            color="var(--g-accent)"
                            class="max-btn"
                            :disabled="sending"
                            @click="setMax"
                          >MAX</v-btn>
                        </div>
                      </div>
                      <div v-if="isShielded" class="token-info">
                        <v-icon size="x-small" color="var(--g-text-3)" class="mr-1">mdi-information-outline</v-icon>
                        {{ t('midnight.send.shieldedBalanceNote') }}
                      </div>
                      <div v-if="mayLackDust" class="token-info">
                        <v-icon size="x-small" color="var(--g-warning)" class="mr-1">mdi-alert-outline</v-icon>
                        {{ t(lackDustNotice) }}
                      </div>
                      <MidnightSponsorPicker
                        v-if="mayLackDust && loggedWallet"
                        :model-value="sponsorWalletId"
                        :sender-wallet-id="loggedWallet.id"
                        :network="loggedWallet.network"
                        @update:model-value="sponsorWalletId = $event"
                      />
                      <!-- Gero's fee station: offered only when no fee wallet is chosen. -->
                      <MidnightStationFeeNote
                        v-if="stationShown"
                        :status="stationStatus"
                        :use-station="!stationOptedOut"
                        @update:use-station="stationOptedOut = !$event"
                      />
                      <!-- Unlock block for the chosen sponsor. Both branches name
                           BOTH wallets: the single likeliest mistake here is
                           entering the sending wallet's credential. -->
                      <div v-if="sponsorWallet" class="sponsor-unlock">
                        <template v-if="sponsorNeedsPassword">
                          <v-text-field
                            v-model="sponsorPassword"
                            type="password"
                            autocomplete="off"
                            density="compact"
                            variant="outlined"
                            hide-details="auto"
                            :label="t('midnight.sponsor.passwordLabel', { name: sponsorWallet.name })"
                          />
                          <div class="sponsor-unlock__warn">
                            {{ t('midnight.sponsor.notSenderPassword', {
                              sender: loggedWallet ? loggedWallet.name : '',
                            }) }}
                          </div>
                        </template>
                        <!-- A PassKey sponsor used to show NOTHING here: the first
                             sign of a second credential was the browser's own
                             prompt, mid-send. -->
                        <div v-else class="sponsor-unlock__passkey">
                          <v-icon size="small" class="mr-2">mdi-fingerprint</v-icon>
                          <span>
                            {{ t('midnight.sponsor.passkeyNotice', {
                              name: sponsorWallet.name,
                              sender: loggedWallet ? loggedWallet.name : '',
                            }) }}
                          </span>
                        </div>

                      </div>
                      <div v-else-if="rawUnits" class="token-info">
                        <v-icon size="x-small" color="var(--g-text-3)" class="mr-1">mdi-information-outline</v-icon>
                        {{ t('midnight.send.rawUnitsNote') }}
                      </div>
                    </div>
                  </div>
                </v-form>

                <!-- Global total — identical styling to the Cardano step-1 total. -->
                <div v-if="amount && Number(amount) > 0" class="global-total">
                  <div class="global-total__row global-total__fee-row">
                    <span class="global-total__fee-label">{{ t('midnight.send.estimatedNetworkFee') }}</span>
                    <span class="global-total__fee">{{ feeEstimateDisplay }} {{ dustCurrency }}</span>
                  </div>
                  <div class="global-total__row global-total__total-row">
                    <span class="global-total__label">{{ t('common.total') }}</span>
                    <div>
                      <span class="global-total__ada">{{ amount }} {{ selectedTicker }}</span>
                    </div>
                  </div>
                </div>

                <MidnightPrivateBalances />
                <div v-if="!shieldedAvailable" class="text-caption text--secondary text-center mt-3">
                  {{ t('midnight.shieldedSendComingNote') }}
                </div>
              </div>
            </div>
          </v-stepper-window-item>

          <!-- ── Step 2: Summary + auth ── -->
          <v-stepper-window-item :value="2">
            <div class="midnight-summary-wrapper">
              <TransactionDetailsCard
                :outputs="reviewOutputs"
                :totals="reviewTotals"
                :unit="selectedTicker"
                :fee-unit="dustCurrency"
                :fee-label="t('midnight.send.estimatedNetworkFee')"
              />
              <!-- Public-chain disclosure: unshielded transfers are indexer-visible.
                   Informational, not a warning - no error/warning coloring. -->
              <div v-if="!isShielded" class="midnight-info-note mt-3">
                <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-eye-outline</v-icon>
                <span>{{ t('midnight.send.publicTxNote') }}</span>
              </div>
              <!-- Sponsored sends carry a second, different disclosure: an
                   honest unknown about on-chain linkability, not a promise. -->
              <div v-if="sponsorWallet" class="midnight-info-note mt-2">
                <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-link-variant</v-icon>
                <span>{{ t('midnight.sponsor.disclosureLinkability') }}</span>
              </div>
              <!-- Gero's fee station pays: say so where the fee is reviewed. -->
              <div v-if="feeSource === 'station'" class="midnight-info-note mt-2" data-test="station-review">
                <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-gift-outline</v-icon>
                <span>{{ t('midnight.station.feeLine') }}</span>
              </div>
              <!-- Who is unlocked for this send, with a way back to the picker. -->
              <div v-if="sponsorWallet" class="sponsor-review mt-2">
                <span class="sponsor-review__av">{{ initialsOf(sponsorWallet.name) }}</span>
                <span class="sponsor-review__body">
                  <span class="sponsor-review__name">{{ sponsorWallet.name }}</span>
                  <span class="sponsor-review__sub">{{ t('midnight.sponsor.feeWalletUnlocked') }}</span>
                </span>
                <span class="grow"></span>
                <button type="button" class="sponsor-review__change" @click="currentStep = 1">
                  {{ t('midnight.sponsor.change') }}
                </button>
              </div>
              <!-- DUST fee note (under 1 DUST; sending does NOT reset DUST —
                   verified on preprod, the old "reset" was an estimator bug).
                   Suppressed when the low-DUST hint below is showing, so only
                   one DUST note renders at a time. -->
              <GNote v-if="!isShielded && !isDustLow" icon="mdi-information-outline" class="mt-3">
                {{ t('midnight.send.dustResetWarning') }}
              </GNote>
              <!-- Low-DUST hint: informational (neutral) while there is more
                   DUST than a fee needs. Red below 1 DUST, where the fee may
                   not be paid. -->
              <GNote v-if="!isShielded && isDustLow && isDustShort" tone="error" icon="mdi-battery-alert-variant-outline" class="mt-3">
                {{ t('midnight.send.dustLowHint', { percent: dustBattery.percent }) }}
              </GNote>
              <div v-else-if="!isShielded && isDustLow" class="midnight-info-note mt-3">
                <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-battery-alert-variant-outline</v-icon>
                <span>{{ t('midnight.send.dustLowHint', { percent: dustBattery.percent }) }}</span>
              </div>
            </div>
          </v-stepper-window-item>
        </CustomStepper>
      </v-card-text>

      <!-- Actions — Continue (step 1) / auth + Sign (step 2) / Back.
           Hidden while sending; the timeline is the only affordance then. -->
      <v-card-actions v-if="!sending" class="send-dialog-actions" style="flex-flow: column;">
        <div v-if="currentStep === 2">
          <TransactionAuthSection
            :wallet-type="loggedWallet?.type"
            :is-prf-wallet="isPrfWallet"
            :is-signed="false"
            :loading="sending || checkingLocalProver || !!sendBlock"
            :password="password"
            @update:password="password = $event"
            :password-label="t('send.spendingPassword')"
            :password-rules="passwordRules"
            :submit-text="sendCtaText"
            :passkey-text="ledgerMismatch ? t('common.tryAgain') : ''"
            @passkey-prf-output="onPasskeyPrfOutput"
            @passkey-error="onPasskeyError"
            @submit="submitWithPassword"
            button-style="width: 295px; margin-bottom: 1px;"
            button-class="mb-2"
          />
        </div>

        <!-- Local mode after the ledger 9 upgrade: the server to update to (issue 1475).
             Not when Gero Prover proves the send: there is no Docker server to update. -->
        <ProofServerLedger9Notice v-if="!localProverUnavailable && !provesWithHelper" :network="loggedWallet?.network" class="mb-2" />

        <!-- Local proof server didn't answer its health check (WP-P5): offer
             the two-action fallback instead of a generic error string. The
             auth section above stays visible/usable so re-submitting after
             starting the server just works. -->
        <div v-if="localProverUnavailable" class="midnight-info-note midnight-prover-fallback mb-2">
          <v-icon size="14" color="var(--g-text-3)" class="mr-1">mdi-server-network-off</v-icon>
          <div class="midnight-prover-fallback-body">
            <span>{{ proverFallbackText }}</span>
            <div class="midnight-prover-fallback-actions">
              <v-btn variant="text" size="x-small" color="var(--g-accent)" @click="openProofServerSettings">
                {{ helperFallback ? t('midnight.prover.setUpAgain') : t('midnight.proofServer.openSettings') }}
              </v-btn>
              <v-btn v-if="!localProvingOnly" variant="text" size="x-small" color="var(--g-accent)" @click="useCloudForThisTransaction">
                {{ fallbackOnceLabel }}
              </v-btn>
            </div>
          </div>
        </div>

        <!-- Sends on this network are held (midnightWriteGate.ts: network upgrade, or update required): Continue stays,
             held but focusable (aria-disabled), with this reason linked to it, and
             step 2 can't be opened. -->
        <GNote v-if="writesPaused" id="midnight-send-paused" :icon="sendHold.icon.value" role="status" class="mb-2" data-test="midnight-send-paused">
          {{ writesHeldText }}
        </GNote>
        <!-- Not an error: sends are paused on this network, or this build can't sign
             for the network's ledger. The amber note, and the CTA is disabled. -->
        <GNote v-else-if="sendBlock" id="midnight-send-blocked" icon="mdi-pause-circle-outline" role="status" class="mb-2" data-test="midnight-send-blocked">
          {{ sendBlockText }}
        </GNote>

        <p v-if="busyCancelled && !sending" role="status" class="mpv-cancelled t-caption mb-2 text-center px-3" data-test="midnight-send-cancelled">
          {{ t('midnight.busy.nothingSent') }}
        </p>
        <p v-if="errorMessage" role="alert" class="error--text t-caption mb-2 text-center px-3" data-test="midnight-send-error">
          {{ errorMessage }}
        </p>
        <MidnightDustFeeRecovery v-if="errorMessage && recoverDustFee && !sending" />

        <div class="midnight-send-nav">
          <v-btn
            variant="text"
            @click="prevStep"
            v-if="currentStep > 1"
            class="mr-2"
            :disabled="sending || checkingLocalProver"
          >
            <v-icon size="small" class="mr-1">mdi-arrow-left</v-icon>{{ t('common.back') }}
          </v-btn>
          <!-- Step 1: advance to the review. -->
          <GButton
            v-if="currentStep === 1"
            tier="primary"
            :class="{ shake: shakeError }"
            :disabled="sending"
            :aria-disabled="writesPaused ? 'true' : undefined"
            :aria-describedby="writesPaused ? 'midnight-send-paused' : undefined"
            :ripple="!writesPaused"
            data-test="midnight-send-continue"
            @click="nextStep()"
          >{{ t('common.continue') }}
            <v-icon size="small" class="ml-1">mdi-arrow-right</v-icon>
          </GButton>
          <!-- Step 2: password wallets slide to submit here (TransactionAuthSection
               only renders the field for them); PRF wallets submit via the PassKey
               button rendered inside TransactionAuthSection above. -->
          <GSlideConfirm
            v-else-if="currentStep === 2 && !isPrfWallet"
            class="midnight-send-slide"
            :label="t('slideConfirm.signAndSend')"
            :state="sendSlideState"
            :pending-label="t('slideConfirm.sending')"
            :error-label="t('slideConfirm.tryAgain')"
            :disabled="!!sendBlock"
            data-test="midnight-send-submit"
            @confirm="submitWithPassword()"
          />
        </div>
      </v-card-actions>
    </BaseDialog>

    <!-- First-time-only consent gate for shielded sends. `provider` names
         the actual witness destination the copy must disclose (Gero Cloud
         vs Arkhia zkPaaS). -->
    <ShieldedProvingConsentDialog
      :is-open="consentDialogOpen"
      :provider="consentProvider"
      @close="onConsentClose"
      @accepted="onConsentAccepted"
    />
  </div>
</template>

<script setup lang="ts">
import { MIDNIGHT_DUST_FEE_ESTIMATE_DISPLAY, dustShortForFee } from '@/chains/midnight/midnightFeeEstimate';
import { hasMidnightProvingConsent, type MidnightRemoteProver } from '@/chains/midnight/midnightProvingConsent';
import MidnightPrivateBalances from '@/modules/dashboard/components/MidnightPrivateBalances.vue';
import { computed, nextTick, onBeforeUnmount, ref, toRefs, watch } from 'vue';
import { trackFunnel } from '@/services/usageCounters/trackFunnel';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { stepDialogHeight } from '@/shared/dialogs/stepDialogHeight';
import GButton from '@/shared/components/GButton/GButton.vue';
import GSlideConfirm, { type GSlideConfirmState } from '@/shared/components/GSlideConfirm/GSlideConfirm.vue';
import GNote from '@/shared/components/GNote.vue';
import MidnightDustFeeRecovery from '@/shared/components/MidnightDustFeeRecovery.vue';
import ProofServerLedger9Notice from '@/modules/midnight/ProofServerLedger9Notice.vue';
import { takeMidnightSendPrefill } from '@/chains/midnight/midnightSendPrefill';
import CustomStepper from '@/shared/components/CustomStepper.vue';
import TransactionAuthSection from '@/shared/components/TransactionAuthSection.vue';
import TransactionDetailsCard, {
  type TxDetailsOutput,
  type TxDetailsTotals,
} from '@/shared/components/TransactionDetailsCard.vue';
import ShieldedProvingConsentDialog from '@/modules/dashboard/dialogs/ShieldedProvingConsentDialog.vue';
import QRAddressScannerDialog from '@/modules/dashboard/dialogs/QRAddressScannerDialog.vue';
import midnightLogo from '@/assets/svg/midnight.svg';
import { useTranslation } from '@/shared/composables/useTranslation';
import MidnightSponsorPicker from '@/modules/dashboard/dialogs/MidnightSponsorPicker.vue';
import MidnightStationFeeNote from '@/shared/components/MidnightStationFeeNote.vue';
import { useMidnightStationFee } from '@/shared/composables/useMidnightStationFee';
import { geroStore } from '@/stores/geroStore';
import { secretsWallet } from '@/shared/utils/walletAccount';
import MidnightSendTimeline from '@/shared/components/MidnightSendTimeline.vue';
import { provingDetail } from '@/shared/composables/useProvingElapsed';
import { useMidnightSendTimeline, type SendTimelineLabels } from '@/shared/composables/useMidnightSendTimeline';
import { usePoliteAnnouncer } from '@/shared/composables/usePoliteAnnouncer';
import { chargePercent, type SponsorCandidate } from '@/chains/midnight/midnightSponsorEligibility';
import { settingsNavRequest } from '@/shared/composables/useGlobalSearch';
import {
  midnightStore,
} from '@/stores/midnightStore';
import type { MidnightSendStage } from '@/services/midnight-tx.service';
import {
  isLocalProvingOnlyNetwork, sendProofServerPreference, walletProverFor, type WalletProver,
} from '@/chains/midnight/midnightProvingTarget';
import type { ProofServerFallbackReason } from '@/services/midnight-tx.service';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { browserThreadsLabel, localProvingOffersHere } from '@/chains/midnight/geroProverFlag';
import {
  HELPER_UNAVAILABLE_COPY, helperProcessorLabel, isHelperUnavailableReason, type HelperUnavailableReason,
} from '@/chains/midnight/geroProverState';
import { walletStore } from '@/stores/walletStore';
import { Blockchain, Network, WalletType } from '@/models/types';
import { isLedger9Network, midnightProofServerVersionLine } from '@/chains/midnight/midnightConfig';
import { midnightLedgerOrNewest } from '@/chains/midnight/midnightLedger';
import { MIDNIGHT_DECIMALS } from '@/chains/midnight/midnightTypes';
import { midnightTokenBalances } from '@/chains/midnight/midnightTokenBalances';
import { midnightTokenMeta } from '@/chains/midnight/midnightTokenRegistry';
import { blocksMidnightSendLive, mayLackDustLive, midnightFeeCapacityLive, MidnightDustFeeShortfall } from '@/chains/midnight/midnightFeeCapacity';
import { dustBatteryPercent } from '@/chains/midnight/midnightDustBalance';
import { historyHashForSubmittedTx } from '@/chains/midnight/midnightTxHash';
import { useMidnightDustLive } from '@/shared/composables/useMidnightDustLive';
import {
  formatTokenAmount,
  parseTokenAmount,
  toAmountInput,
} from '@/chains/midnight/midnightAmount';
import { debugLog } from '@/utils/debug';
import rules from '@/utils/rules';
import assets from '@/utils/assets';
import { awaitFreshApproval, useApprovalFreshness } from '@/shared/composables/useApprovalFreshness';
import { midnightApiErrorKind, midnightSendBlockOf, type MidnightSendBlock } from '@/api/midnightApiError';
import { isMidnightBusyCancelled, type MidnightBusyHandlers } from '@/services/midnightBusyRetry';
import { useMidnightSendHold } from '@/shared/composables/useMidnightSendHold';

interface Props {
  isOpen: boolean;
}
const props = defineProps<Props>();
const emit = defineEmits(['close']);

/** The review with the DUST fee note, the password field and an error under it, measured in the
 *  browser with the 48px slide control on 2026-12-10: 731px in English, 769 in Spanish and 803 in
 *  German (the stepper's labels and the error wrap to more lines). Every step takes the German
 *  height, so the dialog keeps one size and Back / the slide control stay put when a note or an
 *  error appears. Rarer states still scroll inside the content area: a DUST shortfall with the
 *  fee recovery (865 in German), the local prover fallback note (824), and step 1 of a wallet
 *  with little or no DUST, where the fee-station offer and the fee-wallet picker show (up to 997). */
const MIDNIGHT_SEND_HEIGHT = stepDialogHeight(808);

const { t } = useTranslation();
const { loggedWallet } = toRefs(walletStore);

const isPrfWallet = computed(() =>
  loggedWallet.value?.type === WalletType.Normal && !!loggedWallet.value?.webAuthnCredentialId
);
const isMainnet = computed(() => loggedWallet.value?.network === Network.MAINNET);
const nightCurrency = computed(() => (isMainnet.value ? 'NIGHT' : 'tNIGHT'));
const dustCurrency = computed(() => (isMainnet.value ? 'DUST' : 'tDUST'));

// Two-step flow mirroring the Cardano SendDialog: recipients → summary.
const steps = ref([
  { name: 'recipients', label: t('wallet.recipients') },
  { name: 'summary', label: t('wallet.summary') },
]);
const currentStep = ref(1);
const shakeError = ref(false);

// The raw zswap viewing key is a forever-decrypt secret and is deliberately
// kept out of midnightStore (see midnightStore.setActive) — the UI only needs
// to know whether shielded sync is available, which the store publishes as a
// boolean derived from the same `mn_shield-esk_` validity check.
const shieldedAvailable = computed(() => midnightStore.privateSyncStatus === 'synced'
  && Object.keys(midnightStore.balances.shieldedTokens ?? {}).length > 0);

const activeTab = ref(0);
const isShielded = computed(() => activeTab.value === 1);

/** `NIGHT` for the native token, otherwise a 32-byte colour as hex. */
const selectedToken = ref<string>('NIGHT');

/** Per-colour unshielded balances derived from the wallet's own UTxO set. */
const tokenBalances = computed(() => midnightTokenBalances(midnightStore.utxos ?? []));

interface AssetOption {
  value: string;
  ticker: string;
  /**
   * Decimal exponent, or null when the token isn't in the registry. null means
   * "unknown", NOT zero-with-a-shrug: amounts are then entered and shown as raw
   * base units and the UI says so. Guessing 6 here could send 1000x too much.
   */
  decimals: number | null;
}

const assetOptions = computed<AssetOption[]>(() => {
  const night: AssetOption = {
    value: 'NIGHT',
    ticker: nightCurrency.value,
    decimals: MIDNIGHT_DECIMALS.NIGHT,
  };
  const tokens = Object.entries(isShielded.value ? (midnightStore.balances.shieldedTokens ?? {}) : tokenBalances.value).map(([color, _bal]) => {
    const meta = midnightTokenMeta(color);
    return {
      value: color,
      ticker: meta?.symbol ?? `${color.slice(0, 8)}\u2026${color.slice(-6)}`,
      decimals: meta?.decimals ?? null,
    } as AssetOption;
  });
  return isShielded.value ? tokens : [night, ...tokens];
});

const selectedAsset = computed<AssetOption>(
  () => assetOptions.value.find((o) => o.value === selectedToken.value) ?? assetOptions.value[0] ?? { value: '', ticker: t('midnight.shielded') as string, decimals: null },
);
watch(assetOptions, options => {
  if (!options.some(option => option.value === selectedToken.value)) selectedToken.value = options[0]?.value ?? '';
}, { immediate: true });
/** null decimals => raw base units, so the divisor is 1 and nothing is scaled. */
const selectedDecimals = computed(() => selectedAsset.value.decimals);
const selectedTicker = computed(() => selectedAsset.value.ticker);
const rawUnits = computed(() => selectedDecimals.value === null);
const amountStep = computed(() =>
  rawUnits.value ? '1' : `0.${'0'.repeat((selectedDecimals.value ?? 1) - 1)}1`,
);

/**
  * Whether this wallet may be unable to pay the DUST fee. Surfaced on the amount step
  * so the user learns it before authorizing, not after the DUST sync and fee
  * balancing: on ledger 9 `balanceLightDust9` then throws the SDK's
  * InsufficientFundsError (said as `midnight.errors.dustInsufficient`).
  *
  * Judged on the MERGED live balance (Path A + Path B) — the figure the
  * battery shows — not the store's Path-A `dustState`, which reads zero for a
  * wallet whose DUST comes entirely from a Cardano cNIGHT registration.
  * `unknown` (either path not yet reported) never warns.
  *
  * A zero is only ever a WARNING here, not a refusal. The indexer reports live
  * generation, not spendable DUST, so a zero can hide DUST that was generated earlier and is
  * still decaying (see `midnightFeeCapacity.ts`). The user gets the notice and the sponsor
  * picker, and Send stays enabled so they can try with their own DUST.
  */
const dustLive = useMidnightDustLive();
const dustFeeInputs = computed(() => ({
  dustBalance: dustLive.dustBalance.value,
  settled: dustLive.settled.value,
}));
const mayLackDust = computed(() => mayLackDustLive(dustFeeInputs.value));
/**
 * The notice beside the sponsor picker. Some DUST, but under a fee's worth, is
 * not "no DUST": it gets its own wording.
 */
const lackDustNotice = computed(() => (midnightFeeCapacityLive(dustFeeInputs.value) === 'short'
  ? 'midnight.send.lowDustFee'
  : 'midnight.send.noDustFee'));
/** A VERIFIED zero: the only reading that blocks. Nothing verifies one today, so this is never true. */
const noFeeCapacity = computed(() => blocksMidnightSendLive(dustFeeInputs.value));

/**
 * Wallet chosen to pay this send's DUST fee, or null to pay from this wallet.
 * Only set while `mayLackDust` holds — the picker is the only writer.
 */
const sponsorWalletId = ref<number | null>(null);

/**
 * Gero's fee station: the third fee source, considered only while this wallet
 * may lack DUST and no fee wallet is chosen (useMidnightStationFee.ts). Not the
 * "sponsor" above, which is another wallet the user owns.
 */
const {
  status: stationStatus, optedOut: stationOptedOut, shown: stationShown, source: feeSource, refresh: refreshStation,
} = useMidnightStationFee({
  mayLackDust,
  feeWalletChosen: computed(() => sponsorWalletId.value != null),
  shielded: computed(() => isShielded.value),
  network: computed(() => loggedWallet.value?.network),
});

/**
 * A verified missing DUST balance only blocks the send when nothing else will pay for
 * it. With a sponsor chosen, or Gero's fee station paying, the fee comes from
 * elsewhere, so the step-1 guard must stand down — otherwise the feature is
 * unreachable from the one screen that needs it. An unverified zero never reaches
 * this: it warns but does not block.
 */
const blockedByFee = computed(() => noFeeCapacity.value && sponsorWalletId.value == null && feeSource.value !== 'station');

/** The chosen sponsor's stored record, for deciding how to unlock it. */
const sponsorWallet = computed(() => (
  sponsorWalletId.value == null ? null : (geroStore.wallets?.[sponsorWalletId.value] ?? null)
));

/**
 * A PassKey sponsor is unlocked by a prompt; a password sponsor needs its OWN
 * password. Never the sender's — the two wallets are independently encrypted.
 */
const sponsorNeedsPassword = computed(() => (
  !!sponsorWallet.value && sponsorWallet.value.encryptionMethod !== 'prf'
));
const sponsorPassword = ref('');

/**
 * Live state for the chosen sponsor — its DUST charge drives the progress
 * battery and the review card. Resolved from live registrations, never from
 * the dashboard battery (which can carry a previous wallet's figure).
 */
const sponsorCandidate = ref<SponsorCandidate | null>(null);

async function refreshSponsorCandidate(): Promise<void> {
  sponsorCandidate.value = null;
  const wallet = loggedWallet.value;
  const id = sponsorWalletId.value;
  if (!wallet || id == null) return;
  const { loadSponsorCandidates } = await import('@/chains/midnight/midnightSponsorLookup');
  const { candidates } = await loadSponsorCandidates(wallet.id, wallet.network);
  sponsorCandidate.value = candidates.find((c) => c.walletId === id) ?? null;
}
watch(() => sponsorWalletId.value, refreshSponsorCandidate);

/**
 * Restore the wallet's stored sponsor preference when the dialog opens. The
 * picker still re-resolves whether that wallet can actually pay — a stale
 * preference degrades to "not ready" there rather than producing a failing
 * send.
 */
async function restoreSponsorPreference(): Promise<void> {
  const wallet = loggedWallet.value;
  if (!wallet) return;
  const { linkFor, loadSponsorLinks } = await import('@/chains/midnight/midnightSponsorLinks');
  const link = linkFor(await loadSponsorLinks(), wallet.id, wallet.network);
  // Re-check: the capacity may have flipped while the links were loading.
  sponsorWalletId.value = mayLackDust.value ? (link?.sponsorWalletId ?? null) : null;
}
// A saved sponsor is restored only while this wallet actually needs one, and
// dropped the moment it does not. `sponsorWalletId` is otherwise only written
// by the picker, which is hidden whenever `mayLackDust` is false — so
// without this, a wallet that saved a sponsor back when the guard wrongly
// refused it (a Path-B wallet, before the merged-balance fix) would send
// sponsored with no in-dialog way to opt out.
watch(mayLackDust, (needsSponsor) => {
  if (needsSponsor) void restoreSponsorPreference();
  else sponsorWalletId.value = null;
}, { immediate: true });

/**
 * The sponsor argument for `sendUnshieldedNight`, collecting that wallet's own
 * credential. Returns undefined for an unsponsored send.
 *
 * The PassKey prompt happens HERE rather than inside the send so the second
 * approval is raised before any network work starts — the review step warns
 * the user to expect two.
 */
async function buildSponsorArg(current: () => boolean) {
  const sponsor = sponsorWallet.value;
  if (!sponsor) return undefined;

  if (sponsor.encryptionMethod === 'prf') {
    // An added account's PassKey is its account #0's, salted with that id.
    const secrets = secretsWallet(sponsor, geroStore.wallets);
    if (!secrets.webAuthnCredentialId) throw new Error(t('midnight.sponsor.unlockFailed') as string);
    const { evaluateWalletPrf } = await awaitFreshApproval(() => import('@/shared/utils/passkeyPrf'), current);
    const buf = await evaluateWalletPrf({
      id: secrets.id,
      webAuthnCredentialId: secrets.webAuthnCredentialId,
      webAuthnTransports: secrets.webAuthnTransports,
    });
    if (!current()) { new Uint8Array(buf).fill(0); return undefined; }
    return { walletId: sponsor.id, prfSecret: new Uint8Array(buf) };
  }

  if (!sponsorPassword.value) throw new Error(t('midnight.sponsor.passwordRequired') as string);
  return { walletId: sponsor.id, password: sponsorPassword.value };
}

const available = computed(() => {
  if (isShielded.value) return midnightStore.balances.shieldedTokens?.[selectedToken.value] ?? 0n;
  if (selectedToken.value === 'NIGHT') return midnightStore.balances?.nightUnshielded ?? 0n;
  return tokenBalances.value[selectedToken.value] ?? 0n;
});
const formattedAvailable = computed(() => {
  return formatTokenAmount(available.value, selectedDecimals.value);
});

// Network fees on Midnight are paid in DUST. We can't cheaply get the exact
// pre-build value (it's computed during the BG dust-balance step, post-auth),
// so the review shows a conservative estimate in DUST, matching the Cardano
// flow's fee row.
// Ledger 9's fee floor: see midnightFeeEstimate.ts (issue 1452, M14).
const feeEstimateDisplay = MIDNIGHT_DUST_FEE_ESTIMATE_DISPLAY;

const step1FormRef = ref<{ validate: () => Promise<{ valid: boolean }> } | null>(null);
const step1Valid = ref(false);
const recipient = ref('');

// Prefix auto-routing: pasting a `mn_shield-addr_…` selects the shielded tab,
// `mn_addr_…` the unshielded tab, so the user doesn't flip it manually.
watch(
  () => recipient.value,
  (addr) => {
    if (!shieldedAvailable.value) return;
    const v = addr.trim();
    // No trailing underscore: mainnet addresses are bare mn_addr1…/
    // mn_shield-addr1… (shield checked first — 'mn_addr' is not its prefix).
    if (v.startsWith('mn_shield-addr')) {
      if (activeTab.value !== 1) activeTab.value = 1;
    } else if (v.startsWith('mn_addr')) {
      if (activeTab.value !== 0) activeTab.value = 0;
    }
  },
);

const amount = ref('');
const password = ref('');
const sending = ref(false);
const errorMessage = ref<string | null>(null);
const recoverDustFee = ref(false);
/** Seconds until the automatic resubmit while Gero Cloud is busy (midnightBusyRetry.ts). */
const busySeconds = ref<number | null>(null);
/** Set while the send waits for Try again or Cancel after the automatic resubmits. */
const busyPrompt = ref<((choice: 'retry' | 'cancel') => void) | null>(null);
/** Shown after Cancel on the still-busy prompt: nothing went out, and nothing went wrong. */
const busyCancelled = ref(false);
const busyActionsEl = ref<HTMLElement | null>(null);
/** Ends the current send's busy countdown at once (Cancel, the dialog going away), timer included. */
let busyAbort: AbortController | null = null;

/** The busy countdown and the still-busy prompt for one send. */
function busyHandlers(current: () => boolean): MidnightBusyHandlers {
  busyAbort?.abort();
  busyAbort = new AbortController();
  return {
    signal: busyAbort.signal,
    onCountdown: (seconds) => { if (current()) busySeconds.value = seconds; },
    onStillBusy: () => new Promise<'retry' | 'cancel'>((resolve) => {
      if (!current()) { resolve('cancel'); return; }
      busyPrompt.value = (choice) => { busyPrompt.value = null; resolve(choice); };
    }),
  };
}

function answerBusy(choice: 'retry' | 'cancel') {
  if (choice === 'cancel') busyAbort?.abort();
  busyPrompt.value?.(choice);
}
onBeforeUnmount(() => answerBusy('cancel'));
// The prompt is the next thing to act on: focus Try again when it appears.
watch(busyPrompt, (prompt) => {
  if (!prompt) return;
  void nextTick(() => busyActionsEl.value?.querySelector<HTMLElement>('[data-test="midnight-send-busy-retry"]')?.focus());
});
/**
 * Why sends on this wallet's network are held, if they are, as one reason:
 * update required, the network upgrade, or a rebuild in progress
 * (useMidnightSendHold.ts). `writesPaused` is "held for any of them".
 */
const sendHold = useMidnightSendHold(() => loggedWallet.value?.network);
const writesPaused = sendHold.held;
const writesHeldText = sendHold.sendText;
// Turned on while the review step is open (a status read, a 501 elsewhere, a reset):
// back to step 1, so no password or PassKey gesture is offered.
watch(writesPaused, (paused) => {
  if (paused && currentStep.value === 2 && !sending.value) prevStep();
});
/** The last send failed with LEDGER_MISMATCH: "Try again" builds it from scratch. */
/** The last send failed with LEDGER_MISMATCH: the CTA reads "Try again" and sends from a new build. */
const ledgerMismatch = ref(false);
const sendCtaText = computed(() => (ledgerMismatch.value ? t('common.tryAgain') : t('midnight.signAndSend')));
/**
 * The password path's slide control: pending while the local prover is checked (the send itself
 * hides the row), error after LEDGER_MISMATCH, where sliding again sends from a new build.
 */
const sendSlideState = computed<GSlideConfirmState>(() => {
  if (sending.value || checkingLocalProver.value) return 'pending';
  return ledgerMismatch.value ? 'error' : 'idle';
});
/**
 * The last send was refused for a state the user can't fix here: the network's
 * sends are paused for an upgrade, or this build can't sign for the network's
 * ledger. Shown as a note, not an error, with the CTA disabled.
 */
const sendBlock = ref<MidnightSendBlock | null>(null);
const sendBlockText = ref('');

/**
 * Forget the last send's outcome note and its "Try again" CTA. The dialog stays
 * mounted while closed and keeps its step, so a block left set would greet the
 * next open (even on another wallet or network) with a disabled CTA.
 */
function clearSendOutcome() {
  recoverDustFee.value = false;
  sendBlock.value = null;
  sendBlockText.value = '';
  ledgerMismatch.value = false;
}

// ── Send progress timeline ──
// High-level stage of the in-flight send, driven by sendUnshieldedNight's
// onStage callback. The `working` stage (BG balance+sign round-trip) is split
// into "sync DUST" vs "sign" in the UI using the live percentage the BG
// broadcasts into midnightStore.sendProgress.
type SendStageOrIdle = MidnightSendStage | 'idle';
const sendStage = ref<SendStageOrIdle>('idle');
const sendDispatched = computed(() => sending.value && sendStage.value !== 'idle' && sendStage.value !== 'authorizing');

// The five-node timeline, shared with the side panel sheet (useMidnightSendTimeline.ts):
// the proving node carries a running counter and, where it helps, a hint
// (useProvingElapsed.ts). Bars stay indeterminate.
const { message: liveMessage, announce } = usePoliteAnnouncer();
const timelineLabels = computed<SendTimelineLabels>(() => ({
  authorize: String(t('midnight.send.stageAuthorize')),
  build: String(t('midnight.send.stageBuild')),
  // A station-paid send has no DUST sync: that step is getting the fee covered.
  sync: String(feeSource.value === 'station'
    ? t('midnight.station.stageVoucher')
    : sponsorWallet.value
      ? t('midnight.send.stageSyncNamed', { name: sponsorWallet.value.name })
      : t('midnight.send.stageSync')),
  sign: String(t('midnight.send.stageSign')),
  submit: String(feeSource.value === 'station' ? t('midnight.station.stageSubmit') : t('midnight.send.stageSubmit')),
  provingDevice: String(t('midnight.send.stageProvingDevice')),
  provingHelper: String(t('midnight.send.stageProvingHelper')),
  provingLocal: String(t('midnight.send.stageProvingLocal')),
  provingZkpaas: String(t('midnight.send.stageProvingZkpaas')),
  provingCloud: String(t('midnight.send.stageProvingCloud')),
}));
const timelineNodes = useMidnightSendTimeline(computed(() => sendStage.value), timelineLabels, {
  provingDetailFor: (step, seconds) => provingDetail(step, seconds, (key, params) => String(t(key, params)), {
    helperProcessor: helperProcessorLabel((key, params) => String(t(key, params))),
    deviceThreads: browserThreadsLabel((key, params) => String(t(key, params))),
  }),
  announce,
  // Gero Cloud is busy: counting down to the automatic resubmit.
  submitDetail: computed(() => (busySeconds.value != null ? String(t('midnight.busy.retrying', { n: busySeconds.value })) : undefined)),
});

// Compact DUST battery for the progress summary (current / cap), so the user
// sees their DUST level while the send runs and the reset note has context.
// The sender's figures are the merged live ones the dashboard battery shows:
// the store's Path-A `dustState` has cap 0 for a wallet whose DUST comes from
// a Cardano cNIGHT registration, which hid the bar (issue 1118).
const dustBattery = computed<{ percent: number } | null>(() => {
  // A sponsored send draws down the SPONSOR's DUST, so that is the bar to
  // show. The sender's own DUST for a sponsored send is empty by definition
  // (that is why a sponsor was needed) — so cap is 0, this returns null, and
  // the whole block used to disappear at exactly the moment it mattered most.
  if (sponsorWalletId.value != null) {
    const pct = sponsorCandidate.value ? chargePercent(sponsorCandidate.value) : null;
    return pct === null ? null : { percent: pct };
  }
  return dustBatteryPercent(dustLive.dustBalance.value, dustLive.dustCap.value);
});

// Too little DUST for a send's fee (under 1 DUST: ledger 9 fees are around
// 0.6 DUST), so the hint escalates to the error tone. The DUST that pays is
// the sponsor's on a sponsored send (unknown capacity: no escalation).
const isDustShort = computed(() => {
  if (sponsorWalletId.value != null) {
    const capacity = sponsorCandidate.value?.capacity;
    return capacity != null && dustShortForFee(capacity);
  }
  return dustLive.settled.value && dustShortForFee(dustLive.dustBalance.value);
});

// Below 20% (or short of a fee) the review step swaps the general fee note for
// the low-DUST hint (they overlap, so only one shows at a time). The hint
// names the battery level, so it needs a battery to show.
const isDustLow = computed(() => !!dustBattery.value && (dustBattery.value.percent < 20 || isDustShort.value));

const consentDialogOpen = ref(false);
const pendingCredentials = ref<{ password?: string; prfSecret?: Uint8Array } | null>(null);

// ── Local proof-server routing (WP-P5) ──
// True while the health preflight for a wallet-side (local or zkPaaS)
// shielded send is in-flight — keeps Step 2 visible (no big "sending"
// overlay) with just the submit button showing a spinner, since the check
// is quick (~2.5s) and nothing has actually started yet.
const checkingLocalProver = ref(false);
// Which remote prover the consent dialog is about when it opens — set at
// each open site (zkpaas for a first zkPaaS send, cloud everywhere else,
// including the one-off "use Gero Cloud" fallback).
const consentProvider = ref<'cloud' | 'zkpaas'>('cloud');
// Fallback-note copy tracks the mode that failed its preflight.
// Name the server that was not found. Each ledger has its own local server
// (different circuit families, different default ports), and the wallet
// picks by network — so "not detected" must say WHICH one, or a user with
// the ledger-8 server running is told to start something that
// is already up. Gero Cloud stays on offer: the sidecar proves both lines.
const proverFallbackText = computed(() => {
  // Gero Prover is missing, not allowed or another release: nothing was sent.
  if (helperFallback.value) return t(HELPER_UNAVAILABLE_COPY[proverFallbackReason.value as HelperUnavailableReason]);
  if (sendProofServerPreference(loggedWallet.value?.network, midnightStore.proofServer).mode === 'zkpaas') return t('midnight.proofServer.zkpaasNotReachableSend');
  if (proverFallbackReason.value === 'local-url-missing') return t('midnight.proofServer.localUrlMissingSend');
  if (proverFallbackReason.value === 'local-url-not-loopback') return t('midnight.proofServer.localUrlNotLoopbackSend');
  // The release this network's chain needs, named in both remaining cases.
  const required = midnightProofServerVersionLine(midnightLedgerOrNewest(loggedWallet.value?.network));
  if (proverFallbackReason.value === 'local-wrong-version') {
    return t('midnight.proofServer.wrongVersion', { version: proverFallbackVersion.value ?? '', required });
  }
  return isLedger9Network(loggedWallet.value?.network)
    ? t('midnight.proofServer.notDetectedSendLedger9', { required })
    : t('midnight.proofServer.notDetectedSend', { required });
});
// Reason carried by the ProofServerUnreachableError that tripped the fallback.
const proverFallbackReason = ref<ProofServerFallbackReason | undefined>(undefined);
// The release a wrong-version local server reported (`8.1.0`).
const proverFallbackVersion = ref<string | undefined>(undefined);
// True once a local-mode shielded send's preflight (or, on the rare race
// where the server drops between preflight and build, the BG call itself)
// finds the local proof server unreachable. Renders the two-action fallback
// in place of a generic error string.
const localProverUnavailable = ref(false);
// Set for exactly one send by "Use Gero Cloud for this transaction": routes
// that single attempt through the remote path without touching the user's
// stored proofServer.mode. Consumed (reset to false) the moment sendShielded
// reads it.
const forceRemoteForNextSend = ref(false);
// This network proves with the Local proof server only: no one-off Gero Cloud fallback.
const localProvingOnly = computed(() => isLocalProvingOnlyNetwork(loggedWallet.value?.network));
let pendingAuthorization: (() => boolean) | null = null;

/**
 * Who would prove this send (the same rule as midnight-tx.service's
 * `walletProverForSend`): decides whether a consent notice is needed. In Gero
 * Cloud mode a public send proves its fee on this device and needs none.
 * `forceRemote` is the one-off fallback from a proof server that did not answer.
 */
function sendProver(forceRemote = false): WalletProver {
  // A send on preprod proves with the Local proof server only (sendProofServerPreference), with no fallback.
  const ps = sendProofServerPreference(loggedWallet.value?.network, midnightStore.proofServer);
  return walletProverFor(
    loggedWallet.value?.network ?? '',
    { mode: forceRemote && !localProvingOnly.value ? 'remote' : ps.mode, localEngine: ps.localEngine },
    isShielded.value ? 'shielded' : 'unshielded',
    {
      shieldedOnDevice: featureFlagsStore.isMidnightShieldedDeviceProvingEnabled(),
      ...localProvingOffersHere(),
    },
  );
}
// The one-off fallback proves on this device rather than on Gero Cloud.
const fallbackOnDevice = computed(() => sendProver(true) === 'device');
// The proof is being made on this computer right now: in the browser, by Gero
// Prover or by a local proof server. `working` + the background's own report is
// the fee proof the browser makes.
const provingOnThisComputer = computed(() => (
  sendStage.value === 'provingDevice' || sendStage.value === 'provingHelper' || sendStage.value === 'provingLocal'
  || (sendStage.value === 'working' && midnightStore.sendProgress?.phase === 'proving')
));
// This send would be proved by Gero Prover (the desktop helper).
const provesWithHelper = computed(() => sendProver() === 'helper');
// The fallback is from Gero Prover (the desktop helper), not from a proof server.
const helperFallback = computed(() => isHelperUnavailableReason(proverFallbackReason.value));
// After Gero Prover, "this device" would be ambiguous: the other prover on it is the browser's.
const fallbackOnceLabel = computed(() => {
  if (!fallbackOnDevice.value) return t('midnight.proofServer.useCloudOnce');
  return t(helperFallback.value ? 'midnight.prover.useBrowserOnce' : 'midnight.proofServer.useDeviceOnce');
});
const approval = useApprovalFreshness(
  () => [loggedWallet.value?.id, loggedWallet.value?.chain, loggedWallet.value?.network, walletStore.isLocked,
    recipient.value, amount.value, selectedToken.value, activeTab.value, sponsorWalletId.value, midnightStore.proofServer],
  () => props.isOpen,
  () => {
    pendingCredentials.value?.prfSecret?.fill(0);
    pendingCredentials.value = null;
    pendingAuthorization = null;
    consentDialogOpen.value = false;
    localProverUnavailable.value = false;
    checkingLocalProver.value = false;
    forceRemoteForNextSend.value = false;
    // A change of wallet, network, form or open state: the last refusal no longer applies.
    clearSendOutcome();
  },
);

function rememberCredentials(credentials: { password?: string; prfSecret?: Uint8Array }, current: () => boolean) {
  if (!current()) { credentials.prfSecret?.fill(0); return; }
  pendingCredentials.value = credentials;
  pendingAuthorization = current;
}

const passwordRules = [rules.required()];

const recipientPlaceholder = computed(() =>
  isShielded.value
    ? t('midnight.send.shieldedRecipientLabel')
    : t('common.recipientAddress'),
);

const qrScanDialog = ref(false);
function onQRScan(scanned: string) {
  qrScanDialog.value = false;
  if (typeof scanned === 'string' && scanned.trim()) {
    recipient.value = scanned.trim();
  }
}

// Midnight bech32m HRP is mn_<type>[_<network>]1<data>; MAINNET OMITS the
// network segment (bare mn_addr1…), other networks embed it lowercased
// (mn_addr_preview1…). Including the '1' separator makes the prefix check
// exact per network — previously only the generic 'mn_addr_' was checked,
// which accepted wrong-network addresses everywhere and hard-rejected every
// legitimate mainnet address.
function expectedAddressPrefix(kind: 'addr' | 'shield-addr'): string {
  const isMain = loggedWallet.value?.network === Network.MAINNET;
  return isMain
    ? `mn_${kind}1`
    : `mn_${kind}_${(loggedWallet.value?.network || '').toLowerCase()}1`;
}

const addressRules = computed(() => {
  if (isShielded.value) {
    const prefix = expectedAddressPrefix('shield-addr');
    return [
      (v: string) => !!v || t('midnight.send.shieldedAddressRequired'),
      (v: string) => v.startsWith(prefix) || t('midnight.send.shieldedAddressPrefix', { prefix }),
    ];
  }
  const prefix = expectedAddressPrefix('addr');
  return [
    (v: string) => !!v || t('midnight.send.addressRequired'),
    (v: string) => v.startsWith(prefix) || t('midnight.send.addressPrefix', { prefix }),
  ];
});

const amountRules = computed(() => [
  (v: string) => !!v || t('midnight.send.amountRequired'),
  // Positivity is judged by the SAME parser that builds the transaction.
  // Number() disagreed with it in two ways that both submitted a 0-unit tx:
  //   - Number('1e2') is 100, but exponential notation isn't a plain decimal
  //     so parseTokenAmount returns 0n — and <input type="number"> accepts it
  //   - an amount below one base unit ('0.0000001' at 6 decimals) truncates
  //     to 0n while Number() still calls it positive
  // The balance rule below is an upper bound only, so nothing else caught 0n.
  (v: string) => parseAmount(v) > 0n || t('send.amountMustBePositive'),
  (v: string) => parseAmount(v) <= available.value || t('errors.insufficientBalance'),
]);

/** Scales against the SELECTED token's decimals — see midnightAmount.ts. */
function parseAmount(input: string): bigint {
  return parseTokenAmount(input, selectedDecimals.value);
}

function setMax() {
  amount.value = toAmountInput(available.value, selectedDecimals.value);
}

// ── Review-step model (fed to the shared TransactionDetailsCard) ──
function truncate(addr: string): string {
  if (!addr) return '';
  return addr.length <= 20 ? addr : `${addr.slice(0, 12)}…${addr.slice(-6)}`;
}

const ownAddresses = computed(() => {
  const a = midnightStore.addresses;
  return [a?.unshielded, a?.shielded, loggedWallet.value?.baseAddress]
    .filter((x): x is string => typeof x === 'string' && x.length > 0);
});
const isSelfSend = computed(() => ownAddresses.value.includes(recipient.value.trim()));

const reviewOutputs = computed<TxDetailsOutput[]>(() => [
  {
    kind: isSelfSend.value ? 'own' : 'external',
    truncatedAddress: truncate(recipient.value.trim()),
    fullAddress: recipient.value.trim(),
    ada: amount.value || '0',
  },
]);

const reviewTotals = computed<TxDetailsTotals>(() => ({
  totalSendingAda: amount.value || '0',
  feeAda: feeEstimateDisplay,
  // Fee is paid in DUST (a separate resource), so "you pay" stays the NIGHT
  // amount — we don't sum a NIGHT amount with a DUST fee.
  youPayAda: amount.value || '0',
  isInternal: isSelfSend.value,
  // Split the single "You pay" line when another wallet covers the fee, so
  // the DUST cost is never shown without naming whose DUST it is.
  sponsor: sponsorWallet.value && loggedWallet.value
    ? {
      senderName: loggedWallet.value.name,
      senderInitials: initialsOf(loggedWallet.value.name),
      sponsorName: sponsorWallet.value.name,
      sponsorInitials: initialsOf(sponsorWallet.value.name),
    }
    : undefined,
}));

/** Two-letter monogram for the attributed summary rows. */
function initialsOf(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

// ── Step navigation ──
async function nextStep() {
  const current = approval.capture();
  errorMessage.value = null;
  if (writesPaused.value) return;
  if (currentStep.value === 1) {
    if (blockedByFee.value) {
      errorMessage.value = t('midnight.send.noDustFee');
      return;
    }
    const validation = await step1FormRef.value?.validate();
    if (!current()) return;
    if (!validation?.valid) {
      shakeError.value = true;
      setTimeout(() => { shakeError.value = false; }, 400);
      return;
    }
    currentStep.value = 2;
  }
}

function prevStep() {
  approval.invalidate();
  errorMessage.value = null;
  busyCancelled.value = false;
  clearSendOutcome();
  localProverUnavailable.value = false;
  currentStep.value = 1;
}

function preflight(): boolean {
  recoverDustFee.value = false;
  errorMessage.value = null;
  ledgerMismatch.value = false;
  busyCancelled.value = false;
  if (loggedWallet.value?.chain !== Blockchain.MIDNIGHT) {
    errorMessage.value = 'Not a Midnight wallet';
    return false;
  }
  if (writesPaused.value) return false;
  return true;
}

function hasFreshConsent(provider: MidnightRemoteProver): boolean {
  return hasMidnightProvingConsent(midnightStore.shieldedProvingConsent, provider);
}

async function submitWithPassword() {
  if (!preflight() || isPrfWallet.value) return;
  await approval.run(() => routeSend({ password: password.value }, approval.capture()));
}

/** Show a failed send: a note for a state the user can't fix here, else the error's readable message. */
function showSendError(e: unknown) {
  recoverDustFee.value = e instanceof MidnightDustFeeShortfall && sponsorWalletId.value == null && feeSource.value !== 'station';
  // Cancel while Gero Cloud was busy: nothing was sent and nothing went wrong.
  if (isMidnightBusyCancelled(e)) {
    busyCancelled.value = true;
    return;
  }
  const block = midnightSendBlockOf(e);
  if (block) {
    sendBlock.value = block;
    sendBlockText.value = e instanceof Error ? e.message : String(e);
    errorMessage.value = null;
    ledgerMismatch.value = false;
    return;
  }
  errorMessage.value = e instanceof Error ? e.message : String(e);
  ledgerMismatch.value = midnightApiErrorKind(e) === 'ledgerMismatch';
}

async function onPasskeyPrfOutput(prfBytes: Uint8Array) {
  if (!preflight() || !isPrfWallet.value) { prfBytes.fill(0); return; }
  await approval.run(() => routeSend({ prfSecret: prfBytes }, approval.capture()));
}

function onPasskeyError(error: Error) {
  errorMessage.value = error?.message || 'PassKey authentication failed';
}

async function routeSend(credentials: { password?: string; prfSecret?: Uint8Array }, current: () => boolean) {
  if (!current()) { credentials.prfSecret?.fill(0); return; }
  const prover = sendProver();
  // This device and a local proof server never need a consent notice —
  // witness data stays on the user's machine. The device needs no preflight;
  // a local server gets a health preflight (WP-P5, plan section "WP-P5 -
  // Consent dialog + send-flow integration"). Arkhia zkPaaS ships the witness
  // to a third party, so it is consent-gated exactly like Gero Cloud and THEN
  // preflighted like local.
  if (prover === 'device') {
    await dispatchSend(credentials, current);
    return;
  }
  // Gero Prover is on this computer too: no consent, and a preflight that starts it.
  if (prover === 'local' || prover === 'helper') {
    await routeWalletProvedShielded(credentials, current);
    return;
  }
  if (hasFreshConsent(prover)) {
    if (prover === 'zkpaas') {
      await routeWalletProvedShielded(credentials, current);
      return;
    }
    await dispatchSend(credentials, current);
    return;
  }
  rememberCredentials(credentials, current);
  consentProvider.value = prover;
  consentDialogOpen.value = true;
}

/**
 * Wallet-side (local or zkPaaS) shielded send routing: preflight the
 * selected proof server before ever touching the "sending" overlay. A
 * fast, explicit check here (rather than letting sendShieldedNight's own
 * internal preflight surface via a caught error) keeps Step 2 on screen
 * with just a spinner instead of flashing the full progress timeline for a
 * doomed send. Target resolution lives in the tx service so the two can
 * never disagree about which URL/auth a send would use.
 */
async function routeWalletProvedShielded(credentials: { password?: string; prfSecret?: Uint8Array }, current: () => boolean) {
  errorMessage.value = null;
  localProverUnavailable.value = false;
  checkingLocalProver.value = true;
  try {
    const { walletProvingPreflight } = await awaitFreshApproval(() => import('@/services/midnight-tx.service'), current);
    const network = loggedWallet.value?.network ?? '';
    const preflight = await awaitFreshApproval(() => walletProvingPreflight(network, isShielded.value ? 'shielded' : 'unshielded'), current);
    if (!preflight.ok) {
      // Name the actual problem: a missing or non-local URL, or a server that
      // answers but runs the other ledger's release ("start it" is wrong).
      proverFallbackReason.value = preflight.reason;
      proverFallbackVersion.value = preflight.serverVersion;
      rememberCredentials(credentials, current);
      localProverUnavailable.value = true;
      return;
    }
  } finally {
    checkingLocalProver.value = false;
  }
  await dispatchSend(credentials, current);
}

/** "Open settings" fallback action — navigates to Settings > Advanced (the
 * Midnight proof server section, WP-P4) via the same decoupled channel
 * GlobalSearch uses, so this dialog doesn't need a direct reference to
 * SettingsDialog/ContentLayout. */
function openProofServerSettings() {
  settingsNavRequest.value = { tab: 'advanced' };
}

/**
 * One-off fallback action — sends this one transfer as Gero Cloud mode would,
 * without changing the user's stored `proofServer.mode`: a public send proves
 * its fee on this device ("Prove on this device instead"), a private one goes
 * to Gero Cloud ("Use Gero Cloud for this transaction"). Reuses the
 * already-entered credentials from the failed local attempt
 * (`pendingCredentials`) rather than asking the user to re-authenticate. The
 * Gero Cloud branch is still gated on cloud consent like any other remote send.
 */
function useCloudForThisTransaction() {
  const credentials = pendingCredentials.value;
  const current = pendingAuthorization;
  if (!credentials || !current?.()) return;
  localProverUnavailable.value = false;
  forceRemoteForNextSend.value = true;
  if (sendProver(true) === 'device' || hasFreshConsent('cloud')) {
    pendingCredentials.value = null;
    void approval.run(() => dispatchSend(credentials, current));
    return;
  }
  // pendingCredentials stays set — onConsentAccepted below reads it once the
  // user accepts the cloud consent dialog. The fallback always goes to Gero
  // Cloud (even from zkpaas mode), so the consent copy must say Gero Cloud.
  consentProvider.value = 'cloud';
  consentDialogOpen.value = true;
}

function onConsentClose() {
  approval.invalidate();
  consentDialogOpen.value = false;
  pendingCredentials.value = null;
  forceRemoteForNextSend.value = false;
}

async function onConsentAccepted() {
  consentDialogOpen.value = false;
  const credentials = pendingCredentials.value;
  const current = pendingAuthorization;
  pendingCredentials.value = null;
  if (!credentials || !current?.()) return;
  // The prover may have changed while the notice was open (a setting, the
  // flag): if it is no longer the one the user just allowed, decide again.
  const prover = sendProver(forceRemoteForNextSend.value);
  if (!forceRemoteForNextSend.value && prover !== consentProvider.value) {
    await approval.run(() => routeSend(credentials, current));
    return;
  }
  // A freshly-consented zkPaaS send still needs its preflight; the one-off
  // "use Gero Cloud" fallback (forceRemoteForNextSend) goes straight to the
  // remote path instead — sendShielded consumes that flag.
  if (!forceRemoteForNextSend.value && prover === 'zkpaas') {
    await approval.run(() => routeWalletProvedShielded(credentials, current));
    return;
  }
  await approval.run(() => dispatchSend(credentials, current));
}

async function dispatchSend(credentials: { password?: string; prfSecret?: Uint8Array }, current: () => boolean) {
  if (!current()) { credentials.prfSecret?.fill(0); return; }
  if (isShielded.value) await sendShielded(credentials, current);
  else await sendUnshielded(credentials, current);
}

async function sendUnshielded(credentials: { password?: string; prfSecret?: Uint8Array }, current: () => boolean) {
  const wallet = loggedWallet.value;
  if (!wallet) return;
  const forceRemote = forceRemoteForNextSend.value;
  forceRemoteForNextSend.value = false;
  localProverUnavailable.value = false;
  sending.value = true;
  sendStage.value = 'authorizing';
  // Captured now: the pending row and the sponsor link are recorded once the
  // submit is accepted, even if the dialog has been reset or closed by then.
  const draft = sendDraft();
  const paying = sponsorWallet.value;
  // Who pays is fixed when the send starts: a status that changes mid-send changes nothing.
  const viaStation = feeSource.value === 'station';
  let sponsor: Awaited<ReturnType<typeof buildSponsorArg>>;
  try {
    const { sendUnshieldedNight } = await awaitFreshApproval(() => import('@/services/midnight-tx.service'), current);
    const { sendUnshieldedViaStation } = await awaitFreshApproval(() => import('@/services/midnightStationSend.service'), current);
    sponsor = await buildSponsorArg(current);
    if (!current()) { sponsor?.prfSecret?.fill(0); return; }
    const request = {
      fromAddress: wallet.baseAddress,
      outputs: [{
        address: draft.to,
        amount: draft.amount.toString(),
        token: draft.token,
      }],
      ttlMs: Date.now() + 5 * 60_000,
    };
    const onStage = (stage: MidnightSendStage) => {
      // Signed: the PassKey secrets are not needed again, even if Gero Cloud keeps the send waiting.
      if (stage === 'submitting' || stage === 'provingCloud') wipePasskeySecrets(credentials, sponsor);
      if (current()) sendStage.value = stage;
    };
    const result = viaStation
      ? await sendUnshieldedViaStation(wallet.network, request, credentials, onStage, current)
      : await sendUnshieldedNight(
        wallet.network,
        request,
        credentials,
        onStage,
        sponsor,
        forceRemote,
        current,
        busyHandlers(current),
      );
    trackFunnel({ type: 'first_send_done' });
    trackUsage({ type: 'feature_done', subject: 'send' });
    debugLog('🌙 Midnight unshielded tx submitted:', result.txHash, 'ledger:', result.ledgerTxHash ?? 'n/a',
      'status:', result.status, 'sponsor:', paying?.id ?? 'none');
    // The hash history will know this tx by — the ledger hash, not the
    // extrinsic hash in txHash (see midnightTxHash.ts). Everything that must
    // match the row later keys on it.
    const historyHash = historyHashForSubmittedTx(result);

    // The transaction is accepted: record it whether or not this view is
    // still the current one. Only the screen updates below wait on that.
    // Remember who paid — for the dashboard indicator on BOTH wallets, and so
    // the transaction details screen can say the fee came from elsewhere.
    // Best effort: a storage failure must never fail a submitted transaction.
    if (paying) {
      try {
        const { recordSponsoredTx, saveSponsorLink } = await import('@/chains/midnight/midnightSponsorLinks');
        const at = Date.now();
        await saveSponsorLink({
          walletId: wallet.id,
          sponsorWalletId: paying.id,
          sponsorName: paying.name,
          network: wallet.network,
          at,
        });
        await recordSponsoredTx({
          txHash: historyHash,
          sponsorWalletId: paying.id,
          sponsorName: paying.name,
          at,
          sponsoredWalletId: wallet.id,
          sponsoredWalletName: wallet.name,
          amountLabel: draft.amountLabel,
          recipient: draft.to,
        });
      } catch (e) {
        debugLog('🌙 could not record sponsorship for this tx', e);
      }
    }
    // Show it in history right away — gero-sync backfills the confirmed entry.
    // Into this wallet's history only: after a wallet switch it would land in another's.
    if (isSameWallet(wallet)) void addOptimisticPendingTx(historyHash, draft, false, { ledgerHash: !!result.ledgerTxHash, fromAddress: wallet.baseAddress });
    if (!current()) return;
    // Brief completed-state hold so the user sees the timeline finish.
    await new Promise((r) => setTimeout(r, 550));
    if (!current()) return;
    resetForm();
    emit('close');
  } catch (e) {
    if (!current()) return;
    showSendError(e);
  } finally {
    // A voucher was spent, held or refused: what the note says may no longer be true.
    if (viaStation) void refreshStation();
    sponsor?.prfSecret?.fill(0);
    busySeconds.value = null;
    answerBusy('cancel');
    sending.value = false;
    sendStage.value = 'idle';
  }
}

/** The wallet that sent is still the one logged in (the dialog may be gone, the wallet not switched). */
function isSameWallet(sent: { id: number; network: string }): boolean {
  return loggedWallet.value?.id === sent.id && loggedWallet.value?.network === sent.network;
}

/** What this send is, captured when it starts. */
function sendDraft() {
  const token = selectedToken.value;
  return {
    amount: parseAmount(amount.value),
    to: recipient.value.trim(),
    token,
    amountLabel: `${amount.value} ${token === 'NIGHT' ? 'NIGHT' : shortToken(token)}`,
  };
}

/** Zero the PassKey secrets this send was given (the wallet's and a sponsor's). */
function wipePasskeySecrets(credentials: { prfSecret?: Uint8Array }, sponsor?: { prfSecret?: Uint8Array } | null) {
  credentials.prfSecret?.fill(0);
  sponsor?.prfSecret?.fill(0);
}

async function sendShielded(credentials: { password?: string; prfSecret?: Uint8Array }, current: () => boolean) {
  const wallet = loggedWallet.value;
  if (!wallet) return;
  // Consumed here (not left for sendShieldedNight to re-read) so a second,
  // unrelated shielded send later in the same dialog session never
  // accidentally inherits a one-off "use cloud" override.
  const forceRemote = forceRemoteForNextSend.value;
  forceRemoteForNextSend.value = false;
  // Every entry point into sendShielded (routeLocalShielded, the direct
  // fresh-consent path, and onConsentAccepted) should start from a clean
  // fallback state — otherwise a stale fallback from an earlier local-mode
  // attempt could resurface next to an unrelated later error.
  localProverUnavailable.value = false;
  sending.value = true;
  sendStage.value = 'authorizing';
  const draft = sendDraft();
  let sponsor: Awaited<ReturnType<typeof buildSponsorArg>>;
  try {
    const { sendShieldedNight } = await awaitFreshApproval(() => import('@/services/midnight-tx.service'), current);
    sponsor = await buildSponsorArg(current);
    if (!current()) { sponsor?.prfSecret?.fill(0); return; }
    const result = await sendShieldedNight(
      wallet.network,
      [{
        receiverAddress: draft.to,
        amount: draft.amount,
        tokenType: draft.token,
      }],
      credentials,
      'InBlock',
      (stage) => {
        // Signed: the PassKey secrets are not needed again, even if Gero Cloud keeps the send waiting.
        if (stage === 'submitting' || stage === 'provingCloud') wipePasskeySecrets(credentials, sponsor);
        if (current()) sendStage.value = stage;
      },
      forceRemote,
      sponsor,
      current,
      busyHandlers(current),
    );
    trackFunnel({ type: 'first_send_done' });
    trackUsage({ type: 'feature_done', subject: 'send' });
    debugLog('🌙 Midnight shielded tx submitted:', result.txHash, 'ledger:', result.ledgerTxHash ?? 'n/a', 'status:', result.status);
    // Accepted: in history right away, whether or not this view is still current
    // (but only this wallet's history).
    if (isSameWallet(wallet)) {
      void addOptimisticPendingTx(historyHashForSubmittedTx(result), draft, true, { ledgerHash: !!result.ledgerTxHash, fromAddress: wallet.baseAddress });
    }
    if (!current()) return;
    await new Promise((r) => setTimeout(r, 550));
    if (!current()) return;
    resetForm();
    emit('close');
  } catch (e) {
    if (!current()) return;
    // Named rather than instanceof-checked: ProofServerUnreachableError is
    // reached here via a dynamic import, and name-based matching sidesteps
    // any doubt about identity across that boundary. Thrown by
    // sendShieldedNight's OWN internal preflight — normally routeLocalShielded
    // above already caught this before the "sending" overlay ever showed, so
    // reaching it here means the server dropped in the narrow window between
    // that preflight and this call. Same fallback either way.
    if (e instanceof Error && e.name === 'ProofServerUnreachableError') {
      rememberCredentials(credentials, current);
      proverFallbackReason.value = (e as { reason?: ProofServerFallbackReason }).reason;
      proverFallbackVersion.value = (e as { serverVersion?: string }).serverVersion;
      localProverUnavailable.value = true;
    } else {
      showSendError(e);
    }
  } finally {
    sponsor?.prfSecret?.fill(0);
    busySeconds.value = null;
    answerBusy('cancel');
    sending.value = false;
    sendStage.value = 'idle';
  }
}

// Insert the just-submitted tx into history immediately, from the values the
// send started with (a later resetForm can't blank them out). Not tied to the
// view: an accepted transaction gets its pending row even if the dialog is gone.
async function addOptimisticPendingTx(
  hash: string,
  draft: { amount: bigint; to: string; token: string },
  shielded: boolean,
  sent: { ledgerHash: boolean; fromAddress: string },
) {
  try {
    const { addPendingMidnightTx } = await import('@/services/midnight-tx.service');
    // Preserve the selected public or private custom token in pending history.
    // `ledgerHash`: whether `hash` is the ledger hash the indexer knows (midnightPendingSends.ts);
    // `fromAddress`: the background records the row only into the sending wallet's history.
    await addPendingMidnightTx(hash, draft.amount, draft.to, shielded, draft.token, sent.fromAddress, sent.ledgerHash);
  } catch {
    /* non-fatal — gero-sync backfills the confirmed entry */
  }
}

// Authentication can be cancelled. Once building/signing has started, keep
// the timeline visible until the already-dispatched work resolves.
function onDialogClose() {
  if (sendDispatched.value) return;
  approval.invalidate();
  // Abandon any pending local-prover-fallback attempt rather than letting it
  // resurface stale on next open — matches the existing consent-cancel
  // behaviour (onConsentClose), which drops pendingCredentials the same way.
  localProverUnavailable.value = false;
  pendingCredentials.value = null;
  forceRemoteForNextSend.value = false;
  clearSendOutcome();
  emit('close');
}

/**
 * "Send again" for a send that never went through (midnightPendingSends.ts):
 * the dialog opens at step 1 with the recipient, token and amount filled in,
 * and waits for the user.
 */
function applySendAgain() {
  const prefill = takeMidnightSendPrefill();
  if (!prefill) return;
  activeTab.value = prefill.shielded ? 1 : 0;
  selectedToken.value = prefill.token || 'NIGHT';
  recipient.value = prefill.recipient;
  amount.value = toAmountInput(prefill.amount, selectedDecimals.value);
  currentStep.value = 1;
}
watch(() => props.isOpen, (open) => { if (open) applySendAgain(); }, { immediate: true });

function resetForm() {
  recipient.value = '';
  amount.value = '';
  // Back to NIGHT: a fresh send shouldn't inherit the last session's asset.
  selectedToken.value = 'NIGHT';
  password.value = '';
  currentStep.value = 1;
  sendStage.value = 'idle';
  localProverUnavailable.value = false;
  forceRemoteForNextSend.value = false;
  clearSendOutcome();
}

// Reset to step 1 whenever the dialog re-opens.
watch(
  () => currentStep.value,
  () => { errorMessage.value = null; },
);

/** Token colours are 64-char hex; show the head so a label stays readable. */
function shortToken(colour: string): string {
  return colour.length > 12 ? `${colour.slice(0, 6)}…` : colour;
}
</script>

<style scoped lang="scss">
/* ─── Content / stepper / total / buttons — copied verbatim from the Cardano
   SendDialog so the two dialogs are visually identical. ─── */
/* The dialog's one scroll container, and only when the window is too short for it: no cap of
   its own (the card stops at the window), and nothing inside scrolls separately. */
.send-dialog-content {
  z-index: 1;
  overflow-y: auto;
  overflow-x: hidden;
}

.step-recipients-wrapper {
  display: flex;
  justify-content: center;
  padding: 8px 0 4px;
}

.step-recipients-inner {
  width: 100%;
  min-width: 340px;
}

.global-total {
  padding: 10px 12px;
  margin-top: 4px;
  background: var(--g-hairline-1);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
}

.global-total__row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.global-total__label {
  font-size: 12px;
  font-weight: 600;
  color: var(--g-text-2);
}

.global-total__ada {
  font-size: 14px;
  font-weight: 600;
  color: var(--g-accent);
}

.global-total__fee-row {
  margin-bottom: 4px;
}

.global-total__total-row {
  padding-top: 6px;
  border-top: 1px solid var(--g-hairline-1);
}

.global-total__fee-label {
  font-size: 11px;
  color: var(--g-text-3);
}

.global-total__fee {
  font-size: 11px;
  color: var(--g-error) !important;
}

.send-dialog-actions {
  text-align: center;
  justify-content: center;
}
/* Back and the step's CTA, centred as one row. The slide control keeps one width in every
   state, so nothing beside it moves. */
/* The slide control's height on every step, so the row (Back, Continue, the slide) sits at the
   same place on step 1 and step 2; measured 8px apart without it. */
.midnight-send-nav {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 48px;
}
/* As wide as the password field above: the German instruction (223px) fits beside the knob. */
.midnight-send-slide {
  flex: 0 1 295px;
  min-width: 0;
}

.stepper-container {
  background-color: transparent;
}
.stepper-container :deep(.v-stepper-header) {
  box-shadow: none;
  align-items: stretch;
  margin-bottom: 8px;
}
.stepper-container .custom-step {
  display: flex;
  flex-direction: column;
  align-items: center;
  position: relative;
  padding: 2px;
  width: 68px;
}
.stepper-container .custom-step.active .icon-container {
  box-shadow: 0 0 0 4px #00dff327;
}
.stepper-container .custom-step.next .icon-container {
  background-color: var(--g-raised);
}
.stepper-container .custom-step .icon-container {
  background-color: var(--g-accent);
  border-radius: 50%;
  display: flex;
  justify-content: center;
  align-items: center;
  height: 20px;
  width: 20px;
  padding-left: 1px;
}
.stepper-container .step-label {
  margin-top: 4px;
  font-size: 12px;
  line-height: 16px;
  text-align: center;
  font-weight: 600;
  color: var(--g-text-2);
}
.stepper-container .divider {
  flex: 1;
  height: 2px;
  width: 100%;
  margin-left: -38px;
  margin-right: -38px;
  margin-top: 11px;
  background-color: var(--g-raised);
}
.stepper-container .divider.active-divider {
  background-color: var(--g-accent);
}
:deep(.v-stepper-window-item) {
  padding: 0;
}

.shake {
  animation: shake 0.4s ease-in-out;
}
@keyframes shake {
  0%, 100% { transform: translateX(0); }
  20%, 60% { transform: translateX(-4px); }
  40%, 80% { transform: translateX(4px); }
}

/* ─── Recipient card + asset row — copied from SendRecipientCard /
   AssetsToSendStep so the Midnight step 1 matches the Cardano one. ─── */
.recipient-card {
  background-color: var(--g-hairline-1);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-card);
  padding: 12px;
}

.address-row {
  display: flex;
  align-items: flex-start;
  gap: 4px;
}

.address-row__icon-btn {
  width: 32px !important;
  height: 32px !important;
  min-height: 28px !important;
  flex-shrink: 0;
}

.address-input {
  flex: 1;
  min-width: 0;
}
.address-input :deep(.v-field) {
  --v-input-control-height: 32px;
  --v-field-input-padding-top: 4px;
  --v-field-input-padding-bottom: 4px;
  background-color: var(--g-raised) !important;
  border-radius: var(--g-r-control);
  min-height: 32px !important;
  padding: 0 8px !important;
}
.address-input :deep(input) {
  font-size: 12px;
  padding: 4px 0;
}
.address-input :deep(.v-field__outline) {
  color: transparent;
}
.address-input :deep(.v-field--focused .v-field__outline) {
  color: var(--g-accent);
  --v-field-border-width: 1px;
}
.address-input :deep(.v-field--error .v-field__outline) {
  color: var(--g-error);
}

.assets-section {
  margin-top: 10px;
}

.token-row {
  @include g-glass-tier(false);
  display: flex;
  align-items: center;
  border-radius: var(--g-r-in);
  padding: 6px 10px;
  gap: 6px;
}
.token-row__left {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  min-width: 0;
}
.token-ticker {
  font-size: 12px;
  font-weight: 600;
  color: var(--g-text-1);
  white-space: nowrap;
}
/* Vuetify's `dense` already gives the control its compact height; only the
   width needs constraining so the balance keeps its place in the row. */
.asset-select {
  max-width: 140px;
  flex: 0 0 auto;
}

.token-balance {
  font-size: 11px;
  color: var(--g-text-3);
  margin-left: 6px;
  white-space: nowrap;
}
.token-row__right {
  display: flex;
  align-items: center;
  flex: 1;
  justify-content: flex-end;
  gap: 4px;
  min-width: 0;
}
.amount-input {
  max-width: 140px;
  flex-shrink: 1;
}
.amount-input :deep(.v-field) {
  --v-input-control-height: 28px;
  --v-field-input-padding-top: 0px;
  --v-field-input-padding-bottom: 0px;
  background-color: transparent !important;
  border: none !important;
  min-height: 28px !important;
  padding: 0 4px !important;
}
.amount-input :deep(input) {
  text-align: right;
  font-size: 14px;
  font-weight: 500;
  color: var(--g-text-1);
  padding: 0;
}
.amount-input :deep(input::-webkit-outer-spin-button),
.amount-input :deep(input::-webkit-inner-spin-button) {
  -webkit-appearance: none;
  margin: 0;
}
.amount-input :deep(input[type='number']) {
  -moz-appearance: textfield;
}
.amount-input :deep(.v-field__outline) {
  display: none;
}
.max-btn {
  text-transform: none !important;
  letter-spacing: 0 !important;
  font-size: 11px !important;
  font-weight: 700 !important;
  min-width: 0 !important;
  padding: 0 4px !important;
  height: 22px !important;
}
.token-info {
  font-size: 11px;
  color: var(--g-text-3);
  padding: 4px 2px 0;
  display: flex;
  align-items: center;
  line-height: 1.4;
}

/* ─── Midnight-specific bits ─── */
/* Reads as a balance selector, not a privacy switch: quiet label above, the
   issuer-sets-shieldedness note below. */
.balance-source-label {
  color: var(--g-text-3);
  margin-bottom: 4px;
}

.balance-source-hint {
  font-size: 11px;
  line-height: 1.4;
  color: var(--g-text-3);
}

.midnight-send-tabs :deep(.v-tab) {
  text-transform: none;
  letter-spacing: 0;
  font-size: 13px;
  min-width: 0;
  padding: 0 12px;
}
.midnight-summary-wrapper {
  padding: 8px 0 4px;
}
.midnight-info-note {
  @include g-glass-tier(false);
  display: flex;
  align-items: flex-start;
  gap: 2px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--g-text-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-in);
  padding: 8px 10px;
}

.mpv-local-note {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-1);
  margin: var(--g-s-2) 0 0;
  color: var(--g-text-2);
}

/* Local proof-server fallback (WP-P5) — reuses .midnight-info-note's tone,
   adds the two-action row underneath the message. */
.midnight-prover-fallback-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 0;
}
.midnight-prover-fallback-actions {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 2px;
}

/* ─── Send-progress timeline (right-side, appears while sending) ─── */
.mpv-container {
  container-type: inline-size;
}
.midnight-progress-view {
  display: flex;
  gap: 16px;
  padding: 14px 4px 18px;
  min-height: 230px;
  animation: mpv-fade 0.3s ease;
}
@keyframes mpv-fade {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: none; }
}

/* Left summary column */
.mpv-summary {
  width: 150px;
  flex-shrink: 0;
  border-right: 1px solid var(--g-hairline-1);
  padding-right: 14px;
}
.mpv-summary-amount {
  font-size: 20px;
  font-weight: 700;
  color: var(--g-accent);
  line-height: 1.2;
  word-break: break-word;
}
.mpv-summary-to {
  margin-top: 5px;
  font-size: 11px;
}
.mpv-summary-to-label {
  color: var(--g-text-3);
  margin-right: 4px;
}
.mpv-summary-to-addr {
  color: var(--g-text-2);
}
.mpv-summary-dust {
  margin-top: 16px;
}
.mpv-summary-dust-head {
  display: flex;
  align-items: center;
  font-size: 11px;
  font-weight: 600;
  color: var(--g-text-2);
}
.mpv-summary-dust-pct {
  margin-left: auto;
  color: var(--g-accent);
}
.mpv-summary-dust-track {
  margin-top: 5px;
  height: 4px;
  border-radius: 4px;
  background: var(--g-hairline-1);
  overflow: hidden;
}
.mpv-summary-dust-fill {
  height: 100%;
  border-radius: 4px;
  background: var(--g-accent);
  transition: width 0.45s ease;
}
.mpv-summary-dust-note {
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--g-warning);
}

/* Right timeline column */
.mpv-timeline {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

/* A card under ~440px (a small window; the container is the card less its
   padding and border on each side): the summary above the timeline, full width. */
@container (max-width: 370px) {
  .midnight-progress-view {
    flex-direction: column;
  }
  .mpv-summary {
    width: auto;
    border-right: 0;
    border-bottom: 1px solid var(--g-hairline-1);
    padding-right: 0;
    padding-bottom: var(--g-s-3);
  }
}

.sponsor-unlock {
  margin-top: var(--g-s-2);
}

.sponsor-unlock__warn {
  margin-top: var(--g-s-1);
  font-size: 11px;
  color: var(--g-warning);
}

.sponsor-unlock__passkey {
  display: flex;
  align-items: flex-start;
  padding: var(--g-s-2);
  background: var(--g-raised);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  font-size: 11px;
  line-height: 1.45;
  color: var(--g-text-2);
}

.sponsor-unlock__note {
  margin-top: var(--g-s-1);
  font-size: 11px;
  color: var(--g-text-3);
}

.sponsor-review {
  @include g-glass-tier(false);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-in);
}

.sponsor-review .grow {
  flex: 1 1 auto;
}

.sponsor-review__av {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--g-overlay);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-1);
  font-size: 9px;
  font-weight: 600;
  flex-shrink: 0;
}

.sponsor-review__body {
  display: flex;
  flex-direction: column;
}

.sponsor-review__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--g-text-1);
}

.sponsor-review__sub {
  font-size: 11px;
  color: var(--g-text-3);
}

.sponsor-review__change {
  color: var(--g-accent);
  font-size: 11px;
  font-weight: 600;
}
/* The still-busy prompt's buttons: right-aligned, wrapping in a narrow card. */
.mpv-cancelled {
  color: var(--g-text-2);
}
.mpv-busy-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  justify-content: flex-end;
}
</style>
