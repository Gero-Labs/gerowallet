<template>
  <!-- "Sign proposal", as the design canvas draws it: over the vault screen, one size whatever it
       shows, the body scrolling inside and the actions fixed at the foot. A proposal that is not to
       be signed (sent, closed, still arriving) opens in the same dialog, read-only. -->
  <BaseDialog
    :is-open="true"
    size="lg"
    :min-height="0"
    :title="$t(signable ? 'gerovault.proposals.dialog.title' : 'gerovault.proposals.title')"
    :persistent="busy !== null"
    @close="emit('close')"
  >
    <template #meta>
      <!-- Two lines whose room is kept from the first render: the note and the vault on one clamped
           line (the note is whole in the body), then the state and the Details switch. -->
      <div class="proposal-dialog__meta">
        <p class="t-body-sm proposal-dialog__subtitle" data-test="proposal-subtitle">{{ subtitle }}</p>
        <div class="proposal-dialog__meta-row">
          <StateChip v-if="row" :tone="stateTone(row.state)" data-test="proposal-state">{{ $t(stateKey(row.state)) }}</StateChip>
          <DetailsToggle v-if="ready" v-model="detailsOn" class="proposal-dialog__details" :peeking="peeking" />
        </div>
      </div>
    </template>

    <div class="proposal-dialog" data-test="proposal-dialog">
      <div class="proposal-dialog__body">
        <EmptyState v-if="load.status === 'loading' || (ready && phase === 'loading')" icon="mdi-file-sign" :message="$t('gerovault.spend.loading')" />
        <div v-else-if="load.status === 'unavailable'" data-test="proposal-unavailable">
          <EmptyState icon="mdi-file-sign" :message="$t(unavailableKey(load.reason, 'gerovault.spend.importSignatures.unavailable'))" />
        </div>
        <ErrorState v-else-if="phase === 'failed'" :message="$t('gerovault.proposals.loadFailed')" retryable @retry="refresh()" />
        <div v-else-if="phase === 'missing'" data-test="proposal-missing">
          <EmptyState icon="mdi-file-question-outline" :message="$t(room && !room.available ? noRoomKey(room.reason) : 'gerovault.proposals.error.notFound')" />
        </div>

        <template v-else-if="ready && detail && row">
          <!-- Where it stands, in words. One note at most. -->
          <GNote v-if="banner" :tone="banner.tone" :icon="banner.icon" role="status" data-test="proposal-banner">
            {{ $t(banner.key, banner.values) }}
            <ExplorerLink v-if="banner.explorer && detail.txId" type="tx" :id="detail.txId" x-small :network="explorerNetwork" />
            <!-- On chain: its row in the vault's History, with what it moved as this device read it. -->
            <router-link v-if="banner.explorer && detail.txId" class="proposal-dialog__history" :to="historyTo" data-test="proposal-history-link">
              {{ $t('gerovault.history.viewInHistory') }}
            </router-link>
          </GNote>

          <div v-if="proposerName || memoText || detail.preparedBy || detail.reference" class="proposal-dialog__about">
            <p v-if="proposerName" class="t-body-sm proposal-dialog__line" data-test="proposal-about">
              {{ $t('gerovault.proposals.proposedBy', { name: proposerName }) }}
            </p>
            <!-- Prepared by a proposer device (GV-111): it signed nothing, and the role is the apps' rule, not the chain's. -->
            <template v-if="detail.preparedBy">
              <p class="t-body-sm proposal-dialog__line" data-test="proposal-prepared-by">
                {{ $t('gerovault.proposals.preparedBy', { name: displayLabel(detail.preparedBy.label) }) }}
              </p>
              <p class="t-caption proposal-dialog__hint" data-test="proposal-proposer-note">
                {{ $t(detail.preparedBy.standing === 'bound' ? 'gerovault.proposals.proposerNote' : 'gerovault.proposals.proposerGone') }}
              </p>
            </template>
            <!-- The proposer's note, whole: a claim by a co-owner, shown as text only. -->
            <p v-if="memoText" class="t-body-sm proposal-dialog__line" data-test="proposal-note">
              <span class="proposal-dialog__label">{{ $t('gerovault.proposals.memoLabel') }}</span> {{ memoText }}
            </p>
            <!-- The proposer's reference (GV-114): their text, never a verified fact. -->
            <p v-if="detail.reference" class="t-body-sm proposal-dialog__line" data-test="proposal-reference">
              <span class="proposal-dialog__label">{{ $t('gerovault.proposals.referenceLabel') }}</span> {{ displayLabel(detail.reference) }}
            </p>
          </div>

          <!-- What this proposal does to the vault's other proposals, read from their inputs here. -->
          <GNote v-if="inputsNote" :tone="inputsNote.tone" :icon="inputsNote.icon" data-test="proposal-inputs-note">
            {{ $t(inputsNote.key, { names: inputsNote.names }) }}
          </GNote>

          <template v-if="review && progress">
            <!-- What this device worked out by itself, above the sheet: green when every input is proven, red when it refuses. -->
            <p
              class="t-caption proposal-dialog__strip"
              :class="{ 'proposal-dialog__strip--blocked': review.status === 'refused' }"
              role="status"
              data-test="proposal-resolved"
            >
              <v-icon size="14" aria-hidden="true">{{ review.status === 'refused' ? 'mdi-alert-outline' : 'mdi-check' }}</v-icon>
              <span>{{ review.status === 'ready' ? $t('gerovault.spend.sheet.proven', { count: review.inputCount }) : $t('gerovault.proposals.dialog.blocked') }}</span>
            </p>
            <SpendApprovalSheet
              :address-book="addressBook"
              nested
              :review="review"
              :network="ready.context.network"
              :payment-script-hash="ready.context.paymentScriptHash"
              :details="detailsVisible"
              :backup-open-since-ms="backupOpenSinceMs"
              :hints="detail?.hints"
              @handles-blocked="handlesBlocked = $event"
            />
            <SpendSignersCard nested :progress="progress" :details="detailsVisible" :self-label="selfLabel" :self-can-sign="canSignHere" />
          </template>

          <!-- A closed request's record (GV-112): its working data is gone, so who signed is read from the record. -->
          <section v-if="detail.archived" class="proposal-dialog__record" data-test="proposal-record">
            <p class="t-body-sm proposal-dialog__line" data-test="proposal-record-signers">
              {{ detail.signed.length > 0 ? $t('gerovault.proposals.record.signers', { names: detail.signed.map(ownerName).join(', ') }) : $t('gerovault.proposals.record.noSigners') }}
            </p>
            <p class="t-caption proposal-dialog__hint">{{ $t('gerovault.proposals.record.note') }}</p>
          </section>

          <!-- This wallet's signature is asked for, and this kind of wallet cannot sign for a vault here yet: said so, no control. -->
          <div v-if="cannotSignHere" data-test="proposal-cannot-sign">
            <VaultSignPanel :support="support" />
          </div>

          <section v-if="detail.rejects.length > 0" class="proposal-dialog__rejects" data-test="proposal-rejects">
            <h3 class="t-label proposal-dialog__line">{{ $t('gerovault.proposals.rejects.title') }}</h3>
            <ul class="proposal-dialog__list">
              <li v-for="item in detail.rejects" :key="item.credential" class="t-body-sm">
                {{ $t('gerovault.proposals.rejects.line', { name: ownerName(item.credential), reason: $t(rejectReasonKey(item.reason)) }) }}
              </li>
            </ul>
            <p class="t-caption proposal-dialog__hint">{{ $t('gerovault.proposals.rejects.note') }}</p>
          </section>

          <GNote v-if="row.ownSigned && room && room.canPost === false" icon="mdi-information-outline" data-test="proposal-other-owner">
            {{ $t('gerovault.proposals.otherOwnerDevice') }}
          </GNote>

          <!-- The signing file stays the second way: save the transaction or a signature, add a co-owner's file. -->
          <div class="proposal-dialog__files" data-test="proposal-files">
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
            <GButton v-if="bundle" tier="tertiary" compact data-test="save-bundle" @click="saveBundle()">
              <v-icon size="small" start aria-hidden="true">mdi-download</v-icon>{{ $t('gerovault.spend.share.saveBundle') }}
            </GButton>
            <GButton v-if="ownWitness" tier="tertiary" compact data-test="save-signature" @click="saveOwnSignature()">
              <v-icon size="small" start aria-hidden="true">mdi-download</v-icon>{{ $t('gerovault.spend.collect.saveSignature') }}
            </GButton>
            <GButton v-if="bundle && !row.closed && row.state !== 'submitted'" tier="tertiary" compact :disabled="busy !== null" data-test="add-signatures" @click="witnessInput?.click()">
              <v-icon size="small" start aria-hidden="true">mdi-file-upload-outline</v-icon>{{ $t('gerovault.spend.collect.addButton') }}
            </GButton>
          </div>
        </template>
      </div>

      <!-- The foot: the same three lines in every state, so nothing moves when a message shows. -->
      <div class="proposal-dialog__foot">
        <p class="t-body-sm proposal-dialog__expiry" data-test="proposal-expiry">
          <template v-if="left">
            <v-icon size="16" aria-hidden="true" :color="left.near ? 'var(--g-warning)' : 'var(--g-text-2)'">mdi-clock-outline</v-icon>
            {{ $t('gerovault.proposals.dialog.expiresIn') }}
            <span class="g-mono" :class="{ 'proposal-dialog__near': left.near }">{{ leftText }}</span>
            <InfoTooltip :label="$t('gerovault.proposals.dialog.validityLabel')" :text="$t('gerovault.proposals.dialog.validity', { time: expiryText })" location="top" />
          </template>
          <template v-else-if="detail?.expiresAt !== undefined">{{ $t('gerovault.proposals.row.expired', { time: expiryText }) }}</template>
          <!-- Details: the validity window itself, at the right of the same line. -->
          <span v-if="detailsVisible && windowText" class="t-caption g-mono proposal-dialog__window" data-test="proposal-window">{{ windowText }}</span>
        </p>
        <p class="t-caption proposal-dialog__message" :class="{ 'proposal-dialog__message--error': !!(signError || actionError) }" role="status" aria-live="polite" data-test="proposal-message">
          {{ signError || actionError || feedback }}
          <span v-if="detailsVisible && actionDetail" class="g-mono">{{ actionDetail }}</span>
        </p>
        <div class="proposal-dialog__actions">
          <GButton v-if="canReject" tier="destructive" :disabled="busy !== null" data-test="reject-proposal" @click="openDecision('reject')">
            {{ $t('gerovault.proposals.reject.action') }}
          </GButton>
          <GButton v-if="canCancel" tier="secondary" :disabled="busy !== null" data-test="cancel-proposal" @click="openDecision('cancel')">
            {{ $t('gerovault.proposals.cancel.action') }}
          </GButton>
          <!-- Cancel asks devices to stop; this makes the signed transaction impossible, as a new vault proposal. -->
          <GButton v-if="revocable" tier="secondary" :loading="busy === 'revoke'" :disabled="busy !== null && busy !== 'revoke'" data-test="revoke-proposal" @click="revoke()">
            {{ $t('gerovault.proposals.revoke.action') }}
          </GButton>
          <span class="proposal-dialog__spacer"></span>
          <div v-if="showSign && row" class="proposal-dialog__sign" data-test="proposal-sign">
            <VaultSignPanel
              inline
              :support="support"
              :vault-id="ready?.context.vaultId"
              :body-cbor="bundle?.bodyCbor"
              :disabled="review?.status !== 'ready' || busy !== null || handlesBlocked"
              :busy="busy === 'sign'"
              :password-too="passwordToo"
              @sign="sign"
              @failed="signFailed"
            />
          </div>
          <!-- The sheet refuses: nothing is signed here. Reading the room and the chain again is the way on. -->
          <GButton v-if="blocked" tier="primary" :loading="busy === 'check'" :disabled="busy !== null && busy !== 'check'" data-test="check-again" @click="checkAgain()">
            {{ $t('gerovault.proposals.dialog.checkAgain') }}
          </GButton>
          <GButton
            v-else-if="row?.canSubmit"
            tier="primary"
            :disabled="review?.status !== 'ready' || (busy !== null && busy !== 'submit')"
            :loading="busy === 'submit'"
            data-test="submit-proposal"
            @click="submit()"
          >
            {{ $t('gerovault.spend.collect.submit') }}
          </GButton>
          <GButton v-else-if="row && rowAction(row, canSignHere) === 'rebuild'" tier="primary" :to="rebuildTo" data-test="rebuild-proposal">
            {{ $t('gerovault.proposals.action.rebuild') }}
          </GButton>
          <GButton v-else-if="!showSign" tier="secondary" data-test="close-proposal" @click="emit('close')">{{ $t('common.close') }}</GButton>
        </div>
      </div>
    </div>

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
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { useVaultAddressBook } from '@/modules/gerovault/addressBook/useVaultAddressBook';
import { useRoute, useRouter } from 'vue-router';
import { TX_SUBMIT_UNCONFIRMED_MESSAGE } from '@/chrome/config';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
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
import { GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { bundleFileName, createUnsignedBundle, parseUnsignedBundle, signingFileText, transactionIdOf } from '@/modules/gerovault/spend/bundle';
import { requestVaultWitnessFile } from '@/modules/gerovault/spend/signClient';
import { buildVaultRevoke } from '@/modules/gerovault/spend/buildRevoke';
import { spendSessionKey, startSpendSession } from '@/modules/gerovault/spend/spendSession';
import { MAX_WITNESS_FILE_BYTES } from '@/modules/gerovault/spend/constants';
import { needsPasswordToo, ownLabelOf, participantName, slotTimeMs, unavailableKey } from '@/modules/gerovault/spend/display';
import { VaultSpendError } from '@/modules/gerovault/spend/errors';
import { readTextFile, saveTextFile } from '@/modules/gerovault/spend/files';
import { reviewBundle, type SpendReview } from '@/modules/gerovault/spend/review';
import { signerSupport, signsVaultHere } from '@/modules/gerovault/spend/signer';
import { assertOwnLedgerCanSign } from '@/modules/gerovault/ledger/proposerCheck';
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
import { vaultBackupStatus } from '@/modules/gerovault/backup/backupCountdown';
import SpendSignersCard from '@/modules/gerovault/spend/components/SpendSignersCard.vue';
import VaultSignPanel from '@/modules/gerovault/spend/components/VaultSignPanel.vue';
import ProposalDecisionDialog from '@/modules/gerovault/proposals/ProposalDecisionDialog.vue';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import { useDecideQuery } from '@/modules/gerovault/proposals/useDecideQuery';
import { countdown, countdownText, rowAction } from '@/modules/gerovault/proposals/proposalDisplay';
import { canRevoke, liveInputs, liveSharing, movesNothing, proposalLabel, sharingInputs, spentBy } from '@/modules/gerovault/proposals/revokeModel';
import { ProposalClientError, useProposalClient, type ProposalDetail, type ProposalView, type RoomView } from '@/modules/gerovault/proposals/proposalClient';
import {
  chainFactsOf,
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
import { trackUsage, trackUsageOnce } from '@/services/usageCounters/trackUsage';

defineOptions({ name: 'ProposalDialog' });

/**
 * One proposal of a vault, opened over the vault screen: the approval sheet computed on this device,
 * who signed, and what this wallet can do with it. `changed` tells the inbox behind it to read again.
 */
const props = defineProps<{ vaultId: string; proposalId: string }>();
trackUsageOnce({ type: 'feature_open', subject: 'vault_sign' });
const emit = defineEmits<{ (e: 'close'): void; (e: 'changed'): void }>();
const { t } = useTranslation();
const client = useProposalClient();
const vaultId = computed(() => props.vaultId);
const proposalId = computed(() => props.proposalId);
const { load, wallet, walletId, currentSlot, protocolParameters } = useVaultSpend(vaultId);
const router = useRouter();
const { enabled: detailsOn, peeking, visible: detailsVisible } = useDetailsLayer('gerovault.spend');

const ready = computed(() => (load.value.status === 'ready' ? load.value : null));
const support = computed(() => signerSupport(wallet.value));
/** A recovery-phrase, PassKey, Ledger or Trezor wallet signs for a vault here; Keystone, Google or watch wallets do not yet. */
// A device bound as a proposer (GV-111) signs nothing, whatever the wallet: the worker refuses it too.
const canSignHere = computed(() => signsVaultHere(support.value) && room.value?.proposerDevice !== true);
const describe = (error: unknown) => proposalErrorText(error, t);

// What the background holds for this proposal ---------------------------------------------------
const phase = ref<'loading' | 'ready' | 'missing' | 'failed'>('loading');
const detail = shallowRef<ProposalDetail | null>(null);
/** A handle of this proposal points elsewhere now and the owner has not acknowledged it (GV-102). */
const handlesBlocked = ref(false);
const room = shallowRef<RoomView | null>(null);
/** The vault's shared address book (GV-33): names on the sheet, and a warning for a new destination. */
const addressBook = useVaultAddressBook(walletId, computed(() => ready.value?.context ?? null), {
  proposer: computed(() => detail.value?.proposer),
  version: computed(() => room.value?.syncedAt),
});
/** Every proposal of the vault this device holds, for what spends the same funds. */
const others = shallowRef<readonly ProposalView[]>([]);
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
    others.value = listing.proposals;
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
/**
 * Of the proposals spending the same funds, those whose transaction this device found on chain. Only
 * such a proposal is named as the one that spent them: a `submitted` frame is an owner's claim, and the
 * funds may have moved by another transaction (review finding).
 */
const sharersOnChain = shallowRef<readonly ProposalView[]>([]);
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
  // Its funds moved: which proposal sharing them is on chain, if any. Asked only then.
  let onChain: ProposalView[] = [];
  const view = detail.value;
  if (view && facts.utxoRefs && !(view.inputs ?? []).every(ref => (facts.utxoRefs as ReadonlySet<string>).has(`${ref.txId}#${ref.index}`))) {
    const sharers = sharingInputs(view, others.value).filter(other => typeof other.txId === 'string');
    if (sharers.length > 0) {
      try {
        const served = await current.reader.txCbor(sharers.map(other => other.txId as string));
        onChain = sharers.filter(other => {
          const cbor = served.get(other.txId as string);
          return typeof cbor === 'string' && transactionIdOf(cbor.toLowerCase()) === other.txId;
        });
      } catch {
        // Not known: nobody is named.
      }
    }
  }
  // An older read that answers late does not replace a newer one.
  if (mine !== chainGeneration) return;
  chain.value = facts;
  sharersOnChain.value = onChain;
}

const row = computed(() => (detail.value && ready.value ? proposalRow(detail.value, ready.value.context, nowMs.value, chain.value) : null));
const otherRows = computed(() => {
  const context = ready.value?.context;
  return context ? others.value.filter(view => view.proposalId !== proposalId.value).map(view => proposalRow(view, context, nowMs.value, chain.value)) : [];
});

interface InputsNote { key: string; names: string; tone?: 'warning'; icon: string }
/**
 * A revoke names what it ends: it moves nothing out of the vault and spends an input of live
 * proposals. Any other open proposal that shares an input warns that it would end them.
 */
const inputsNote = computed<InputsNote | null>(() => {
  const view = detail.value;
  const current = row.value;
  if (!view || !current || current.closed) return null;
  const sharing = liveSharing(view, otherRows.value);
  if (sharing.length === 0) return null;
  const names = sharing.map(other => proposalLabel(other.view)).join(', ');
  if (movesNothing(review.value)) return { key: 'gerovault.proposals.revoke.note', names, icon: 'mdi-link-variant-off' };
  return { key: sharing.length === 1 ? 'gerovault.proposals.shared.one' : 'gerovault.proposals.shared.many', names, tone: 'warning', icon: 'mdi-alert-outline' };
});

/** Its funds moved while it was still open, and not by itself: it can never go through, whatever was signed. */
const fundsMoved = computed(() => {
  const view = detail.value;
  return !!view && !!view.txId && chainFactsOf(view, chain.value).inputsUnspent === false && chain.value.confirmed?.has(view.txId) === false;
});


const explorerNetwork = computed(() => {
  const network = ready.value?.context.network ?? '';
  return network.charAt(0).toUpperCase() + network.slice(1);
});

const selfLabel = computed(() => ownLabelOf(ready.value?.record));
/** The vault's dated backup path, once open (GV-70): said on the approval sheet. */
const backupOpenSinceMs = computed(() => {
  const record = ready.value?.record;
  const status = record ? vaultBackupStatus(record, Date.now()) : undefined;
  return status?.countdown.phase === 'passed' ? status.countdown.opensAtMs : undefined;
});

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
/** The funds moved: by another proposal of the vault whose transaction is on chain, else some other way. */
function movedBanner(view: ProposalView): Banner {
  const by = spentBy(view, sharersOnChain.value);
  return by
    ? { key: 'gerovault.proposals.banner.spentBy', values: { name: proposalLabel(by) }, icon: 'mdi-link-variant-off' }
    : { key: 'gerovault.proposals.banner.spent', icon: 'mdi-link-variant-off' };
}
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
    case 'cancelled':
      if (fundsMoved.value) return movedBanner(view);
      return { key: 'gerovault.proposals.banner.cancelled', values: { time }, icon: 'mdi-hand-back-left-outline' };
    case 'expired': return { key: 'gerovault.proposals.banner.expired', values: { time }, icon: 'mdi-timer-off-outline' };
    case 'stale': return spentBy(view, sharersOnChain.value) ? movedBanner(view) : { key: 'gerovault.proposals.banner.stale', icon: 'mdi-timer-off-outline' };
    case 'submitted': return { key: 'gerovault.proposals.banner.submitted', icon: 'mdi-timer-sand' };
    case 'confirmed': return { key: 'gerovault.proposals.banner.confirmed', tone: 'success', icon: 'mdi-check-circle-outline', explorer: true };
    case 'ready': return { key: 'gerovault.proposals.banner.ready', icon: 'mdi-check-circle-outline' };
    default: return null;
  }
});

// Actions --------------------------------------------------------------------------------------
const busy = ref<null | 'sign' | 'submit' | 'decision' | 'files' | 'check' | 'revoke'>(null);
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

/** The PassKey did not confirm: said on the dialog's own message line, where every other failure is. */
function signFailed(text: string): void {
  actionError.value = null;
  actionDetail.value = null;
  feedback.value = '';
  signError.value = text;
}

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
      if (support.value === 'ledger' || support.value === 'keystone' || support.value === 'trezor') {
        // A Ledger (GV-106), Keystone (GV-108) or Trezor (GV-107) signs the bundle this sheet read,
        // through the worker's device entry; the worker checks the witness as this owner's own again
        // and posts it to the room as a signature.
        const active = bundle.value;
        // The proposal changed under the sheet: said, not signed (the sheet reads it again).
        if (!active || active.txId !== review.value.txId) throw new VaultSpendError('BUNDLE_INVALID', 'The sheet no longer shows this proposal');
        const file = await requestVaultWitnessFile({ walletId: id, vaultId: current.context.vaultId, bundle: active });
        detail.value = await client.sign(id, current.context.vaultId, proposalId.value, review.value.txId, { witnessFile: signingFileText(file) });
        return;
      }
      // Signed in the background worker, which posts the signature to the room. The request names
      // the transaction this sheet showed; the worker signs only its own copy of that one.
      detail.value = await client.sign(id, current.context.vaultId, proposalId.value, review.value.txId, {
        ...(password ? { password } : {}),
        ...(keyBytes ? { privateKeyBytes: keyBytes } : {}),
      });
      trackUsage({ type: 'feature_done', subject: 'vault_sign' });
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

// Revoke on chain (GV-27) -----------------------------------------------------------------------
/** Any owner may: it could still confirm, and its funds are all still in the vault. Not a revoke itself: it moves nothing, and not signing it is enough. */
const revocable = computed(() => !!row.value && !!ready.value && canRevoke(row.value, chain.value) && !movesNothing(review.value));

/**
 * Builds the revoke as a new vault proposal and opens it on the spend screen, where it is reviewed,
 * signed and sent to the other owners like any spend. Nothing is signed or sent here.
 */
async function revoke(): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  const view = detail.value;
  if (!current || id === null || !view?.inputs || busy.value) return;
  busy.value = 'revoke';
  clearMessages();
  try {
    if (!protocolParameters.value || currentSlot.value === null) throw new VaultSpendError('PARAMS_UNAVAILABLE', 'Not synced');
    const built = buildVaultRevoke({
      context: current.context,
      utxos: await current.reader.utxos(current.context.baseAddress),
      target: view.inputs,
      others: liveInputs(otherRows.value, view.proposalId),
      protocolParameters: protocolParameters.value,
      currentSlot: currentSlot.value,
    });
    const revokeBundle = await createUnsignedBundle(current.context, built, current.reader.txCbor);
    await assertOwnLedgerCanSign(wallet.value, current.context, [revokeBundle]);
    startSpendSession(spendSessionKey(id, current.context.vaultId), revokeBundle);
    await router.push({ name: GEROVAULT_SPEND_ROUTE, params: { vaultId: current.context.vaultId }, query: { revokes: view.proposalId } });
  } catch (error) {
    actionError.value = describe(error);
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
// Reject from the bell (GV-30, `?decide=reject`): the sheet loads, then its reasons open on top,
// once, and only where Reject is offered here anyway.
const route = useRoute();
useDecideQuery(route, query => router.replace({ query }), canReject, () => openDecision('reject'));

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

// The dialog's own frame: what it is called, when the proposal expires, and the one control at its foot.
/** This wallet's signature is what the proposal waits for. */
const awaitsOwn = computed(() => !!row.value && row.value.canSign && !row.value.canSubmit);
/** ...and this wallet can give it here: the dialog is "Sign proposal". Otherwise it is "Proposal", read-only. */
const signable = computed(() => awaitsOwn.value && canSignHere.value);
const showSign = computed(() => !!bundle.value && signable.value);
const cannotSignHere = computed(() => !!bundle.value && awaitsOwn.value && !canSignHere.value && !row.value?.ownRejected);
/** The sheet refuses the transaction: nothing is signed, and the way on is to read the room and the chain again. */
const blocked = computed(() => showSign.value && review.value?.status === 'refused');
const subtitle = computed(() => {
  const name = ready.value?.context.name;
  const vault = name !== undefined ? displayLabel(name) : t('gerovault.vault.title');
  const memo = detail.value?.memo;
  return memo ? `${displayLabel(memo)} \u00b7 ${vault}` : vault;
});
/** The proposer's note, whole, for the body. */
const memoText = computed(() => (detail.value?.memo ? displayLabel(detail.value.memo) : ''));
const left = computed(() => countdown(detail.value?.expiresAt, nowMs.value));
const leftText = computed(() => (left.value ? countdownText(left.value, t) : ''));
/** The validity window in absolute times, for the Details layer: from when (if the body says) and until when. */
const windowText = computed(() => {
  const until = detail.value?.expiresAt !== undefined ? formatter.format(new Date(detail.value.expiresAt * 1000)) : '';
  if (!until) return '';
  const current = review.value;
  const network = ready.value?.context.network;
  const fromMs = current?.status === 'ready' && current.invalidBefore !== null && network ? slotTimeMs(network, current.invalidBefore) : undefined;
  return fromMs !== undefined
    ? t('gerovault.proposals.dialog.windowFrom', { from: formatter.format(new Date(fromMs)), time: until })
    : t('gerovault.proposals.dialog.window', { time: until });
});
const expiryText = computed(() => (detail.value?.expiresAt !== undefined ? formatter.format(new Date(detail.value.expiresAt * 1000)) : ''));
/** The vault's History with this proposal's transaction open. */
const historyTo = computed(() => ({ name: GEROVAULT_TAB_ROUTES.history, params: { vaultId: vaultId.value }, query: { tx: detail.value?.txId ?? '' } }));
/** New proposal, pre-filled from this one. Nothing is signed by opening it. */
const rebuildTo = computed(() => ({ name: GEROVAULT_SPEND_ROUTE, params: { vaultId: vaultId.value }, query: { rebuild: proposalId.value } }));

async function checkAgain(): Promise<void> {
  if (busy.value) return;
  busy.value = 'check';
  clearMessages();
  try {
    await refresh();
    await Promise.all([refreshReview(), refreshChain()]);
  } finally {
    busy.value = null;
  }
}

// Whatever this dialog changed (a signature, a rejection, a cancel, a submission), the inbox behind it reads again.
const mark = computed(() => {
  const d = detail.value;
  return d ? [d.signed.length, d.rejects.length, d.cancelled, d.submitted, d.unsent, d.status].join(':') : null;
});
watch(mark, (next, previous) => {
  if (next !== null && previous !== null && next !== previous) emit('changed');
});
</script>

<style scoped>
.proposal-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  /* One size in every state; the body scrolls inside it, the foot stays where it is. */
  height: min(640px, calc(100vh - 240px));
  min-height: 0;
}
.proposal-dialog__meta {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
/* One line, always there: the vault's name is known at once, the note joins it when the proposal is read. */
.proposal-dialog__subtitle {
  min-height: 1lh;
  margin: 0;
  overflow: hidden;
  color: var(--g-text-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.proposal-dialog__meta-row {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  min-height: var(--g-s-6);
}
.proposal-dialog__details {
  margin-inline-start: auto;
}
.proposal-dialog__body {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-inline-end: var(--g-s-1);
}
.proposal-dialog__line,
.proposal-dialog__hint {
  margin: 0;
  overflow-wrap: anywhere;
}
.proposal-dialog__hint {
  color: var(--g-text-2);
}
.proposal-dialog__about {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-1) var(--g-s-5);
}
.proposal-dialog__label {
  color: var(--g-text-2);
}
.proposal-dialog__strip {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
  margin: 0;
  padding: var(--g-s-2) var(--g-s-3);
  color: var(--g-success);
  background: var(--g-success-fill);
  border: 1px solid var(--g-success-line);
  border-radius: var(--g-r-control);
}
.proposal-dialog__strip--blocked {
  color: var(--g-error);
  background: var(--g-error-fill);
  border-color: var(--g-error-line);
}
.proposal-dialog__history {
  margin-inline-start: var(--g-s-2);
  color: var(--g-accent);
}
.proposal-dialog__rejects,
.proposal-dialog__record {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.proposal-dialog__list {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  margin: 0;
  padding: 0;
  list-style: none;
}
.proposal-dialog__files {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.proposal-dialog__foot {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  flex: none;
  padding-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-1);
}
.proposal-dialog__expiry,
.proposal-dialog__message {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-height: 1lh;
  margin: 0;
  color: var(--g-text-2);
}
.proposal-dialog__message {
  min-height: 2lh;
  align-items: flex-start;
}
.proposal-dialog__message--error {
  color: var(--g-error);
}
.proposal-dialog__near {
  color: var(--g-warning);
}
.proposal-dialog__window {
  margin-inline-start: auto;
  text-align: end;
}
/* One line in every state: the buttons keep their width and their place, and the password field is what gives way. */
.proposal-dialog__actions {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: var(--g-s-2);
  min-height: var(--g-row-h-panel);
}
.proposal-dialog__actions > :not(.proposal-dialog__spacer):not(.proposal-dialog__sign) {
  flex: none;
}
.proposal-dialog__spacer {
  flex: 1 1 0;
  min-width: 0;
}
.proposal-dialog__sign {
  flex: 0 1 360px;
  min-width: 0;
}
</style>
