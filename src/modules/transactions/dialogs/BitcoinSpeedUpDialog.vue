<template>
  <BaseDialog
    size="sm"
    :isOpen="modelValue"
    :title="t('bitcoin.speedUp.title')"
    :subtitle="t('bitcoin.speedUp.subtitle')"
    :min-height="0"
    :scrollable="true"
    :loading="busy"
    :persistent="busy"
    @close="close()"
  >
    <v-card-text class="px-0 pt-1 pb-4 speed-up">
      <div v-if="loading" class="speed-up__notice" role="status">
        <v-progress-circular indeterminate size="16" width="2" />
        <span>{{ $t('bitcoin.feeRatesLoading') }}</span>
      </div>

      <template v-else-if="quote">
        <!-- The network's rates could not be fetched: never pay the built-in ones silently -->
        <div v-if="ratesAreDefaults" class="speed-up__notice speed-up__notice--warning" role="status">
          <v-icon size="small">mdi-alert-outline</v-icon>
          <span>{{ $t('bitcoin.feeRatesFallback') }}</span>
        </div>

        <div class="speed-up__rates" role="radiogroup" :aria-label="t('bitcoin.feeSpeed')">
          <button
            v-for="choice in choices"
            :key="choice.feeRate"
            type="button"
            role="radio"
            :aria-checked="selected?.feeRate === choice.feeRate ? 'true' : 'false'"
            :disabled="!!choice.error || busy"
            :class="['glass-tier', 'speed-up__rate', { 'speed-up__rate--selected': selected?.feeRate === choice.feeRate }]"
            @click="selectedRate = choice.feeRate"
          >
            <span class="speed-up__rate-name">{{ choice.label }}</span>
            <span class="g-num">{{ $t('bitcoin.feeRateValue', { value: choice.feeRate }) }}</span>
            <span v-if="choice.eta" class="t-caption">{{ choice.eta }}</span>
            <span v-if="choice.error" class="t-caption speed-up__rate-error">{{ errorText(choice.error) }}</span>
          </button>
        </div>

        <dl v-if="selected" class="speed-up__summary">
          <div v-for="row in feeRows" :key="row.label" :class="['speed-up__row', { 'speed-up__row--total': row.total }]">
            <dt>{{ row.label }}</dt>
            <dd class="g-num">
              {{ row.amount }}
              <span class="t-caption speed-up__sub">{{ row.detail }}</span>
            </dd>
          </div>
        </dl>

        <p v-if="selected?.addedCoin" class="t-caption speed-up__text" data-test="added-coin">{{ $t('bitcoin.speedUp.addedCoin') }}</p>
        <p class="t-caption speed-up__text">{{ $t('bitcoin.speedUp.newId') }}</p>

        <template v-if="selected">
          <label v-if="signsWith === 'password'" class="speed-up__field">
            <span class="t-label">{{ $t('send.spendingPassword') }}</span>
            <v-text-field
              v-model="password"
              type="password"
              density="compact"
              variant="outlined"
              hide-details
              autocomplete="current-password"
              :disabled="busy"
              @keyup.enter="confirm()"
            />
          </label>
          <template v-else-if="signsWith === 'device'">
            <div class="speed-up__notice">
              <v-icon size="small">{{ useBluetooth ? 'mdi-bluetooth' : 'mdi-usb-flash-drive' }}</v-icon>
              <span>{{ $t('send.hardwareWalletInstructions') }}</span>
            </div>
            <ToggleSwitch
              v-if="canUseBluetooth"
              :text-left="t('wallet.usb')"
              icon-left="mdi-usb"
              :text-right="t('wallet.bluetooth')"
              icon-right="mdi-bluetooth"
              :model-value="useBluetooth"
              :disabled="busy"
              @update:model-value="useBluetooth = $event"
            />
          </template>
        </template>
      </template>

      <div v-if="errorMessage" class="speed-up__notice speed-up__notice--error" role="alert">
        <v-icon size="small">mdi-alert-circle-outline</v-icon>
        <span>{{ errorMessage }}</span>
      </div>
    </v-card-text>

    <v-card-actions class="px-0 pt-0 pb-0 speed-up__actions">
      <GButton v-if="!loading && !quote" tier="secondary" @click="load()">{{ $t('common.retry') }}</GButton>
      <GButton v-else tier="primary" :disabled="!canConfirm" :loading="busy" @click="confirm()">
        <v-icon size="small" start>{{ signsWith === 'passkey' ? 'mdi-fingerprint' : 'mdi-speedometer' }}</v-icon>
        {{ $t('bitcoin.speedUp.action') }}
      </GButton>
    </v-card-actions>

    <!-- Made anew for each signature, so a retry starts at the QR code and not at the camera -->
    <KeystoneSignDialog
      v-if="keystone.open"
      :isOpen="keystone.open"
      :keystoneType="keystone.type"
      :keystoneCbor="keystone.cbor"
      :urTypes="['crypto-psbt']"
      @scan="onKeystoneScan"
      @error="onKeystoneError"
      @close="cancelKeystone"
    />
  </BaseDialog>
</template>

<script setup lang="ts">
// Speeds up a pending Bitcoin send (chrome/bitcoinSpeedUp.ts). This page names the send, a fee
// rate and the fee it showed; the worker builds the replacement and refuses any other fee.
import { computed, ref, toRefs, watch } from 'vue';
import type { SpeedUpErrorCode } from '@/chains/bitcoin/replacementTx';
import type { FeeTiers } from '@/chains/bitcoin/bitcoinFeeEstimator';
import type { SpeedUpQuote } from '@/chrome/bitcoinSpeedUp';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { WalletType } from '@/models/types';
import snackbar from '@/plugins/snackbar';
import { walletStore } from '@/stores/walletStore';
import { priceStore } from '@/stores/priceStore';
import networks from '@/utils/networks';
import filters from '@/shared/utils/filters';
import { formatBtc, formatSats } from '@/shared/utils/format';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useCurrencyConverter } from '@/shared/composables/useCurrencyConverter';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import { DeviceSignCancelled, useBitcoinDeviceSign } from '@/modules/transactions/composables/useBitcoinDeviceSign';

const props = defineProps<{ modelValue: boolean; txid: string }>();
const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
  (e: 'replaced', txId: string): void;
}>();

const { t } = useTranslation();
const { convertFiat, getCurrencySymbol } = useCurrencyConverter();
const { loggedWallet } = toRefs(walletStore);
const { sign, keystone, onKeystoneScan, onKeystoneError, cancelKeystone } = useBitcoinDeviceSign();

const loading = ref(false);
const busy = ref(false);
const tiers = ref<FeeTiers | null>(null);
const quote = ref<SpeedUpQuote | null>(null);
const selectedRate = ref<number | null>(null);
const password = ref('');
const useBluetooth = ref(false);
const errorMessage = ref('');
/** Answers to an earlier opening are dropped */
let generation = 0;

const ERROR_KEYS: Record<SpeedUpErrorCode, string> = {
  NOT_AVAILABLE: 'bitcoin.speedUp.errorNotAvailable',
  CONFIRMED: 'bitcoin.speedUp.errorConfirmed',
  COINS_REUSED: 'bitcoin.speedUp.errorCoinsReused',
  OUTPUT_SPENT: 'bitcoin.speedUp.errorOutputSpent',
  CHECK_FAILED: 'bitcoin.speedUp.errorCheckFailed',
  RATE_TOO_LOW: 'bitcoin.speedUp.errorRateTooLow',
  FEE_LIMIT: 'bitcoin.speedUp.errorFeeLimit',
  NOT_ENOUGH: 'bitcoin.speedUp.errorNotEnough',
  SILENT_PAYMENT: 'bitcoin.speedUp.errorSilentPayment',
  FEE_CHANGED: 'bitcoin.speedUp.errorFeeChanged',
  SIGNING_FAILED: 'bitcoin.speedUp.errorSigningFailed',
  SEND_FAILED: 'bitcoin.speedUp.errorSendFailed',
  FAILED: 'bitcoin.speedUp.errorFailed',
};
/** An error whose message is this app's own text. A device's or a library's words are never shown. */
class ShownError extends Error {}
/** A worker code as text. */
const errorText = (code: unknown): string =>
  t(typeof code === 'string' && Object.hasOwn(ERROR_KEYS, code) ? ERROR_KEYS[code as SpeedUpErrorCode] : ERROR_KEYS.FAILED) as string;
const shownText = (error: unknown): string => (error instanceof ShownError ? error.message : errorText('FAILED'));

const signsWith = computed<'password' | 'passkey' | 'device'>(() => {
  const wallet = loggedWallet.value;
  if (wallet && [WalletType.Ledger, WalletType.Trezor, WalletType.Keystone].includes(wallet.type)) return 'device';
  return wallet?.encryptionMethod === 'prf' || (wallet?.prfEncryptedPrivateKey && wallet?.webAuthnCredentialId) ? 'passkey' : 'password';
});
const canUseBluetooth = computed(() => loggedWallet.value?.type === WalletType.Ledger && !!loggedWallet.value?.btSupported);
const ratesAreDefaults = computed(() => !!tiers.value?.fallback && choices.value.some((choice) => choice.eta));

/** The Send screen's speeds that beat the original's fee, fastest first; the lowest fee that does when none can be paid. */
const choices = computed(() => {
  if (!quote.value || !tiers.value) return [];
  const speeds = [
    { rate: tiers.value.fast, label: t('send.fast') as string, minutes: 10 },
    { rate: tiers.value.medium, label: t('send.medium') as string, minutes: 30 },
    { rate: tiers.value.slow, label: t('send.slow') as string, minutes: 60 },
  ];
  const offered = quote.value.options.flatMap((option) => {
    const speed = speeds.find(({ rate }) => rate === option.feeRate);
    return speed ? [{ ...option, label: speed.label, eta: t('bitcoin.etaMinutes', { minutes: speed.minutes }) as string }] : [];
  }).sort((a, b) => b.feeRate - a.feeRate);
  const lowest = quote.value.options.find((option) => option.feeRate === quote.value!.minimumRate);
  if (!lowest || offered.some((option) => !option.error || option.feeRate === lowest.feeRate)) return offered;
  return [...offered, { ...lowest, label: t('bitcoin.speedUp.minimum') as string, eta: '' }];
});
const selected = computed(() => {
  const payable = choices.value.filter((choice) => !choice.error && choice.fee !== undefined);
  return payable.find((choice) => choice.feeRate === selectedRate.value) ?? payable[0] ?? null;
});

const ticker = computed(() => networks.resolveCurrencyTicker(loggedWallet.value?.chain, loggedWallet.value?.network));
function amounts(sats: number) {
  const price = priceStore.btcUsd?.lastPrice || 0;
  const satsText = t('bitcoin.satsValue', { value: formatSats(sats) }) as string;
  // Sats × USD price is the value in 1e-8 USD, hence the 8 decimals.
  const fiat = price && sats ? filters.toCurrency(convertFiat(sats * price), false, 0, getCurrencySymbol(), '', false, 8) : '';
  return { amount: `${formatBtc(sats)} ${ticker.value}`, detail: fiat ? `${satsText} · ≈ ${fiat}` : satsText };
}
const feeRows = computed(() => {
  if (!quote.value || !selected.value) return [];
  const before = quote.value.originalFee;
  const after = selected.value.fee!;
  return [
    { label: t('bitcoin.speedUp.originalFee') as string, total: false, ...amounts(before) },
    { label: t('bitcoin.speedUp.newFee') as string, total: false, ...amounts(after) },
    { label: t('bitcoin.speedUp.extraFee') as string, total: true, ...amounts(after - before) },
  ];
});

const canConfirm = computed(() =>
  !!selected.value && !loading.value && !busy.value && (signsWith.value !== 'password' || !!password.value));

/** One message to the worker: its result, or its code as an error. */
async function ask<T>(method: MessageTypes, data: Record<string, unknown>): Promise<T> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
  const response: any = await Messaging.sendToBackgroundFromOptions({ method, data });
  if (!response?.data?.success) throw new ShownError(errorText(response?.data?.error), { cause: response?.data?.error });
  return (method === MessageTypes.BITCOIN_SUBMIT_SEND ? response.data : response.data.result) as T;
}

async function load() {
  const current = ++generation;
  loading.value = true;
  errorMessage.value = '';
  quote.value = null;
  try {
    const { getBitcoinFeeEstimatorFor } = await import('@/chains/bitcoin/bitcoinFeeEstimator');
    const rates = await getBitcoinFeeEstimatorFor(loggedWallet.value?.network || 'Mainnet').getFeeTiers();
    const answer = await ask<SpeedUpQuote>(MessageTypes.BITCOIN_SPEED_UP_QUOTE, {
      txid: props.txid,
      feeRates: [rates.fast, rates.medium, rates.slow],
    });
    if (current !== generation) return;
    tiers.value = rates;
    quote.value = answer;
    // Nothing payable: say why instead of a dead button
    if (!selected.value) errorMessage.value = errorText(choices.value[0]?.error);
  } catch (error) {
    if (current === generation) errorMessage.value = shownText(error);
  } finally {
    if (current === generation) loading.value = false;
  }
}

async function send(request: Record<string, unknown>): Promise<string> {
  if (signsWith.value === 'device') {
    const { psbtHex } = await ask<{ psbtHex: string }>(MessageTypes.BITCOIN_PREPARE_SPEED_UP, request);
    const signedPsbt = await sign(loggedWallet.value, psbtHex, canUseBluetooth.value && useBluetooth.value).catch((error) => {
      throw error instanceof DeviceSignCancelled ? error : new ShownError(t('bitcoin.speedUp.errorDevice') as string);
    });
    return (await ask<{ txId: string }>(MessageTypes.BITCOIN_SUBMIT_SEND, { signedPsbt })).txId;
  }
  if (signsWith.value === 'password') {
    return (await ask<{ txId: string }>(MessageTypes.BITCOIN_SPEED_UP, { ...request, password: password.value })).txId;
  }
  const { evaluateWalletPrf } = await import('@/shared/utils/passkeyPrf');
  let secret: Uint8Array;
  try {
    secret = new Uint8Array(await evaluateWalletPrf(loggedWallet.value));
  } catch {
    throw new ShownError(t('security.passKeyAuthFailed') as string);
  }
  const privateKeyBytes = Array.from(secret);
  try {
    return (await ask<{ txId: string }>(MessageTypes.BITCOIN_SPEED_UP, { ...request, privateKeyBytes })).txId;
  } finally {
    secret.fill(0);
    privateKeyBytes.fill(0);
  }
}

async function confirm() {
  if (!canConfirm.value || !selected.value) return;
  busy.value = true;
  errorMessage.value = '';
  try {
    const { feeRate, fee } = selected.value;
    const txId = await send({ txid: props.txid, feeRate, fee });
    busy.value = false;
    emit('replaced', txId);
    close();
    snackbar.fireSuccess(t('bitcoin.speedUp.sent', { txId }) as string);
  } catch (error) {
    busy.value = false;
    if (error instanceof DeviceSignCancelled) return;
    const message = shownText(error);
    // The coins changed since the quote: show the new fee before asking again
    if ((error as Error).cause === 'FEE_CHANGED') await load();
    errorMessage.value = message;
  }
}

function close() {
  if (busy.value) return;
  generation++;
  password.value = '';
  selectedRate.value = null;
  useBluetooth.value = false;
  errorMessage.value = '';
  quote.value = null;
  emit('update:modelValue', false);
}

watch(() => props.modelValue, (open) => { if (open) void load(); }, { immediate: true });
</script>

<style scoped lang="scss">
.speed-up {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}

.speed-up__rates {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
  gap: var(--g-s-2);
}

.speed-up__rate {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-1);
  padding: var(--g-s-3);
  color: var(--g-text-1);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.speed-up__rate:hover:not(:disabled) {
  @include g-glass-tier-hover;
}

.speed-up__rate--selected,
.speed-up__rate--selected:hover:not(:disabled) {
  @include g-glass-tier-active;
}

.speed-up__rate:disabled {
  color: var(--g-text-3);
  cursor: not-allowed;
}

.speed-up__rate-name {
  font-weight: 600;
}

.speed-up__summary {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.speed-up__row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--g-s-3);
  padding: var(--g-s-2) 0;
  border-top: 1px solid var(--g-hairline-1);
}

.speed-up__row dt {
  color: var(--g-text-3);
}

.speed-up__row dd {
  margin: 0;
  color: var(--g-text-1);
  text-align: right;
}

.speed-up__row--total dd {
  font-weight: 600;
}

.speed-up__sub {
  display: block;
  font-weight: 400;
}

.speed-up__text {
  margin: 0;
}

.speed-up__field {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}

.speed-up__notice {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  color: var(--g-text-2);
}

.speed-up__notice--warning {
  border-color: var(--g-warning-line);
  background: var(--g-warning-fill);
  color: var(--g-warning);
}

.speed-up__notice--error {
  border-color: var(--g-error-line);
  background: var(--g-error-fill);
  color: var(--g-error);
}

.speed-up__actions {
  justify-content: flex-end;
}
</style>
