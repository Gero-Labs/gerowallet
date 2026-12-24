<template>
  <section class="proposals glass-panel pa-4">
    <div class="d-flex align-center ga-2">
      <v-icon color="var(--g-accent)" size="20">mdi-cash-check</v-icon>
      <h2 class="t-heading">{{ t('agentWallet.proposals.title') }}</h2>
    </div>
    <p class="t-body-sm">{{ t('agentWallet.proposals.intro') }}</p>
    <GNote v-if="error" tone="error" role="alert">{{ t(error) }}</GNote>
    <v-progress-linear v-if="!state && !error" indeterminate :aria-label="t('common.loading')" />
    <GButton v-if="!state && error" :disabled="busy" @click="load">{{ t('common.retry') }}</GButton>
    <template v-if="state">
      <!-- Where a request asks for approval: the owner's own setting, kept and applied by the worker.
           Drawn only while the worker tells one (the approval route is on), and only for a wallet
           that takes requests at all: the note below says so for one that does not. -->
      <div v-if="state.route && state.supported" class="route glass-tier pa-4" data-test="proposal-route">
        <div class="route-head">
          <h3 class="t-body-lg">{{ t('agentWallet.route.title') }}</h3>
          <GSegmented
            :model-value="state.route.mode"
            :options="modes"
            :ariaLabel="t('agentWallet.route.title')"
            @update:model-value="setMode"
          />
        </div>
        <!-- One line for what the mode in force does, with room for the longest, so the panel keeps its height. -->
        <p class="t-caption route-help" data-test="proposal-route-help">{{ modeHelp }}</p>
        <!-- Why a mode cannot be chosen. Empty while both devices can be asked. -->
        <div class="t-caption route-reason" :role="routeReason ? 'status' : undefined">
          <span data-test="proposal-route-reason">{{ routeReason }}</span>
          <v-btn
            v-if="state.route.phone === 'none'"
            variant="text"
            size="small"
            color="primary"
            data-test="proposal-route-pair"
            @click="openRemoteSigning"
          >{{ t('crossDevice.settings.title') }}</v-btn>
        </div>
      </div>
      <GNote v-if="!state.supported" tone="info">{{ t('agentWallet.proposals.unsupported') }}</GNote>
      <!-- A PassKey wallet approves on the phone only: with none paired, say how to get there. With
           the setting drawn, its own line says so. -->
      <GNote v-else-if="!state.route && !state.password && !state.phone.available" tone="info">{{ t('agentWallet.proposals.needsPhone') }}</GNote>
      <p v-if="!open.length" class="t-body-sm">{{ t('agentWallet.proposals.empty') }}</p>
      <article v-for="item in open" :key="item.id" class="glass-tier pa-4" :data-test="'proposal-' + item.id">
        <!-- Everything below is what the built transaction pays. Nothing an assistant wrote is shown. -->
        <GNote tone="info" icon="mdi-robot-outline">
          {{ t('agentWallet.proposals.asked', { app: appName(item.pairingId) }) }}
        </GNote>
        <dl class="t-body-sm">
          <dt>{{ t('send.recipientAddress') }}</dt>
          <dd>
            <span class="g-mono">{{ item.to }}</span>
            <span class="t-caption contact">{{ contactLine(item.to) }}</span>
          </dd>
          <dt>{{ t('common.amount') }}</dt>
          <dd>{{ coin(item.amount) }}</dd>
          <dt>{{ t('signTx.networkFee') }}</dt>
          <dd>{{ coin(item.fee) }}</dd>
          <dt>{{ t('common.total') }}</dt>
          <dd class="t-heading g-num">{{ coin(BigInt(item.amount) + BigInt(item.fee)) }}</dd>
          <dt>{{ t('common.network') }}</dt>
          <dd>{{ networkTitle }}</dd>
        </dl>
        <p class="t-caption" role="timer">{{ t('agentWallet.proposals.expiresIn', { time: remaining(item.expiresAt) }) }}</p>
        <GNote v-if="item.phone" :tone="item.phone === 'waiting' ? 'info' : 'warning'" role="status">
          {{ t(phoneText[item.phone]) }}
        </GNote>
        <!-- With the setting drawn, its own line says why this computer is left out. -->
        <template v-if="!state.route">
          <p v-if="state.phone.unknown" class="t-caption" role="status">{{ t('agentWallet.proposals.policyUnknown') }}</p>
          <p v-else-if="state.phone.required" class="t-caption">{{ t('crossDevice.settings.policyRequireHint') }}</p>
        </template>
        <!-- The same buttons in the same places whatever device the request is on: only their words
             say which way it can be handed over. -->
        <div class="d-flex justify-end flex-wrap ga-2">
          <GButton tier="destructive" :disabled="busy" @click="act('reject', item)">{{ t('miniGero.reject') }}</GButton>
          <GButton
            v-if="state.supported && state.phone.available"
            :disabled="busy || item.phone === 'waiting'"
            @click="act('phone', item)"
          >
            <v-icon start size="18">mdi-cellphone-check</v-icon>{{ t(state.route ? 'agentWallet.route.sendToPhone' : 'agentWallet.proposals.approvePhone') }}
          </GButton>
          <GButton v-if="state.supported && (state.password || state.passkey) && !state.phone.required" tier="primary" :disabled="busy" @click="review = item">
            {{ t(state.route && item.phone === 'waiting' ? 'agentWallet.route.approveHere' : 'miniGero.approve') }}
          </GButton>
        </div>
      </article>

      <form class="limits glass-tier pa-4" data-test="proposal-limits" @submit.prevent="saveLimits">
        <h3 class="t-body-lg">{{ t('agentWallet.proposals.limits') }}</h3>
        <p class="t-caption">{{ t('agentWallet.proposals.limitsHelp') }}</p>
        <GNote v-if="state.limitsUnreadable" tone="error" role="alert">{{ t('agentWallet.proposals.limitsUnreadable') }}</GNote>
        <div class="limit-fields">
          <v-text-field
            v-model="perPayment"
            :label="t('agentWallet.proposals.perPayment')"
            :placeholder="t('agentWallet.noLimit')"
            :suffix="ticker"
            inputmode="decimal"
            maxlength="24"
            persistent-placeholder
            hide-details
            autocomplete="off"
            :disabled="busy"
            variant="outlined"
            density="comfortable"
          />
          <v-text-field
            v-model="perDay"
            :label="t('agentWallet.proposals.perDay')"
            :placeholder="t('agentWallet.noLimit')"
            :suffix="ticker"
            inputmode="decimal"
            maxlength="24"
            persistent-placeholder
            hide-details
            autocomplete="off"
            :disabled="busy"
            variant="outlined"
            density="comfortable"
          />
        </div>
        <v-textarea
          v-model="recipients"
          class="g-mono"
          :label="t('agentWallet.proposals.recipients')"
          rows="3"
          hide-details
          autocomplete="off"
          spellcheck="false"
          :disabled="busy"
          variant="outlined"
          density="comfortable"
        />
        <!-- One line for the hint, an error or "not saved", so the panel keeps its height. -->
        <p
          class="t-caption"
          :class="{ 'text-error': limitsError, 'text-warning': !limitsError && limitsChanged }"
          :role="limitsError || limitsChanged ? 'alert' : undefined"
        >
          {{ limitsNote }}
        </p>
        <div class="d-flex justify-end">
          <GButton type="submit" :disabled="busy || (!limitsChanged && !state.limitsUnreadable)">{{ t('common.save') }}</GButton>
        </div>
      </form>

      <section v-if="settled.length" class="recent glass-tier pa-4">
        <h3 class="t-body-lg">{{ t('agentWallet.proposals.recent') }}</h3>
        <article v-for="item in settled" :key="item.id" class="recent-row t-body-sm">
          <div class="d-flex justify-space-between flex-wrap ga-2">
            <span class="g-num">{{ coin(item.amount) }}</span>
            <span>{{ t('agentWallet.proposals.state.' + item.state) }}</span>
          </div>
          <span class="g-mono t-caption">{{ item.to }}</span>
          <span class="t-caption">{{ appName(item.pairingId) }} · {{ time(item.createdAt) }}</span>
          <span v-if="sent.includes(item.state)" class="g-mono t-caption">{{ item.txId }}</span>
          <span v-if="item.state === 'uncertain'" class="t-caption">{{ t('agentWallet.proposals.uncertainHelp') }}</span>
        </article>
      </section>
    </template>

    <BaseDialog
      v-if="review"
      :is-open="true"
      :title="t('agentWallet.proposals.approveTitle')"
      icon="mdi-robot-outline"
      size="sm"
      :min-height="0"
      :persistent="busy"
      @close="close"
    >
      <v-card-text class="d-flex flex-column ga-3">
        <strong class="t-heading g-num">{{ coin(BigInt(review.amount) + BigInt(review.fee)) }}</strong>
        <span class="g-mono">{{ review.to }}</span>
        <span class="t-caption">{{ contactLine(review.to) }}</span>
        <v-text-field
          v-if="state?.password"
          v-model="password"
          type="password"
          variant="outlined"
          :label="t('staking.spendingPassword')"
          autocomplete="off"
          hide-details
          :disabled="busy"
        />
        <GNote v-if="dialogError" role="alert" tone="error">{{ t(dialogError) }}</GNote>
        <div class="d-flex justify-end align-center ga-2">
          <GButton :disabled="busy" @click="close">{{ t('common.cancel') }}</GButton>
          <GButton v-if="state?.password" tier="primary" :loading="busy" :disabled="!password" @click="approve">
            {{ t('agentWallet.proposals.approveTitle') }}
          </GButton>
          <!-- A PassKey wallet has no spending password: its PassKey prompt opens the key here, in
               the page, and is the approval. It takes the place of the button above. -->
          <PassKeyAuthButton v-else :block="false" :disabled="busy" @success="approveWithPassKey" @error="passKeyFailed" />
        </div>
      </v-card-text>
    </BaseDialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { AGENT_ROUTE_AUTO_PUSH_MS } from '@/chrome/agentBridge/config';
import type { PhoneNote, ProposalLimits, ProposalState, ProposalView } from '@/chrome/agentBridge/proposals';
import { ASK_MODES, type AskMode } from '@/chrome/agentBridge/route';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import GSegmented, { type GSegmentedOption } from '@/shared/components/GSegmented/GSegmented.vue';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import { requestSettingsTabOnLoad } from '@/services/notify/notifyStorage';
import { useApprovalFreshness } from '@/shared/composables/useApprovalFreshness';
import { useTranslation } from '@/shared/composables/useTranslation';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { baseUnitsToDecimalString, decimalToBaseUnits } from '@/shared/utils/amount';
import { walletStore } from '@/stores/walletStore';
import networks from '@/utils/networks';
import { createAgentAccessClient, type ProposalsState } from './agentAccessClient';

/** The worker is asked again this often, so a phone's answer or a new request shows by itself. */
const REFRESH_MS = 3_000;
/** The coin's smallest unit is a millionth of it. Proposals serve Cardano wallets only. */
const COIN_DECIMALS = 6;

const props = defineProps<{
  walletId: number;
  now: number;
  /** What each paired app is called, by pairing id (the name its owner gave it). */
  names?: Record<string, string>;
}>();
const { t } = useTranslation();
const client = createAgentAccessClient();
const state = shallowRef<ProposalsState>();
const busy = ref(false);
const error = ref('');
const review = ref<ProposalView | null>(null);
const password = ref('');
const dialogError = ref('');
let disposed = false;
let timer: ReturnType<typeof setInterval> | undefined;

const sent: readonly ProposalState[] = ['submitting', 'submitted', 'confirmed', 'uncertain', 'failed'];
const phoneText: Record<PhoneNote, string> = {
  waiting: 'agentWallet.proposals.phoneWaiting',
  no_answer: 'agentWallet.proposals.phoneNoAnswer',
  cannot_show: 'agentWallet.proposals.phoneCannotShow',
};
const failures: Record<string, string> = {
  EXPIRED: 'agentWallet.proposals.closed',
  SIGN_FAILED: 'agentWallet.proposals.signFailed',
  PHONE_REQUIRED: 'crossDevice.settings.policyRequireHint',
  POLICY_UNKNOWN: 'agentWallet.proposals.policyUnknown',
  WALLET_NOT_SUPPORTED: 'agentWallet.proposals.unsupported',
};

const open = computed(() => (state.value?.proposals ?? []).filter(p => p.state === 'awaiting'));
const settled = computed(() => (state.value?.proposals ?? []).filter(p => p.state !== 'awaiting'));
// The ticker and the network's name come from the wallet's own network registry.
const chain = computed(() => walletStore.loggedWallet?.chain ?? '');
const network = computed(() => walletStore.loggedWallet?.network ?? '');
const ticker = computed(() => networks.resolveCurrencyTicker(chain.value, network.value) || '');
const networkTitle = computed(() => networks.resolveNetwork(chain.value, network.value)?.title ?? network.value);

const coin = (value: string | bigint) => `${baseUnitsToDecimalString(value, COIN_DECIMALS)} ${ticker.value}`.trim();
const time = (at: number) => new Date(at).toLocaleString(getLocaleCode(i18n.locale));
const appName = (pairingId: string) => props.names?.[pairingId] || t('settings.agentAccess.pairingName', { id: pairingId });
function remaining(expiresAt: number): string {
  const seconds = Math.max(0, Math.ceil((expiresAt - props.now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
function contactLine(address: string): string {
  const contact = Object.values(walletStore.contacts ?? {}).find(entry => entry?.address === address);
  return contact ? t('agentWallet.proposals.contact', { name: contact.name }) : t('agentWallet.proposals.noContact');
}

// "Ask me on". The worker tells the mode in force and which of the two devices can be asked; a
// mode that needs a device that cannot be asked is not offered.
const modes = computed<GSegmentedOption<AskMode>[]>(() => {
  const route = state.value?.route;
  if (!route) return [];
  const computer = route.computer === 'ok';
  const phone = route.phone === 'ok';
  const offered: Record<AskMode, boolean> = { auto: computer && phone, computer, phone, both: computer && phone };
  return ASK_MODES.map(mode => ({ value: mode, label: t(`agentWallet.route.${mode}`), disabled: !offered[mode], dataTest: `ask-on-${mode}` }));
});
const modeHelp = computed(() => {
  const mode = state.value?.route?.mode;
  if (!mode) return '';
  return mode === 'auto' ? t('agentWallet.route.help.auto', { seconds: AGENT_ROUTE_AUTO_PUSH_MS / 1000 }) : t(`agentWallet.route.help.${mode}`);
});
/** Why a device cannot be asked: this computer's reason first, since it is the one the owner is at. */
const routeReason = computed(() => {
  const route = state.value?.route;
  if (!route) return '';
  if (route.computer === 'policy') return t('crossDevice.settings.policyRequireHint');
  if (route.computer === 'policy_unknown') return t('agentWallet.proposals.policyUnknown');
  if (route.computer === 'wallet') return t('agentWallet.proposals.needsPhone');
  if (route.phone === 'none') return t('agentWallet.route.noPhone');
  if (route.phone === 'old') return t('agentWallet.route.oldPhone');
  return '';
});
/** Settings, on the Security tab, where Remote signing pairs a phone. */
function openRemoteSigning() {
  void requestSettingsTabOnLoad({ tab: 'security' });
}
async function setMode(mode: AskMode) {
  if (busy.value || !state.value?.route || mode === state.value.route.mode) return;
  busy.value = true;
  error.value = '';
  try {
    apply(await client.proposals(props.walletId, 'askOn', { mode }));
  } catch {
    error.value = 'common.somethingWentWrong';
  } finally {
    busy.value = false;
  }
}

function close() {
  password.value = '';
  dialogError.value = '';
  review.value = null;
}
// The prompt, the signer and the worker must all refer to the same open review.
// Closing and reopening even the same request invalidates the previous approval.
const canApprove = computed(() => {
  const item = review.value;
  const current = state.value;
  return !!item && item.walletId === props.walletId && walletStore.loggedWallet?.id === props.walletId && !walletStore.isLocked
    && !!current?.flag && current.supported && !current.phone.required && (current.password || !!current.passkey)
    && open.value.some(p => p.id === item.id && p.reviewId === item.reviewId);
});
let pendingKey: Uint8Array | number[] | undefined;
const approval = useApprovalFreshness(
  () => [props.walletId, chain.value, network.value, walletStore.loggedWallet?.webAuthnCredentialId,
    review.value?.id, review.value?.reviewId, state.value?.passkey],
  () => canApprove.value,
  () => pendingKey?.fill(0),
);
watch(canApprove, (allowed) => { if (!allowed) close(); });

function apply(next: ProposalsState) {
  if (disposed) return;
  state.value = next;
}

async function load() {
  if (busy.value) return;
  try {
    apply(await client.proposals(props.walletId, 'list'));
    error.value = '';
  } catch {
    if (!state.value) error.value = 'common.somethingWentWrong';
  }
}

async function act(action: 'reject' | 'phone', item: ProposalView) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    apply(await client.proposals(props.walletId, action, action === 'phone'
      ? { proposalId: item.id, reviewId: item.reviewId }
      : { proposalId: item.id }));
  } catch (caught) {
    error.value = failures[(caught as { code?: string } | null)?.code ?? ''] ?? 'common.somethingWentWrong';
  } finally {
    busy.value = false;
    void load();
  }
}

async function approve() {
  const item = review.value;
  const current = approval.capture();
  if (busy.value || !item || !password.value || !current()) return;
  busy.value = true;
  dialogError.value = '';
  const typed = password.value;
  password.value = '';
  try {
    const verified = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.VERIFY_SPENDING_PASSWORD, data: { password: typed },
    }) as { data?: { success?: boolean } };
    if (!current()) return;
    if (!verified?.data?.success) {
      dialogError.value = 'common.wrongPassword';
      return;
    }
    // The worker signs the bytes it stored for this review; the page sends no transaction.
    const next = await client.proposals(item.walletId, 'approve', { proposalId: item.id, reviewId: item.reviewId, password: typed });
    if (!current()) return;
    apply(next);
    close();
  } catch (caught) {
    if (!current()) return;
    dialogError.value = failures[(caught as { code?: string } | null)?.code ?? ''] ?? 'common.somethingWentWrong';
  } finally {
    busy.value = false;
  }
}

/**
 * A PassKey wallet's approval. The prompt has opened the key, here in the page. The page asks the
 * worker for the bytes it stored for the review on screen, has the wallet's ordinary signer sign
 * exactly those, and hands the signatures back. The proposals message never carries the key, and
 * the worker uses only signatures by this request's own keys over the transaction it stored.
 */
async function approveWithPassKey(keyBytes: Uint8Array) {
  const item = review.value;
  const current = approval.capture();
  if (busy.value || !item || !state.value?.passkey || !current()) {
    keyBytes.fill(0);
    return;
  }
  busy.value = true;
  dialogError.value = '';
  try {
    const request = { proposalId: item.id, reviewId: item.reviewId };
    let signed: { data?: { witnesses?: string; error?: string } } | undefined;
    pendingKey = keyBytes;
    try {
      const { txCbor } = await client.proposalBytes(item.walletId, request);
      if (!current()) return;
      pendingKey = Array.from(keyBytes);
      keyBytes.fill(0);
      signed = await Messaging.sendToBackgroundFromOptions({
        method: MessageTypes.SIGN_TX,
        data: {
          txCbor, partialSign: false, utxos: walletStore.utxos, addresses: walletStore.keys, mergeWitnesses: false,
          password: '', privateKeyBytes: pendingKey,
        },
      }) as typeof signed;
    } finally {
      pendingKey.fill(0);
      pendingKey = undefined;
    }
    if (!current()) return;
    if (signed?.data?.error || !signed?.data?.witnesses) throw Object.assign(new Error('sign'), { code: 'SIGN_FAILED' });
    const next = await client.proposals(item.walletId, 'witness', { ...request, witnessSetCbor: signed.data.witnesses });
    if (!current()) return;
    apply(next);
    close();
  } catch (caught) {
    if (!current()) return;
    dialogError.value = failures[(caught as { code?: string } | null)?.code ?? ''] ?? 'common.somethingWentWrong';
  } finally {
    busy.value = false;
  }
}
/** The PassKey prompt failed or was dismissed: nothing was signed. */
function passKeyFailed() {
  dialogError.value = 'agentWallet.proposals.signFailed';
}

// The limits are the owner's own, kept by the worker: none is built in.
const perPayment = ref('');
const perDay = ref('');
const recipients = ref('');
const limitsError = ref('');
const shown = (limits: ProposalLimits | null | undefined) => ({
  perPayment: limits?.perPayment ? baseUnitsToDecimalString(limits.perPayment, COIN_DECIMALS) : '',
  perDay: limits?.perDay ? baseUnitsToDecimalString(limits.perDay, COIN_DECIMALS) : '',
  recipients: (limits?.recipients ?? []).join('\n'),
});
const saved = computed(() => shown(state.value?.limits));
const typedRecipients = () => recipients.value.split('\n').map(line => line.trim()).filter(Boolean);
const limitsChanged = computed(() => !!state.value && (perPayment.value.trim() !== saved.value.perPayment
  || perDay.value.trim() !== saved.value.perDay || typedRecipients().join('\n') !== saved.value.recipients));
// The fields follow the stored limits unless the owner is typing others.
watch(saved, (next, previous) => {
  const before = previous ?? shown(null);
  if (perPayment.value.trim() === before.perPayment) perPayment.value = next.perPayment;
  if (perDay.value.trim() === before.perDay) perDay.value = next.perDay;
  if (typedRecipients().join('\n') === before.recipients) recipients.value = next.recipients;
}, { immediate: true });
watch([perPayment, perDay, recipients], () => { limitsError.value = ''; });
const limitsNote = computed(() => {
  if (limitsError.value) return t(limitsError.value);
  return limitsChanged.value ? t('agentWallet.proposals.limitsUnsaved') : t('agentWallet.proposals.recipientsHint');
});

/** A typed amount in the coin's smallest unit; null for an empty field; undefined when it is no amount. */
function units(typed: string): string | null | undefined {
  const text = typed.trim();
  if (!text) return null;
  const value = /^\d{1,11}(?:[.,]\d{1,6})?$/.test(text) ? decimalToBaseUnits(text.replace(',', '.'), COIN_DECIMALS) : BigInt(0);
  return value > BigInt(0) ? value.toString() : undefined;
}

async function saveLimits() {
  if (busy.value || !state.value) return;
  const limits = { perPayment: units(perPayment.value), perDay: units(perDay.value), recipients: typedRecipients() };
  if (limits.perPayment === undefined || limits.perDay === undefined || limits.recipients.some(line => /\s/.test(line) || line.length > 128)) {
    limitsError.value = 'agentWallet.proposals.limitsInvalid';
    return;
  }
  busy.value = true;
  try {
    apply(await client.proposals(props.walletId, 'limits', { limits }));
    const next = shown(state.value?.limits);
    perPayment.value = next.perPayment;
    perDay.value = next.perDay;
    recipients.value = next.recipients;
  } catch (caught) {
    limitsError.value = (caught as { code?: string } | null)?.code === 'BAD_REQUEST' ? 'agentWallet.proposals.limitsInvalid' : 'common.somethingWentWrong';
  } finally {
    busy.value = false;
  }
}

onMounted(() => {
  void load();
  timer = setInterval(() => void load(), REFRESH_MS);
});
onBeforeUnmount(() => {
  disposed = true;
  if (timer) clearInterval(timer);
  close();
});
</script>

<style scoped>
.proposals,
article,
.limits,
.recent {
  display: grid;
  gap: var(--g-s-4);
  min-width: 0;
}
.route {
  display: grid;
  gap: var(--g-s-2);
  min-width: 0;
}
.route-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
/* Room for two lines: the longest text (Auto) wraps, and the panel must not grow when it is chosen. */
.route-help {
  min-height: 2.8em;
  margin: 0;
}
.route-reason {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  color: var(--g-text-2);
}
dl {
  display: grid;
  grid-template-columns: minmax(120px, 1fr) minmax(0, 3fr);
  gap: var(--g-s-3);
}
dd {
  display: grid;
  gap: var(--g-s-1);
  min-width: 0;
}
dt,
p,
.contact {
  color: var(--g-text-2);
}
.g-mono {
  overflow-wrap: anywhere;
}
.limit-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--g-s-3);
}
.recent-row {
  gap: var(--g-s-1);
  padding-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-1);
}
@media (max-width: 640px) {
  dl,
  .limit-fields {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--g-s-2);
  }
}
</style>
