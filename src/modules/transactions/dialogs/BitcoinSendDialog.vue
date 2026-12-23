<template>
  <BaseDialog
    size="md"
    :isOpen="props.modelValue"
    :title="t('send.sendBitcoin')"
    :subtitle="t('bitcoin.sendSubtitle', { currency: ticker })"
    :img="assts.sendSvg"
    img-color="var(--g-text-1)"
    :min-height="BTC_SEND_HEIGHT"
    :height="BTC_SEND_HEIGHT"
    :scrollable="true"
    :loading="loading"
    :persistent="true"
    @close="closeDialog"
  >
    <v-card-text class="px-5 pt-1 pb-4 btc-send">

      <!-- ── Step progress ── -->
      <ol class="btc-send__steps">
        <li
          v-for="(label, i) in stepLabels"
          :key="label"
          :class="['btc-send__step', { 'btc-send__step--active': currentStep === i + 1, 'btc-send__step--done': currentStep > i + 1 }]"
          :aria-current="currentStep === i + 1 ? 'step' : undefined"
        >
          <span class="btc-send__step-bar" />
          <span class="btc-send__step-label">{{ label }}</span>
        </li>
      </ol>

      <transition name="btc-step" mode="out-in">
        <!-- ════ Step 1: recipient and amount ════ -->
        <div v-if="currentStep === 1" key="step1" class="btc-send__body">
          <label class="btc-field">
            <span class="t-label">{{ $t('send.recipientAddress') }}</span>
            <span :class="['btc-input', { 'btc-input--error': !!addressError, 'btc-input--valid': recipientAddress && !addressError }]">
              <input
                v-model="recipientAddress"
                class="btc-input__control g-mono"
                :placeholder="t('bitcoin.addressPlaceholder')"
                autocomplete="off"
                spellcheck="false"
                @input="onAddressInput"
              />
              <v-btn
                icon
                variant="text"
                size="small"
                :aria-label="t('common.paste')"
                :title="t('common.paste')"
                @click="pasteAddress()"
              >
                <v-icon size="small">mdi-content-paste</v-icon>
              </v-btn>
              <v-menu v-model="contactsMenu" location="bottom end" :close-on-content-click="true" content-class="glass-popover">
                <template #activator="{ props: menuProps }">
                  <v-btn
                    v-bind="menuProps"
                    icon
                    variant="text"
                    size="small"
                    :aria-label="t('wallet.contacts')"
                    :title="t('wallet.contacts')"
                  >
                    <v-icon size="small" color="var(--g-accent)">mdi-book-open-variant-outline</v-icon>
                  </v-btn>
                </template>
                <div class="btc-contacts" role="listbox" :aria-label="t('wallet.contacts')">
                  <button
                    v-for="contact in bitcoinContacts"
                    :key="contact.address"
                    type="button"
                    role="option"
                    class="btc-contacts__item"
                    @click="selectContact(contact.address)"
                  >
                    <span class="btc-contacts__name">{{ contact.name }}</span>
                    <span class="btc-contacts__address g-mono">{{ filters.shortenStringWithEllipsis(contact.address, 24) }}</span>
                  </button>
                  <div v-if="bitcoinContacts.length === 0" class="btc-contacts__empty">{{ t('wallet.noContacts') }}</div>
                </div>
              </v-menu>
            </span>
            <span v-if="addressError" class="btc-field__error">{{ addressError }}</span>
            <!-- Filled from a bitcoin: payment link (BIP-21/321): the link's claim, so the user checks it. -->
            <span v-else-if="nameResolving" class="t-caption btc-link-note" role="status" data-test="payment-name-resolving">
              <span>{{ $t('paymentName.resolving', { name: nameResolving }) }}</span>
            </span>
            <span v-else-if="linkNote" class="t-caption btc-link-note" role="status" data-test="payment-link-note">
              <!-- A BIP-353 name: its DNSSEC chain was verified in the wallet -->
              <span v-if="linkNote.name" data-test="payment-name-paying">{{ $t('paymentName.paying', { name: linkNote.name }) }}</span>
              <span v-if="linkNote.amount || !linkNote.name">{{ linkNote.amount ? $t('paymentLink.filled', { amount: linkNote.amount }) : $t('paymentLink.filledAddress') }}</span>
              <span v-if="linkNote.label">{{ $t('paymentLink.label', { text: linkNote.label }) }}</span>
              <span v-if="linkNote.message">{{ $t('paymentLink.message', { text: linkNote.message }) }}</span>
              <span v-if="linkNote.lightningSkipped">{{ $t('paymentLink.lightningSkipped') }}</span>
              <span v-if="payjoinEndpoint" data-test="payment-link-payjoin">{{ $t('paymentLink.payjoin') }}</span>
              <span v-if="linkNote.ignored">{{ $t('paymentLink.ignored', { names: linkNote.ignored }) }}</span>
            </span>
          </label>

          <label class="btc-field">
            <span class="t-label">{{ $t('send.amount') }}</span>
            <span :class="['btc-input', { 'btc-input--error': !!amountError }]">
              <span class="btc-input__unit g-mono">{{ ticker }}</span>
              <input
                :value="amountBtc"
                class="btc-input__control btc-input__control--amount g-num"
                type="text"
                inputmode="decimal"
                autocomplete="off"
                spellcheck="false"
                placeholder="0.00000000"
                @input="onAmountInput"
              />
              <GButton tier="tertiary" compact :disabled="!feeRates" @click="setMaxAmount()">{{ $t('common.max') }}</GButton>
            </span>
            <span v-if="amountError" class="btc-field__error">{{ amountError }}</span>
            <span v-else-if="amountInSats > 0" class="t-caption g-num">{{ amountLine(amountInSats) }}</span>
          </label>

          <div class="btc-send__balance t-caption">
            <span>{{ $t('send.availableBalance') }}</span>
            <span class="g-num btc-send__balance-value">{{ formatBtc(availableBalance) }} {{ ticker }}</span>
            <span class="g-num">({{ $t('bitcoin.satsValue', { value: formatSats(availableBalance) }) }})</span>
          </div>
        </div>

        <!-- ════ Step 2: fee ════ -->
        <div v-else-if="currentStep === 2" key="step2" class="btc-send__body">
          <div v-if="!feeRates" class="btc-notice" role="status">
            <v-progress-circular indeterminate size="16" width="2" />
            <span class="btc-notice__text">{{ $t('bitcoin.feeRatesLoading') }}</span>
          </div>
          <template v-else>
            <!-- The network's rates could not be fetched: never pay the built-in ones silently -->
            <div v-if="feeRates.fallback" class="btc-notice btc-notice--warning" role="status">
              <v-icon size="small">mdi-alert-outline</v-icon>
              <span class="btc-notice__text">{{ $t('bitcoin.feeRatesFallback') }}</span>
            </div>
            <div class="btc-fees" role="radiogroup" :aria-label="t('bitcoin.feeSpeed')">
              <button
                v-for="tier in feeTiers"
                :key="tier.key"
                type="button"
                role="radio"
                :aria-checked="selectedFeePriority === tier.key ? 'true' : 'false'"
                :class="['glass-tier', 'btc-fee', { 'btc-fee--selected': selectedFeePriority === tier.key }]"
                @click="selectedFeePriority = tier.key"
              >
                <span class="btc-fee__top">
                  <span class="btc-fee__name">{{ tier.label }}</span>
                  <span class="btc-fee__dots" aria-hidden="true">
                    <span v-for="d in 3" :key="d" :class="['btc-fee__dot', { 'btc-fee__dot--lit': d <= tier.dots }]" />
                  </span>
                </span>
                <span class="btc-fee__rate g-num">{{ $t('bitcoin.feeRateValue', { value: feeRates[tier.key] }) }}</span>
                <span class="t-caption">{{ tier.time }}</span>
                <span class="t-caption g-num">≈ {{ formatBtc(estimatedFeeSatsFor(tier.key)) }}</span>
              </button>
            </div>

            <dl class="btc-summary">
              <div class="btc-summary__row">
                <dt>{{ $t('send.amount') }}</dt>
                <dd class="g-num">
                  {{ formatBtc(amountInSats) }} {{ ticker }}
                  <span v-if="fiatOf(amountInSats)" class="btc-summary__sub">≈ {{ fiatOf(amountInSats) }}</span>
                </dd>
              </div>
              <div class="btc-summary__row">
                <dt>{{ $t('send.estimatedFee') }}</dt>
                <dd class="g-num">
                  {{ formatBtc(estimatedFeeSats) }} {{ ticker }}
                  <span class="btc-summary__sub">{{ amountLine(estimatedFeeSats) }}</span>
                </dd>
              </div>
              <div class="btc-summary__row btc-summary__row--total">
                <dt>{{ $t('send.total') }}</dt>
                <dd class="g-num">
                  {{ formatBtc(totalAmount) }} {{ ticker }}
                  <span v-if="fiatOf(totalAmount)" class="btc-summary__sub">≈ {{ fiatOf(totalAmount) }}</span>
                </dd>
              </div>
            </dl>

            <div v-if="totalAmount > availableBalance" class="btc-notice btc-notice--error">
              <v-icon size="small">mdi-alert-circle-outline</v-icon>
              {{ $t('send.insufficientBalance') }}
            </div>
          </template>
        </div>

        <!-- ════ Step 3: review and send ════ -->
        <div v-else-if="currentStep === 3" key="step3" class="btc-send__body">
          <div class="glass-tier btc-review">
            <span class="t-label">{{ $t('perpetuals.deposit.youSend') }}</span>
            <span class="btc-review__amount">
              <span class="t-display g-num">{{ formatBtc(amountInSats) }}</span>
              <span class="btc-review__unit g-mono">{{ ticker }}</span>
            </span>
            <span v-if="fiatOf(amountInSats)" class="t-caption g-num">≈ {{ fiatOf(amountInSats) }}</span>

            <span class="t-label btc-review__to">{{ $t('send.to') }}</span>
            <!-- The whole address, so it can be checked character by character before signing -->
            <span class="g-mono btc-review__address">{{ recipientAddress }}</span>

            <dl class="btc-summary btc-review__meta">
              <div class="btc-summary__row">
                <dt>{{ $t('send.fee') }}</dt>
                <dd class="g-num">
                  {{ formatBtc(estimatedFeeSats) }} {{ ticker }}
                  <span v-if="fiatOf(estimatedFeeSats)" class="btc-summary__sub">≈ {{ fiatOf(estimatedFeeSats) }}</span>
                </dd>
              </div>
              <div class="btc-summary__row btc-summary__row--total">
                <dt>{{ $t('send.total') }}</dt>
                <dd class="g-num">
                  {{ formatBtc(totalAmount) }} {{ ticker }}
                  <span v-if="fiatOf(totalAmount)" class="btc-summary__sub">≈ {{ fiatOf(totalAmount) }}</span>
                </dd>
              </div>
              <!-- Payjoin (BIP-78/77): the worker asks the receiver and sends the reviewed transaction if it cannot -->
              <div v-if="payjoinEndpoint" class="btc-summary__row" data-test="payjoin-row">
                <dt>{{ $t('send.payjoin.label') }}</dt>
                <dd>
                  {{ $t('send.payjoin.value') }}
                  <span class="btc-summary__sub">{{ $t('send.payjoin.hint') }}</span>
                  <span v-if="payjoinFeeUpSats > 0" class="btc-summary__sub g-num">{{ $t('send.payjoin.feeUp', { amount: `${formatBtc(payjoinFeeUpSats)} ${ticker}` }) }}</span>
                  <span class="btc-summary__sub">{{ $t('send.payjoin.fallbackNote') }}</span>
                </dd>
              </div>
            </dl>
          </div>

          <!-- PassKey (PRF) wallet -->
          <template v-if="isPrfWallet">
            <div v-if="!privateKeyBytes" class="btc-auth">
              <span class="t-caption">{{ $t('security.passKeyAuthRequired') }}</span>
              <GButton tier="secondary" block @click="authenticateWithPassKey()">
                <v-icon size="small" start>mdi-fingerprint</v-icon>
                {{ $t('security.authenticateWithPassKey') }}
              </GButton>
            </div>
            <div v-else class="btc-notice btc-notice--success">
              <v-icon size="small">mdi-check-circle-outline</v-icon>
              <span class="btc-notice__text">{{ $t('security.passKeyAuthenticated') }}</span>
              <v-btn
                icon
                variant="text"
                size="x-small"
                :aria-label="t('security.authenticateWithPassKey')"
                :title="t('security.authenticateWithPassKey')"
                @click="privateKeyBytes = null"
              >
                <v-icon size="small">mdi-refresh</v-icon>
              </v-btn>
            </div>
          </template>

          <!-- Password wallet -->
          <label v-else-if="!isHardwareWallet" class="btc-field">
            <span class="t-label">{{ $t('send.spendingPassword') }}</span>
            <span class="btc-input">
              <input
                v-model="password"
                class="btc-input__control"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                @keyup.enter="confirmSend"
              />
              <v-btn
                icon
                variant="text"
                size="small"
                :aria-label="showPassword ? t('common.hidePassword') : t('common.showPassword')"
                @click="showPassword = !showPassword"
              >
                <v-icon size="small">{{ showPassword ? 'mdi-eye-off' : 'mdi-eye' }}</v-icon>
              </v-btn>
            </span>
          </label>

          <!-- Hardware wallet -->
          <template v-else>
            <div class="btc-notice">
              <v-icon size="small">{{ useBluetooth ? 'mdi-bluetooth' : 'mdi-usb-flash-drive' }}</v-icon>
              {{ $t('send.hardwareWalletInstructions') }}
            </div>
            <!-- `btSupported` says the Ledger CAN use Bluetooth (a Nano X), not that it is
                 connected that way, so USB stays the default and the user picks. -->
            <ToggleSwitch
              v-if="canUseBluetooth"
              class="btc-send__transport"
              :text-left="t('wallet.usb')"
              icon-left="mdi-usb"
              :text-right="t('wallet.bluetooth')"
              icon-right="mdi-bluetooth"
              :model-value="useBluetooth"
              :disabled="loading"
              @update:model-value="useBluetooth = $event"
            />
          </template>

          <div v-if="txStatus.message" :class="['btc-notice', `btc-notice--${txStatus.type}`]" role="status">
            <v-icon size="small">{{ STATUS_ICONS[txStatus.type] }}</v-icon>
            <span class="btc-notice__text">{{ txStatus.message }}</span>
          </div>
        </div>
      </transition>
    </v-card-text>

    <!-- ── Navigation: outside the content area, so it never scrolls or moves ── -->
    <v-card-actions class="btc-send__nav px-5 pt-0 pb-5">
      <GButton v-if="currentStep > 1 && !loading" tier="secondary" @click="prevStep()">
        <v-icon size="small" start>mdi-arrow-left</v-icon>
        {{ $t('common.back') }}
      </GButton>
      <span v-else />

      <GButton v-if="currentStep < 3" tier="primary" :disabled="!isStepValid" @click="nextStep()">
        {{ $t('common.continue') }}
        <v-icon size="small" end>mdi-arrow-right</v-icon>
      </GButton>
      <!-- Signed here (a spending password, or a PassKey already tapped above): slide, or
           Enter on the control, to send. A hardware wallet keeps its button: the device confirms. -->
      <GSlideConfirm
        v-else-if="!isHardwareWallet"
        class="btc-send__slide"
        :label="t('slideConfirm.send')"
        :state="sendState"
        :pending-label="t('slideConfirm.sending')"
        :success-label="t('slideConfirm.sent')"
        :error-label="t('slideConfirm.tryAgain')"
        :disabled="!isStepValid"
        data-test="btc-send-submit"
        @confirm="confirmSend()"
      />
      <GButton v-else tier="primary" :disabled="!isStepValid" :loading="loading" @click="confirmSend()">
        <v-icon size="small" start>mdi-send</v-icon>
        {{ $t('send.send') }}
      </GButton>
    </v-card-actions>

    <!-- Keystone: the device scans the PSBT, then the camera reads its signature back -->
    <KeystoneSignDialog
      :isOpen="keystoneOpen"
      :keystoneType="keystoneType"
      :keystoneCbor="keystoneCbor"
      :urTypes="['crypto-psbt']"
      @scan="onKeystoneScan"
      @error="onKeystoneError"
      @close="onKeystoneClose"
    />
  </BaseDialog>
</template>

<script setup lang="ts">
import { ref, computed, watch, toRefs } from 'vue';
import { trackFunnel } from '@/services/usageCounters/trackFunnel';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import { walletStore } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import { Messaging } from '@/chrome/messaging';
import snackbar from '@/plugins/snackbar';
import { classifyBitcoinLedgerError } from '@/chains/bitcoin/ledgerBitcoinErrors';
import { MessageTypes } from '@/models/MessageTypes';
import { Blockchain, WalletType } from '@/models/types';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { stepDialogHeight } from '@/shared/dialogs/stepDialogHeight';
import GButton from '@/shared/components/GButton/GButton.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import GSlideConfirm, { type GSlideConfirmState } from '@/shared/components/GSlideConfirm/GSlideConfirm.vue';
import assts from '@/utils/assets';
import networks from '@/utils/networks';
import filters from '@/shared/utils/filters';
import { formatBtc, formatSats } from '@/shared/utils/format';
import { calculateTxSize, outputExtraVbytes, selectCoins } from '@/chains/bitcoin/bitcoinCoinSelection';
import type { FeeTiers } from '@/chains/bitcoin/bitcoinFeeEstimator';
import type { IUnifiedUtxo } from '@/chains/common/interfaces';
import { isProtectedUtxo } from '@/chains/bitcoin/bitcoinSendGuards';
import { assertApprovedPsbt } from '@/chains/bitcoin/psbtApproval';
import type { BitcoinHardwareAccount } from '@/chains/bitcoin/bitcoinKeyManager';
import { resolveAccountIndex } from '@/shared/utils/walletAccount';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import hardwareLoading from '@/plugins/hardwareLoading';
import type { UR } from '@keystonehq/keystone-sdk';
import rules from '@/utils/rules';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { canPayjoinWallet, payjoinInputVsize } from '@/chains/bitcoin/payjoin/payjoinEligibility';

const { t } = useTranslation();
const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
const { loggedWallet, utxos, contacts } = toRefs(walletStore);

// Props
const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'success', txId: string): void;
}>();

/** The review with a send error under the slide control is the tallest state: 727px in English,
 *  German and Spanish, measured in the browser on 2026-12-10 (the fee step with the
 *  fallback-rates warning needs 686). Every step takes its height, so the dialog keeps one size
 *  and Back / Continue / the slide control stay put. */
const BTC_SEND_HEIGHT = stepDialogHeight(732);

const ticker = computed(() =>
  networks.resolveCurrencyTicker(loggedWallet.value?.chain, loggedWallet.value?.network)
);

const STATUS_ICONS = {
  error: 'mdi-alert-circle-outline',
  info: 'mdi-information-outline',
} as const;

// Step state
const currentStep = ref(1);
const stepLabels = computed(() => [t('send.recipient'), t('send.fee'), t('send.confirm')]);

// Form data
const recipientAddress = ref('');
const amountBtc = ref('');
const password = ref('');
const showPassword = ref(false);

// Fee selection: the network's rates, null until they arrive
const selectedFeePriority = ref<'fast' | 'medium' | 'slow'>('medium');
const feeRates = ref<FeeTiers | null>(null);

const feeTiers = computed(() => [
  { key: 'fast' as const,   label: t('send.fast'),   time: t('bitcoin.etaMinutes', { minutes: 10 }), dots: 3 },
  { key: 'medium' as const, label: t('send.medium'), time: t('bitcoin.etaMinutes', { minutes: 30 }), dots: 2 },
  { key: 'slow' as const,   label: t('send.slow'),   time: t('bitcoin.etaMinutes', { minutes: 60 }), dots: 1 },
]);

// Transaction state
const loading = ref(false);
const txStatus = ref<{ type: 'error' | 'info'; message: string }>({ type: 'info', message: '' });
/** The send itself is in flight (`loading` also covers the PassKey step). */
const sending = ref(false);
/** How the last send ended, until the dialog closes. */
const sendOutcome = ref<'success' | 'error' | null>(null);
/** The slide control's state: only the send's, never the PassKey step's. */
const sendState = computed<GSlideConfirmState>(() => (sending.value ? 'pending' : sendOutcome.value ?? 'idle'));

// Validation errors
const addressError = ref('');
// A bitcoin: link in the field that has not been read yet: it is no address, so Continue stays off
const linkPending = ref(false);
const TYPED_LINK_PAUSE_MS = 800;
// A typed name waits longer: every lookup tells the DNS resolver the name, so half-typed ones should not go out
const TYPED_NAME_PAUSE_MS = 1500;
let typedLinkTimer: ReturnType<typeof setTimeout> | undefined;
// The Payjoin endpoint a payment link named (BIP-78 `pj=`), for the address that link filled.
const payjoinOffer = ref<{ address: string; endpoint: string } | null>(null);
// What a pasted or typed bitcoin: link filled in, shown under the address
const linkNote = ref<{ name?: string; amount?: string; label?: string; message?: string; lightningSkipped: boolean; ignored: string } | null>(null);
// The BIP-353 name being looked up, as shown (`₿alice@example.com`); '' when none
const nameResolving = ref('');
const amountError = ref('');

// BTC/USD price
const btcPrice = computed(() => priceStore.btcUsd?.lastPrice ?? 0);

// Fiat at the live BTC price, in the wallet's chosen currency ('' without a price)
function fiatOf(amount: number | bigint): string {
  const sats = Number(amount);
  if (!btcPrice.value || !sats) return '';
  // Sats × USD price is the value in 1e-8 USD, hence the 8 decimals.
  return filters.toCurrency(convertFiat(sats * btcPrice.value), false, 0, getCurrencySymbol(), '', false, 8);
}

// "123,456 sats · ≈ $12.34"
function amountLine(sats: number): string {
  const fiat = fiatOf(sats);
  const satsText = t('bitcoin.satsValue', { value: formatSats(sats) });
  return fiat ? `${satsText} · ≈ ${fiat}` : satsText;
}

// Available balance: the coins the worker may spend, i.e. confirmed and, on
// mainnet, above the small-coin protection (bitcoinSendGuards.ts), so Max and
// the balance check agree with what the send can actually use.
const availableBalance = computed(() => {
  return bitcoinUtxos.value.reduce((sum, utxo) => sum + BigInt(utxo.value), BigInt(0));
});
const bitcoinUtxos = computed(() => {
  const network = loggedWallet.value?.network || 'Mainnet';
  return utxos.value.filter((utxo): utxo is IUnifiedUtxo =>
    !Array.isArray(utxo) && utxo.confirmed && !isProtectedUtxo(utxo, network));
});

// Amount in satoshis
const amountInSats = computed(() => {
  const amount = parseFloat(amountBtc.value);
  if (isNaN(amount) || amount <= 0) return 0;
  return Math.round(amount * 100000000);
});

// The fee of a transaction spending `inputCount` coins, with a change output
function sizeFeeSats(tier: 'fast' | 'medium' | 'slow', inputCount: number): number {
  if (!feeRates.value) return 0;
  // Whole sats, rounded up as the worker rounds the fee it pays
  const extra = outputExtraVbytes(recipientAddress.value.trim()) + outputExtraVbytes(loggedWallet.value?.baseAddress ?? '');
  return Math.ceil(calculateTxSize(inputCount, 2, extra) * feeRates.value[tier]);
}

// Fee for a specific tier: the one the worker will pay, from the same coin selection over the same
// coins in the same order (buildSimpleSendPsbt, bitcoinPsbtBuilder.ts)
function estimatedFeeSatsFor(tier: 'fast' | 'medium' | 'slow'): number {
  if (!feeRates.value) return 0;
  if (amountInSats.value <= 0) return sizeFeeSats(tier, 1);
  try {
    return Number(selectCoins(
      bitcoinUtxos.value.map((utxo) => ({ ...utxo, value: BigInt(utxo.value) })),
      [{ address: recipientAddress.value.trim(), value: BigInt(amountInSats.value) }],
      feeRates.value[tier],
      loggedWallet.value?.baseAddress ?? '',
    ).fee);
  } catch {
    // The coins do not cover it: the fee of spending them all, which puts the total over the balance
    return sizeFeeSats(tier, Math.max(1, bitcoinUtxos.value.length));
  }
}

// Estimated fee for selected tier
const estimatedFeeSats = computed(() => estimatedFeeSatsFor(selectedFeePriority.value));

// Total amount
const totalAmount = computed(() => BigInt(amountInSats.value) + BigInt(estimatedFeeSats.value));

// Hardware wallet
const isHardwareWallet = computed(() => {
  const type = loggedWallet.value?.type;
  return type === WalletType.Ledger || type === WalletType.Trezor || type === WalletType.Keystone;
});

// A Ledger that can use Bluetooth (a Nano X) is offered the choice; USB stays the default.
const canUseBluetooth = computed(() =>
  loggedWallet.value?.type === WalletType.Ledger && !!loggedWallet.value?.btSupported
);
const useBluetooth = ref(false);

// Payjoin: offered by the link, read as valid, flag on, and a software wallet (payjoinEligibility.ts)
const payjoinEndpoint = computed(() => {
  const offer = payjoinOffer.value;
  if (!offer || offer.address !== recipientAddress.value) return null;
  // A silent payment's output is derived from the inputs, so a receiver cannot add its own
  if (/^t?sp1/i.test(offer.address)) return null;
  if (!featureFlagsStore.isBitcoinPayjoinEnabled() || !canPayjoinWallet(loggedWallet.value?.type)) return null;
  return offer.endpoint;
});

/** About what the change gives up if the receiver adds one coin: one input of this wallet's type at the chosen rate. */
const payjoinFeeUpSats = computed(() => {
  const rate = feeRates.value?.[selectedFeePriority.value];
  if (!rate) return 0;
  return Math.ceil(rate * payjoinInputVsize(loggedWallet.value?.addressType));
});

// PRF wallet
const isPrfWallet = computed(() =>
  loggedWallet.value?.encryptionMethod === 'prf' ||
  (!!loggedWallet.value?.prfEncryptedPrivateKey && !!loggedWallet.value?.webAuthnCredentialId)
);

// PassKey private key bytes (set after authentication)
const privateKeyBytes = ref<Uint8Array | null>(null);

// Step validation
const isStepValid = computed(() => {
  switch (currentStep.value) {
    case 1: return !!recipientAddress.value && !linkPending.value && amountInSats.value > 0 && !addressError.value && !amountError.value;
    case 2: return !!feeRates.value && totalAmount.value <= availableBalance.value;
    case 3:
      if (isHardwareWallet.value) return true;
      if (isPrfWallet.value) return !!privateKeyBytes.value;
      return !!password.value;
    default: return false;
  }
});

function onAddressInput() {
  linkNote.value = null;
  payjoinOffer.value = null;
  // A link typed by hand is read once typing pauses, so the rest of it is not cut off.
  validateAddress({ typed: true });
}

/**
 * A bitcoin: payment link (BIP-21/321) pasted or typed: fills the address and the BTC amount.
 * `text` is what the field held when the read started (a later edit drops the read); `link` the
 * link itself, which differs for a BIP-353 name (`paidName`), whose record holds the link.
 */
async function applyPaymentLink(text: string, link: string = text, paidName?: string) {
  let reader: typeof import('@/shared/utils/bip21');
  try {
    reader = await import('@/shared/utils/bip21');
  } catch {
    if (recipientAddress.value === text) {
      linkPending.value = false;
      addressError.value = t('paymentLink.error.address');
    }
    return;
  }
  const { BIP21_REFUSAL_KEYS, parseBip21 } = reader;
  if (recipientAddress.value !== text) return; // typed on since
  linkPending.value = false;
  const read = parseBip21(link, (loggedWallet.value?.network || 'Mainnet') === 'Mainnet', { silentPayments: !isHardwareWallet.value });
  if (!read.ok) {
    addressError.value = t(BIP21_REFUSAL_KEYS[read.refusal]);
    return;
  }
  const { payment } = read;
  recipientAddress.value = payment.address;
  payjoinOffer.value = null;
  if (payment.amountBtc) {
    amountBtc.value = payment.amountBtc;
    validateAmount();
  }
  linkNote.value = {
    ...(paidName ? { name: paidName } : {}),
    ...(payment.amountBtc ? { amount: `${payment.amountBtc} ${ticker.value}` } : {}),
    ...(payment.label ? { label: payment.label } : {}),
    ...(payment.message ? { message: payment.message } : {}),
    lightningSkipped: payment.lightningSkipped,
    ignored: payment.ignored.join(', '),
  };
  validateAddress();
  if (payment.payjoin) {
    const { parsePayjoinEndpoint } = await import('@/chains/bitcoin/payjoin/payjoinEndpoint');
    // Read here only to decide whether to offer it; the worker reads it again before use
    if (recipientAddress.value === payment.address && parsePayjoinEndpoint(payment.payjoin).ok) {
      payjoinOffer.value = { address: payment.address, endpoint: payment.payjoin };
    }
  }
}

/**
 * A BIP-353 payment name (`₿alice@example.com`): its DNSSEC chain is verified in the wallet and
 * its record read as a payment link, which then meets every check a pasted link meets.
 */
async function applyPaymentName(text: string) {
  let resolver: typeof import('@/shared/utils/bip353');
  try {
    resolver = await import('@/shared/utils/bip353');
  } catch {
    if (recipientAddress.value === text) {
      linkPending.value = false;
      addressError.value = t('paymentName.error.network');
    }
    return;
  }
  const name = resolver.parseBip353Name(text);
  if (recipientAddress.value !== text) return;
  if (!name) {
    linkPending.value = false;
    addressError.value = t(resolver.BIP353_REFUSAL_KEYS.name);
    return;
  }
  nameResolving.value = name.display;
  const result = await resolver.resolveBip353(text);
  if (recipientAddress.value !== text) return; // typed on while it looked up
  nameResolving.value = '';
  if (!result.ok) {
    linkPending.value = false;
    addressError.value = t(resolver.BIP353_REFUSAL_KEYS[result.refusal]);
    return;
  }
  await applyPaymentLink(text, result.uri, result.name.display);
}

function validateAddress({ typed = false } = {}) {
  addressError.value = '';
  clearTimeout(typedLinkTimer);
  linkPending.value = false;
  nameResolving.value = '';
  if (!recipientAddress.value) return;
  // Same test as isBip353Name (bip353.ts), written out so the resolver stays lazily loaded.
  if (/^₿?[^\s@:/]+@[^\s@:/]+$/u.test(recipientAddress.value.trim())) {
    linkPending.value = true;
    const text = recipientAddress.value;
    if (typed) typedLinkTimer = setTimeout(() => void applyPaymentName(text), TYPED_NAME_PAUSE_MS);
    else void applyPaymentName(text);
    return;
  }
  // Same test as isBip21Link (BIP21_SCHEME in bip21.ts), written out so the reader stays lazily loaded.
  if (recipientAddress.value.trim().toLowerCase().startsWith('bitcoin:')) {
    linkPending.value = true;
    const text = recipientAddress.value;
    if (typed) typedLinkTimer = setTimeout(() => void applyPaymentLink(text), TYPED_LINK_PAUSE_MS);
    else void applyPaymentLink(text);
    return;
  }
  const network = loggedWallet.value?.network || 'Mainnet';
  const typedAddress = recipientAddress.value;
  // A silent payment address (BIP-352): software wallets pay it, hardware wallets cannot
  if (/^t?sp1/i.test(typedAddress.trim())) {
    import('@/chains/bitcoin/silentPayments').then(({ isValidSilentPaymentAddress }) => {
      if (typedAddress !== recipientAddress.value) return;
      if (!isValidSilentPaymentAddress(typedAddress.trim(), network)) addressError.value = t('send.invalidAddress');
      else if (isHardwareWallet.value) addressError.value = t('send.silentPaymentHardware');
    });
    return;
  }
  import('@/chains/bitcoin/bitcoinKeyManager').then(({ validateBitcoinAddress }) => {
    const isValid = validateBitcoinAddress(recipientAddress.value, network);
    if (!isValid) addressError.value = t('send.invalidAddress');
  });
}

/**
 * The amount as typed, kept to a decimal number: digits and one point (a comma counts as one),
 * at most 8 decimals. A text field, not type="number": a number field reports "0." as empty and
 * v-model casts it, so a point could not be typed after a zero.
 */
function cleanAmount(raw: string): string {
  // A comma alone is a decimal point ("0,0005"). With a point too, commas separate thousands
  // ("1,000.5" is 1000.5), except in a whole European number, points grouping thousands before
  // one comma ("1.000,5" is 1000.5). Only that exact shape swaps them: the rule runs on every
  // keystroke, and a comma typed after "1.5" must be dropped, not turn it into "15.".
  const european = /^\d{1,3}(\.\d{3})+,\d*$/.test(raw.trim());
  const unified = european ? raw.replace(/\./g, '').replace(',', '.')
    : raw.includes('.') ? raw.replace(/,/g, '')
    : raw.replace(/,/g, '.');
  const digits = unified.replace(/[^0-9.]/g, '');
  const point = digits.indexOf('.');
  if (point === -1) return digits;
  const whole = digits.slice(0, point) || '0';
  return `${whole}.${digits.slice(point + 1).replace(/\./g, '').slice(0, 8)}`;
}

function onAmountInput(event: Event) {
  const input = event.target as HTMLInputElement;
  const clean = cleanAmount(input.value);
  if (clean !== input.value) {
    // Keep the caret where it was, less what was removed before it, rather than at the end.
    const caret = input.selectionStart ?? input.value.length;
    const kept = cleanAmount(input.value.slice(0, caret)).length;
    input.value = clean;
    input.setSelectionRange?.(Math.min(kept, clean.length), Math.min(kept, clean.length));
  }
  amountBtc.value = clean;
  forgetLinkAmount();
  validateAmount();
}

/** The amount no longer is the link's: its note stops saying it filled one in. */
function forgetLinkAmount() {
  if (linkNote.value?.amount) linkNote.value = { ...linkNote.value, amount: undefined };
}

function validateAmount() {
  amountError.value = '';
  const amount = parseFloat(amountBtc.value);
  // Zero is an amount still being typed ("0", "0.0"): no error, and Continue stays off.
  if (isNaN(amount) || amount <= 0) return;
  if (totalAmount.value > availableBalance.value) amountError.value = t('send.insufficientBalance');
}

// Contacts book: only the saved contacts whose address belongs to this wallet's network
const contactsMenu = ref(false);
const bitcoinContacts = computed(() => {
  const isOwnNetwork = rules.recipientRules(Blockchain.BITCOIN, loggedWallet.value?.network || 'Mainnet');
  return Object.values(contacts.value ?? {})
    .filter((contact) => isOwnNetwork(contact.address) === true)
    .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
});

function selectContact(address: string) {
  contactsMenu.value = false;
  linkNote.value = null;
  payjoinOffer.value = null;
  recipientAddress.value = address;
  validateAddress();
}

async function pasteAddress() {
  try {
    const text = await navigator.clipboard.readText();
    linkNote.value = null;
    payjoinOffer.value = null;
    recipientAddress.value = text.trim();
    validateAddress();
  } catch {
    // Clipboard read refused or unavailable: the field stays as it was
  }
}

function setMaxAmount() {
  forgetLinkAmount();
  // Without the rates the fee reads 0 and Max would fill in the whole balance
  if (!feeRates.value) return;
  // Max spends every coin, whatever amount was typed before
  const fee = sizeFeeSats(selectedFeePriority.value, Math.max(1, bitcoinUtxos.value.length));
  const maxAmount = Number(availableBalance.value - BigInt(fee));
  if (maxAmount > 0) {
    amountBtc.value = (maxAmount / 100000000).toFixed(8);
    validateAmount();
  }
}

// The wallet network's current rates, or the estimator's built-in fallback (flagged on the fee step)
async function updateFeeEstimate() {
  try {
    const { getBitcoinFeeEstimatorFor } = await import('@/chains/bitcoin/bitcoinFeeEstimator');
    feeRates.value = await getBitcoinFeeEstimatorFor(loggedWallet.value?.network || 'Mainnet').getFeeTiers();
  } catch (e) {
    console.error('Failed to fetch fee estimates:', e);
  }
}

function nextStep() {
  if (!isStepValid.value) return;
  if (currentStep.value === 1) updateFeeEstimate();
  currentStep.value++;
}

function prevStep() {
  if (currentStep.value > 1) currentStep.value--;
}

async function authenticateWithPassKey() {
  if (!loggedWallet.value?.webAuthnCredentialId) {
    txStatus.value = { type: 'error', message: t('security.passKeyNotConfigured') };
    return;
  }
  loading.value = true;
  try {
    const { evaluateWalletPrf } = await import('@/shared/utils/passkeyPrf');
    const prfOutput = await evaluateWalletPrf(loggedWallet.value);
    privateKeyBytes.value = new Uint8Array(prfOutput);
  } catch (error: unknown) {
    const message = (error as { message?: string })?.message;
    txStatus.value = { type: 'error', message: message || t('security.passKeyAuthFailed') };
  } finally {
    loading.value = false;
  }
}

async function confirmSend() {
  if (!isStepValid.value || loading.value || !feeRates.value) return;
  if (isHardwareWallet.value) return sendWithHardware();
  loading.value = true;
  sending.value = true;
  sendOutcome.value = null;
  const payjoin = payjoinEndpoint.value;
  txStatus.value = { type: 'info', message: t(payjoin ? 'send.payjoin.asking' : 'send.buildingTransaction') };
  try {
    const signingData: Record<string, unknown> = {
      recipientAddress: recipientAddress.value,
      amount: amountInSats.value,
      feeRate: feeRates.value[selectedFeePriority.value],
      ...(payjoin ? { payjoin } : {}),
    };

    if (isPrfWallet.value && privateKeyBytes.value) {
      signingData['privateKeyBytes'] = Array.from(privateKeyBytes.value);
    } else {
      signingData['password'] = password.value;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
    const response: any = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.SEND_BITCOIN,
      data: signingData,
    });
    if (!response.data.success) throw new Error(response.data.error || t('send.transactionFailed'));
    trackFunnel({ type: 'first_send_done' });
    trackUsage({ type: 'feature_done', subject: 'send' });
    const sentKey = response.data.payjoin === 'used' ? 'send.payjoin.sent'
      : response.data.payjoin === 'fallback' ? 'send.payjoin.fallback'
        : 'send.transactionSent';
    sendOutcome.value = 'success';
    txStatus.value = { type: 'info', message: '' };
    finishSent(t(sentKey, { txId: response.data.txId }), response.data.txId, SENT_CHECK_MS);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    txStatus.value = { type: 'error', message: t('send.transactionError', { error: msg }) };
    sendOutcome.value = 'error';
  } finally {
    loading.value = false;
    sending.value = false;
  }
}

// ── Hardware wallet send (worker: chains/bitcoin/bitcoinHardwareSend.ts) ──
// The worker builds the PSBT and remembers it (BITCOIN_PREPARE_SEND), the device
// signs it here, and the worker broadcasts it only if it is that same
// transaction (BITCOIN_SUBMIT_SEND).
const keystoneOpen = ref(false);
const keystoneType = ref('');
const keystoneCbor = ref('');
let preparedPsbtHex = '';

/** The logged hardware wallet's Bitcoin account, which the device signs with. */
function hardwareAccount(): BitcoinHardwareAccount {
  const wallet = loggedWallet.value;
  return { xpub: wallet.publicKey, network: wallet.network, addressType: wallet.addressType, accountIndex: resolveAccountIndex(wallet) };
}

/** Whether the owner said no on the device, rather than something having failed. */
function rejectedOnDevice(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause?.code === 'Failure_ActionCancelled'
    || classifyBitcoinLedgerError(error, loggedWallet.value?.network ?? '').kind === 'rejected';
}

/** A failure stays in the dialog, where it can say what to do; a rejection only needs a snackbar. */
function failSend(error: unknown) {
  const message = t('send.transactionError', { error: error instanceof Error ? error.message : String(error) });
  const rejected = rejectedOnDevice(error);
  if (rejected) snackbar.setError(message);
  txStatus.value = rejected ? { type: 'info', message: '' } : { type: 'error', message };
  loading.value = false;
}

async function sendWithHardware() {
  loading.value = true;
  txStatus.value = { type: 'info', message: t('send.buildingTransaction') };
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
    const prepared: any = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.BITCOIN_PREPARE_SEND,
      data: {
        recipientAddress: recipientAddress.value,
        amount: amountInSats.value,
        feeRate: feeRates.value?.[selectedFeePriority.value],
      },
    });
    if (!prepared?.data?.success || typeof prepared.data.psbtHex !== 'string') {
      throw new Error(prepared?.data?.error || t('send.transactionFailed'));
    }
    preparedPsbtHex = prepared.data.psbtHex;
    txStatus.value = { type: 'info', message: t('send.hardwareWalletInstructions') };

    const type = loggedWallet.value?.type;
    if (type === WalletType.Keystone) {
      // Signed later, when the camera reads the device's answer (onKeystoneScan)
      const { generateBitcoinPSBTQR } = await import('@/shared/utils/keystone');
      const { URDecoder } = await import('@ngraveio/bc-ur');
      const decoder = new URDecoder();
      decoder.receivePart(String(generateBitcoinPSBTQR(preparedPsbtHex).data));
      const ur = decoder.resultUR();
      keystoneType.value = ur.type;
      keystoneCbor.value = ur.cbor.toString('hex');
      keystoneOpen.value = true;
      return;
    }

    let signedPsbtHex: string;
    if (type === WalletType.Ledger) {
      hardwareLoading.begin('Ledger', t('wallet.ledgerPleaseConfirmDevice') as string);
      try {
        const { default: ledger } = await import('@/shared/utils/ledger');
        signedPsbtHex = await ledger.signBitcoinTransaction(preparedPsbtHex, hardwareAccount(), !(canUseBluetooth.value && useBluetooth.value));
      } finally {
        hardwareLoading.end();
      }
    } else if (type === WalletType.Trezor) {
      hardwareLoading.begin('Trezor', t('wallet.confirmOnTrezor') as string);
      try {
        const { default: trezor } = await import('@/shared/utils/trezor');
        signedPsbtHex = await trezor.signBitcoinTransaction(preparedPsbtHex, hardwareAccount());
      } finally {
        hardwareLoading.end();
      }
    } else {
      throw new Error(t('send.transactionFailed'));
    }
    await submitSigned(signedPsbtHex);
  } catch (error) {
    failSend(error);
  }
}

/** How long the slide control shows its check before the dialog closes. */
const SENT_CHECK_MS = 900;
let closeTimer: ReturnType<typeof setTimeout> | undefined;

/** Sent: the snackbar says so, where it can still be read once the dialog has closed. */
function finishSent(message: string, txId: string, closeAfterMs = 0) {
  emit('success', txId);
  snackbar.fireSuccess(message);
  if (closeAfterMs > 0) closeTimer = setTimeout(() => closeDialog(), closeAfterMs);
  else closeDialog();
}

async function submitSigned(signedPsbtHex: string) {
  try {
    // The device may only add signatures; the worker checks the same again.
    assertApprovedPsbt(preparedPsbtHex, signedPsbtHex);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
    const response: any = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.BITCOIN_SUBMIT_SEND,
      data: { signedPsbt: signedPsbtHex },
    });
    if (!response?.data?.success) throw new Error(response?.data?.error || t('send.transactionFailed'));
    preparedPsbtHex = '';
    trackFunnel({ type: 'first_send_done' });
    trackUsage({ type: 'feature_done', subject: 'send' });
    trackUsage({ type: 'feature_done', subject: 'hardware_sign' });
    loading.value = false;
    finishSent(t('send.transactionSent', { txId: response.data.txId }), response.data.txId);
  } catch (error) {
    failSend(error);
  }
}

async function onKeystoneScan(ur: UR) {
  keystoneOpen.value = false;
  try {
    const { parseBitcoinSignature } = await import('@/shared/utils/keystone');
    await submitSigned(parseBitcoinSignature(ur));
  } catch {
    failSend(new Error(t('wallet.keystoneQRScanError')));
  }
}

function onKeystoneError(error: string) {
  txStatus.value = { type: 'error', message: error || t('wallet.keystoneScanError') };
}

function onKeystoneClose() {
  keystoneOpen.value = false;
  loading.value = false;
  txStatus.value = { type: 'info', message: '' };
}

function closeDialog() {
  // Closed by hand first: the timer must not close the next send
  clearTimeout(closeTimer);
  emit('update:modelValue', false);
  currentStep.value = 1;
  recipientAddress.value = '';
  linkNote.value = null;
  payjoinOffer.value = null;
  linkPending.value = false;
  nameResolving.value = '';
  clearTimeout(typedLinkTimer);
  amountBtc.value = '';
  password.value = '';
  showPassword.value = false;
  privateKeyBytes.value = null;
  keystoneOpen.value = false;
  preparedPsbtHex = '';
  selectedFeePriority.value = 'medium';
  feeRates.value = null;
  txStatus.value = { type: 'info', message: '' };
  sendOutcome.value = null;
  addressError.value = '';
  amountError.value = '';
}

// Immediate: the quick-action state outlives this dialog, so it can mount already open
watch(() => props.modelValue, (val) => {
  if (!val) return;
  // Each Send starts on USB, the default, whatever the previous one used.
  useBluetooth.value = false;
  trackUsage({ type: 'feature_open', subject: 'send' });
  updateFeeEstimate();
}, { immediate: true });
// An amount typed before the rates arrived was checked against a fee of 0
// The recipient's address type is part of the fee too
watch([feeRates, recipientAddress], () => { if (amountBtc.value) validateAmount(); });
</script>

<style scoped lang="scss">
.btc-send {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}

/* ── Step progress ──────────────────────────────────────── */
.btc-send__steps {
  display: flex;
  gap: var(--g-s-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.btc-send__step {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--g-text-3);
}

.btc-send__step-bar {
  height: 3px;
  border-radius: var(--g-r-chip);
  background: var(--g-hairline-2);
  transition: background-color var(--g-dur-base) var(--g-ease);
}

.btc-send__step-label {
  font-size: 12px;
  font-weight: 500;
  transition: color var(--g-dur-base) var(--g-ease);
}

.btc-send__step--active .btc-send__step-bar,
.btc-send__step--done .btc-send__step-bar {
  background: var(--g-accent);
}

.btc-send__step--done .btc-send__step-bar {
  opacity: 0.45;
}

.btc-send__step--active .btc-send__step-label {
  color: var(--g-accent);
}

.btc-send__step--done .btc-send__step-label {
  color: var(--g-text-2);
}

.btc-send__body {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  min-height: 200px;
}

.btc-step-enter-active,
.btc-step-leave-active {
  transition: opacity var(--g-dur-fast) var(--g-ease);
}

.btc-step-enter-from,
.btc-step-leave-to {
  opacity: 0;
}

/* ── Fields ─────────────────────────────────────────────── */
.btc-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.btc-link-note {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  color: var(--g-text-2);
  overflow-wrap: anywhere;
}

.btc-field__error {
  color: var(--g-error);
  font-size: 12px;
}

/* Inputs are controls, not surfaces: solid raised fill. The focus ring lives on the
   wrapper, so the bare input inside needs none of its own. */
.btc-input {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
  min-height: var(--g-btn-h);
  padding: 0 var(--g-s-1) 0 var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  background: var(--g-raised);
  transition: border-color var(--g-dur-fast) var(--g-ease);
}

.btc-input:focus-within {
  border-color: var(--g-accent);
}

.btc-input--valid {
  border-color: var(--g-success-line);
}

.btc-input--error,
.btc-input--error:focus-within {
  border-color: var(--g-error);
}

.btc-input__control {
  flex: 1 1 auto;
  min-width: 0;
  height: var(--g-btn-h);
  border: 0;
  background: transparent;
  color: var(--g-text-1);
  font-size: 13px;
  outline: none;
}

.btc-input__control::placeholder {
  color: var(--g-text-3);
}

.btc-input__control--amount {
  font-size: 16px;
  font-weight: 600;
}

.btc-input__unit {
  color: var(--g-text-3);
  font-size: 12px;
}

/* Contacts menu: rows on the popover's own glass */
.btc-contacts {
  display: flex;
  flex-direction: column;
  min-width: 260px;
  max-height: 280px;
  overflow-y: auto;
  padding: var(--g-s-1);
}

.btc-contacts__item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-control);
  background: transparent;
  color: var(--g-text-1);
  text-align: left;
  cursor: pointer;
}

.btc-contacts__item:hover,
.btc-contacts__item:focus-visible {
  background: var(--g-hairline-1);
}

.btc-contacts__name {
  font-size: 13px;
  font-weight: 600;
}

.btc-contacts__address {
  color: var(--g-text-3);
  font-size: 12px;
}

.btc-contacts__empty {
  padding: var(--g-s-2) var(--g-s-3);
  color: var(--g-text-3);
  font-size: 13px;
}

.btc-send__balance {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}

.btc-send__balance-value {
  color: var(--g-text-1);
}

/* ── Fee tiers ──────────────────────────────────────────── */
.btc-fees {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--g-s-2);
}

.btc-fee {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-width: 0;
  padding: var(--g-s-3);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--g-dur-fast) var(--g-ease), border-color var(--g-dur-fast) var(--g-ease);
}

.btc-fee:hover {
  @include g-glass-tier-hover;
}

.btc-fee--selected,
.btc-fee--selected:hover {
  @include g-glass-tier-active;
}

.btc-fee__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  margin-bottom: var(--g-s-1);
}

.btc-fee__name {
  color: var(--g-text-1);
  font-size: 13px;
  font-weight: 600;
}

.btc-fee__dots {
  display: inline-flex;
  gap: 3px;
}

.btc-fee__dot {
  width: 5px;
  height: 5px;
  border-radius: var(--g-r-pill);
  background: var(--g-hairline-3);
}

.btc-fee__dot--lit {
  background: var(--g-accent);
}

.btc-fee__rate {
  color: var(--g-text-1);
  font-size: 14px;
  font-weight: 600;
}

/* ── Summary ────────────────────────────────────────────── */
.btc-summary {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.btc-summary__row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--g-s-3);
  padding: var(--g-s-2) 0;
  border-top: 1px solid var(--g-hairline-1);
  font-size: 13px;
}

.btc-summary__row dt {
  color: var(--g-text-3);
}

.btc-summary__row dd {
  margin: 0;
  color: var(--g-text-1);
  text-align: right;
}

.btc-summary__row--total dd {
  font-weight: 600;
}

.btc-summary__sub {
  display: block;
  color: var(--g-text-3);
  font-size: 12px;
}

/* ── Review ─────────────────────────────────────────────── */
.btc-review {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-4);
}

.btc-review__amount {
  display: flex;
  align-items: baseline;
  gap: var(--g-s-2);
  line-height: 1.1;
}

.btc-review__unit {
  color: var(--g-text-3);
  font-size: 14px;
}

.btc-review__to {
  margin-top: var(--g-s-3);
}

.btc-review__address {
  color: var(--g-text-1);
  font-size: 12px;
  word-break: break-all;
}

.btc-review__meta {
  margin-top: var(--g-s-3);
}

/* ── Auth and notices ───────────────────────────────────── */
.btc-auth {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}

.btc-notice {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  color: var(--g-text-2);
  font-size: 13px;
}

.btc-notice .v-icon {
  color: inherit;
}

.btc-notice__text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.btc-notice--success {
  border-color: var(--g-success-line);
  background: var(--g-success-fill);
  color: var(--g-success);
}

.btc-notice--error {
  border-color: var(--g-error-line);
  background: var(--g-error-fill);
  color: var(--g-error);
}
.btc-notice--warning {
  border-color: var(--g-warning-line);
  background: var(--g-warning-fill);
  color: var(--g-warning);
}

/* ── Navigation ─────────────────────────────────────────── */
/* The card's foot on every step: a v-card-actions after the content area. */
/* One row height on every step (the slide control's 48px, padding outside it), so Back
   never moves between steps or when the slide control replaces Continue. */
.btc-send__nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
  box-sizing: content-box;
  min-height: 48px;
}
/* One width whether Back shows or hides while sending: it never grows into Back's place.
   The row (380px inside the sm dialog) still holds Back beside it in German. */
.btc-send__slide {
  flex: 0 1 256px;
  min-width: 0;
}
</style>
