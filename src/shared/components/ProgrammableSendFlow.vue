<template>
  <div class="programmable-send" data-testid="programmable-send">
    <!-- Step 1: what to send, and to whom. The worker chooses the UTxOs. -->
    <template v-if="step === 'form'">
      <p v-if="decimals !== null" class="t-caption mb-3">
        {{ t('common.labelColon', { label: t('common.available') }) }} <span class="g-num">{{ heldDisplay }}</span> {{ tokenLabel }}
      </p>
      <v-text-field
        v-model="amountInput"
        :label="t('common.amount')"
        inputmode="decimal"
        variant="outlined"
        density="comfortable"
        autocomplete="off"
        :suffix="tokenLabel"
        :error-messages="amountError"
        :disabled="busy"
        data-testid="programmable-send-amount"
      >
        <template #append-inner>
          <v-btn variant="text" size="small" :disabled="busy || decimals === null" @click="setMax()">{{ t('common.max') }}</v-btn>
        </template>
      </v-text-field>
      <v-text-field
        v-model="recipientInput"
        :label="t('wallet.recipient')"
        :placeholder="t('wallet.enterRecipientAddress')"
        variant="outlined"
        density="comfortable"
        autocomplete="off"
        spellcheck="false"
        :disabled="busy"
        data-testid="programmable-send-recipient"
      />
      <v-alert v-if="failureText" type="error" variant="tonal" density="compact" class="mb-3" data-testid="programmable-send-error">
        {{ failureText }}
      </v-alert>
      <div class="programmable-send__actions">
        <v-btn variant="outlined" :disabled="busy" @click="emit('close')">{{ t('common.cancel') }}</v-btn>
        <v-btn
          class="geroButton"
          :loading="flow.stage.value === 'preparing'"
          :disabled="!formReady || busy"
          data-testid="programmable-send-continue"
          @click="review()"
        >
          {{ t('common.continue') }}
        </v-btn>
      </div>
    </template>

    <!-- Step 2: what the worker verified the transaction does. Nothing here comes from Nexus's word. -->
    <template v-else-if="step === 'review' && summary">
      <dl class="programmable-send__rows glass-tier" data-testid="programmable-send-review">
        <div class="programmable-send__row">
          <dt class="t-caption">{{ t('common.amount') }}</dt>
          <dd class="t-body-sm g-num">
            {{ formatToken(summary.quantity) }} {{ tokenLabel }}
            <v-chip size="x-small" label class="programmable-send__chip ml-1">{{ t('programmableTokens.badge') }}</v-chip>
          </dd>
        </div>
        <div class="programmable-send__row">
          <dt class="t-caption">{{ t('transactions.policyId') }}</dt>
          <dd class="t-caption g-mono programmable-send__wrap">{{ policyId }}</dd>
        </div>
        <div class="programmable-send__row">
          <dt class="t-caption">{{ t('wallet.recipient') }}</dt>
          <dd class="t-caption g-mono programmable-send__wrap">{{ summary.recipientAddress }}</dd>
        </div>
        <div class="programmable-send__row">
          <dt class="t-caption">{{ t('programmableTokens.send.tokensGoTo') }}</dt>
          <dd class="t-caption g-mono programmable-send__wrap" data-testid="programmable-send-destination">
            {{ summary.recipientProgrammableAddress }}
          </dd>
        </div>
        <div class="programmable-send__row">
          <dt class="t-caption">{{ t('programmableTokens.send.ownedBy') }}</dt>
          <dd class="t-body-sm">{{ t(ownerKey) }}</dd>
        </div>
        <div class="programmable-send__row">
          <dt class="t-caption">{{ t('programmableTokens.send.adaWithTokens') }}</dt>
          <dd class="t-body-sm g-num">{{ formatAda(summary.lovelaceToRecipient) }}</dd>
        </div>
        <div v-if="summary.lovelaceToChange" class="programmable-send__row">
          <dt class="t-caption">{{ t('programmableTokens.send.adaWithChange') }}</dt>
          <dd class="t-body-sm g-num">{{ formatAda(summary.lovelaceToChange) }}</dd>
        </div>
        <div class="programmable-send__row">
          <dt class="t-caption">{{ t('signTx.networkFee') }}</dt>
          <dd class="t-body-sm g-num">{{ formatAda(summary.fee) }}</dd>
        </div>
        <div class="programmable-send__row">
          <dt class="t-caption">{{ t('transactions.collateral') }}</dt>
          <dd class="t-body-sm g-num">
            {{ summary.sponsoredCollateralRef ? t('programmableTokens.send.collateralSponsored') : formatAda(summary.collateralAtRisk) }}
          </dd>
        </div>
      </dl>
      <p v-if="!summary.sponsoredCollateralRef" class="t-caption mt-2">{{ t('programmableTokens.send.collateralHint') }}</p>
      <v-alert
        v-if="summary.moduleId === 'freeze-and-seize'"
        type="warning"
        variant="tonal"
        density="compact"
        class="mt-3"
        data-testid="programmable-send-seize"
      >
        {{ t('programmableTokens.send.seizeWarning') }}
      </v-alert>

      <v-alert v-if="failureText" type="error" variant="tonal" density="compact" class="mt-3" data-testid="programmable-send-error">
        {{ failureText }}
      </v-alert>

      <PreparedTxCredentials :credentials="credentials" testid="programmable-send" :tx-id="summary.txId" />
      <div class="programmable-send__actions">
        <v-btn variant="outlined" :disabled="busy" @click="back()">{{ t('common.back') }}</v-btn>
        <PassKeyAuthButton
          v-if="credentials.isPrfWallet.value"
          :block="false"
          :disabled="busy"
          :text="t('common.send')"
          @success="credentials.sendWithPassKey"
          @error="credentials.onPassKeyError"
        />
        <!-- Signed here (the spending password, or a Google wallet's unlocked session): slide, or
             Enter on the control, to send. The test id is on the control (data-test) and on its
             track (data-testid, passed through). A hardware wallet keeps its button: the device
             confirms. -->
        <GSlideConfirm
          v-else-if="signsHere"
          class="programmable-send__slide"
          :label="t('slideConfirm.send')"
          :state="sendState"
          :pending-label="t('slideConfirm.sending')"
          :success-label="t('slideConfirm.sent')"
          :error-label="t('slideConfirm.tryAgain')"
          :disabled="busy || (credentials.usesPassword.value && !credentials.password.value)"
          data-test="programmable-send-confirm"
          data-testid="programmable-send-confirm"
          @confirm="credentials.send()"
        />
        <v-btn
          v-else
          class="geroButton"
          :loading="busy"
          :disabled="busy"
          data-testid="programmable-send-confirm"
          @click="credentials.send()"
        >
          {{ t('common.send') }}
        </v-btn>
      </div>
    </template>

    <!-- Step 3: submitted. -->
    <template v-else-if="step === 'done'">
      <div class="text-center py-2" data-testid="programmable-send-done">
        <v-icon size="48" color="var(--g-success)">mdi-check-circle-outline</v-icon>
        <p class="t-heading mt-2">{{ t('programmableTokens.send.submitted') }}</p>
        <p class="t-caption mt-2">{{ t('transactions.transactionId') }}</p>
        <p class="t-caption g-mono programmable-send__wrap">
          {{ flow.submittedTxId.value }}
          <CopyButton x-small :value="flow.submittedTxId.value ?? ''" class="ml-1" />
        </p>
        <v-btn
          v-if="txExplorerUrl"
          variant="text"
          size="small"
          :href="txExplorerUrl"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ t('market.viewOnExplorer') }}
        </v-btn>
      </div>
      <div class="programmable-send__actions">
        <v-btn class="geroButton" block @click="emit('done', flow.submittedTxId.value ?? '')">{{ t('common.done') }}</v-btn>
      </div>
    </template>

    <!-- Keystone signs by QR: this transfer's request out, the device's signature back in. -->
    <KeystoneSignDialog
      v-if="flow.keystone.keystoneShow.value"
      :is-open="flow.keystone.keystoneShow.value"
      :keystone-type="flow.keystone.keystoneType.value"
      :keystone-cbor="flow.keystone.keystoneCbor.value"
      @scan="flow.keystone.onKeystoneScan"
      @error="flow.keystone.failKeystone"
      @close="flow.keystone.cancelKeystone"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { cip113SendErrorKey, useCip113Send } from '@/shared/composables/useCip113Send';
import { usePreparedTxCredentials } from '@/shared/composables/usePreparedTxCredentials';
import { useExplorer } from '@/shared/composables/useExplorer';
import { baseUnitsToDecimalString, decimalToBaseUnits, exceedsDecimals } from '@/shared/utils/amount';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import GSlideConfirm, { type GSlideConfirmState } from '@/shared/components/GSlideConfirm/GSlideConfirm.vue';
import PreparedTxCredentials from '@/shared/components/PreparedTxCredentials.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import { walletStore } from '@/stores/walletStore';
import { WalletType } from '@/models/types';
import networks from '@/utils/networks';
import { trackUsage } from '@/services/usageCounters/trackUsage';

/**
 * Gero's own Send of a CIP-113 programmable token: amount and recipient, then the review of
 * what the worker verified the transaction does, then the signature. Hosted by
 * ProgrammableSendDialog (options) and ProgrammableSendSheet (side panel).
 */
const props = defineProps<{
  unit: string;
  ticker?: string;
  name?: string;
  /**
   * The token's decimals, which the host resolves (0 for a token known to have none). Without a
   * whole number here the form reads no amount: a missing value used to count as 0 and read
   * "42" as 42 base units (issue 1441).
   */
  decimals: number;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'done', txId: string): void;
  /** True while a request is in flight, so the host can refuse to close. */
  (e: 'busy', busy: boolean): void;
}>();

const { t } = useTranslation();
// Ledger only: Bluetooth when the user picks it for this signature, USB otherwise.
const isBT = ref(false);
const flow = useCip113Send({ getIsBT: () => isBT.value });
trackUsage({ type: 'feature_open', subject: 'send' });
const { explorerUrl } = useExplorer();

const amountInput = ref('');
const recipientInput = ref('');

/** Null when the host gave no usable decimals: then nothing is shown, read or sent. */
const decimals = computed<number | null>(() => (Number.isSafeInteger(props.decimals) && props.decimals >= 0 ? props.decimals : null));
const tokenLabel = computed(() => props.ticker || props.name || '');
const policyId = computed(() => props.unit.slice(0, 56));

/** What the wallet holds of this token at its programmable addresses, in base units. */
const held = computed<bigint>(() => {
  const entry = (walletStore.programmableTokens ?? {})[props.unit] as { quantity?: unknown } | undefined;
  try {
    return BigInt(String(entry?.quantity ?? '0'));
  } catch {
    return 0n;
  }
});
const heldDisplay = computed(() => (decimals.value === null ? '' : baseUnitsToDecimalString(held.value, decimals.value)));

const quantity = computed(() => (decimals.value === null ? 0n : decimalToBaseUnits(amountInput.value, decimals.value)));
const amountError = computed(() => {
  if (!amountInput.value.trim() || decimals.value === null) return [];
  if (exceedsDecimals(amountInput.value, decimals.value)) {
    return [t('programmableTokens.send.tooManyDecimals', { decimals: decimals.value })];
  }
  if (quantity.value <= 0n) return [t('wallet.enterAmount')];
  if (quantity.value > held.value) return [t('errors.insufficientBalance')];
  return [];
});
const formReady = computed(() =>
  decimals.value !== null && quantity.value > 0n && amountError.value.length === 0 && recipientInput.value.trim().length > 0,
);

const step = computed(() => {
  const stage = flow.stage.value;
  if (stage === 'done') return 'done';
  if (stage === 'review' || stage === 'signing' || stage === 'submitting') return 'review';
  return 'form';
});
// The credentials: the password or PassKey the signature needs, the device hint, and what keeps
// them from signing another transfer (PassKey staleness, the wallet it was built for).
const credentials = usePreparedTxCredentials(flow, { isBT, screen: () => step.value });
const busy = credentials.busy;
watch(busy, (value) => emit('busy', value));

/**
 * The slide's state. Pending while the transfer signs and submits. A failure that keeps the
 * review on screen (a wrong password, a refused signature) offers to slide again; any other
 * returns to the form. A submitted transfer leaves the review for the done step, so the control
 * is never live after it.
 */
/** The wallet signs in the extension, with no device to confirm on: the spending password, or a
 *  Google wallet's unlocked session. These slide; PassKey and hardware wallets keep their buttons. */
const signsHere = computed(() => credentials.usesPassword.value || walletStore.loggedWallet?.type === WalletType.Google);
const sendState = computed<GSlideConfirmState>(() => {
  if (flow.stage.value === 'done') return 'success';
  if (busy.value) return 'pending';
  return flow.failure.value ? 'error' : 'idle';
});

const summary = computed(() => flow.prepared.value?.summary ?? null);
const ownerKey = computed(() => {
  switch (summary.value?.recipientOwner.type) {
    case 'payment_key': return 'programmableTokens.send.ownerPaymentKey';
    case 'as_given': return 'programmableTokens.send.ownerAsGiven';
    default: return 'programmableTokens.send.ownerStakeKey';
  }
});

const failureText = computed(() => {
  const failure = flow.failure.value;
  if (!failure) return '';
  const max = failure.maxSingleTransfer
    ? `${baseUnitsToDecimalString(BigInt(failure.maxSingleTransfer), decimals.value ?? 0)} ${tokenLabel.value}`
    : '';
  return t(cip113SendErrorKey(failure.code), { max });
});

const wallet = credentials.wallet;
const adaTicker = computed(() => networks.resolveNetwork(wallet.value?.chain ?? '', wallet.value?.network ?? '')?.currencyTicker ?? 'ADA');
const txExplorerUrl = computed(() => explorerUrl('tx', flow.submittedTxId.value));

function formatToken(baseUnits: string): string {
  return baseUnitsToDecimalString(BigInt(baseUnits), decimals.value ?? 0);
}

function formatAda(lovelace: string | undefined): string {
  return `${baseUnitsToDecimalString(BigInt(lovelace ?? '0'), 6)} ${adaTicker.value}`;
}

function setMax(): void {
  amountInput.value = heldDisplay.value;
}

async function review(): Promise<void> {
  if (!formReady.value || busy.value || decimals.value === null) return;
  credentials.begin();
  await flow.prepare({
    unit: props.unit,
    quantity: quantity.value.toString(),
    recipientAddress: recipientInput.value.trim(),
    decimals: decimals.value,
    wallet: wallet.value,
  });
}

function back(): void {
  credentials.clearPassword();
  flow.reset();
}
</script>

<style scoped lang="scss">
.programmable-send__rows {
  margin: 0;
  padding: var(--g-s-3);
  border-radius: var(--g-r-card);
}

.programmable-send__row {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
  padding: var(--g-s-1) 0;

  dt {
    color: var(--g-text-2);
    flex-shrink: 0;
  }

  dd {
    margin: 0;
    color: var(--g-text-1);
    text-align: right;
  }
}

.programmable-send__wrap {
  word-break: break-all;
}

.programmable-send__chip {
  color: var(--g-warning);
  background: var(--g-warning-fill);
  border: 1px solid var(--g-warning-line);
}

/* Centred: the slide control is 48px, the buttons beside it 36px, and Back stays mid-row. */
.programmable-send__actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
  margin-top: var(--g-s-4);
}

/* One width in every state: Back stays beside it (disabled, never hidden) while it sends. */
.programmable-send__slide {
  flex: 0 1 256px;
  min-width: 0;
}
</style>
