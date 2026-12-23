<template>
  <section class="checkout glass-panel pa-4">
    <div class="d-flex align-center ga-2">
      <v-icon color="var(--g-accent)" size="20">mdi-receipt-text-outline</v-icon>
      <h2 class="t-heading">{{ t('agentWallet.services') }}</h2>
    </div>
    <p class="t-body-sm">{{ t('agentWallet.pilot') }}</p>
    <!-- The owner's "Require a trusted device" rule: checkout cannot ask a phone, so it pays nothing. -->
    <GNote v-if="trustedDeviceRequired" tone="info" icon="mdi-cellphone-lock">
      {{ t(state?.signingPolicyUnknown ? 'agentWallet.signingPolicyUnknown' : 'agentWallet.trustedDeviceRequired') }}
    </GNote>
    <div v-if="canEditLimit" class="limit">
      <form class="request" data-test="agent-limit" @submit.prevent="saveLimit">
        <v-text-field v-model="limit" :label="t('agentWallet.limit')" :placeholder="t('agentWallet.noLimit')" :suffix="ticker"
          inputmode="decimal" maxlength="24" persistent-placeholder hide-details :error="!!limitError" autocomplete="off"
          :disabled="busy" variant="outlined" density="comfortable" />
        <GButton type="submit" :disabled="!canSaveLimit">{{ t('common.save') }}</GButton>
      </form>
      <!-- One line for the hint, an error or "not saved", so the panel keeps its height. -->
      <p class="t-caption" :class="{ 'text-error': limitError, 'text-warning': !limitError && limitChanged }"
        :role="limitError || limitChanged ? 'alert' : undefined">
        {{ limitNote }}
      </p>
    </div>
    <GNote v-if="error" tone="error" role="alert">{{ message(error) }}</GNote>
    <v-progress-linear v-if="busy" indeterminate :aria-label="t('common.loading')" />
    <GButton v-if="!state && !busy" @click="load">{{ t('common.retry') }}</GButton>
    <template v-if="state">
      <form v-if="!state.offer && (state.receipt?.state !== 'pending' || state.receipt.reviewed)" @submit.prevent="inspect" class="request">
        <v-text-field v-model="url" :label="t('agentWallet.resource')" placeholder="https://" type="url" maxlength="1024"
          hide-details autocomplete="off" :disabled="busy" variant="outlined" density="comfortable" />
        <GButton type="submit" :disabled="!url || busy">{{ t('agentWallet.inspect') }}</GButton>
      </form>
      <article v-if="state.offer" class="glass-tier pa-4">
        <h3 class="t-body-lg">{{ t('agentWallet.review') }}</h3>
        <dl class="t-body-sm">
          <dt>{{ t('agentWallet.resource') }}</dt><dd class="g-mono">{{ state.offer.url }}</dd>
          <dt>{{ t('send.recipientAddress') }}</dt><dd class="g-mono">{{ state.offer.payTo }}</dd>
          <dt>{{ t('signTx.expires') }}</dt><dd>{{ time(state.offer.expiresAt) }}</dd>
          <dt>{{ t('common.amount') }}</dt><dd>{{ ada(state.offer.amount) }}</dd>
          <template v-if="state.draft">
            <dt>{{ t('signTx.networkFee') }}</dt><dd>{{ ada(state.draft.fee) }}</dd>
            <dt>{{ t('common.total') }}</dt><dd class="t-heading g-num">{{ ada(BigInt(state.offer.amount) + BigInt(state.draft.fee)) }}</dd>
          </template>
        </dl>
        <GNote v-if="expired" tone="info">{{ t('agentWallet.expired') }}</GNote>
        <GNote v-else-if="overLimit" tone="info">{{ t('agentWallet.overLimit', { limit: ada(state.limit!) }) }}</GNote>
        <GNote v-else-if="!state.draft && !trustedDeviceRequired" tone="info">{{ t('agentWallet.cannotPay') }}</GNote>
        <GNote v-else-if="state.draft && !trustedDeviceRequired" tone="info" icon="mdi-shield-alert-outline">{{ t('agentWallet.disclosure') }}</GNote>
        <div class="d-flex justify-end flex-wrap ga-2">
          <GButton :disabled="busy" @click="cancel">{{ t('common.cancel') }}</GButton>
          <!-- Held back while the limit field holds an edit that is not saved: see limitNote. -->
          <GButton v-if="state.draft && !expired && !trustedDeviceRequired" tier="primary" :disabled="busy || limitChanged" @click="confirm = true">
            {{ t('agentWallet.approve') }}
          </GButton>
        </div>
      </article>
      <article v-if="state.receipt" class="glass-tier pa-4" role="status">
        <h3 class="t-body-lg">{{ t('agentWallet.receipt') }}</h3>
        <template v-if="state.receipt.state === 'pending' && !state.receipt.reviewed">
          <GNote tone="info">{{ t('agentWallet.pending') }}</GNote>
          <div class="d-flex flex-wrap ga-2">
            <GButton :disabled="busy" @click="load">{{ t('common.refresh') }}</GButton>
            <GButton v-if="now >= state.receipt.at + 240000" :disabled="busy" @click="request('acknowledge')">
              {{ t('agentWallet.checked') }}
            </GButton>
          </div>
        </template>
        <dl class="t-body-sm">
          <dt>{{ t('common.status') }}</dt>
          <dd>{{ t(receiptLabels[state.receipt.state]) }}</dd>
          <dt>{{ t('agentWallet.merchant') }}</dt><dd>{{ state.receipt.merchant }}</dd>
          <dt>{{ t('common.time') }}</dt><dd>{{ time(state.receipt.at) }}</dd>
          <dt>{{ t('common.amount') }}</dt><dd>{{ ada(state.receipt.amount) }}</dd>
          <dt>{{ t('signTx.networkFee') }}</dt><dd>{{ ada(state.receipt.fee) }}</dd>
          <dt>{{ t('transactions.transactionId') }}</dt><dd class="g-mono">{{ state.receipt.txId }}</dd>
        </dl>
        <template v-if="state.content">
          <p class="t-caption">{{ t('agentWallet.content') }}</p>
          <pre class="g-mono">{{ state.content }}</pre>
        </template>
      </article>
      <p class="t-caption">{{ t('agentWallet.shared') }}</p>
    </template>
    <BaseDialog v-if="confirm && state?.offer && state.draft && !trustedDeviceRequired" :is-open="true" :title="t('agentWallet.approve')"
      size="sm" :min-height="0" :persistent="busy" @close="close">
      <v-card-text class="d-flex flex-column ga-3">
        <strong class="t-heading g-num">{{ ada(BigInt(state.offer.amount) + BigInt(state.draft.fee)) }}</strong>
        <span class="g-mono">{{ state.offer.url }}</span>
        <span class="g-mono">{{ state.offer.payTo }}</span>
        <v-text-field v-model="password" type="password" variant="outlined" :label="t('staking.spendingPassword')"
          autocomplete="off" hide-details :disabled="busy" />
        <GNote v-if="error" role="alert" tone="error">{{ message(error) }}</GNote>
        <div class="d-flex justify-end ga-2">
          <GButton :disabled="busy" @click="close">{{ t('common.cancel') }}</GButton>
          <GButton tier="primary" :loading="busy" :disabled="expired || !password" @click="pay">{{ t('agentWallet.pay', { currency: ticker }) }}</GButton>
        </div>
      </v-card-text>
    </BaseDialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import { useTranslation } from '@/shared/composables/useTranslation';
import { baseUnitsToDecimalString, decimalToBaseUnits } from '@/shared/utils/amount';
import { currencyTickerNow } from '@/modules/market/composables/useNativeCurrency';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { remoteSigningStore } from '@/stores/remoteSigningStore';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import type { Checkout } from '@/services/agent/x402';
import { createAgentAccessClient } from './agentAccessClient';

const props = defineProps<{ walletId: number; now: number }>();
const { t } = useTranslation();
const client = createAgentAccessClient();
const state = shallowRef<Checkout>();
const busy = ref(false);
const url = ref('');
const error = ref('');
const confirm = ref(false);
const password = ref('');
const receiptLabels = { pending: 'common.pending', settled: 'agentWallet.settled', confirmed: 'agentWallet.onChain' };
let disposed = false;
const expired = computed(() => props.now + 10000 >= (state.value?.offer?.expiresAt ?? 0));
// The unit is the open wallet's own: ADA on Mainnet, where a payment is real, tADA on a test network.
const ticker = computed(currencyTickerNow);
const ada = (value: string | bigint) => baseUnitsToDecimalString(value, 6) + ' ' + ticker.value;
/** An error's text. The one for "no supported offer" names the network the service was asked on. */
const message = (key: string) => key === 'agentWallet.invalidOffer'
  ? t(key, { network: walletStore.loggedWallet?.network ?? '' }) : t(key);
const time = (at: number) => new Date(at).toLocaleString(getLocaleCode(i18n.locale));

function close() {
  password.value = '';
  confirm.value = false;
}
watch(expired, value => { if (value) close(); });
// "Require a trusted device": the worker builds no payment under that rule and says so in its
// answer. The page holds the same line for an answer it loaded before the rule was turned on, from
// the settings it already has (it asks the worker for nothing more).
const trustedDeviceRequired = computed(() => state.value?.trustedDeviceRequired === true
  || (remoteSigningStore.state.loaded && remoteSigningStore.requiresRemoteForSend()));
watch(trustedDeviceRequired, (required) => { if (required) close(); });
onBeforeUnmount(() => { disposed = true; close(); });

async function request(action: 'checkout' | 'cancel' | 'inspect' | 'acknowledge') {
  if (busy.value) return;
  error.value = '';
  busy.value = true;
  try {
    const fields = action === 'inspect' ? { url: url.value.trim() } : { txId: state.value?.receipt?.txId };
    state.value = await client.checkout(props.walletId, action, fields);
  } catch (caught) {
    error.value = failure(caught, action === 'inspect' ? 'agentWallet.invalidOffer' : 'common.somethingWentWrong');
  } finally {
    busy.value = false;
  }
}
// The purchase limit is the owner's own setting, kept by the worker: none is built in.
const limit = ref('');
const limitError = ref('');
const savedLimit = computed(() => state.value?.limit ? baseUnitsToDecimalString(state.value.limit, 6) : '');
// The field follows the stored limit unless the owner is typing another one.
watch(savedLimit, (next, previous) => { if (limit.value.trim() === (previous ?? '')) limit.value = next; }, { immediate: true });
// What the field shows is the limit in effect only while this is false. While it is true the
// page says so and holds every approval back: a failed or forgotten save must never leave a
// figure on screen that looks like protection the worker does not hold.
const limitChanged = computed(() => !!state.value && limit.value.trim() !== savedLimit.value);
// Only a confirmed invalid record permits a reset without a loaded checkout. For a transient
// error, wait for Retry to fetch the actual limit before offering an edit or an empty reset.
const canEditLimit = computed(() => !!state.value || error.value === 'agentWallet.limitUnreadable');
const canSaveLimit = computed(() => !busy.value && canEditLimit.value && (!state.value || limitChanged.value));
watch(limit, () => { limitError.value = ''; });
const limitNote = computed(() => {
  if (limitError.value) return t(limitError.value);
  if (!limitChanged.value) return t('agentWallet.limitHint');
  return state.value?.limit ? t('agentWallet.limitUnsaved', { limit: ada(state.value.limit) }) : t('agentWallet.limitUnsavedNone');
});
watch(limitChanged, (changed) => { if (changed) close(); });
/** The worker's fixed code for a stored limit it cannot read, else the caller's general text. */
function failure(caught: unknown, otherwise: string): string {
  return (caught as { code?: unknown } | null)?.code === 'LIMIT_UNREADABLE' ? 'agentWallet.limitUnreadable' : otherwise;
}
const overLimit = computed(() => !!state.value?.offer && !!state.value.limit
  && BigInt(state.value.offer.amount) > BigInt(state.value.limit));

async function saveLimit() {
  if (!canSaveLimit.value) return;
  const typed = limit.value.trim();
  limitError.value = '';
  let next: string | null = null;
  if (typed) {
    const units = /^\d{1,11}(?:[.,]\d{1,6})?$/.test(typed) ? decimalToBaseUnits(typed.replace(',', '.'), 6) : BigInt(0);
    if (units <= BigInt(0)) {
      limitError.value = 'agentWallet.limitInvalid';
      return;
    }
    next = units.toString();
  }
  error.value = '';
  busy.value = true;
  try {
    const before = state.value;
    const saved = await client.checkout(props.walletId, 'limit', { limit: next });
    // What the service answered came once, with the payment, and is kept nowhere: saving a limit
    // must not take it off the screen while its receipt is still the latest one.
    const bought = before?.content !== undefined && !!before.receipt && saved.receipt?.txId === before.receipt.txId;
    state.value = bought ? { ...saved, content: before.content } : saved;
    limit.value = savedLimit.value;
  } catch (caught) {
    error.value = failure(caught, 'common.somethingWentWrong');
  } finally {
    busy.value = false;
  }
}
const load = () => request('checkout');
const inspect = () => request('inspect');
const cancel = () => request('cancel');
onMounted(load);

function live() {
  return !disposed && featureFlagsStore.isAgentAccessEnabled() === true && !walletStore.isLocked
    && walletStore.loggedWallet?.id === props.walletId && !!state.value?.offer && state.value.offer.expiresAt > Date.now() + 5000;
}

async function pay() {
  const draft = state.value?.draft;
  if (busy.value || !draft || !password.value || !confirm.value || limitChanged.value || trustedDeviceRequired.value || !live()) return;
  busy.value = true;
  error.value = '';
  const typed = password.value;
  password.value = '';
  try {
    const verified = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.VERIFY_SPENDING_PASSWORD, data: { password: typed },
    }) as { data?: { success?: boolean } };
    if (!verified?.data?.success) {
      error.value = 'common.wrongPassword';
      return;
    }
    const fresh = await client.checkout(props.walletId, 'checkout');
    if (!live() || fresh.draft?.reviewId !== draft.reviewId || fresh.draft.txId !== draft.txId) throw Error('EXPIRED');
    // The existing wallet signer returns witnesses only. The merchant submits the
    // transaction through x402. Never broadcast it from the wallet as well.
    const signed = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.SIGN_TX,
      data: { txCbor: draft.txCbor, partialSign: false, utxos: walletStore.utxos, addresses: walletStore.keys, mergeWitnesses: false, password: typed },
    }) as { data?: { witnesses?: string; error?: string } };
    if (!live() || signed?.data?.error || !signed?.data?.witnesses) throw Error('SIGN');
    state.value = await client.checkout(props.walletId, 'redeem', {
      txId: draft.txId, reviewId: draft.reviewId, witnesses: signed.data.witnesses,
    });
    close();
  } catch {
    close();
    state.value = undefined;
    error.value = 'agentWallet.checkPayment';
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.checkout, article { display: grid; gap: var(--g-s-4); min-width: 0; }
.request { display: flex; align-items: center; gap: var(--g-s-3); }
.limit { display: grid; gap: var(--g-s-2); min-width: 0; }
dl { display: grid; grid-template-columns: minmax(120px, 1fr) minmax(0, 3fr); gap: var(--g-s-3); }
dt, p { color: var(--g-text-2); }
.g-mono { overflow-wrap: anywhere; }
pre { white-space: pre-wrap; max-height: 20rem; overflow: auto; user-select: text; }
@media (max-width: 640px) {
  dl { grid-template-columns: minmax(0, 1fr); gap: var(--g-s-2); }
  .request { flex-direction: column; align-items: stretch; }
}
</style>
