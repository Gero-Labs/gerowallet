<template>
  <div class="btm-page">
    <div class="btm-page__headline">
      <span class="t-label">{{ $t('bitcoin.ecosystem') }}</span>
      <h1 class="t-title">{{ $t('bitcoinMessage.title') }}</h1>
      <p class="t-body btm-page__subtitle">{{ $t('bitcoinMessage.subtitle') }}</p>
    </div>

    <GSegmented
      v-model="mode"
      :ariaLabel="t('bitcoinMessage.title')"
      :options="[
        { value: 'sign', label: t('bitcoinMessage.tabSign'), dataTest: 'mode-sign' },
        { value: 'verify', label: t('bitcoinMessage.tabVerify'), dataTest: 'mode-verify' },
      ]"
      class="btm-tabs"
      data-test="mode"
    />

    <!-- Sign -->
    <section v-if="mode === 'sign'" class="glass-panel btm-panel" aria-labelledby="btm-sign-title">
      <h2 id="btm-sign-title" class="t-body-lg btm-panel__title">{{ $t('bitcoinMessage.signTitle') }}</h2>
      <p class="t-body-sm btm-panel__hint">{{ $t('bitcoinMessage.signHint') }}</p>

      <div v-if="!canSign" class="t-body-sm btm-notice" role="note" data-test="sign-unavailable">
        <v-icon size="small">mdi-information-outline</v-icon>
        <span class="btm-notice__text">{{ $t('bitcoinMessage.signUnavailable') }}</span>
      </div>

      <template v-else>
        <v-select
          v-model="signAddress"
          :items="addressItems"
          item-title="title"
          item-value="value"
          :label="$t('bitcoinMessage.address')"
          variant="outlined"
          density="comfortable"
          hide-details
          attach
          data-test="sign-address"
        />
        <p class="g-mono t-caption btm-address" data-test="sign-address-full">{{ signAddress }}</p>

        <v-textarea
          v-model="signMessage"
          :label="$t('bitcoinMessage.message')"
          variant="outlined"
          rows="4"
          auto-grow
          :error-messages="signMessageTooLong ? $t('bitcoinMessage.tooLong') : undefined"
          :hide-details="!signMessageTooLong"
          data-test="sign-message"
        />

        <PassKeyPasswordField
          v-if="!isPrfWallet"
          :model-value="spendingPassword"
          @update:model-value="spendingPassword = $event"
          density="comfortable"
          variant="outlined"
          hide-details="auto"
          :label="$t('wallet.spendingPassword')"
          :placeholder="$t('navigation.typeYourSpendingPassword')"
          :error-messages="passwordError"
          data-test="sign-password"
          @enter="sign()"
        />

        <div class="btm-actions">
          <PassKeyAuthButton
            v-if="isPrfWallet"
            :disabled="!canSubmitSign"
            @prf-output="handlePrfOutput"
            @success="handlePassKeySuccess"
            @error="handlePassKeyError"
          />
          <GButton v-else tier="primary" :loading="signing" :disabled="!canSubmitSign || !spendingPassword" data-test="sign-submit" @click="sign()">
            <v-icon size="small" start>mdi-draw-pen</v-icon>
            {{ $t('bitcoinMessage.signButton') }}
          </GButton>
        </div>

        <div v-if="signError" class="t-body-sm btm-notice btm-notice--error" role="alert" data-test="sign-error">
          <v-icon size="small">mdi-alert-circle-outline</v-icon>
          <span class="btm-notice__text">{{ signError }}</span>
        </div>

        <div v-if="signature" class="btm-result" data-test="sign-result">
          <div class="btm-result__head">
            <span class="t-body-sm btm-result__label">{{ $t('bitcoinMessage.signature') }}</span>
            <span class="t-caption btm-chip">{{ signatureFormat }}</span>
          </div>
          <p class="g-mono t-body-sm btm-result__value" data-test="signature">{{ signature }}</p>
          <div class="btm-actions">
            <GButton tier="secondary" data-test="copy-signature" @click="copySignature()">
              <v-icon size="small" start>{{ copied ? 'mdi-check' : 'mdi-content-copy' }}</v-icon>
              {{ copied ? $t('common.copied') : $t('common.copy') }}
            </GButton>
          </div>
        </div>
      </template>
    </section>

    <!-- Verify -->
    <section v-else class="glass-panel btm-panel" aria-labelledby="btm-verify-title">
      <h2 id="btm-verify-title" class="t-body-lg btm-panel__title">{{ $t('bitcoinMessage.verifyTitle') }}</h2>
      <p class="t-body-sm btm-panel__hint">{{ $t('bitcoinMessage.verifyHint') }}</p>

      <v-text-field
        v-model="verifyAddress"
        :label="$t('bitcoinMessage.address')"
        variant="outlined"
        density="comfortable"
        hide-details
        spellcheck="false"
        autocomplete="off"
        class="g-mono"
        data-test="verify-address"
      />
      <v-textarea
        v-model="verifyMessage"
        :label="$t('bitcoinMessage.message')"
        variant="outlined"
        rows="3"
        auto-grow
        hide-details
        data-test="verify-message"
      />
      <v-textarea
        v-model="verifySignature"
        :label="$t('bitcoinMessage.signature')"
        variant="outlined"
        rows="2"
        auto-grow
        hide-details
        spellcheck="false"
        class="g-mono"
        data-test="verify-signature"
      />
      <div class="btm-actions">
        <GButton tier="primary" :disabled="!canVerify" :loading="verifying" data-test="verify-submit" @click="verify()">
          <v-icon size="small" start>mdi-check-decagram-outline</v-icon>
          {{ $t('bitcoinMessage.verifyButton') }}
        </GButton>
      </div>

      <div
        v-if="verdict"
        :class="['t-body-sm', 'btm-notice', `btm-notice--${verdict.tone}`]"
        role="status"
        data-test="verdict"
      >
        <v-icon size="small">{{ verdictIcon }}</v-icon>
        <span class="btm-notice__text">{{ $t(verdict.key, { format: verdict.format }) }}</span>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import GSegmented from '@/shared/components/GSegmented/GSegmented.vue';
import { computed, onBeforeUnmount, ref, toRefs, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import GButton from '@/shared/components/GButton/GButton.vue';
import PassKeyPasswordField from '@/shared/components/PassKeyPasswordField.vue';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { WalletType } from '@/models/types';
import { useBitcoinAddressUse } from '@/shared/composables/useBitcoinAddressUse';
import { walletStore } from '@/stores/walletStore';
import { BITCOIN_MESSAGE_ADDRESS_NOT_OWNED } from '@/chrome/config';
import type { BitcoinAddressTypeName } from '@/chains/bitcoin/bitcoinKeyManager';
import { MAX_MESSAGE_BYTES, MAX_SIGNATURE_CHARS } from '@/chains/bitcoin/bitcoinMessage';
import { formatLabel, signingAddresses, verdictView, type VerdictTone } from './bitcoinMessageView';


const { t } = useTranslation();
const { loggedWallet } = toRefs(walletStore);

const mode = ref<'sign' | 'verify'>('sign');

// ── Sign ────────────────────────────────────────────────────────────────────

/** Software wallets only: hardware and watch wallets have no key here. */
const canSign = computed(() => loggedWallet.value?.type === WalletType.Normal && !!loggedWallet.value?.publicKey);
const isPrfWallet = computed(() =>
  loggedWallet.value?.encryptionMethod === 'prf'
  || (!!loggedWallet.value?.prfEncryptedPrivateKey && !!loggedWallet.value?.webAuthnCredentialId));

const addressUse = useBitcoinAddressUse();
// Numbers, so a sync that changes neither does not derive the list again
const receiveDepth = computed(() => addressUse.value?.watched[0]);
const changeDepth = computed(() => addressUse.value?.watched[1]);
const addresses = computed(() => {
  const wallet = loggedWallet.value;
  if (!canSign.value || !wallet) return [];
  const depth = receiveDepth.value && changeDepth.value ? { 0: receiveDepth.value, 1: changeDepth.value } : undefined;
  try {
    return signingAddresses(wallet.publicKey, (wallet.addressType || 'segwit') as BitcoinAddressTypeName, wallet.network, depth);
  } catch {
    return [];
  }
});

const addressItems = computed(() => addresses.value.map(a => ({
  value: a.address,
  title: t(a.chain === 0 ? 'bitcoinMessage.receiveAddress' : 'bitcoinMessage.changeAddress', {
    index: a.index,
    address: `${a.address.slice(0, 10)}…${a.address.slice(-6)}`,
  }),
})));

const signAddress = ref('');
const signMessage = ref('');
const spendingPassword = ref('');
const passwordError = ref<string | undefined>(undefined);
const signing = ref(false);
const signError = ref('');
const signature = ref('');
const signatureFormat = ref('');
const copied = ref(false);
let prfOutput: Uint8Array | null = null;

watch(addresses, (list) => {
  if (!list.some(a => a.address === signAddress.value)) signAddress.value = list[0]?.address ?? '';
}, { immediate: true });

const messageBytes = (text: string) => new TextEncoder().encode(text).length;
const signMessageTooLong = computed(() => messageBytes(signMessage.value) > MAX_MESSAGE_BYTES);
const canSubmitSign = computed(() => !!signAddress.value && !signMessageTooLong.value && !signing.value);

// A signature belongs to the exact address and message it was made for.
watch([signAddress, signMessage], () => {
  signature.value = '';
  signatureFormat.value = '';
  signError.value = '';
  copied.value = false;
});
watch(spendingPassword, () => { passwordError.value = undefined; });

function wipePrf() {
  prfOutput?.fill(0);
  prfOutput = null;
}

const handlePrfOutput = (bytes: Uint8Array) => {
  wipePrf();
  prfOutput = new Uint8Array(bytes);
};
const handlePassKeySuccess = (decryptedKey: Uint8Array) => {
  decryptedKey.fill(0);
  if (!prfOutput) {
    signError.value = t('security.passKeyAuthFailed');
    return;
  }
  void sign();
};
const handlePassKeyError = (error: Error) => {
  wipePrf();
  signError.value = error?.message || t('security.passKeyAuthFailed');
};

async function sign() {
  if (!canSubmitSign.value) return;
  const address = signAddress.value;
  const message = signMessage.value;
  signing.value = true;
  signError.value = '';
  try {
    const data: { address: string; message: string; password?: string; privateKeyBytes?: number[] } = { address, message };
    if (isPrfWallet.value) {
      if (!prfOutput) return;
      data.privateKeyBytes = Array.from(prfOutput);
    } else {
      if (!spendingPassword.value) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
      const check: any = await Messaging.sendToBackgroundFromOptions({
        method: MessageTypes.VERIFY_SPENDING_PASSWORD,
        data: { password: spendingPassword.value },
      });
      if (!check?.data?.success) {
        passwordError.value = t('errors.wrongPassword');
        return;
      }
      data.password = spendingPassword.value;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sendToBackgroundFromOptions resolves an untyped messaging envelope
    const response: any = await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.BITCOIN_SIGN_MESSAGE, data });
    // Drop a late answer for an address or message the user has since changed
    if (address !== signAddress.value || message !== signMessage.value) return;
    if (!response?.data?.success) {
      signError.value = response?.data?.error === BITCOIN_MESSAGE_ADDRESS_NOT_OWNED
        ? t('bitcoinMessage.error.notOwned')
        : t('bitcoinMessage.error.sign');
      return;
    }
    signature.value = String(response.data.result.signature);
    signatureFormat.value = formatLabel(response.data.result.format);
    spendingPassword.value = '';
  } catch {
    signError.value = t('bitcoinMessage.error.sign');
  } finally {
    wipePrf();
    signing.value = false;
  }
}

let copiedTimer: ReturnType<typeof setTimeout> | undefined;
async function copySignature() {
  try {
    await navigator.clipboard.writeText(signature.value);
    copied.value = true;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copied.value = false; }, 2000);
  } catch {
    signError.value = t('bitcoinMessage.error.copy');
  }
}

// ── Verify ──────────────────────────────────────────────────────────────────

const verifyAddress = ref('');
const verifyMessage = ref('');
const verifySignature = ref('');
const verifying = ref(false);
const verdict = ref<{ key: string; tone: VerdictTone; format?: string } | null>(null);

const canVerify = computed(() =>
  !!verifyAddress.value.trim()
  && !!verifySignature.value.trim()
  && verifySignature.value.length <= MAX_SIGNATURE_CHARS
  && messageBytes(verifyMessage.value) <= MAX_MESSAGE_BYTES
  && !verifying.value);

watch([verifyAddress, verifyMessage, verifySignature], () => { verdict.value = null; });

const verdictIcon = computed(() => {
  if (verdict.value?.tone === 'success') return 'mdi-check-circle-outline';
  if (verdict.value?.tone === 'error') return 'mdi-close-circle-outline';
  return 'mdi-help-circle-outline';
});

async function verify() {
  if (!canVerify.value) return;
  verifying.value = true;
  try {
    const { verifyBitcoinMessage } = await import('@/chains/bitcoin/bitcoinMessage');
    const result = verifyBitcoinMessage(verifyAddress.value, verifyMessage.value, verifySignature.value);
    verdict.value = {
      ...verdictView(result),
      format: result.status === 'valid' ? formatLabel(result.format) : undefined,
    };
  } finally {
    verifying.value = false;
  }
}

onBeforeUnmount(() => {
  wipePrf();
  clearTimeout(copiedTimer);
  spendingPassword.value = '';
});
</script>

<style scoped lang="scss">
.btm-page {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  width: 100%;
  max-width: 640px;
  margin: 0 auto;
  padding: var(--g-s-4);
}

.btm-page__headline {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}

.btm-page__headline h1,
.btm-page__subtitle {
  margin: 0;
}

.btm-page__subtitle,
.btm-panel__hint {
  color: var(--g-text-2);
}

.btm-tabs {
  align-self: flex-start;
}

/* Surface comes from the shared .glass-panel material; only layout lives here. */
.btm-panel {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
}

.btm-panel__title,
.btm-panel__hint {
  margin: 0;
}

.btm-panel__title {
  font-weight: 600;
}

.btm-address {
  margin: calc(var(--g-s-2) * -1) 0 0;
  color: var(--g-text-3);
  overflow-wrap: anywhere;
}

.btm-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}

.btm-result {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}

.btm-result__head {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}

.btm-result__label {
  color: var(--g-text-2);
}

/* The signature is a read-only control: solid raised fill so it stays legible. */
.btm-result__value {
  margin: 0;
  padding: var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  background: var(--g-raised);
  color: var(--g-text-1);
  overflow-wrap: anywhere;
  user-select: all;
}

.btm-chip {
  padding: 0 var(--g-s-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-chip);
  color: var(--g-text-2);
}

.btm-notice {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  color: var(--g-text-2);
}

.btm-notice .v-icon {
  color: inherit;
}

.btm-notice__text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.btm-notice--error {
  border-color: var(--g-error-line);
  background: var(--g-error-fill);
  color: var(--g-error);
}

.btm-notice--success {
  border-color: var(--g-success-line);
  background: var(--g-success-fill);
  color: var(--g-success);
}
</style>
