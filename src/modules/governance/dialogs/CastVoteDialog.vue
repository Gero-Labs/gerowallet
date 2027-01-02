<template>
  <BaseDialog
    :isOpen="isOpen"
    @close="resetState(); $emit('close')"
    :title="t(isAnswer ? 'governance.holderTitle' : 'governance.castVote')"
    icon="mdi-vote-outline"
    :loading="loading || building"
    :min-height="CAST_VOTE_HEIGHT"
    :height="CAST_VOTE_HEIGHT"
    :width="560"
    :subtitle="t(isAnswer ? 'governance.holderSubtitle' : 'governance.castVoteSubtitle')"
    :persistent="false"
  >
    <v-card-text class="px-4 pt-2 pb-3 cast-vote" style="z-index: 1">
      <!-- A vote for one of these actions is already in flight. Scan ALL
           pending txs (currentDrepTxIsPending pattern), never just the first. -->
      <p v-if="isAnswer" class="t-caption cast-vote__hint">{{ t('governance.holderDisclosure') }}</p>
      <div v-if="!isAnswer && voteTxIsPending" class="cast-vote__banner cast-vote__banner--pending">
        <v-progress-circular indeterminate size="14" width="2" class="mr-2" />
        <span class="t-caption">{{ t('governance.votePending') }}</span>
      </div>

      <!-- Capability gate: when this wallet type cannot complete the flow, say
           why and disable confirm — never let the signing layer throw. -->
      <div v-if="!canSign" class="cast-vote__banner cast-vote__banner--blocked">
        <v-icon size="small" class="mr-2" color="var(--g-warning)">mdi-alert-circle-outline</v-icon>
        <span class="t-caption">{{ t(isAnswer ? 'staking.noStakeAddress' : capability.reasonKey || 'governance.watchWalletReadOnly') }}</span>
      </div>

      <!-- Which selected actions the liveness pre-check dropped, and why. The
           user must see exactly what fell out of the batch before signing. -->
      <div v-for="(notice, i) in droppedNotices" :key="`dropped-${i}`" class="cast-vote__banner cast-vote__banner--blocked">
        <v-icon size="small" class="mr-2" color="var(--g-warning)">mdi-minus-circle-outline</v-icon>
        <span class="t-caption">{{ notice }}</span>
      </div>

      <!-- Phase 1: pick a choice PER ACTION (one blanket choice for a batch is a footgun). -->
      <template v-if="phase === 'choose'">
        <p v-if="actions.length > 1 && !isAnswer" class="t-caption cast-vote__hint">{{ t('governance.chooseVoteForEachAction') }}</p>
        <div v-for="action in actions" :key="action.govActionId" class="cast-vote__action">
          <div class="cast-vote__action-info">
            <span class="t-label cast-vote__action-type">{{ typeLabel(action.type) }}</span>
            <span class="t-body-2 cast-vote__action-title">{{ actionTitle(action) }}</span>
            <span class="g-mono t-caption cast-vote__action-id">{{ truncate(displayId(action)) }}</span>
          </div>
          <div class="cast-vote__choices" role="group" :aria-label="actionTitle(action)">
            <GButton
              v-for="choice in CHOICES"
              :key="choice"
              :disabled="building"
              compact
              :class="{ 'cast-vote__choice--selected': choices[action.govActionId] === choice }"
              :aria-pressed="choices[action.govActionId] === choice ? 'true' : 'false'"
              @click="setChoice(action.govActionId, choice)"
            >
              {{ choiceLabel(choice) }}
            </GButton>
          </div>
          <!-- Optional, and one quiet row until asked for: a vote without reasons is as short as
               ever. The fields are a step of their own, so this step keeps its size. -->
          <div v-if="!isAnswer" class="cast-vote__reasons-row" data-test="vote-reasons">
            <template v-if="rationales[action.govActionId]">
              <span
                class="t-caption cast-vote__reasons-attached"
                :class="{ 'cast-vote__reasons-attached--refused': flaggedRationale === action.govActionId }"
                :title="rationales[action.govActionId].url"
                data-test="vote-reasons-attached"
              >
                <v-icon size="14" aria-hidden="true">{{ flaggedRationale === action.govActionId ? 'mdi-alert-circle-outline' : 'mdi-check' }}</v-icon>
                {{ t('governance.voteReasons.attached') }}
              </span>
              <GButton tier="tertiary" compact :disabled="building" data-test="vote-reasons-edit" @click="editReasons(action)">
                {{ t('common.edit') }}
              </GButton>
              <GButton tier="tertiary" compact :disabled="building" data-test="vote-reasons-remove" @click="removeReasons(action.govActionId)">
                {{ t('common.remove') }}
              </GButton>
            </template>
            <GButton v-else tier="tertiary" compact :disabled="building || !canSign" data-test="vote-reasons-add" @click="editReasons(action)">
              <v-icon size="small" class="mr-1" aria-hidden="true">mdi-plus</v-icon>
              {{ t('governance.voteReasons.add') }}
            </GButton>
          </div>
        </div>

        <div v-if="!isAnswer" class="cast-vote__meta">
          <span class="t-caption cast-vote__meta-label">{{ t('governance.votingPower') }}</span>
          <span class="t-body-2 g-num cast-vote__meta-value">{{ votingPowerDisplay }}</span>
        </div>
      </template>

      <!-- The optional step: this action's reasons (CIP-136), a link and the hash of the file there. -->
      <template v-else-if="phase === 'reasons' && editing">
        <div class="cast-vote__summary-head">
          <GButton tier="tertiary" compact :disabled="savingReasons" data-test="vote-reasons-back" @click="closeReasons()">
            <v-icon size="small" class="mr-1">mdi-arrow-left</v-icon>
            {{ t('governance.back') }}
          </GButton>
          <span class="t-heading">{{ t('governance.voteReasons.reviewLabel') }}</span>
        </div>
        <p class="t-body-2 cast-vote__reasons-for">{{ actionTitle(editing.action) }}</p>
        <VoteRationaleField
          :model-value="editing.draft"
          :disabled="savingReasons"
          :invalid="reasonsRefused"
          @update:model-value="setEditingDraft($event)"
        />
      </template>

      <!-- Phase 2: what you are about to sign, then the shared auth path. -->
      <template v-else>
        <div class="cast-vote__summary-head">
          <GButton tier="tertiary" compact @click="backToChoices()">
            <v-icon size="small" class="mr-1">mdi-arrow-left</v-icon>
            {{ t('governance.back') }}
          </GButton>
          <span class="t-heading">{{ isAnswer ? t('governance.holderTitle') : actions.length > 1 ? t('governance.yourVotes') : t('governance.yourVote') }}</span>
        </div>

        <div v-for="intent in intents" :key="intent.govActionId" class="cast-vote__summary-row">
          <div class="cast-vote__summary-line">
            <span class="t-body-2 cast-vote__summary-title">{{ intentTitle(intent.govActionId) }}</span>
            <span class="t-body-2 cast-vote__summary-choice" :class="`cast-vote__summary-choice--${intent.choice.toLowerCase()}`">
              {{ choiceLabel(intent.choice) }}
            </span>
          </div>
          <!-- What goes on chain with the vote, whole: the link and the hash are permanent. -->
          <template v-if="intent.anchor">
            <dl class="cast-vote__reasons" data-test="cast-vote-reasons">
              <dt class="t-caption">{{ t('governance.voteReasons.reviewLabel') }}</dt>
              <dd class="g-mono t-caption" data-test="cast-vote-reasons-url">{{ intent.anchor.url }}</dd>
              <dt class="t-caption">{{ t('transactions.hash') }}</dt>
              <dd class="g-mono t-caption" data-test="cast-vote-reasons-hash">{{ intent.anchor.dataHash }}</dd>
            </dl>
            <p class="t-caption cast-vote__reasons-ok">
              <v-icon size="14" aria-hidden="true">mdi-check</v-icon>
              {{ t(anchorSources[intent.govActionId] === 'link' ? 'governance.voteReasons.matchesLink' : 'governance.voteReasons.matchesFile') }}
            </p>
          </template>
        </div>

        <div v-if="!isAnswer" class="cast-vote__meta">
          <span class="t-caption cast-vote__meta-label">{{ t('governance.votingPower') }}</span>
          <span class="t-body-2 g-num cast-vote__meta-value">{{ votingPowerDisplay }}</span>
        </div>
        <div class="cast-vote__meta">
          <span class="t-caption cast-vote__meta-label">{{ t('governance.txFee') }}</span>
          <span class="t-body-2 g-num cast-vote__meta-value">{{ feeDisplay }}</span>
        </div>
      </template>
    </v-card-text>
    <!-- The foot: each phase's action, outside the content area, so it never scrolls away or moves.
         A build error and the check's hint sit right above Review vote, which keeps its place. -->
    <v-card-actions class="px-4 pt-0 pb-3 cast-vote__foot">
      <template v-if="phase === 'choose'">
        <!-- Here, not in the content area: a batch scrolls that, and the error must stay in view. -->
        <div v-if="buildError" role="alert" class="cast-vote__banner cast-vote__banner--blocked">
          <v-icon size="small" class="mr-2" color="var(--g-error)">mdi-alert-circle-outline</v-icon>
          <span class="t-caption">{{ buildError }}</span>
        </div>
        <p v-if="building" class="t-caption cast-vote__hint cast-vote__hint--center">{{ t(checkingReasons ? 'governance.rationaleFetching' : 'governance.checkingActions') }}</p>
        <div class="cast-vote__cta">
          <GButton
            tier="primary"
            :disabled="!allChosen || !canSign || building"
            :loading="building"
            @click="proceed()"
          >
            {{ t(isAnswer ? 'governance.reviewAnswers' : 'governance.reviewVote') }}
          </GButton>
        </div>
      </template>
      <template v-else-if="phase === 'reasons'">
        <div v-if="reasonsError" role="alert" class="cast-vote__banner cast-vote__banner--blocked">
          <v-icon size="small" class="mr-2" color="var(--g-error)">mdi-alert-circle-outline</v-icon>
          <span class="t-caption">{{ reasonsError }}</span>
        </div>
        <p v-if="savingReasons" class="t-caption cast-vote__hint cast-vote__hint--center">{{ t('governance.rationaleFetching') }}</p>
        <div class="cast-vote__cta">
          <GButton tier="primary" :disabled="savingReasons" :loading="savingReasons" data-test="vote-reasons-save" @click="saveReasons()">
            {{ t('governance.voteReasons.attach') }}
          </GButton>
        </div>
      </template>
      <v-form v-else ref="form" v-model="valid" class="cast-vote__auth">
        <p v-if="remoteRequired && !isSubmit" class="t-caption cast-vote__hint">
          {{ t('crossDevice.settings.policyRequireHint') }}
        </p>
        <TransactionAuthSection
          v-else
          :wallet-type="loggedWallet.type"
          :is-prf-wallet="isPrfWallet"
          :is-signed="isSubmit"
          :loading="loading"
          :password="spendingPassword"
          @update:password="spendingPassword = $event"
          :password-label="t('wallet.spendingPassword')"
          :password-rules="passwordRules"
          :submit-text="t('governance.submitTransaction')"
          submit-color="primary"
          :submit-elevation="0"
          :show-bt-toggle="loggedWallet.btSupported && !isSubmit"
          :is-b-t="isBT"
          @update:isBT="isBT = $event"
          :usb-text="t('governance.usb')"
          :bluetooth-text="t('governance.bluetooth')"
          @passkey-success="handlePassKeyAuthSuccess"
          @passkey-error="handlePassKeyAuthError"
          @autofill-success="handlePassKeySuccess"
          @autofill-error="handlePassKeyError"
          @submit="signAndSubmitVoteTx"
          @enter="signAndSubmitVoteTx"
          @password-field-ref="setPasswordFieldRef"
        />
        <!-- PRF wallets sign through the auth section above; everything else
             gets the explicit action button, mirroring DRepDelegateDialog. -->
        <GButton
          v-if="!isPrfWallet && (!remoteRequired || isSubmit)"
          tier="primary"
          @click="signAndSubmitVoteTx"
          :disabled="loading || !canSign"
          :loading="loading"
          class="mx-2"
        >
          {{ t(isSubmit ? 'governance.submitTransaction' : isAnswer ? 'wallet.signTransaction' : 'governance.signAndVote') }}
        </GButton>
        <GButton
          v-if="isAnswer && canSignOnAnotherDevice && !isSubmit"
          :tier="remoteRequired ? 'primary' : 'secondary'"
          :disabled="loading || !canSign"
          :loading="loading"
          @click="signOnAnotherDevice()"
        >
          {{ t('crossDevice.signOnAnotherDevice') }}
        </GButton>
      </v-form>
    </v-card-actions>
    <KeystoneSignDialog
      v-if="isAnswer && overlay"
      :is-open="overlay"
      :keystone-type="keystoneType"
      :keystone-cbor="keystoneCbor"
      @close="resetState()"
      @scan="onKeystoneScan"
      @error="onKeystoneError"
      @progress="onKeystoneProgress"
    />
  </BaseDialog>
</template>

<script setup lang="ts">
import { ref, shallowRef, computed, toRefs, watch, type PropType } from 'vue';
import { Cardano } from '@cardano-sdk/core';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { stepDialogHeight } from '@/shared/dialogs/stepDialogHeight';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import TransactionAuthSection from '@/shared/components/TransactionAuthSection.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useTransactionSigning } from '@/shared/composables/useTransactionSigning';
import { useVoting } from '@/shared/composables/useVoting';
import { trackUsage } from '@/services/usageCounters/trackUsage';
import { useHolderAnswers } from '@/modules/governance/composables/useHolderAnswers';
import { checkActionsStillOpen } from '@/modules/governance/dialogs/voteLiveness';
import VoteRationaleField from '@/modules/governance/dialogs/VoteRationaleField.vue';
import {
  checkRationale,
  emptyRationale,
  rationaleProblemKey,
  type HashSource,
  type RationaleDraft,
} from '@/modules/governance/dialogs/voteRationale';
import type { VoteChoice, VoteIntent } from '@/shared/utils/voteBuilder';
import { toLovelace } from '@/shared/utils/lovelace';
import filters from '@/shared/utils/filters';
import networks from '@/utils/networks';
import blockchainApi from '@/api/blockchain-api';
import { walletStore } from '@/stores/walletStore';
import { isCardanoTx } from '@/models/transaction.types';
import type { GovProposal } from '@/api/governance.types';
import { debugLog } from '@/utils/debug';

const { t } = useTranslation();
const { toCurrency, truncate } = filters;

const CHOICES: VoteChoice[] = ['Yes', 'No', 'Abstain'];

const props = defineProps({
  mode: { type: String as PropType<'vote' | 'answer'>, default: 'vote' },
  isOpen: {
    type: Boolean,
    default: false,
  },
  /** The actions being voted on — one entry for a single vote, several for a batch. */
  actions: {
    type: Array as () => GovProposal[],
    default: () => [],
  },
});

const emit = defineEmits(['close', 'submitted']);

/** Signing a single vote that carries reasons is the tallest common state: 575px with the longest
 *  link a vote can carry (128 characters, three lines) in German, with the spending password.
 *  Choosing takes its height, so the dialog keeps one size and Review vote becomes Sign & Vote in
 *  the same place. A batch of several actions scrolls inside the content area. A vote's reasons
 *  are typed in a step of their own (their fields do not fit under the choices), and that step's
 *  button sits where Review vote does. */
const CAST_VOTE_HEIGHT = stepDialogHeight(580);

const { loggedWallet, transactions: txs, keys } = toRefs(walletStore);

const { capability, castVotes } = useVoting();
const { canAnswer, prepareAnswers } = useHolderAnswers();
const isAnswer = computed(() => props.mode === 'answer');
const canSign = computed(() => isAnswer.value ? canAnswer.value : capability.value.canVote);

// ---------------------------------------------------------------------------
// Per-action choices
// ---------------------------------------------------------------------------

const choices = ref<Record<string, VoteChoice | null>>({});
const phase = ref<'choose' | 'reasons' | 'sign'>('choose');
const building = ref(false);
const buildError = ref('');
const builtTx = shallowRef<Cardano.Tx>();
const reviewExpiresAt = ref<number | null>(null);
const intents = ref<VoteIntent[]>([]);
/** Translated liveness-check drop notices — who fell out of the batch, and why. */
const droppedNotices = ref<string[]>([]);

const allChosen = computed(
  () => props.actions.length > 0 && props.actions.every(action => !!choices.value[action.govActionId]),
);

function setChoice(govActionId: string, choice: VoteChoice): void {
  // Replace the object so Vue 2 reactivity always sees new keys.
  choices.value = { ...choices.value, [govActionId]: choice };
}

// ---------------------------------------------------------------------------
// The voter's reasons (CIP-136), optional and per action: a link to a document
// already published and its hash. Typed in their own step, checked against the
// link when they are attached and again when the vote is reviewed
// (`voteRationale.ts`). An action with no entry here carries none.
// ---------------------------------------------------------------------------

/** Each action's attached reasons: a link and a hash the link served when they were attached. */
const rationales = ref<Record<string, RationaleDraft>>({});
/** The reasons step's working copy. Back drops it; Attach checks it and keeps it. */
const editing = ref<{ action: GovProposal; draft: RationaleDraft } | null>(null);
const savingReasons = ref(false);
const reasonsError = ref('');
/** The last check of the working copy refused it: its link field is marked. */
const reasonsRefused = ref(false);
/** The action whose attached reasons the review's check refused. */
const flaggedRationale = ref<string | null>(null);
/** The review is fetching the reasons' documents (after the liveness check). */
const checkingReasons = ref(false);
/** For the review: whether each anchor's hash came from the voter's file or from the link. */
const anchorSources = ref<Record<string, HashSource>>({});
/** Bumped whenever the step is left or the dialog resets: a check that answers later is dropped. */
let reasonsRevision = 0;

function clearFlag(govActionId: string): void {
  if (flaggedRationale.value !== govActionId) return;
  flaggedRationale.value = null;
  buildError.value = '';
}

function editReasons(action: GovProposal): void {
  editing.value = { action, draft: { ...(rationales.value[action.govActionId] ?? emptyRationale()) } };
  reasonsError.value = '';
  reasonsRefused.value = false;
  phase.value = 'reasons';
}

function setEditingDraft(draft: RationaleDraft): void {
  if (!editing.value) return;
  editing.value = { ...editing.value, draft };
  reasonsError.value = '';
  reasonsRefused.value = false;
}

function closeReasons(): void {
  reasonsRevision++;
  editing.value = null;
  savingReasons.value = false;
  reasonsError.value = '';
  reasonsRefused.value = false;
  phase.value = 'choose';
}

function removeReasons(govActionId: string): void {
  rationales.value = Object.fromEntries(Object.entries(rationales.value).filter(([id]) => id !== govActionId));
  clearFlag(govActionId);
}

/** Attach: the link is fetched now, and the reasons are kept only if it serves the hashed file. */
async function saveReasons(): Promise<void> {
  const current = editing.value;
  if (!current || savingReasons.value) return;
  const revision = ++reasonsRevision;
  const govActionId = current.action.govActionId;
  savingReasons.value = true;
  reasonsError.value = '';
  reasonsRefused.value = false;
  try {
    const check = await checkRationale(current.draft);
    if (revision !== reasonsRevision) return;
    if (check.ok === false) {
      reasonsError.value = t(rationaleProblemKey(check.problem));
      reasonsRefused.value = true;
      return;
    }
    // Both fields left empty is no reasons: the same as Remove.
    if (!check.anchor) removeReasons(govActionId);
    else {
      rationales.value = { ...rationales.value, [govActionId]: { url: check.anchor.url, hash: check.anchor.dataHash, source: check.source } };
      clearFlag(govActionId);
    }
    closeReasons();
  } finally {
    if (revision === reasonsRevision) savingReasons.value = false;
  }
}

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

function typeLabel(type: string): string {
  const key = `governance.actionType.${String(type).toLowerCase()}`;
  const translated = String(t(key));
  return translated === key ? String(type) : translated;
}

function choiceLabel(choice: VoteChoice): string {
  const key = { Yes: 'common.yes', No: 'common.no', Abstain: 'governance.abstain' }[choice];
  return String(t(key));
}

function displayId(action: GovProposal): string {
  return `${action.txHash}#${action.index}`;
}

function actionTitle(action: GovProposal): string {
  return action.title || `${String(action.txHash).slice(0, 10)}…#${action.index}`;
}

function intentTitle(govActionId: string): string {
  const action = props.actions.find(item => displayId(item) === govActionId);
  return action ? actionTitle(action) : truncate(govActionId);
}

// ---------------------------------------------------------------------------
// Voting power (the wallet's own DRep record)
// ---------------------------------------------------------------------------

const votingPowerLovelace = ref<bigint | null>(null);

const currencySymbol = computed(() =>
  networks.resolveCurrencySymbol(loggedWallet.value?.chain, loggedWallet.value?.network),
);

const votingPowerDisplay = computed(() => {
  if (votingPowerLovelace.value === null) return String(t('common.notAvailable'));
  return toCurrency(votingPowerLovelace.value.toString(), false, 0, currencySymbol.value, '', true);
});

const feeDisplay = computed(() =>
  toCurrency(builtTx.value?.body?.fee?.toString() || '0', false, isAnswer.value ? 6 : 0, currencySymbol.value),
);

async function loadVotingPower(): Promise<void> {
  votingPowerLovelace.value = null;
  const drepId = keys.value?.drep129?.[0]?.address;
  if (!drepId || !loggedWallet.value) return;
  try {
    const record = await blockchainApi.getDRepById(drepId, loggedWallet.value.chain, loggedWallet.value.network);
    if (record && record.amount !== undefined && record.amount !== null) {
      votingPowerLovelace.value = toLovelace(record.amount);
    }
  } catch (error) {
    // Voting power is informational — its outage must not block the vote.
    debugLog('CastVoteDialog: could not load DRep voting power', error);
  }
}

// ---------------------------------------------------------------------------
// Optimistic pending state — scan ALL pending txs for a vote on these actions
// (the all-pending-tx scan pattern shared with MyGovernance).
// ---------------------------------------------------------------------------

const actionKeySet = computed(() => new Set(props.actions.map(action => displayId(action))));

const voteTxIsPending = computed(() =>
  (txs.value ?? []).some(
    tx =>
      tx.pending &&
      isCardanoTx(tx) &&
      (tx.body?.votingProcedures ?? []).some(group =>
        (group.votes ?? []).some(vote =>
          actionKeySet.value.has(`${vote.actionId.id}#${vote.actionId.actionIndex}`),
        ),
      ),
  ),
);

// ---------------------------------------------------------------------------
// Build → sign → submit (signing stays on the shared path)
// ---------------------------------------------------------------------------

const txRef = computed(() => builtTx.value);

const {
  loading,
  spendingPassword,
  isSubmit,
  isBT,
  valid,
  passwordRules,
  isPrfWallet,
  handleSign,
  resetState,
  handlePassKeySuccess,
  handlePassKeyError,
  handlePassKeyAuthSuccess,
  handlePassKeyAuthError,
  setPasswordFieldRef,
  requiresRemoteForSend, canSignOnAnotherDevice, signOnAnotherDevice,
  overlay, keystoneType, keystoneCbor, onKeystoneScan, onKeystoneError, onKeystoneProgress,
} = useTransactionSigning({
  active: () => props.isOpen && phase.value === 'sign' && canSign.value &&
    (reviewExpiresAt.value === null || Date.now() < reviewExpiresAt.value),
  tx: txRef,
  get successMessageKey() { return isAnswer.value ? 'governance.holderSubmitted' : 'governance.voteTxSubmitted'; },
  onSuccess: (txId: string) => {
    trackUsage({ type: 'feature_done', subject: 'governance_vote' });
    emit('submitted', txId);
  },
  onClose: () => emit('close'),
});
const remoteRequired = computed(() => isAnswer.value && requiresRemoteForSend.value);

const form = ref<{ validate: () => Promise<{ valid: boolean }>; resetValidation: () => void } | null>(null);

function statusLabel(status: string | undefined): string {
  const key = `governance.status.${String(status ?? '').toLowerCase()}`;
  const translated = String(t(key));
  return translated === key ? String(status ?? '') : translated;
}

let reviewRevision = 0;
async function proceed(): Promise<void> {
  if (!allChosen.value || !canSign.value || building.value) return;
  const revision = reviewRevision;
  building.value = true;
  buildError.value = '';
  droppedNotices.value = [];
  flaggedRationale.value = null;
  checkingReasons.value = false;
  try {
    let actions = props.actions;
    if (!isAnswer.value) {
      const result = await checkActionsStillOpen(actions, String(loggedWallet.value?.network ?? ''))
        .catch(() => { throw new Error(t('governance.livenessCheckFailed')); });
      if (revision !== reviewRevision) return;
      droppedNotices.value = result.dropped.map(item =>
        t(item.reasonKey, { title: actionTitle(item.action), status: statusLabel(item.status) }));
      actions = result.open;
      if (!actions.length) throw new Error(t('governance.allActionsDropped'));
    }
    // The reasons, once more before anything is built: the document at each link must still be
    // the one hashed. Nothing that fails this reaches the builder, and so nothing reaches a signer.
    const sources: Record<string, HashSource> = {};
    const anchors: Record<string, NonNullable<VoteIntent['anchor']>> = {};
    const withReasons = isAnswer.value ? [] : actions.filter(action => !!rationales.value[action.govActionId]);
    if (withReasons.length) {
      checkingReasons.value = true;
      const checks = await Promise.all(withReasons.map(action => checkRationale(rationales.value[action.govActionId])));
      if (revision !== reviewRevision) return;
      for (const [i, check] of checks.entries()) {
        const action = withReasons[i];
        if (check.ok === false) {
          flaggedRationale.value = action.govActionId;
          const problem = t(rationaleProblemKey(check.problem));
          // In a batch, say which action the line is about.
          throw new Error(props.actions.length > 1 ? t('common.labelValue', { label: actionTitle(action), value: problem }) : problem);
        }
        if (!check.anchor) continue;
        anchors[displayId(action)] = check.anchor;
        sources[displayId(action)] = check.source;
      }
    }
    const nextIntents: VoteIntent[] = actions.map(action => {
      const anchor = anchors[displayId(action)];
      return {
        govActionId: displayId(action),
        choice: choices.value[action.govActionId] as VoteChoice,
        ...(anchor ? { anchor } : {}),
      };
    });
    const review = isAnswer.value
      ? await prepareAnswers(nextIntents, intentTitle)
      : { tx: await castVotes(nextIntents), expiresAt: null };
    if (revision !== reviewRevision) return;
    builtTx.value = review.tx;
    reviewExpiresAt.value = review.expiresAt;
    intents.value = nextIntents;
    anchorSources.value = sources;
    phase.value = 'sign';
  } catch (error) {
    if (revision !== reviewRevision) return;
    buildError.value =
      error instanceof Error && error.message ? error.message : String(t('governance.errorBuildingTransaction'));
  } finally {
    if (revision === reviewRevision) {
      building.value = false;
      checkingReasons.value = false;
    }
  }
}

function backToChoices(): void {
  phase.value = 'choose';
  reviewExpiresAt.value = null;
  builtTx.value = undefined;
  intents.value = [];
  resetState();
}

// A backgrounded tab can wake after this timer. The signer's active check
// also checks the deadline before accepting a password, device reply or submit.
watch(reviewExpiresAt, (expiresAt, _, onCleanup) => {
  if (expiresAt === null) return;
  const timer = setTimeout(() => {
    backToChoices();
    buildError.value = t('governance.holderReviewExpired');
  }, Math.max(0, expiresAt - Date.now()));
  onCleanup(() => clearTimeout(timer));
}, { flush: 'sync' });

// Counted on its own watch: the reset below also runs for a new action or wallet while open.
watch(() => props.isOpen, open => { if (open) trackUsage({ type: 'feature_open', subject: 'governance_vote' }); }, { immediate: true });

const signAndSubmitVoteTx = async (): Promise<void> => {
  if (canSign.value) await handleSign(form.value || undefined);
};

watch(
  [() => props.isOpen, () => props.mode, () => props.actions.map(a => a.govActionId).join('|'),
    () => loggedWallet.value?.id, () => loggedWallet.value?.network, () => loggedWallet.value?.stakeAddress],
  () => {
    reviewRevision++;
    resetState();
    building.value = false;
    builtTx.value = undefined;
    reviewExpiresAt.value = null;
    phase.value = 'choose';
    buildError.value = '';
    intents.value = [];
    droppedNotices.value = [];
    choices.value = {};
    reasonsRevision++;
    rationales.value = {};
    editing.value = null;
    savingReasons.value = false;
    reasonsError.value = '';
    reasonsRefused.value = false;
    flaggedRationale.value = null;
    checkingReasons.value = false;
    anchorSources.value = {};
    if (props.isOpen) {
      if (!isAnswer.value) void loadVotingPower();
      form.value?.resetValidation();
    }
  },
  { immediate: true, flush: 'sync' },
);
</script>

<style scoped lang="scss">
.cast-vote {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
/* The foot under the content area: Review vote (with the check's hint above it), or the password
   and Sign & Vote. A column, so the hint never pushes the button sideways. */
.cast-vote__foot {
  flex-direction: column;
  align-items: stretch;
  gap: var(--g-s-2);
}
.cast-vote__banner {
  @include g-glass-tier(false);
  display: flex;
  align-items: center;
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-in);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
}
.cast-vote__banner--blocked {
  border-color: var(--g-warning-line);
  background: var(--g-warning-fill);
}
.cast-vote__hint {
  margin: 0;
  color: var(--g-text-3);
}
.cast-vote__hint--center {
  text-align: center;
}
.cast-vote__action {
  @include g-glass-tier(false);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-in);
}
.cast-vote__action-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.cast-vote__action-type {
  color: var(--g-text-3);
}
.cast-vote__action-title {
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
.cast-vote__action-id {
  color: var(--g-text-3);
}
.cast-vote__choices {
  display: flex;
  gap: var(--g-s-2);
  flex-wrap: wrap;
}
.cast-vote__choices .v-btn.g-btn.cast-vote__choice--selected {
  border-color: var(--g-accent);
  --g-btn-fg: var(--g-accent);
}
.cast-vote__meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.cast-vote__meta-label {
  color: var(--g-text-3);
}
.cast-vote__meta-value {
  color: var(--g-text-1);
}
.cast-vote__cta {
  display: flex;
  justify-content: center;
  padding-top: var(--g-s-2);
}
.cast-vote__summary-head {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}
.cast-vote__summary-row {
  @include g-glass-tier(false);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-2) var(--g-s-3);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-in);
}
.cast-vote__summary-line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--g-s-3);
}
/* The row under an action's choices: Add your reasons, or that they are attached. One height
   either way, so attaching reasons moves nothing. */
.cast-vote__reasons-row {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-width: 0;
}
.cast-vote__reasons-attached {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  margin-right: auto;
  color: var(--g-success);
}
.cast-vote__reasons-attached--refused {
  color: var(--g-error);
}
.cast-vote__reasons-for {
  margin: 0;
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
/* On the review: the link and the hash, label beside value, each value whole and wrapping. */
.cast-vote__reasons {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  column-gap: var(--g-s-3);
  row-gap: var(--g-s-1);
  margin: 0;
  padding-top: var(--g-s-2);
  border-top: 1px solid var(--g-hairline-1);
}
.cast-vote__reasons dt {
  color: var(--g-text-3);
}
.cast-vote__reasons dd {
  margin: 0;
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
.cast-vote__reasons-ok {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
  margin: 0;
  color: var(--g-success);
}
.cast-vote__summary-title {
  color: var(--g-text-2);
  min-width: 0;
  overflow-wrap: anywhere;
}
.cast-vote__summary-choice {
  flex-shrink: 0;
  color: var(--g-text-1);
}
.cast-vote__summary-choice--yes {
  color: var(--g-success);
}
.cast-vote__summary-choice--no {
  color: var(--g-error);
}
.cast-vote__summary-choice--abstain {
  color: var(--g-text-3);
}
.cast-vote__auth {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--g-s-2);
  padding-top: var(--g-s-2);
}
</style>
