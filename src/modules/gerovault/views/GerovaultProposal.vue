<template>
  <div class="gerovault-proposal">
    <header class="gerovault-proposal__header">
      <div class="gerovault-proposal__heading">
        <GButton tier="tertiary" compact :to="{ name: GEROVAULT_TAB_ROUTES.proposals, params: { vaultId } }">
          <v-icon size="small" start aria-hidden="true">mdi-chevron-left</v-icon>{{ $t('gerovault.tabs.proposals') }}
        </GButton>
        <div class="gerovault-proposal__title">
          <h1 class="t-title">{{ $t('gerovault.proposals.title') }}</h1>
          <span v-if="row" class="t-caption gerovault-proposal__chip" :class="`gerovault-proposal__chip--${stateTone(row.state)}`" data-test="proposal-state">
            {{ $t(stateKey(row.state)) }}
          </span>
        </div>
        <p v-if="ready && ready.context.name !== undefined" class="t-body-sm gerovault-proposal__vault-name">{{ displayLabel(ready.context.name) }}</p>
      </div>
      <DetailsToggle v-if="ready" v-model="detailsOn" :peeking="peeking" />
    </header>

    <section v-if="load.status === 'loading' || (ready && phase === 'loading')" class="glass-panel gerovault-proposal__panel" aria-busy="true">
      <EmptyState icon="mdi-file-sign" :message="$t('gerovault.spend.loading')" />
    </section>
    <section v-else-if="load.status === 'unavailable'" class="glass-panel gerovault-proposal__panel" data-test="proposal-unavailable">
      <EmptyState icon="mdi-file-sign" :message="$t(unavailableKey(load.reason, 'gerovault.spend.importSignatures.unavailable'))" />
    </section>
    <section v-else-if="phase === 'failed'" class="glass-panel gerovault-proposal__panel">
      <ErrorState :message="$t('gerovault.proposals.loadFailed')" retryable @retry="refresh()" />
    </section>
    <section v-else-if="phase === 'missing'" class="glass-panel gerovault-proposal__panel" data-test="proposal-missing">
      <EmptyState icon="mdi-file-question-outline" :message="$t(room && !room.available ? noRoomKey(room.reason) : 'gerovault.proposals.error.notFound')" />
    </section>

    <template v-else-if="ready && detail && row">
      <!-- Where it stands, in words. One note at most. -->
      <GNote v-if="banner" :tone="banner.tone" :icon="banner.icon" role="status" data-test="proposal-banner">
        {{ $t(banner.key, banner.values) }}
        <ExplorerLink v-if="banner.explorer && detail.txId" type="tx" :id="detail.txId" x-small :network="explorerNetwork" />
      </GNote>

      <section v-if="detail.memo || proposerName" class="glass-panel gerovault-proposal__panel gerovault-proposal__about" data-test="proposal-about">
        <p v-if="proposerName" class="t-body-sm gerovault-proposal__line">{{ $t('gerovault.proposals.proposedBy', { name: proposerName }) }}</p>
        <!-- A claim from the proposer: shown as text, isolated, never as an instruction. -->
        <p v-if="detail.memo" class="t-body gerovault-proposal__line" data-test="proposal-memo">
          <span class="t-label gerovault-proposal__label">{{ $t('gerovault.proposals.memoLabel') }}</span>
          {{ displayLabel(detail.memo) }}
        </p>
      </section>

      <template v-if="review && progress">
        <SpendApprovalSheet
          :review="review"
          :network="ready.context.network"
          :payment-script-hash="ready.context.paymentScriptHash"
          :details="detailsVisible"
        />
        <SpendSignersCard :progress="progress" :details="detailsVisible" :self-label="selfLabel" />
      </template>

      <section v-if="detail.rejects.length > 0" class="glass-panel gerovault-proposal__panel" data-test="proposal-rejects">
        <h2 class="t-label gerovault-proposal__section-title">{{ $t('gerovault.proposals.rejects.title') }}</h2>
        <ul class="gerovault-proposal__rejects">
          <li v-for="item in detail.rejects" :key="item.credential" class="t-body-sm">
            {{ $t('gerovault.proposals.rejects.line', { name: ownerName(item.credential), reason: $t(rejectReasonKey(item.reason)) }) }}
          </li>
        </ul>
        <p class="t-caption gerovault-proposal__hint">{{ $t('gerovault.proposals.rejects.note') }}</p>
      </section>

      <!-- This wallet's signature. Shown while it is asked for, and afterwards as "you signed". -->
      <section v-if="bundle && (row.ownSigned || (row.canSign && !row.canSubmit))" class="glass-panel gerovault-proposal__panel" data-test="proposal-sign">
        <VaultSignPanel
          :support="support"
          :signed="row.ownSigned"
          :disabled="review?.status !== 'ready' || busy !== null"
          :busy="busy === 'sign'"
          :error="signError"
          :password-too="passwordToo"
          @sign="sign"
        />
        <GNote v-if="row.ownSigned && room && room.canPost === false" icon="mdi-information-outline" data-test="proposal-other-owner">
          {{ $t('gerovault.proposals.otherOwnerDevice') }}
        </GNote>
      </section>

      <!-- The actions, always in this order; the main one is last. -->
      <section class="glass-panel gerovault-proposal__panel" data-test="proposal-actions">
        <input
          ref="witnessInput"
          type="file"
          class="g-sr-only"
          accept=".json,application/json"
          multiple
          :aria-label="$t('gerovault.spend.collect.addButton')"
          data-test="witness-input"
          @change="addWitnessFiles"
        >
        <p class="t-caption gerovault-proposal__hint gerovault-proposal__feedback" role="status" aria-live="polite" data-test="proposal-feedback">{{ feedback }}</p>
        <GNote v-if="actionError" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="proposal-error">
          {{ actionError }}
          <span v-if="detailsVisible && actionDetail" class="g-mono gerovault-proposal__detail">{{ actionDetail }}</span>
        </GNote>
        <div class="gerovault-proposal__actions">
          <GButton v-if="bundle" tier="tertiary" data-test="save-bundle" @click="saveBundle()">
            <v-icon size="small" start aria-hidden="true">mdi-download</v-icon>{{ $t('gerovault.spend.share.saveBundle') }}
          </GButton>
          <GButton v-if="ownWitness" tier="tertiary" data-test="save-signature" @click="saveOwnSignature()">
            <v-icon size="small" start aria-hidden="true">mdi-download</v-icon>{{ $t('gerovault.spend.collect.saveSignature') }}
          </GButton>
          <GButton v-if="bundle && !row.closed && row.state !== 'submitted'" tier="tertiary" :disabled="busy !== null" data-test="add-signatures" @click="witnessInput?.click()">
            <v-icon size="small" start aria-hidden="true">mdi-file-upload-outline</v-icon>{{ $t('gerovault.spend.collect.addButton') }}
          </GButton>
          <span class="gerovault-proposal__spacer"></span>
          <GButton v-if="canCancel" tier="secondary" :disabled="busy !== null" data-test="cancel-proposal" @click="openDecision('cancel')">
            {{ $t('gerovault.proposals.cancel.action') }}
          </GButton>
          <GButton v-if="canReject" tier="secondary" :disabled="busy !== null" data-test="reject-proposal" @click="openDecision('reject')">
            {{ $t('gerovault.proposals.reject.action') }}
          </GButton>
          <GButton
            v-if="row.canSubmit"
            tier="primary"
            :disabled="review?.status !== 'ready' || (busy !== null && busy !== 'submit')"
            :loading="busy === 'submit'"
            data-test="submit-proposal"
            @click="submit()"
          >
            {{ $t('gerovault.spend.collect.submit') }}
          </GButton>
        </div>
      </section>
    </template>

    <ProposalDecisionDialog
      v-if="decision"
      :is-open="decision !== null"
      :mode="decision"
      :suggested="suggested"
      :busy="busy === 'decision'"
      :problem="decisionError"
      @close="closeDecision()"
      @decide="decide"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { TX_SUBMIT_UNCONFIRMED_MESSAGE } from '@/chrome/config';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import DetailsToggle from '@/shared/components/DetailsToggle.vue';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useDetailsLayer } from '@/shared/composables/useDetailsLayer';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import type { RejectReason } from '@/shared/gerovault/proposals/constants';
import type { UnsignedTxBundle } from '@/modules/gerovault/contracts';
import { GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { bundleFileName, parseUnsignedBundle, transactionIdOf } from '@/modules/gerovault/spend/bundle';
import { MAX_WITNESS_FILE_BYTES } from '@/modules/gerovault/spend/constants';
import { needsPasswordToo, ownLabelOf, participantName, unavailableKey } from '@/modules/gerovault/spend/display';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { readTextFile, saveTextFile } from '@/modules/gerovault/spend/files';
import { reviewBundle, type SpendReview } from '@/modules/gerovault/spend/review';
import { signerSupport } from '@/modules/gerovault/spend/signer';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { participantByCredential } from '@/modules/gerovault/spend/vaultSpendContext';
import {
  addSignature,
  assembleTransaction,
  emptyCollection,
  parseWitnessFile,
  signingProgress,
  verifyWitnessFile,
  witnessFileName,
  type SignatureCollection,
} from '@/modules/gerovault/spend/witnesses';
import SpendApprovalSheet from '@/modules/gerovault/spend/components/SpendApprovalSheet.vue';
import SpendSignersCard from '@/modules/gerovault/spend/components/SpendSignersCard.vue';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import ProposalDecisionDialog from '@/modules/gerovault/proposals/ProposalDecisionDialog.vue';
import { ProposalClientError, useProposalClient, type ProposalDetail, type RoomView } from '@/modules/gerovault/proposals/proposalClient';
import {
  noRoomKey,
  proposalErrorText,
  proposalRow,
  rejectReasonKey,
  stateKey,
  stateTone,
  suggestedRejectReason,
  type VaultChainFacts,
} from '@/modules/gerovault/proposals/proposalModel';
import { PROPOSAL_POLL_MS, PROPOSAL_UPLOAD_POLL_MS, SUBMITTED_CHAIN_POLL_MS, useProposalPush } from '@/modules/gerovault/proposals/useVaultProposals';
import { useVaultChainTick } from '@/modules/gerovault/detail/context';
import { TIP_SETTLE_MS } from '@/modules/gerovault/detail/useVaultChain';

defineOptions({ name: 'GerovaultProposal' });

const route = useRoute();
const { t } = useTranslation();
const client = useProposalClient();
const vaultId = computed(() => String(route.params['vaultId'] ?? ''));
const proposalId = computed(() => String(route.params['proposalId'] ?? ''));
const { load, wallet, walletId, currentSlot } = useVaultSpend(vaultId);
const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.spend');

const ready = computed(() => (load.value.status === 'ready' ? load.value : null));
const support = computed(() => signerSupport(wallet.value));
const describe = (error: unknown) => proposalErrorText(error, t);

// What the background holds for this proposal ---------------------------------------------------
const phase = ref<'loading' | 'ready' | 'missing' | 'failed'>('loading');
const detail = shallowRef<ProposalDetail | null>(null);
const room = shallowRef<RoomView | null>(null);
const nowMs = ref(Date.now());

let generation = 0;
async function refresh(pull = true): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  if (!current || id === null) return;
  const mine = ++generation;
  try {
    const listing = pull ? await client.sync(id, current.context.vaultId) : await client.list(id, current.context.vaultId);
    if (mine !== generation) return;
    room.value = listing.room;
    if (!listing.room.available) {
      detail.value = null;
      phase.value = 'missing';
      return;
    }
    const next = await client.get(id, current.context.vaultId, proposalId.value);
    if (mine !== generation) return;
    detail.value = next;
    phase.value = 'ready';
  } catch (error) {
    if (mine !== generation) return;
    const code = error instanceof ProposalClientError ? error.code : '';
    if (code === 'NOT_FOUND' || code === 'INVALID_INPUT' || code === 'NO_ROOM') {
      detail.value = null;
      phase.value = 'missing';
    } else if (!detail.value) {
      phase.value = 'failed';
    }
  }
}

// The bundle, read exactly as a bundle file, and the sheet computed from it ------------------------
const bundle = computed<UnsignedTxBundle | null>(() => {
  const text = detail.value?.bundleText;
  if (!text) return null;
  try {
    return parseUnsignedBundle(text);
  } catch {
    return null;
  }
});
const review = ref<SpendReview | null>(null);
const collection = shallowRef<SignatureCollection | null>(null);
const progress = computed(() => (collection.value && ready.value ? signingProgress(collection.value, ready.value.context) : null));

async function refreshReview(): Promise<void> {
  const current = ready.value;
  const active = bundle.value;
  review.value = current && active
    ? await reviewBundle(active, current.context, { currentSlot: currentSlot.value, knownVaults: current.knownVaults })
    : null;
}

/** The witness files the background holds, verified again here before they count on this screen. */
async function refreshCollection(): Promise<void> {
  const current = ready.value;
  const active = bundle.value;
  if (!current || !active || !detail.value) {
    collection.value = null;
    return;
  }
  let next = emptyCollection(active);
  for (const file of detail.value.witnessFiles) {
    try {
      next = addSignature(next, await verifyWitnessFile(parseWitnessFile(file.text), active, current.context)).collection;
    } catch {
      // A file that does not verify here does not count here.
    }
  }
  collection.value = next;
}

// The chain: are the inputs still in the vault, is the transaction on chain ------------------------
const chain = shallowRef<VaultChainFacts>({});
let chainGeneration = 0;
let lastChainCheck = 0;
async function refreshChain(): Promise<void> {
  const current = ready.value;
  const txId = detail.value?.txId;
  if (!current) return;
  const mine = ++chainGeneration;
  lastChainCheck = Date.now();
  const facts: { utxoRefs?: ReadonlySet<string>; confirmed?: ReadonlySet<string> } = {};
  try {
    const utxos = await current.reader.utxos(current.context.baseAddress);
    facts.utxoRefs = new Set(utxos.map(([input]) => `${String(input.txId)}#${input.index}`));
  } catch {
    // Not known.
  }
  if (txId) {
    try {
      const cbor = (await current.reader.txCbor([txId])).get(txId);
      facts.confirmed = new Set(typeof cbor === 'string' && transactionIdOf(cbor.toLowerCase()) === txId ? [txId] : []);
    } catch {
      // Not known.
    }
  }
  // An older read that answers late does not replace a newer one.
  if (mine !== chainGeneration) return;
  chain.value = facts;
}

const row = computed(() => (detail.value && ready.value ? proposalRow(detail.value, ready.value.context, nowMs.value, chain.value) : null));

const explorerNetwork = computed(() => {
  const network = ready.value?.context.network ?? '';
  return network.charAt(0).toUpperCase() + network.slice(1);
});

const selfLabel = computed(() => ownLabelOf(ready.value?.record));

function ownerName(credential: string): string {
  const context = ready.value?.context;
  const participant = context ? participantByCredential(context, credential) : undefined;
  const index = context ? context.owners.indexOf(credential) : -1;
  const fallback = t('gerovault.spend.signers.owner', { n: index + 1 });
  if (!participant) return fallback;
  const name = participantName(participant.self && participant.label === undefined && selfLabel.value !== undefined ? { label: selfLabel.value } : participant, fallback);
  return participant.self ? t('gerovault.spend.signers.you', { name }) : name;
}
const proposerName = computed(() => (detail.value?.proposer ? ownerName(detail.value.proposer) : ''));

interface Banner { key: string; values?: Record<string, unknown>; tone?: 'warning' | 'error' | 'success'; icon: string; explorer?: boolean }
const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const banner = computed<Banner | null>(() => {
  const current = row.value;
  const view = detail.value;
  if (!current || !view) return null;
  const time = view.expiresAt !== undefined ? formatter.format(new Date(view.expiresAt * 1000)) : '';
  if (view.uploadFailed) return { key: 'gerovault.proposals.banner.uploadFailed', tone: 'error', icon: 'mdi-cloud-off-outline' };
  if (view.unsent > 0) {
    // "It continues by itself" only when it can: not while gero-sync has rooms switched off or cannot be reached.
    return room.value?.syncError && room.value.syncError !== 'rate_limited'
      ? { key: 'gerovault.proposals.banner.notSent', values: { count: view.unsent }, tone: 'warning', icon: 'mdi-cloud-off-outline' }
      : { key: 'gerovault.proposals.banner.sending', values: { count: view.unsent }, icon: 'mdi-cloud-upload-outline' };
  }
  // An owner said it was sent and the chain does not hold it: said so, and it can be sent again.
  if (view.submitted && (current.state === 'ready' || current.state === 'collecting')) {
    return { key: 'gerovault.proposals.banner.submittedUnseen', tone: 'warning', icon: 'mdi-alert-outline' };
  }
  switch (current.state) {
    case 'receiving': return { key: 'gerovault.proposals.banner.receiving', values: { have: view.chunks.have, of: view.chunks.of }, icon: 'mdi-progress-download' };
    case 'invalid': return { key: 'gerovault.proposals.banner.invalid', values: { code: view.code ?? '' }, tone: 'error', icon: 'mdi-alert-outline' };
    case 'conflict': return { key: 'gerovault.proposals.banner.conflict', tone: 'error', icon: 'mdi-alert-outline' };
    case 'cancelled': return { key: 'gerovault.proposals.banner.cancelled', values: { time }, icon: 'mdi-hand-back-left-outline' };
    case 'expired': return { key: 'gerovault.proposals.banner.expired', values: { time }, icon: 'mdi-timer-off-outline' };
    case 'stale': return { key: 'gerovault.proposals.banner.stale', icon: 'mdi-timer-off-outline' };
    case 'submitted': return { key: 'gerovault.proposals.banner.submitted', icon: 'mdi-timer-sand' };
    case 'confirmed': return { key: 'gerovault.proposals.banner.confirmed', tone: 'success', icon: 'mdi-check-circle-outline', explorer: true };
    case 'ready': return { key: 'gerovault.proposals.banner.ready', icon: 'mdi-check-circle-outline' };
    default: return null;
  }
});

// Actions --------------------------------------------------------------------------------------
const busy = ref<null | 'sign' | 'submit' | 'decision' | 'files'>(null);
const signError = ref<string | null>(null);
/** A PassKey wallet that also set a spending password: the background said so, and the panel then asks for it. */
const passwordToo = ref(false);
const actionError = ref<string | null>(null);
const actionDetail = ref<string | null>(null);
const feedback = ref('');
const witnessInput = ref<HTMLInputElement | null>(null);

const ownWitness = computed(() => {
  const credential = ready.value?.context.self.credential;
  return detail.value?.witnessFiles.find(w => w.credential === credential) ?? null;
});
/** Reject and Cancel speak for the owner this device is linked under: offered to that owner's wallet only. */
const speaksHere = computed(() => room.value?.canPost === true);
const canReject = computed(() => !!row.value && speaksHere.value && !row.value.closed && !row.value.ownRejected && row.value.state !== 'submitted' && row.value.state !== 'receiving');
const canCancel = computed(() => {
  const current = row.value;
  const view = detail.value;
  return !!current && !!view && speaksHere.value && !current.closed && current.state !== 'submitted' && current.state !== 'receiving'
    && view.proposer === ready.value?.context.self.credential;
});

function clearMessages(): void {
  signError.value = null;
  actionError.value = null;
  actionDetail.value = null;
  feedback.value = '';
}

/** `rootKeyBytes`: a PassKey wallet's root key, opened by its PassKey in this page. Wiped here whatever happens. */
async function sign(password: string, rootKeyBytes?: Uint8Array): Promise<void> {
  const keyBytes = rootKeyBytes ? Array.from(rootKeyBytes) : undefined;
  rootKeyBytes?.fill(0);
  try {
    const current = ready.value;
    const id = walletId.value;
    if (!current || id === null || busy.value || review.value?.status !== 'ready' || !review.value.txId) return;
    busy.value = 'sign';
    clearMessages();
    try {
      // Signed in the background worker, which posts the signature to the room. The request names
      // the transaction this sheet showed; the worker signs only its own copy of that one.
      detail.value = await client.sign(id, current.context.vaultId, proposalId.value, review.value.txId, {
        ...(password ? { password } : {}),
        ...(keyBytes ? { privateKeyBytes: keyBytes } : {}),
      });
    } catch (error) {
      passwordToo.value = passwordToo.value || needsPasswordToo(error);
      signError.value = needsPasswordToo(error) ? t('gerovault.spend.sign.passkeyPasswordToo') : describe(error);
    } finally {
      busy.value = null;
    }
  } finally {
    keyBytes?.fill(0);
  }
}

function saveBundle(): void {
  const active = bundle.value;
  if (active && detail.value?.bundleText) saveTextFile(bundleFileName(active), detail.value.bundleText);
}

function saveOwnSignature(): void {
  const own = ownWitness.value;
  if (!own) return;
  try {
    saveTextFile(witnessFileName(parseWitnessFile(own.text)), own.text);
  } catch {
    // Verified by the background before it was kept; nothing to save if it no longer reads.
  }
}

async function addWitnessFiles(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';
  const current = ready.value;
  const id = walletId.value;
  if (!current || id === null || files.length === 0 || busy.value) return;
  busy.value = 'files';
  clearMessages();
  let added = 0;
  try {
    for (const file of files) {
      try {
        const text = await readTextFile(file, MAX_WITNESS_FILE_BYTES);
        if (text === null) throw new VaultSpendError('WITNESS_INVALID', 'Too large', 'malformed');
        const before = detail.value?.signed.length ?? 0;
        detail.value = await client.addWitness(id, current.context.vaultId, proposalId.value, text);
        if (detail.value.signed.length > before) added++;
      } catch (error) {
        actionError.value = t('gerovault.spend.collect.refused', { file: file.name, reason: describe(error) });
      }
    }
    feedback.value = t('gerovault.proposals.filesAdded', { count: added });
  } finally {
    busy.value = null;
  }
}

async function submit(): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  const active = bundle.value;
  if (!current || id === null || !active || busy.value) return;
  busy.value = 'submit';
  clearMessages();
  try {
    // The sheet and the signatures are computed again first: an expired proposal is not submitted.
    await Promise.all([refreshReview(), refreshCollection()]);
    if (review.value?.status !== 'ready' || !collection.value) return;
    const txCbor = assembleTransaction(active, current.context, collection.value);
    await current.reader.submit(txCbor);
    try {
      detail.value = await client.markSubmitted(id, current.context.vaultId, proposalId.value);
    } catch {
      // The transaction went out, but the worker did not record it, so no note was queued for the
      // other owners: their devices learn it from the chain. What this device holds is shown again.
      await refresh(false);
    }
    void refreshChain();
  } catch (error) {
    if (error instanceof VaultSpendError || error instanceof ProposalClientError) {
      actionError.value = describe(error);
    } else if (error instanceof Error && error.message === TX_SUBMIT_UNCONFIRMED_MESSAGE) {
      // The broadcast may have worked: say so rather than invite a second submission blindly.
      actionError.value = t('gerovault.spend.error.submitUnconfirmed');
    } else {
      actionError.value = t('gerovault.spend.error.submit');
      actionDetail.value = error instanceof Error ? error.message : null;
    }
  } finally {
    busy.value = null;
  }
}

// Reject, with a reason; Cancel, as a request to stop ------------------------------------------------
const decision = ref<null | 'reject' | 'cancel'>(null);
const decisionError = ref<string | null>(null);
const suggested = computed<RejectReason>(() => suggestedRejectReason(review.value, row.value?.state ?? 'collecting'));

function openDecision(mode: 'reject' | 'cancel'): void {
  decisionError.value = null;
  decision.value = mode;
}
function closeDecision(): void {
  if (busy.value !== 'decision') decision.value = null;
}
async function decide(reason: RejectReason | null): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  const mode = decision.value;
  if (!current || id === null || !mode || busy.value) return;
  busy.value = 'decision';
  decisionError.value = null;
  try {
    detail.value = mode === 'reject' && reason
      ? await client.reject(id, current.context.vaultId, proposalId.value, reason)
      : await client.cancel(id, current.context.vaultId, proposalId.value);
    decision.value = null;
  } catch (error) {
    decisionError.value = describe(error);
  } finally {
    busy.value = null;
  }
}

watch([ready, proposalId], ([current]) => {
  detail.value = null;
  phase.value = 'loading';
  if (current) void refresh();
}, { immediate: true });
watch([bundle, currentSlot, ready], () => { void refreshReview(); }, { immediate: true });
watch([detail, ready], () => {
  void refreshCollection();
  void refreshChain();
}, { immediate: true });

useProposalPush(() => { void refresh(); });
// Without a push the room is read again every minute, and every 15 seconds while this device's own
// upload is still going (gero-sync paces a large proposal; the worker resumes it by itself).
let lastPull = Date.now();
const timer = setInterval(() => {
  nowMs.value = Date.now();
  // Sent and not seen on chain yet: look again every 15 seconds, apart from the room's own pace.
  if (row.value?.state === 'submitted' && Date.now() - lastChainCheck >= SUBMITTED_CHAIN_POLL_MS) void refreshChain();
  const due = (detail.value?.unsent ?? 0) > 0 ? PROPOSAL_UPLOAD_POLL_MS : PROPOSAL_POLL_MS;
  if (phase.value === 'ready' && busy.value === null && Date.now() - lastPull >= due) {
    lastPull = Date.now();
    void refresh();
  }
}, 5000);
// A new block: read the chain again a moment later (Nexus indexes it a little after the tip moves),
// whatever the room did. The vault's address is not in the wallet's own Gero Sync subscription.
const chainTick = useVaultChainTick();
let settle: ReturnType<typeof setTimeout> | undefined;
watch(chainTick, (next, previous) => {
  if (!next || next === previous || previous === undefined) return;
  clearTimeout(settle);
  settle = setTimeout(() => { settle = undefined; void refreshChain(); }, TIP_SETTLE_MS);
});
if (getCurrentScope()) onScopeDispose(() => { clearInterval(timer); clearTimeout(settle); });
</script>

<style scoped>
.gerovault-proposal {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
  max-width: var(--g-content-max);
}
.gerovault-proposal__header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--g-s-4);
}
.gerovault-proposal__heading {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
  min-width: 0;
}
.gerovault-proposal__title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
.gerovault-proposal__title h1,
.gerovault-proposal__vault-name,
.gerovault-proposal__section-title,
.gerovault-proposal__line,
.gerovault-proposal__hint {
  margin: 0;
}
.gerovault-proposal__vault-name,
.gerovault-proposal__line {
  overflow-wrap: anywhere;
}
.gerovault-proposal__panel {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
}
.gerovault-proposal__about {
  gap: var(--g-s-2);
}
.gerovault-proposal__label {
  margin-inline-end: var(--g-s-2);
  color: var(--g-text-2);
}
.gerovault-proposal__hint {
  color: var(--g-text-2);
}
.gerovault-proposal__feedback {
  min-height: 1lh;
}
.gerovault-proposal__rejects {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.gerovault-proposal__detail {
  display: block;
  overflow-wrap: anywhere;
}
.gerovault-proposal__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-2);
}
.gerovault-proposal__spacer {
  flex: 1;
}
.gerovault-proposal__chip {
  padding: 0 var(--g-s-2);
  color: var(--g-text-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
}
.gerovault-proposal__chip--warning {
  color: var(--g-warning);
  background: var(--g-warning-fill);
  border-color: var(--g-warning-line);
}
.gerovault-proposal__chip--success {
  color: var(--g-success);
  background: var(--g-success-fill);
  border-color: var(--g-success-line);
}
.gerovault-proposal__chip--error {
  color: var(--g-error);
  background: var(--g-error-fill);
  border-color: var(--g-error-line);
}
</style>
