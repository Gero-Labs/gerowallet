<template>
  <!-- The vault's vote on this action (the design canvas, "Vault as a DRep: vote on an action"): it
       replaces the single-key Vote button and dialog. The vote is a proposal the owners sign. -->
  <section class="glass-panel vault-vote" aria-labelledby="vault-vote-title" data-test="vault-vote">
    <div class="vault-vote__head">
      <div class="vault-vote__titles">
        <span class="t-label">{{ $t('gerovault.gov.vote.label', { vault: vaultName }) }}</span>
        <h2 id="vault-vote-title" class="t-heading">{{ $t('gerovault.gov.vote.title') }}</h2>
      </div>
      <span class="t-body-sm vault-vote__position" data-test="vault-vote-position">{{ positionLine }}</span>
    </div>

    <div v-if="state === 'loading'" class="vault-vote__loading" aria-busy="true"><div class="g-skeleton vault-vote__skeleton" /></div>
    <ErrorState v-else-if="state === 'error'" :message="$t('gerovault.drep.readFailed')" retryable data-test="vault-vote-error" @retry="read()" />
    <GNote v-else-if="!registered" role="status" data-test="vault-vote-not-drep">
      {{ $t('gerovault.gov.vote.notDRep') }}
      <router-link :to="governanceTab">{{ $t('gerovault.gov.vote.openGovernance') }}</router-link>
    </GNote>

    <!-- A vote on this action is already waiting for signatures. -->
    <div v-else-if="pending && gov.phase.value === 'idle'" class="vault-vote__proposed" data-test="vault-vote-proposed">
      <div class="vault-vote__row">
        <span class="t-body-lg vault-vote__strong">{{ $t('gerovault.gov.vote.proposedLine', { vote: voteLabel(pending.vote) }) }}</span>
        <span class="vault-vote__pill vault-vote__pill--warn">{{ $t('gerovault.gov.vote.signatures', { signed: pending.proposal.signed, threshold: threshold }) }}</span>
      </div>
      <p class="glass-tier t-caption vault-vote__note">
        <v-icon size="16" aria-hidden="true">mdi-information-outline</v-icon><span>{{ $t('gerovault.gov.vote.replaceNote') }}</span>
      </p>
      <div class="vault-vote__row vault-vote__row--start">
        <GButton tier="secondary" compact data-test="vault-vote-open-proposal" @click="openPending()">{{ $t('gerovault.gov.vote.openProposal') }}</GButton>
        <GButton tier="tertiary" compact data-test="vault-vote-again" @click="pendingDismissed = true">{{ $t('gerovault.gov.vote.voteAgain') }}</GButton>
      </div>
    </div>

    <template v-else>
      <div v-if="gov.phase.value === 'idle'" class="vault-vote__choose">
        <div class="vault-vote__choices" role="group" :aria-label="$t('gerovault.gov.vote.title')">
          <button
            v-for="vote in VOTES"
            :key="vote"
            type="button"
            class="vault-vote__choice"
            :class="choice === vote ? `vault-vote__choice--${vote}` : ''"
            :aria-pressed="choice === vote"
            :data-test="`vault-vote-${vote}`"
            @click="choice = vote"
          >{{ voteLabel(vote) }}</button>
        </div>
        <fieldset class="vault-vote__anchor">
          <legend class="t-body-sm vault-vote__strong">{{ $t('gerovault.gov.vote.rationale') }} <span class="t-caption">{{ $t('gerovault.gov.vote.rationaleHint') }}</span></legend>
          <v-text-field
            v-model="anchorUrl"
            type="url"
            :label="$t('governance.drepAnchorUrl')"
            variant="outlined"
            density="compact"
            hide-details="auto"
            :error-messages="anchorProblem === 'url' ? [$t('gerovault.drep.anchorUrlInvalid')] : anchorProblem === 'incomplete' ? [$t('gerovault.drep.anchorIncomplete')] : []"
            data-test="vault-vote-anchor-url"
          />
          <div class="vault-vote__file">
            <input ref="fileInput" type="file" class="vault-vote__file-input" data-test="vault-vote-anchor-file" @change="hashFile($event)">
            <GButton tier="tertiary" compact data-test="vault-vote-anchor-pick" @click="fileInput?.click()">{{ $t('gerovault.gov.vote.chooseFile') }}</GButton>
            <span v-if="anchorHash" class="t-caption vault-vote__ok" data-test="vault-vote-anchor-hash">
              <v-icon size="14" aria-hidden="true">mdi-check</v-icon>{{ $t('gerovault.gov.vote.hashed', { hash: `${anchorHash.slice(0, 10)}…` }) }}
            </span>
            <span v-else class="t-caption">{{ $t('gerovault.drep.anchorHint') }}</span>
          </div>
        </fieldset>
        <div class="vault-vote__row">
          <span class="t-caption">{{ $t('gerovault.gov.vote.signNote', { threshold, owners: ownerCount }) }}</span>
          <GButton tier="primary" :disabled="!choice" data-test="vault-vote-propose" @click="propose()">
            {{ choice ? $t('gerovault.gov.vote.propose', { vote: voteLabel(choice) }) : $t('gerovault.gov.vote.pick') }}
          </GButton>
        </div>
      </div>
      <template v-else-if="context">
        <VaultGovSignStep :gov="gov" :context="context" />
        <GButton v-if="gov.phase.value === 'ready'" tier="tertiary" compact class="vault-vote__back" data-test="vault-vote-back" @click="gov.reset()">{{ $t('governance.back') }}</GButton>
      </template>
    </template>
    <!-- The device prompts for a hardware signature (GV-62): the vault screens host their own, this page does not. -->
    <VaultDevicePrompts />
  </section>
</template>

<script setup lang="ts">
/**
 * The vault votes as its DRep on one governance action: Yes, No or Abstain, with an optional
 * rationale (CIP-136: a link and the blake2b-256 of the file, hashed here from the file the owner
 * picks). Built, reviewed and signed in place (`useVaultGovProposal`); the proposal then waits for the
 * co-owners. The vault's standing vote is the chain's (Koios); a vote waiting for signatures is read
 * from the bundles this device holds (`govProposals.ts`).
 */
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { anchorHashOfBytes } from '@/shared/utils/cip119';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { useProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import { readAnchorInput, vaultDRepStatusOf, vaultVoteOn, type VaultDRepStatus, type VaultVote } from './drepModel';
import { pendingGovProposals, pendingVoteOn, type PendingGovProposal } from './govProposals';
import { useVaultGovProposal } from './useVaultGovProposal';
import { koiosDRepSource, type DRepSource } from './vaultDRepSource';
import VaultGovSignStep from './VaultGovSignStep.vue';
import VaultDevicePrompts from './VaultDevicePrompts.vue';

defineOptions({ name: 'VaultVoteCard' });

const props = defineProps<{
  vaultId: string;
  action: { readonly govActionId: string; readonly govActionIdCip129?: string | null; readonly txHash: string; readonly index: number; readonly title?: string | null; readonly type?: string };
  /** A test passes its own reader of the vault's DRep record. */
  drepSource?: DRepSource;
}>();

const VOTES: readonly VaultVote[] = ['yes', 'no', 'abstain'];

const router = useRouter();
const { t } = useTranslation();
const proposals = useProposalClient();
const vaultId = computed(() => props.vaultId);
const spend = useVaultSpend(vaultId);
const gov = useVaultGovProposal(spend);
const ready = computed(() => (spend.load.value.status === 'ready' ? spend.load.value : null));
const context = computed(() => ready.value?.context ?? null);
const vaultName = computed(() => ready.value?.record.name ?? '');
const threshold = computed(() => context.value?.threshold ?? 0);
const ownerCount = computed(() => context.value?.owners.length ?? 0);
const governanceTab = computed(() => ({ name: GEROVAULT_TAB_ROUTES.governance, params: { vaultId: props.vaultId } }));
const actionRef = computed(() => `${props.action.txHash}#${props.action.index}`.toLowerCase());

const status = ref<VaultDRepStatus | null>(null);
const pendingList = ref<readonly PendingGovProposal[]>([]);
const state = ref<'loading' | 'ready' | 'error'>('loading');
const registered = computed(() => !!context.value?.drep && status.value?.registered === true);

async function read(): Promise<void> {
  const current = ready.value;
  const id = spend.walletId.value;
  const drepId = current?.context.drep?.drepId;
  if (!current || id === null) return;
  state.value = 'loading';
  try {
    if (!drepId) {
      status.value = null;
    } else {
      const wallet = spend.wallet.value as { network: string } | null;
      const source = props.drepSource ?? koiosDRepSource(wallet?.network ?? '');
      status.value = vaultDRepStatusOf(await source(drepId));
    }
    const listing = await proposals.list(id, current.context.vaultId).catch(() => null);
    pendingList.value = listing ? await pendingGovProposals(listing.proposals, current.context.owners, pid => proposals.get(id, current.context.vaultId, pid)) : [];
    state.value = 'ready';
  } catch {
    state.value = 'error';
  }
}
watch(ready, current => { if (current) void read(); }, { immediate: true });

const pendingDismissed = ref(false);
const pending = computed(() => (pendingDismissed.value ? null : pendingVoteOn(pendingList.value, actionRef.value)));
const voted = computed(() => (status.value ? vaultVoteOn(status.value, props.action) : null));
const voteLabel = (vote: VaultVote): string => t(vote === 'yes' ? 'common.yes' : vote === 'no' ? 'common.no' : 'governance.abstain');
const positionLine = computed(() => {
  const waiting = pendingVoteOn(pendingList.value, actionRef.value);
  if (waiting) return t('gerovault.gov.vote.positionProposed', { vote: voteLabel(waiting.vote), signed: waiting.proposal.signed, threshold: threshold.value });
  if (voted.value) return t('gerovault.drep.voted', { vote: voteLabel(voted.value) });
  return t('gerovault.gov.vote.positionNone');
});

function openPending(): void {
  const p = pending.value;
  if (p) void router.push({ name: GEROVAULT_PROPOSAL_ROUTE, params: { vaultId: props.vaultId, proposalId: p.proposal.proposalId } });
}

const choice = ref<VaultVote | null>(null);
const anchorUrl = ref('');
const anchorHash = ref('');
const anchorProblem = ref<'incomplete' | 'url' | 'hash' | null>(null);
watch([anchorUrl, anchorHash], () => { anchorProblem.value = null; });
const fileInput = ref<HTMLInputElement | null>(null);

/** The rationale file's blake2b-256, computed here: the file never leaves this device. */
async function hashFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) return;
  anchorHash.value = anchorHashOfBytes(new Uint8Array(await file.arrayBuffer()));
  if (input) input.value = '';
}

function propose(): void {
  const vote = choice.value;
  if (!vote) return;
  const read = readAnchorInput(anchorUrl.value, anchorHash.value);
  if (read.ok === false) {
    anchorProblem.value = read.problem;
    return;
  }
  const title = props.action.title?.trim() || `${props.action.txHash.slice(0, 8)}…#${props.action.index}`;
  void gov.prepare(
    { kind: 'vote', actionTxId: props.action.txHash, actionIndex: props.action.index, vote, ...(read.anchor ? { anchor: read.anchor } : {}) },
    t('gerovault.drep.memo.vote', { pool: `${voteLabel(vote)} · ${title}` }).slice(0, 280),
  );
}

watch(() => gov.phase.value, phase => { if (phase === 'proposed') void gov.openProposal(); });
</script>

<style scoped lang="scss">
.vault-vote { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-4); border-color: var(--g-accent); }
.vault-vote h2 { margin: 0; }
.vault-vote__head { display: flex; justify-content: space-between; align-items: flex-end; gap: var(--g-s-3); flex-wrap: wrap; }
.vault-vote__titles { display: flex; flex-direction: column; gap: 2px; }
.vault-vote__position { color: var(--g-text-2); }
.vault-vote__loading { display: flex; flex-direction: column; }
.vault-vote__skeleton { height: 44px; border-radius: var(--g-r-control); }
.vault-vote__choose, .vault-vote__proposed { display: flex; flex-direction: column; gap: var(--g-s-4); }
.vault-vote__choices { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--g-s-2); }
.vault-vote__choice {
  height: 44px; border-radius: var(--g-r-control); border: 1px solid var(--g-hairline-2);
  background: none; color: var(--g-text-1); font: inherit; font-weight: 600; cursor: pointer;
  transition: border-color var(--g-dur-fast) var(--g-ease), color var(--g-dur-fast) var(--g-ease);
}
.vault-vote__choice:hover { border-color: var(--g-hairline-3); }
.vault-vote__choice--yes { border-color: var(--g-success-line); background: var(--g-success-fill); color: var(--g-success); }
.vault-vote__choice--no { border-color: var(--g-error-line); background: var(--g-error-fill); color: var(--g-error); }
.vault-vote__choice--abstain { border-color: var(--g-hairline-3); }
.vault-vote__anchor { border: 0; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--g-s-2); min-width: 0; }
.vault-vote__file { display: flex; align-items: center; gap: var(--g-s-2); flex-wrap: wrap; }
.vault-vote__file-input { display: none; }
.vault-vote__ok { display: inline-flex; align-items: center; gap: var(--g-s-1); color: var(--g-success); }
.vault-vote__row { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.vault-vote__row--start { justify-content: flex-start; }
.vault-vote__strong { color: var(--g-text-1); }
.vault-vote__pill { display: inline-flex; align-items: center; height: 24px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); font-size: 12px; border: 1px solid var(--g-hairline-2); color: var(--g-text-2); }
.vault-vote__pill--warn { background: var(--g-warning-fill); border-color: var(--g-warning-line); color: var(--g-warning); }
.vault-vote__back { align-self: flex-start; }
.vault-vote__note { display: flex; gap: var(--g-s-2); align-items: flex-start; margin: 0; padding: var(--g-s-3) var(--g-s-4); color: var(--g-text-2); }
</style>
