<template>
  <!-- The vault's Governance tab, as the design canvas draws it ("Vault: Governance tab"). -->
  <div class="vault-gov" data-test="vault-governance">
    <div class="vault-gov__grid">
      <div class="vault-gov__main">
        <!-- The vault's voting status: My governance's state card, for the vault. -->
        <section class="glass-panel vault-gov__card vault-gov__hero" aria-labelledby="vault-gov-status">
          <span class="t-label">{{ $t('gerovault.gov.status.label') }}</span>
          <div v-if="accountState === 'loading'" class="vault-gov__loading" aria-busy="true">
            <div class="g-skeleton vault-gov__skeleton" />
            <div class="g-skeleton vault-gov__skeleton vault-gov__skeleton--short" />
          </div>
          <ErrorState v-else-if="accountState === 'error' || !account" :message="$t('gerovault.staking.readFailed')" retryable data-test="vault-gov-error" @retry="readAccount()" />
          <template v-else>
            <div class="vault-gov__row">
              <div class="vault-gov__title">
                <span class="vault-gov__dot" :class="`vault-gov__dot--${hero.tone}`" aria-hidden="true" />
                <h2 id="vault-gov-status" class="t-title" data-test="vault-gov-current">{{ hero.title }}</h2>
              </div>
              <span class="vault-gov__pill" data-test="vault-gov-pill">{{ hero.pill }}</span>
            </div>
            <p class="t-body vault-gov__text">{{ hero.text }}</p>
            <div class="vault-gov__tiles">
              <div v-for="tile in hero.tiles" :key="tile.key" class="glass-tier vault-gov__tile" :data-test="`vault-gov-tile-${tile.key}`">
                <span class="t-label">{{ tile.label }}</span>
                <span class="vault-gov__tile-value g-num">{{ tile.value }}</span>
                <span class="t-caption">{{ tile.caption }}</span>
              </div>
            </div>
          </template>
        </section>

        <!-- Change how the vault's stake votes (GV-92): opens the vote-delegate dialog. -->
        <section v-if="account && !isDRep" class="glass-panel vault-gov__card" aria-labelledby="vault-gov-change">
          <div class="vault-gov__head">
            <h2 id="vault-gov-change" class="t-heading">{{ $t('gerovault.gov.change.title') }}</h2>
            <p class="t-body-sm vault-gov__text">{{ $t('gerovault.gov.change.hint', { threshold, owners: ownerCount }) }}</p>
          </div>
          <div class="vault-gov__three">
            <GButton tier="secondary" block data-test="vault-gov-choice-drep" @click="openDelegate('drep')">{{ $t('gerovault.gov.change.drep') }}</GButton>
            <GButton tier="secondary" block :disabled="current === 'abstain'" data-test="vault-gov-choice-abstain" @click="openDelegate('abstain')">
              {{ $t(current === 'abstain' ? 'gerovault.gov.change.abstaining' : 'gerovault.gov.change.abstain') }}
            </GButton>
            <GButton tier="secondary" block :disabled="current === 'noConfidence'" data-test="vault-gov-choice-noConfidence" @click="openDelegate('noConfidence')">
              {{ $t(current === 'noConfidence' ? 'gerovault.gov.change.noConfidenceSet' : 'gerovault.gov.change.noConfidence') }}
            </GButton>
          </div>
          <GNote v-if="!account.registered" role="status" data-test="vault-gov-register-note">{{ $t('gerovault.governance.registerNote', { amount: stakeDepositText }) }}</GNote>
        </section>

        <!-- Make the vault a DRep (GV-93): its keys first, then registration through Become a DRep. -->
        <CollapsibleCard
          v-if="drepState !== 'registered'"
          class="vault-gov__card"
          :title="$t('gerovault.gov.make.title')"
          :summary="makeSummary"
          :storage-key="`gerovault.fold.${vaultId}.makeDRep`"
          data-test="vault-gov-make-drep"
        >
          <p class="t-body-sm vault-gov__text">{{ $t('gerovault.gov.make.hint', { threshold, owners: ownerCount }) }}</p>
          <div class="vault-gov__three">
            <div class="glass-tier vault-gov__tile">
              <span class="t-label">{{ $t('governance.drepDepositTitle') }}</span>
              <span class="vault-gov__tile-value g-num">{{ drepDepositText }} ADA</span>
              <span class="t-caption">{{ $t('gerovault.gov.make.depositCaption') }}</span>
            </div>
            <div class="glass-tier vault-gov__tile">
              <span class="t-label">{{ $t('gerovault.drepKeys.drepId') }}</span>
              <span v-if="drepId" class="g-mono vault-gov__mono" data-test="vault-gov-drep-id">{{ shortId(drepId) }}</span>
              <span v-else class="t-body-sm">{{ $t('gerovault.gov.make.idWaiting') }}</span>
              <span class="t-caption">{{ $t('gerovault.gov.make.idCaption') }}</span>
            </div>
            <div class="glass-tier vault-gov__tile">
              <span class="t-label">{{ $t('gerovault.gov.make.profile') }}</span>
              <span class="vault-gov__tile-value vault-gov__tile-value--sm">{{ $t('gerovault.gov.make.profileValue') }}</span>
              <span class="t-caption">{{ $t('gerovault.gov.make.profileCaption') }}</span>
            </div>
          </div>
          <!-- The dated backup path moves the vault's funds, never its DRep: the DRep script is the owners' alone. -->
          <GNote v-if="hasBackupPath" role="status" data-test="vault-gov-make-backup-note">{{ $t('gerovault.gov.make.backupNote') }}</GNote>
          <div class="vault-gov__actions">
            <GButton tier="secondary" :disabled="!drepId || drepState === 'loading'" data-test="vault-gov-register" @click="openBecomeDRep()">{{ $t('gerovault.gov.make.propose') }}</GButton>
            <span class="t-caption">{{ $t(drepId ? 'gerovault.gov.make.opens' : 'gerovault.gov.make.keysFirst') }}</span>
          </div>
        </CollapsibleCard>
        <VaultDRepKeysCard v-if="drepState !== 'registered'" :vault-id="vaultId" @changed="onKeysChanged()" />

        <!-- Open actions the registered vault votes on, closing soonest first. -->
        <section v-if="isDRep" class="glass-panel vault-gov__card" aria-labelledby="vault-gov-actions" data-test="vault-drep-actions">
          <div class="vault-gov__row">
            <div class="vault-gov__head">
              <h2 id="vault-gov-actions" class="t-heading">{{ $t('gerovault.drep.actionsTitle') }}</h2>
              <p class="t-body-sm vault-gov__text">{{ $t('gerovault.gov.actions.hint') }}</p>
            </div>
            <router-link class="t-body-sm" :to="{ name: 'governanceActions' }">{{ $t('gerovault.gov.actions.all') }}</router-link>
          </div>
          <div v-if="actionsState === 'loading'" class="vault-gov__loading" aria-busy="true">
            <div class="g-skeleton vault-gov__skeleton" />
            <div class="g-skeleton vault-gov__skeleton" />
          </div>
          <ErrorState v-else-if="actionsState === 'error'" :message="$t('gerovault.drep.actionsFailed')" retryable data-test="vault-drep-actions-error" @retry="readActions()" />
          <p v-else-if="actionRows.length === 0" class="t-body-sm vault-gov__text" data-test="vault-drep-actions-empty">{{ $t('gerovault.drep.actionsEmpty') }}</p>
          <ul v-else class="vault-gov__list">
            <li v-for="row in actionRows" :key="row.id">
              <router-link class="glass-tier vault-gov__action" :to="row.to" :data-test="`vault-drep-action-${row.id}`">
                <span class="vault-gov__pills">
                  <span class="t-caption">{{ row.type }}</span>
                  <span class="vault-gov__pill vault-gov__pill--sm">{{ $t('gerovault.gov.actions.active') }}</span>
                  <span v-if="row.days" class="vault-gov__pill vault-gov__pill--sm" :class="{ 'vault-gov__pill--warn': row.soon }">{{ row.days }}</span>
                  <span class="vault-gov__pill vault-gov__pill--sm" :class="`vault-gov__pill--${row.voteTone}`" data-test="vault-drep-vote-state">{{ row.voteText }}</span>
                </span>
                <span class="t-body-lg vault-gov__strong">{{ row.title }}</span>
              </router-link>
            </li>
          </ul>
        </section>

        <!-- How the vault voted, newest first. -->
        <section v-if="isDRep && status && status.recentVotes.length > 0" class="glass-panel vault-gov__card" aria-labelledby="vault-gov-record" data-test="vault-gov-record">
          <h2 id="vault-gov-record" class="t-label">{{ $t('gerovault.gov.record.title') }}</h2>
          <div class="vault-gov__record">
            <div v-for="vote in recordRows" :key="vote.id" class="vault-gov__record-row">
              <span class="vault-gov__record-text">
                <span class="t-caption">{{ vote.type }}</span>
                <span class="t-body vault-gov__strong">{{ vote.title }}</span>
              </span>
              <span class="vault-gov__pill">{{ vote.text }}</span>
            </div>
          </div>
        </section>

        <!-- A DRep vault keeps its own stake's vote delegate (it decides whether rewards can be withdrawn). -->
        <section v-if="account && isDRep" class="glass-panel vault-gov__card" aria-labelledby="vault-gov-change2">
          <div class="vault-gov__head">
            <h2 id="vault-gov-change2" class="t-heading">{{ $t('gerovault.gov.change.title') }}</h2>
            <p class="t-body-sm vault-gov__text">{{ $t('gerovault.gov.change.drepHint') }}</p>
          </div>
          <div class="vault-gov__three">
            <GButton tier="secondary" block data-test="vault-gov-choice-drep" @click="openDelegate('drep')">{{ $t('gerovault.gov.change.drep') }}</GButton>
            <GButton tier="secondary" block :disabled="current === 'abstain'" data-test="vault-gov-choice-abstain" @click="openDelegate('abstain')">
              {{ $t(current === 'abstain' ? 'gerovault.gov.change.abstaining' : 'gerovault.gov.change.abstain') }}
            </GButton>
            <GButton tier="secondary" block :disabled="current === 'noConfidence'" data-test="vault-gov-choice-noConfidence" @click="openDelegate('noConfidence')">
              {{ $t(current === 'noConfidence' ? 'gerovault.gov.change.noConfidenceSet' : 'gerovault.gov.change.noConfidence') }}
            </GButton>
          </div>
        </section>
      </div>

      <aside class="vault-gov__aside">
        <section class="glass-tier vault-gov__alert" :class="`vault-gov__alert--${alert.tone}`" :aria-label="$t('gerovault.gov.alerts.label')" data-test="vault-gov-alert">
          <v-icon size="18" aria-hidden="true">{{ alert.tone === 'ok' ? 'mdi-shield-check-outline' : 'mdi-alert-outline' }}</v-icon>
          <span class="t-body-sm">{{ alert.text }}</span>
        </section>

        <!-- The registered vault's DRep: its profile document, and retiring. -->
        <section v-if="isDRep && drepId" class="glass-panel vault-gov__card vault-gov__card--tight" aria-labelledby="vault-gov-me" data-test="vault-gov-drep-card">
          <h2 id="vault-gov-me" class="t-body-lg">{{ $t('gerovault.drep.title') }}</h2>
          <div class="vault-gov__id">
            <span class="g-mono vault-gov__mono">{{ shortId(drepId) }}</span>
            <CopyButton :value="drepId" x-small />
          </div>
          <GButton tier="secondary" compact data-test="vault-gov-update" @click="openBecomeDRep(true)">{{ $t('gerovault.gov.me.update') }}</GButton>
          <GButton tier="tertiary" compact data-test="vault-drep-retire" @click="retireOpen = true">{{ $t('gerovault.drep.retire') }}</GButton>
          <span class="t-caption">{{ $t('gerovault.drep.retireHint', { amount: refundText }) }}</span>
        </section>

        <!-- The vault as a DAO treasury (GV-94): many payments from one list, as proposals. -->
        <section class="glass-panel vault-gov__card vault-gov__card--tight" aria-labelledby="vault-gov-payout" data-test="vault-gov-payout">
          <h2 id="vault-gov-payout" class="t-body-lg">{{ $t('gerovault.payout.cardTitle') }}</h2>
          <p class="t-body-sm vault-gov__text">{{ $t('gerovault.payout.cardText') }}</p>
          <GButton tier="secondary" compact data-test="vault-gov-pay" @click="payoutOpen = true">{{ $t('gerovault.payout.title') }}</GButton>
        </section>

        <section class="glass-panel vault-gov__card vault-gov__card--tight" aria-labelledby="vault-gov-how">
          <h2 id="vault-gov-how" class="t-body-lg">{{ $t('gerovault.gov.how.title') }}</h2>
          <div v-for="item in HOW" :key="item.key" class="vault-gov__legend">
            <i :class="`vault-gov__legend-dot vault-gov__legend-dot--${item.tone}`" aria-hidden="true" />
            <span class="t-body-sm"><strong class="vault-gov__strong">{{ $t(`gerovault.gov.how.${item.key}.title`) }}</strong> {{ $t(`gerovault.gov.how.${item.key}.text`) }}</span>
          </div>
          <p class="t-caption vault-gov__text">{{ $t('gerovault.gov.how.more') }}</p>
        </section>

        <section v-if="pending.length > 0" class="glass-panel vault-gov__card vault-gov__card--tight" aria-labelledby="vault-gov-waiting" data-test="vault-gov-waiting">
          <h2 id="vault-gov-waiting" class="t-body-lg">{{ $t('gerovault.gov.waiting.title') }}</h2>
          <div v-for="p in pending" :key="p.proposalId" class="vault-gov__row">
            <span class="t-body-sm vault-gov__waiting-text">{{ displayLabel(p.memo) || $t('gerovault.gov.waiting.untitled') }}</span>
            <span class="vault-gov__pill vault-gov__pill--warn">{{ $t('gerovault.gov.vote.signatures', { signed: p.signed, threshold }) }}</span>
          </div>
          <router-link class="t-body-sm" :to="{ name: GEROVAULT_TAB_ROUTES.proposals, params: { vaultId } }">{{ $t('gerovault.gov.waiting.open') }}</router-link>
        </section>
      </aside>
    </div>

    <VaultVoteDelegateDialog
      v-if="account && delegateMode"
      :is-open="delegateMode !== null"
      :initial-mode="delegateMode"
      :current="current"
      :account="account"
      :spend="spend"
      :vault-name="vaultName"
      :stake-lovelace="stakeLovelace"
      @close="delegateMode = null"
    />
    <VaultPayoutDialog
      v-if="payoutOpen"
      :is-open="payoutOpen"
      :spend="spend"
      :vault-name="vaultName"
      @close="payoutOpen = false"
    />
    <VaultDRepRetireDialog
      v-if="retireOpen"
      :is-open="retireOpen"
      :spend="spend"
      :refund-lovelace="refund"
      @close="retireOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
/**
 * The vault's Governance tab (GV-92, GV-93), laid out as the design canvas draws it: the vault's
 * voting status; changing how its stake votes (the vote-delegate dialog); making it a DRep (the
 * owners' DRep keys, then Become a DRep with the vault as the signer); as a DRep, the open actions
 * it votes on (each opens the action's page with the vault's vote card) and how it voted; and in
 * the aside, what needs attention, how a vault votes, and its governance proposals still waiting
 * for signatures. Every action is a proposal the owners sign, made and signed in place.
 */
import { computed, onActivated, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import governanceApi from '@/api/governance-api';
import type { GovProposal } from '@/api/governance.types';
import CopyButton from '@/shared/components/CopyButton.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import CollapsibleCard from '@/shared/components/CollapsibleCard.vue';
import GNote from '@/shared/components/GNote.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { daysRemaining, isOpen } from '@/shared/utils/govLifecycle';
import NetworkStore from '@/stores/networkStore';
import { GEROVAULT_TAB_ROUTES, GEROVAULT_VOTE_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { useProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import { vaultRewardAccount } from '@/modules/gerovault/spend/buildStake';
import { utxoTotal, vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { adaText } from '@/modules/gerovault/spend/display';
import { useVaultSpend } from '@/modules/gerovault/spend/useVaultSpend';
import VaultDRepKeysCard from '@/modules/gerovault/governance/VaultDRepKeysCard.vue';
import VaultDRepRetireDialog from '@/modules/gerovault/governance/VaultDRepRetireDialog.vue';
import VaultVoteDelegateDialog from '@/modules/gerovault/governance/VaultVoteDelegateDialog.vue';
import VaultPayoutDialog from '@/modules/gerovault/payouts/VaultPayoutDialog.vue';
import { drepDepositOf, vaultDRepStatusOf, vaultVoteOn, type DelegateMode, type VaultDRepStatus, type VaultVote } from '@/modules/gerovault/governance/drepModel';
import { pendingGovProposals, pendingVoteOn, type PendingGovProposal } from '@/modules/gerovault/governance/govProposals';
import { koiosDRepSource, type DRepSource } from '@/modules/gerovault/governance/vaultDRepSource';
import { readVaultStakeAccount, walletStakeAccountSource, type StakeAccountSource, type VaultStakeAccount } from '@/modules/gerovault/staking/vaultStakeAccount';

defineOptions({ name: 'VaultGovernancePanel' });

const props = defineProps<{
  vaultId: string;
  /** A test or host passes its own readers. */
  accountSource?: StakeAccountSource;
  drepSource?: DRepSource;
  actionsSource?: () => Promise<readonly GovProposal[]>;
}>();

const KEYWORD = { abstain: 'drep_always_abstain', noConfidence: 'drep_always_no_confidence' } as const;
const HOW = [
  { key: 'delegate', tone: 'accent' },
  { key: 'drep', tone: 'success' },
  { key: 'timing', tone: 'warning' },
] as const;
/** At most this many open actions are listed (one page). */
const ACTIONS_PAGE = 50;
/** An action this close to expiry is marked. */
const SOON_DAYS = 7;

const router = useRouter();
const { t } = useTranslation();
const proposals = useProposalClient();
const vaultId = computed(() => props.vaultId);
const spend = useVaultSpend(vaultId);
const { load, wallet, walletId, protocolParameters, reload } = spend;
const ready = computed(() => (load.value.status === 'ready' ? load.value : null));
const threshold = computed(() => ready.value?.context.threshold ?? 0);
const ownerCount = computed(() => ready.value?.context.owners.length ?? 0);
const vaultName = computed(() => ready.value?.record.name ?? '');
const drepId = computed(() => ready.value?.context.drep?.drepId ?? null);
const hasBackupPath = computed(() => !!ready.value?.record.participants.some(p => p.role === 'backupHolder'));
const shortId = (id: string): string => `${id.slice(0, 10)}…${id.slice(-6)}`;

// ---- The vault's stake account (its vote delegate and rewards) and its ADA. ----
const account = ref<VaultStakeAccount | null>(null);
const accountState = ref<'loading' | 'ready' | 'error'>('loading');
const stakeLovelace = ref(0n);
/** When the stake account was last read (ms): a kept-alive tab reads it again once it is a minute old. */
let accountReadAt = 0;
/** `quiet`: keep showing what was read while it is read again (no skeleton). */
async function readAccount(quiet = false): Promise<void> {
  const current = ready.value;
  if (!current) return;
  accountReadAt = Date.now();
  if (!quiet || !account.value) accountState.value = 'loading';
  try {
    const source = props.accountSource ?? walletStakeAccountSource(wallet.value as { chain: string; network: string });
    account.value = await readVaultStakeAccount(vaultRewardAccount(current.context), source);
    accountState.value = 'ready';
  } catch {
    account.value = null;
    accountState.value = 'error';
  }
  try {
    stakeLovelace.value = utxoTotal(vaultUtxos(await current.reader.utxos(current.context.baseAddress), current.context)).lovelace;
  } catch {
    stakeLovelace.value = 0n;
  }
}

// ---- The vault as a DRep (the chain's record, through Koios). ----
const status = ref<VaultDRepStatus | null>(null);
const drepState = ref<'none' | 'loading' | 'unregistered' | 'registered' | 'error'>('none');
const isDRep = computed(() => drepState.value === 'registered');
async function readDRepStatus(): Promise<void> {
  const id = drepId.value;
  if (!id) {
    status.value = null;
    drepState.value = 'none';
    return;
  }
  drepState.value = 'loading';
  try {
    const source = props.drepSource ?? koiosDRepSource((wallet.value as { network?: string } | null)?.network ?? '');
    status.value = vaultDRepStatusOf(await source(id));
    drepState.value = status.value.registered ? 'registered' : 'unregistered';
  } catch {
    status.value = null;
    drepState.value = 'error';
  }
}

// ---- Open actions, and the vault's governance proposals waiting for signatures. ----
const actions = ref<readonly GovProposal[]>([]);
const actionsState = ref<'loading' | 'ready' | 'error'>('loading');
async function readActions(): Promise<void> {
  actionsState.value = 'loading';
  try {
    const network = (wallet.value as { network?: string } | null)?.network ?? '';
    const source = props.actionsSource ?? (async () => (await governanceApi.listProposals({ network, status: 'active', page: 1, pageSize: ACTIONS_PAGE })).items);
    actions.value = (await source())
      .filter(a => isOpen(a.status) && /^[0-9a-f]{64}$/.test(a.txHash) && Number.isSafeInteger(a.index) && a.index >= 0)
      .sort((a, b) => (a.expiresEpoch ?? Number.MAX_SAFE_INTEGER) - (b.expiresEpoch ?? Number.MAX_SAFE_INTEGER));
    actionsState.value = 'ready';
  } catch {
    actions.value = [];
    actionsState.value = 'error';
  }
}

const pending = ref<readonly PendingGovProposal[]>([]);
async function readPending(): Promise<void> {
  const current = ready.value;
  const id = walletId.value;
  if (!current || id === null) return;
  try {
    const listing = await proposals.list(id, current.context.vaultId);
    pending.value = await pendingGovProposals(listing.proposals, current.context.owners, pid => proposals.get(id, current.context.vaultId, pid));
  } catch {
    pending.value = [];
  }
}

watch(ready, current => {
  if (!current) return;
  void readAccount();
  void readDRepStatus();
  void readPending();
}, { immediate: true });
watch(isDRep, registered => { if (registered) void readActions(); });
/** What "Make the vault a DRep" holds, while it is folded: the deposit and the vault's DRep id. */
const makeSummary = computed(() => `${t('common.labelValue', { label: t('governance.drepDepositTitle'), value: `${drepDepositText.value} ADA` })} · ${drepId.value ? shortId(drepId.value) : t('gerovault.gov.make.idWaiting')}`);

/** A key was shared or added: the vault may have its DRep script now. */
async function onKeysChanged(): Promise<void> {
  await reload();
}

// ---- What the tab shows. ----
const current = computed<DelegateMode | 'none' | null>(() => {
  const drep = account.value?.drepId;
  if (!account.value) return null;
  if (!drep) return 'none';
  if (drep === KEYWORD.abstain) return 'abstain';
  if (drep === KEYWORD.noConfidence) return 'noConfidence';
  return 'drep';
});
/** The vault's ADA in whole ADA, as the canvas's tile shows it. */
const stakeText = computed(() => (stakeLovelace.value / 1_000_000n).toLocaleString('en-US'));
const stakeDepositText = computed(() => adaText(BigInt((protocolParameters.value as { stakeKeyDeposit?: number | string | bigint } | null)?.stakeKeyDeposit ?? 0)));
const drepDepositText = computed(() => adaText(drepDepositOf(protocolParameters.value)));
const refund = computed(() => status.value?.depositLovelace ?? drepDepositOf(protocolParameters.value));
const refundText = computed(() => adaText(refund.value));
const voteLabel = (vote: VaultVote): string => t(vote === 'yes' ? 'common.yes' : vote === 'no' ? 'common.no' : 'governance.abstain');

const hero = computed(() => {
  const a = account.value;
  const s = status.value;
  if (isDRep.value && s) {
    const pct = s.voteCount > 0 ? `${Math.round((100 * s.rationaleCount) / s.voteCount)}%` : '—';
    return {
      tone: s.active === false ? 'warning' : 'success',
      title: t('gerovault.gov.status.drepTitle'),
      pill: t(s.active === false ? 'gerovault.gov.status.drepInactive' : 'gerovault.gov.status.drepActive'),
      text: t('gerovault.gov.status.drepText', { threshold: threshold.value, owners: ownerCount.value }),
      tiles: [
        { key: 'votes', label: t('gerovault.gov.status.votes'), value: String(s.voteCount), caption: t('gerovault.gov.status.votesCaption') },
        { key: 'rationale', label: t('gerovault.gov.status.rationale'), value: pct, caption: t('gerovault.gov.status.rationaleCaption') },
        { key: 'expires', label: t('gerovault.gov.status.expires'), value: s.expiresEpoch !== null ? t('gerovault.gov.status.epoch', { n: s.expiresEpoch }) : '—', caption: t('gerovault.gov.status.expiresCaption') },
      ],
    };
  }
  const mode = current.value;
  const delegateName = mode === 'abstain' ? t('governance.status.abstaining.title')
    : mode === 'noConfidence' ? t('governance.status.noConfidence.title')
      : mode === 'drep' && a?.drepId ? shortId(a.drepId) : t('gerovault.governance.none');
  const rewards = a?.rewardsLovelace ?? 0n;
  return {
    tone: mode === 'none' ? 'muted' : 'accent',
    title: delegateName,
    pill: t(mode === 'none' ? 'gerovault.gov.status.noDelegate' : 'gerovault.gov.status.delegate'),
    text: t(mode === 'abstain' ? 'gerovault.gov.status.abstainText' : mode === 'noConfidence' ? 'gerovault.gov.status.noConfidenceText' : mode === 'drep' ? 'gerovault.gov.status.drepDelegateText' : 'gerovault.governance.noneHint'),
    tiles: [
      { key: 'stake', label: t('gerovault.gov.status.stake'), value: `${stakeText.value} ADA`, caption: t('gerovault.gov.status.stakeCaption') },
      { key: 'pool', label: t('gerovault.gov.status.pool'), value: a?.poolId ? shortId(a.poolId) : t('gerovault.gov.status.noPool'), caption: t(a?.registered ? 'gerovault.gov.status.registered' : 'gerovault.gov.status.notRegistered') },
      {
        key: 'rewards',
        label: t('gerovault.gov.status.rewards'),
        value: rewards > 0n ? `${adaText(rewards)} ADA` : t('gerovault.gov.status.noRewards'),
        caption: t(mode === 'none' ? 'gerovault.gov.status.rewardsLocked' : 'gerovault.gov.status.rewardsOpen'),
      },
    ],
  };
});

const typeLabel = (type: string): string => {
  const key = `governance.actionType.${String(type ?? '').toLowerCase()}`;
  const text = t(key);
  return text === key ? String(type ?? '') : text;
};
const titleOf = (action: GovProposal): string => action.title?.trim() || t('governance.untitledActionTitle', { type: typeLabel(action.type), id: `${action.txHash.slice(0, 8)}…#${action.index}` });

const currentEpoch = computed(() => NetworkStore.getCurrentEpoch());
const actionRows = computed(() => actions.value.map(action => {
  const ref = `${action.txHash}#${action.index}`;
  const days = daysRemaining(currentEpoch.value, action.expiresEpoch);
  const waiting = pendingVoteOn(pending.value, ref);
  const voted = status.value ? vaultVoteOn(status.value, action) : null;
  return {
    id: action.govActionId,
    to: { name: GEROVAULT_VOTE_ROUTE, params: { vaultId: props.vaultId, txHash: action.txHash, index: String(action.index) } },
    type: typeLabel(action.type),
    title: titleOf(action),
    days: days !== null ? t('gerovault.gov.actions.days', { n: Math.max(0, Math.round(days)) }) : '',
    soon: days !== null && days <= SOON_DAYS,
    voteTone: waiting ? 'warn' : voted ? 'ok' : 'accent',
    voteText: waiting
      ? t('gerovault.gov.vote.positionProposed', { vote: voteLabel(waiting.vote), signed: waiting.proposal.signed, threshold: threshold.value })
      : voted ? t('gerovault.drep.voted', { vote: voteLabel(voted) }) : t('gerovault.gov.vote.positionNone'),
  };
}));

const recordRows = computed(() => (status.value?.recentVotes ?? []).map(vote => {
  const match = actions.value.find(a => vote.ids.some(id => id === a.govActionId.toLowerCase() || id === `${a.txHash}#${a.index}` || id === (a.govActionIdCip129 ?? '').toLowerCase()));
  const ref = vote.ids.find(id => id.includes('#')) ?? vote.ids[0];
  return {
    id: vote.ids[0],
    type: match ? typeLabel(match.type) : t('gerovault.gov.record.action'),
    title: match ? titleOf(match) : `${ref.slice(0, 12)}…`,
    text: t('gerovault.drep.voted', { vote: voteLabel(vote.vote) }),
  };
}));

const alert = computed(() => {
  const a = account.value;
  if (isDRep.value && status.value?.active === false) return { tone: 'warn', text: t('gerovault.gov.alerts.inactive') };
  if (a && !a.drepId && a.rewardsLovelace > 0n) return { tone: 'warn', text: t('gerovault.gov.alerts.rewardsLocked') };
  if (a?.drepId) return { tone: 'ok', text: t('gerovault.gov.alerts.ok') };
  return { tone: 'ok', text: t('gerovault.gov.alerts.nothing') };
});

// ---- The dialogs and Become a DRep. ----
const delegateMode = ref<DelegateMode | null>(null);
function openDelegate(mode: DelegateMode): void {
  delegateMode.value = mode;
}
const retireOpen = ref(false);
const payoutOpen = ref(false);

function openBecomeDRep(update = false): void {
  void router.push({ name: 'governanceRegister', query: { vault: props.vaultId, ...(update ? { update: '1' } : {}) } });
}

// Kept alive between tabs (GerovaultTabPanel): shown again after a minute, the account is read again quietly.
onActivated(() => {
  if (accountReadAt && Date.now() - accountReadAt >= 60_000) void readAccount(true);
});
</script>

<style scoped lang="scss">
.vault-gov__grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: var(--g-s-4); align-items: start; }
.vault-gov__main, .vault-gov__aside { display: flex; flex-direction: column; gap: var(--g-s-4); min-width: 0; }
.vault-gov__card { padding: var(--g-s-5); display: flex; flex-direction: column; gap: var(--g-s-4); min-width: 0; }
.vault-gov__card--tight { padding: var(--g-s-4); gap: var(--g-s-3); }
.vault-gov__card h2 { margin: 0; }
.vault-gov__hero { position: relative; overflow: hidden; }
.vault-gov__hero::before { content: ""; position: absolute; inset: 0 0 auto 0; height: 2px; background: linear-gradient(90deg, var(--g-grad-1), var(--g-grad-2)); }
.vault-gov__row { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.vault-gov__title { display: flex; align-items: center; gap: var(--g-s-2); }
.vault-gov__dot { width: 10px; height: 10px; border-radius: var(--g-r-pill); background: var(--g-text-3); }
.vault-gov__dot--success { background: var(--g-success); }
.vault-gov__dot--warning { background: var(--g-warning); }
.vault-gov__dot--accent { background: var(--g-accent); }
.vault-gov__head { display: flex; flex-direction: column; gap: 2px; }
.vault-gov__text { margin: 0; color: var(--g-text-2); }
.vault-gov__strong { color: var(--g-text-1); }
.vault-gov__tiles, .vault-gov__three { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--g-s-3); }
.vault-gov__tile { display: flex; flex-direction: column; gap: var(--g-s-1); padding: var(--g-s-3) var(--g-s-4); min-width: 0; }
.vault-gov__tile-value { font-size: 20px; font-weight: 600; color: var(--g-text-1); overflow-wrap: anywhere; }
.vault-gov__tile-value--sm { font-size: 16px; }
.vault-gov__mono { overflow-wrap: anywhere; color: var(--g-text-1); }
.vault-gov__pill { display: inline-flex; align-items: center; height: 24px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); font-size: 12px; border: 1px solid var(--g-hairline-2); color: var(--g-text-2); white-space: nowrap; }
.vault-gov__pill--sm { height: 20px; padding: 0 var(--g-s-2); }
.vault-gov__pill--ok { background: var(--g-success-fill); border-color: var(--g-success-line); color: var(--g-success); }
.vault-gov__pill--warn { background: var(--g-warning-fill); border-color: var(--g-warning-line); color: var(--g-warning); }
.vault-gov__pill--accent { border-color: var(--g-accent); color: var(--g-text-1); }
.vault-gov__actions { display: flex; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.vault-gov__loading { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-gov__skeleton { height: 20px; border-radius: var(--g-r-control); }
.vault-gov__skeleton--short { width: 60%; }
.vault-gov__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-gov__action { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-3) var(--g-s-4); text-decoration: none; color: inherit; }
.vault-gov__pills { display: flex; gap: var(--g-s-2); align-items: center; flex-wrap: wrap; }
.vault-gov__record { display: flex; flex-direction: column; }
.vault-gov__record-row { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); min-height: 48px; border-bottom: 1px solid var(--g-hairline-1); }
.vault-gov__record-row:last-child { border-bottom: 0; }
.vault-gov__record-text { display: flex; flex-direction: column; min-width: 0; }
.vault-gov__alert { display: flex; align-items: center; gap: var(--g-s-2); padding: var(--g-s-3) var(--g-s-4); }
.vault-gov__alert--ok { color: var(--g-success); }
.vault-gov__alert--warn { color: var(--g-warning); }
.vault-gov__alert .t-body-sm { color: var(--g-text-2); }
.vault-gov__id { display: flex; align-items: center; gap: var(--g-s-2); }
.vault-gov__legend { display: flex; gap: var(--g-s-2); align-items: flex-start; }
.vault-gov__legend-dot { flex: none; width: 8px; height: 8px; border-radius: var(--g-r-pill); margin-top: 6px; }
.vault-gov__legend-dot--accent { background: var(--g-accent); }
.vault-gov__legend-dot--success { background: var(--g-success); }
.vault-gov__legend-dot--warning { background: var(--g-warning); }
.vault-gov__waiting-text { min-width: 0; overflow-wrap: anywhere; }
@media (max-width: 960px) {
  .vault-gov__grid { grid-template-columns: minmax(0, 1fr); }
  .vault-gov__tiles, .vault-gov__three { grid-template-columns: minmax(0, 1fr); }
}
</style>
