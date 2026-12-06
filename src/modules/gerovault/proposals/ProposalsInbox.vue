<template>
  <!-- The vault's proposals, as the design canvas draws the inbox: what each one is and moves,
       where it stands, when it expires, who proposed it, and the one action it offers. -->
  <section class="glass-panel proposals" data-test="proposals" :aria-busy="state === 'loading' ? 'true' : 'false'">
    <header class="proposals__head">
      <h2 class="t-heading proposals__heading">{{ $t('gerovault.tabs.proposals') }}</h2>
      <div v-if="room?.available" class="proposals__filters" role="group" :aria-label="$t('gerovault.proposals.filter.label')">
        <button
          v-for="option in PROPOSAL_FILTERS"
          :key="option"
          type="button"
          class="t-caption proposals__filter"
          :class="{ 'proposals__filter--on': filter === option }"
          :aria-pressed="filter === option ? 'true' : 'false'"
          :data-test="`proposals-filter-${option}`"
          @click="setFilter(option)"
        >
          {{ $t(filterKey(option)) }}<span v-if="option !== 'closed'" class="g-num proposals__count">{{ counts[option] }}</span>
        </button>
      </div>
      <GButton v-if="room?.available" tier="tertiary" compact :loading="syncing" :aria-label="$t('common.refresh')" data-test="proposals-refresh" @click="emit('refresh')">
        <v-icon size="small" aria-hidden="true">mdi-refresh</v-icon>
      </GButton>
    </header>

    <!-- One line for where the room stands; it keeps its height so the list below never jumps. -->
    <p class="t-caption proposals__status" role="status" data-test="proposals-status">{{ statusText }}</p>

    <div v-if="state === 'loading'" class="g-skeleton proposals__skeleton" role="status" :aria-label="$t('common.loading')"></div>
    <ErrorState v-else-if="state === 'failed'" :message="$t('gerovault.proposals.loadFailed')" retryable @retry="emit('reload')" />

    <!-- No room: this vault's owners sign by file, as before. -->
    <div v-else-if="room && !room.available" class="proposals__no-room" data-test="proposals-no-room">
      <GNote icon="mdi-file-sign">
        <strong>{{ $t('gerovault.proposals.noRoom.title') }}</strong>
        {{ $t(noRoomKey(room.reason)) }}
      </GNote>
      <GButton tier="secondary" compact :to="{ name: GEROVAULT_IMPORT_SIGNATURES_ROUTE, params: { vaultId: record.vaultId } }">
        {{ $t('gerovault.proposals.noRoom.files') }}
      </GButton>
    </div>

    <EmptyState v-else-if="entries.length === 0" icon="mdi-file-sign" :message="$t(emptyKey)" />

    <ul v-else class="proposals__list" data-test="proposals-list">
      <li v-for="{ row, summary, action, left, title, sub, sent } in entries" :key="row.view.proposalId" class="proposals__row" :data-test="`proposal-row-${row.view.proposalId}`">
        <div class="proposals__what">
          <!-- The whole row opens the proposal: this link is stretched over it. -->
          <router-link class="t-body proposals__title" :to="proposalTo(row)" data-test="proposal-title">{{ title }}</router-link>
          <span class="t-body-sm proposals__sub" data-test="proposal-sub">{{ sub }}</span>
          <span v-if="summary && row.view.memo === '' && summary.more > 0" class="t-caption proposals__sub">{{ $t('gerovault.proposals.row.more', { count: summary.more }) }}</span>
        </div>

        <div class="proposals__where">
          <StateChip :tone="stateTone(row.state)" data-test="proposal-state">{{ $t(stateKey(row.state)) }}</StateChip>
          <!-- Sent or confirmed: the transaction it became, not who signed. -->
          <span v-if="sent && row.view.txId" class="t-caption g-mono proposals__tx" data-test="proposal-tx">{{ shortTxId(row.view.txId) }}</span>
          <span v-else class="proposals__meter" :class="{ 'proposals__meter--off': row.state === 'expired' }" data-test="proposal-meter">
            <span class="proposals__bars" aria-hidden="true">
              <span v-for="n in row.threshold" :key="n" class="proposals__bar" :class="{ 'proposals__bar--on': n <= row.signed }"></span>
            </span>
            <span class="t-caption g-mono">{{ $t('gerovault.proposals.row.signed', { signed: Math.min(row.signed, row.threshold), threshold: row.threshold }) }}</span>
          </span>
        </div>

        <div class="proposals__when">
          <span v-if="row.view.uploadFailed" class="t-caption g-mono" data-test="proposal-upload-failed">{{ $t('gerovault.proposals.row.uploadFailed') }}</span>
          <span v-else-if="row.view.unsent > 0" class="t-caption g-mono" data-test="proposal-sending">
            {{ $t(sendStalled ? 'gerovault.proposals.row.notSent' : 'gerovault.proposals.row.sending', { count: row.view.unsent }) }}
          </span>
          <span v-else-if="left && !row.closed" class="t-caption g-mono" :class="{ 'proposals__near': left.near }" data-test="proposal-expiry">
            {{ $t('gerovault.proposals.row.exp', { time: left.text }) }}
          </span>
          <span v-else-if="row.view.expiresAt !== undefined && row.state === 'expired'" class="t-caption g-mono" data-test="proposal-expiry">{{ timeText(row.view.expiresAt) }}</span>
          <span class="t-caption g-mono" data-test="proposal-who">{{ whoWhen(row) }}</span>
        </div>

        <GButton
          class="proposals__action"
          compact
          :tier="action === 'sign' || action === 'submit' ? 'primary' : action === 'rebuild' ? 'secondary' : 'tertiary'"
          :to="action === 'rebuild' ? rebuildTo(row) : proposalTo(row)"
          :data-test="`proposal-action-${action}`"
        >
          {{ $t(ACTION_KEYS[action]) }}
        </GButton>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_IMPORT_SIGNATURES_ROUTE, GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_SPEND_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { adaText, participantName } from '@/modules/gerovault/spend/display';
import { participantByCredential, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import StateChip from './StateChip.vue';
import type { RoomView } from './proposalClient';
import { ageText, countdown, countdownText, destinationText, rowAction, shortTxId, type RowAction } from './proposalDisplay';
import { PROPOSAL_FILTERS, filterKey, filterRows, noRoomKey, stateKey, stateTone, syncErrorKey, type ProposalFilter, type ProposalRow, type RowSummary } from './proposalModel';

defineOptions({ name: 'ProposalsInbox' });

const props = withDefaults(defineProps<{
  record: VaultRecord;
  /** What `useVaultProposals` worked out (the tab owns it, so the cards beside the list read the same rows). */
  state: 'loading' | 'ready' | 'failed';
  syncing: boolean;
  room: RoomView | undefined;
  rows: readonly ProposalRow[];
  summaries: ReadonlyMap<string, RowSummary>;
  context: VaultSpendContext | undefined;
  /** This device's clock, ticking: the countdowns follow it. */
  nowMs: number;
  /** This wallet can sign for a vault here (a recovery-phrase or PassKey wallet): otherwise no row offers Sign. */
  canSignHere?: boolean;
}>(), { canSignHere: true });
const emit = defineEmits<{ (e: 'refresh'): void; (e: 'reload'): void }>();

const { t } = useTranslation();

const ACTION_KEYS: Readonly<Record<RowAction, string>> = {
  sign: 'common.sign',
  submit: 'common.submit',
  view: 'gerovault.proposals.action.view',
  rebuild: 'gerovault.proposals.action.rebuild',
};

const filter = ref<ProposalFilter>('all');
function setFilter(next: ProposalFilter): void {
  filter.value = next;
}
const shown = computed(() => filterRows(props.rows, filter.value));
const counts = computed<Record<ProposalFilter, number>>(() => ({
  all: props.rows.length,
  needsMe: filterRows(props.rows, 'needsMe').length,
  closed: filterRows(props.rows, 'closed').length,
}));
const emptyKey = computed(() => (filter.value === 'all' ? 'gerovault.tabEmpty.proposals' : `gerovault.proposals.empty.${filter.value}`));

/** What leaves, as the row's amount: `-12,500 ADA`, and how many tokens go with it. */
function amountText(summary: RowSummary, sign = '−'): string {
  const ada = t('gerovault.spend.ada', { amount: `${sign}${adaText(summary.leaves.lovelace)}` });
  return summary.leaves.tokens.length > 0 ? t('gerovault.proposals.row.withTokens', { amount: ada, count: summary.leaves.tokens.length }) : ada;
}

const entries = computed(() => shown.value.map(row => {
  const summary = props.summaries.get(row.view.proposalId);
  const memo = row.view.memo;
  // The title is the proposer's note (a claim, shown isolated); without one, what the proposal does.
  const title = memo !== ''
    ? displayLabel(memo)
    : summary ? t('gerovault.proposals.row.send', { amount: amountText(summary, '') }) : t(row.view.status === 'open' ? 'gerovault.proposals.row.reading' : stateKey(row.state));
  const to = summary ? destinationText(summary.to, t('gerovault.vault.title')) : '';
  const sub = summary ? (to ? `${amountText(summary)} · ${to}` : amountText(summary)) : '';
  const time = countdown(row.view.expiresAt, props.nowMs);
  return {
    row,
    summary,
    action: rowAction(row, props.canSignHere),
    left: time ? { near: time.near, text: countdownText(time, t) } : null,
    title,
    sub,
    sent: row.state === 'submitted' || row.state === 'confirmed',
  };
}));

/** Who proposed it and how long ago this device has had it: `Dana · 3h`. */
function whoWhen(row: ProposalRow): string {
  const context = props.context;
  const credential = row.view.proposer;
  const age = ageText(row.view.createdAt, props.nowMs, t);
  // Prepared by a proposer device (GV-111): its label and role, never an owner's name.
  if (row.view.preparedBy) return `${t('gerovault.proposals.row.proposer', { name: displayLabel(row.view.preparedBy.label) })} · ${age}`;
  if (!context || !credential) return age;
  const participant = participantByCredential(context, credential);
  const fallback = t('gerovault.spend.signers.owner', { n: context.owners.indexOf(credential) + 1 });
  if (!participant) return `${fallback} · ${age}`;
  if (participant.self) return `${t('gerovault.proposals.row.you')} · ${age}`;
  return `${participantName(participant, fallback)} · ${age}`;
}

const proposalTo = (row: ProposalRow) => ({ name: GEROVAULT_PROPOSAL_ROUTE, params: { vaultId: row.view.vaultId, proposalId: row.view.proposalId } });
/** New proposal, pre-filled from this one: nothing is signed by opening it. */
const rebuildTo = (row: ProposalRow) => ({ name: GEROVAULT_SPEND_ROUTE, params: { vaultId: row.view.vaultId }, query: { rebuild: row.view.proposalId } });

/** Where the room stands, in one line: a failed pull, an upload that is paced, or nothing. */
const statusText = computed(() => {
  const current = props.room;
  if (!current?.available) return '';
  const key = syncErrorKey(current.syncError);
  if (key) return t(key);
  return props.syncing ? t('gerovault.proposals.sync.checking') : '';
});
/** The room cannot take this device's frames now (switched off, unreachable): a row never says it is sending. */
const sendStalled = computed(() => !!props.room?.syncError && props.room.syncError !== 'rate_limited');

const formatter = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const timeText = (unixSeconds: number): string => formatter.format(new Date(unixSeconds * 1000));
</script>

<style scoped>
.proposals {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  min-width: 0;
  /* The rows lay themselves out by the room the list has, not by the window (the drawer, the cards beside it). */
  container-type: inline-size;
}
.proposals__head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
.proposals__heading {
  flex: 1;
  margin: 0;
}
.proposals__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.proposals__filter {
  padding: var(--g-s-1) var(--g-s-2);
  color: var(--g-text-2);
  background: transparent;
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-chip);
  cursor: pointer;
  transition: color var(--g-dur-fast), border-color var(--g-dur-fast);
}
.proposals__filter--on {
  color: var(--g-text-1);
  border-color: var(--g-hairline-3);
}
.proposals__count {
  margin-inline-start: var(--g-s-1);
}
.proposals__status {
  min-height: 1lh;
  margin: 0;
  color: var(--g-text-2);
}
.proposals__skeleton {
  height: calc(var(--g-row-h-panel) * 3);
}
.proposals__no-room {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-3);
}
.proposals__list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}
.proposals__row {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(120px, 160px) minmax(88px, 120px) minmax(88px, auto);
  align-items: center;
  gap: var(--g-s-4);
  padding: var(--g-s-3) var(--g-s-2);
  border-radius: var(--g-r-control);
  transition: background-color var(--g-dur-fast);
}
.proposals__row + .proposals__row {
  border-top: 1px solid var(--g-hairline-1);
}
.proposals__row:hover {
  background: var(--g-hairline-1);
}
.proposals__what,
.proposals__where,
.proposals__when {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.proposals__where {
  align-items: flex-start;
}
.proposals__title {
  color: var(--g-text-1);
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* The stretched link: the whole row is the way into the proposal. */
.proposals__title::after {
  content: '';
  position: absolute;
  inset: 0;
}
.proposals__sub,
.proposals__when,
.proposals__tx {
  color: var(--g-text-2);
}
.proposals__sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.proposals__meter {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  color: var(--g-text-2);
}
.proposals__bars {
  display: flex;
  gap: var(--g-s-1);
}
.proposals__bar {
  width: var(--g-s-4);
  height: var(--g-s-1);
  background: var(--g-hairline-3);
  border-radius: var(--g-r-pill);
}
.proposals__bar--on {
  background: var(--g-accent);
}
/* An expired proposal's signatures count for nothing any more: its meter is grey. */
.proposals__meter--off .proposals__bar--on {
  background: var(--g-text-3);
}
.proposals__near {
  color: var(--g-warning);
}
/* Above the stretched link, so the button is its own target. */
.proposals__action {
  position: relative;
  justify-self: end;
}
/* Too narrow for four columns: what it is and its action stay on the first line, the rest goes under. */
@container (max-width: 620px) {
  .proposals__row {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: var(--g-s-2);
  }
  .proposals__what {
    grid-column: 1;
  }
  .proposals__action {
    grid-column: 2;
    grid-row: 1;
  }
  .proposals__where,
  .proposals__when {
    grid-column: 1 / -1;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--g-s-3);
  }
}
</style>
