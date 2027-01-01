<template>
  <!-- `compact`: Gero Mini's sheet, which has its own title: the requests that wait and the one just answered. -->
  <section class="proposals" :class="compact ? 'proposals--compact' : 'glass-panel pa-4'">
    <div v-if="!compact" class="d-flex align-center ga-2">
      <v-icon color="var(--g-accent)" size="20">mdi-cash-check</v-icon>
      <h2 class="t-heading">{{ t('agentWallet.proposals.title') }}</h2>
    </div>
    <p v-if="!compact" class="t-body-sm">{{ t('agentWallet.proposals.intro') }}</p>
    <GNote v-if="error" tone="error" role="alert">{{ t(error) }}</GNote>
    <v-progress-linear v-if="!state && !error" indeterminate :aria-label="t('common.loading')" />
    <GButton v-if="!state && error" :disabled="busy" @click="load">{{ t('common.retry') }}</GButton>
    <template v-if="state">
      <GNote v-if="!state.supported" tone="info">{{ t('agentWallet.proposals.unsupported') }}</GNote>
      <!-- A wallet that cannot approve on this computer approves on the phone only: with none
           paired, say how to get there. (With the approval route on, a PassKey wallet approves here.) -->
      <GNote v-else-if="!state.password && !state.passkey && !state.phone.available" tone="info">{{ t('agentWallet.proposals.needsPhone') }}</GNote>
      <p v-if="!open.length && !recent.length" class="t-body-sm">{{ t('agentWallet.proposals.empty') }}</p>
      <!-- Gero Mini's sheet is the frame already: there a request is drawn flat, with no card of
           its own, which is room the review needs to fit without a scroll bar. -->
      <article v-for="item in open" :key="item.id" :class="compact ? 'request--flat' : 'glass-tier pa-4'" :data-test="'proposal-' + item.id">
        <!-- Everything below is what the built transaction pays. Nothing an assistant wrote is shown. -->
        <GNote tone="info" icon="mdi-robot-outline">
          {{ t('agentWallet.proposals.asked', { app: appName(item.pairingId) }) }}
        </GNote>
        <!-- With balances hidden nothing about the payment is drawn until its owner asks to see it. -->
        <div v-if="masked(item)" class="d-flex align-center justify-space-between flex-wrap ga-2" data-test="proposal-hidden">
          <span class="t-body-sm">{{ t('agentWallet.proposals.detailsHidden') }}</span>
          <GButton :disabled="busy" data-test="proposal-reveal" @click="reveal(item)">
            <v-icon start size="18">mdi-eye-outline</v-icon>{{ t('agentWallet.proposals.showDetails') }}
          </GButton>
        </div>
        <dl v-else class="t-body-sm">
          <!-- `wide`: the address is checked character by character, so it keeps the whole width
               on a narrow page, where every other value sits beside its label. -->
          <dt class="wide">{{ t('send.recipientAddress') }}</dt>
          <dd class="wide">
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
        <!-- Why this computer is left out, where the request is: the setting that decides where
             requests ask is in the settings dialogs, not on this tab. -->
        <p v-if="state.phone.unknown" class="t-caption" role="status">{{ t('agentWallet.proposals.policyUnknown') }}</p>
        <p v-else-if="state.phone.required" class="t-caption">{{ t('crossDevice.settings.policyRequireHint') }}</p>
        <!-- The same buttons in the same places whatever device the request is on: only their words
             say which way it can be handed over. One group: on a narrow page two equal halves, the
             odd one out across the whole row (`.actions`). -->
        <div class="actions">
          <GButton tier="destructive" :disabled="busy" @click="act('reject', item)">{{ t('miniGero.reject') }}</GButton>
          <GButton
            v-if="state.supported && state.phone.available"
            :disabled="busy || item.phone === 'waiting' || item.phone === 'unreachable'"
            @click="act('phone', item)"
          >
            <v-icon start size="18">mdi-cellphone-check</v-icon>{{ t(state.route ? 'agentWallet.route.sendToPhone' : 'agentWallet.proposals.approvePhone') }}
          </GButton>
          <GButton v-if="state.supported && (state.password || state.passkey) && !state.phone.required" tier="primary" :disabled="busy || masked(item)" @click="review = item">
            {{ t(state.route && item.phone === 'waiting' ? 'agentWallet.route.approveHere' : 'miniGero.approve') }}
          </GButton>
        </div>
      </article>

      <section v-if="recent.length" class="recent glass-tier pa-4" data-test="proposals-recent">
        <h3 v-if="!compact" class="t-body-lg">{{ t('agentWallet.proposals.recent') }}</h3>
        <article v-for="item in recent" :key="item.id" class="recent-row t-body-sm">
          <div class="d-flex justify-space-between flex-wrap ga-2">
            <span class="g-num">{{ balancesHidden ? HIDDEN : coin(item.amount) }}</span>
            <span>{{ t('agentWallet.proposals.state.' + item.state) }}</span>
          </div>
          <span v-if="!balancesHidden" class="g-mono t-caption">{{ item.to }}</span>
          <span class="t-caption">{{ appName(item.pairingId) }} · {{ time(item.createdAt) }}</span>
          <span v-if="!balancesHidden && sent.includes(item.state)" class="g-mono t-caption">{{ item.txId }}</span>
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
import type { PhoneNote, ProposalState, ProposalView } from '@/chrome/agentBridge/proposals';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import { AGENT_REQUEST_LINGER_MS } from '@/shared/composables/useAgentRequests';
import { useApprovalFreshness } from '@/shared/composables/useApprovalFreshness';
import { useTranslation } from '@/shared/composables/useTranslation';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { baseUnitsToDecimalString } from '@/shared/utils/amount';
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
  /** Gero Mini: no heading, and of the answered requests only one answered a moment ago. */
  compact?: boolean;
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
  unreachable: 'agentWallet.proposals.phoneUnreachable',
  undelivered: 'agentWallet.proposals.phoneUndelivered',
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
// Gero Mini shows what became of the request that was just answered, not the history.
const recent = computed(() => (props.compact
  ? settled.value.filter(p => props.now - (p.settledAt ?? p.approvedAt ?? p.createdAt) < AGENT_REQUEST_LINGER_MS).slice(0, 1)
  : settled.value));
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

// "Hide balances" hides this too: amounts, addresses and transaction ids are drawn for a request
// only once its owner asked to see that one, and never for the answered ones. A request cannot be
// approved unseen, so Approve waits for it; Reject and the phone do not.
const HIDDEN = '••••••';
const balancesHidden = computed(() => !!walletStore.config?.hideBalances);
const revealed = ref<ReadonlySet<string>>(new Set());
const masked = (item: ProposalView) => balancesHidden.value && !revealed.value.has(item.id);
function reveal(item: ProposalView) {
  revealed.value = new Set([...revealed.value, item.id]);
}
// Hidden again: what was shown is covered again, an open confirmation included (`canApprove`).
watch(balancesHidden, (hidden) => { if (hidden) revealed.value = new Set(); }, { flush: 'sync' });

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
  // A request whose details are covered ("Hide balances") is not approved: turning that on, here
  // or in another window, closes an open confirmation and takes its approval back.
  return !!item && !masked(item) && item.walletId === props.walletId && walletStore.loggedWallet?.id === props.walletId && !walletStore.isLocked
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
.recent {
  display: grid;
  gap: var(--g-s-4);
  min-width: 0;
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
/* Gero Mini: tighter, and one request is told from the next by a line, not by a card. The
   window can be as small as 350 by 630 (a scaled display, a zoomed browser), and the whole
   request with its buttons is to fit that without a scroll bar and with the address in full. */
/* The request takes the height the sheet has, and its buttons sit at the bottom of it: in a
   window with room to spare they are where a sheet's actions are expected, not afloat under
   the details. With no room to spare nothing changes: they follow the details. */
.proposals--compact,
.proposals--compact article {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
  gap: var(--g-s-2);
}
.proposals--compact .actions {
  margin-top: auto;
  padding-top: var(--g-s-1);
}
/* A plain line where the page draws a box: who asked, and where the request is. A warning keeps
   its box and colour. */
.proposals--compact :deep(.g-note--info) {
  padding: 0;
  border: 0;
  background: none;
}
.request--flat + .request--flat {
  padding-top: var(--g-s-4);
  border-top: 1px solid var(--g-hairline-1);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--g-s-2);
}
.recent-row {
  gap: var(--g-s-1);
  padding-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-1);
}
/* A narrow page (Gero Mini, a narrow dashboard). Label and value share a line, so the review is
   half as tall and fits without a scroll bar; only the address keeps the whole width. */
@media (max-width: 640px) {
  dl {
    grid-template-columns: auto minmax(0, 1fr);
    gap: var(--g-s-2) var(--g-s-3);
    align-items: baseline;
  }
  dd {
    justify-items: end;
    text-align: end;
  }
  .wide {
    grid-column: 1 / -1;
  }
  dd.wide {
    justify-items: start;
    text-align: start;
  }
  /* Two equal halves; the odd one out (the third button, or a lone one) takes the whole row, so
     the group never ends on a ragged row. */
  .actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .actions > :last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
  /* A label too long for half the row (German) wraps inside its button instead of being cut:
     the button is the house height at least (`--g-btn-h`) and grows with its words. Named as
     GButton names itself, one class more, so this holds whichever style sheet loads last. */
  .actions :deep(.v-btn.g-btn) {
    height: auto;
    min-height: var(--g-btn-h);
    padding-block: var(--g-s-1);
  }
  .actions :deep(.v-btn__content) {
    white-space: normal;
    text-align: center;
  }
}
/* Half of a very narrow row has no room for a glyph beside the words: without it "Send to my
   phone" stays on one line, level with the button next to it. */
@media (max-width: 400px) {
  .actions :deep(.v-btn .v-icon) {
    display: none;
  }
}
</style>
