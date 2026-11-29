<template>
  <!-- The vault's proposals: what each one moves and to whom, where it stands, who signed. -->
  <section class="glass-panel proposals" data-test="proposals" :aria-busy="state === 'loading' ? 'true' : 'false'">
    <header class="proposals__head">
      <h2 class="t-heading proposals__title">{{ $t('gerovault.tabs.proposals') }}</h2>
      <div v-if="room?.available" class="proposals__filters" role="group" :aria-label="$t('gerovault.proposals.filter.label')">
        <GButton
          v-for="option in PROPOSAL_FILTERS"
          :key="option"
          compact
          :tier="filter === option ? 'secondary' : 'tertiary'"
          :aria-pressed="filter === option ? 'true' : 'false'"
          :data-test="`proposals-filter-${option}`"
          @click="setFilter(option)"
        >
          {{ $t(filterKey(option)) }}<span class="g-num proposals__count">{{ counts[option] }}</span>
        </GButton>
      </div>
      <GButton v-if="room?.available" tier="tertiary" compact :loading="syncing" :aria-label="$t('common.refresh')" data-test="proposals-refresh" @click="refresh()">
        <v-icon size="small" aria-hidden="true">mdi-refresh</v-icon>
      </GButton>
    </header>

    <!-- One line for where the room stands; it keeps its height so the list below never jumps. -->
    <p class="t-caption proposals__status" role="status" data-test="proposals-status">{{ statusText }}</p>

    <div v-if="state === 'loading'" class="g-skeleton proposals__skeleton" role="status" :aria-label="$t('common.loading')"></div>
    <ErrorState v-else-if="state === 'failed'" :message="$t('gerovault.proposals.loadFailed')" retryable @retry="reload()" />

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

    <EmptyState v-else-if="shown.length === 0" icon="mdi-file-sign" :message="$t(emptyKey)" />

    <ul v-else class="proposals__list" data-test="proposals-list">
      <li v-for="{ row, summary } in entries" :key="row.view.proposalId" class="proposals__item">
        <router-link
          class="proposals__row"
          :to="{ name: GEROVAULT_PROPOSAL_ROUTE, params: { vaultId: row.view.vaultId, proposalId: row.view.proposalId } }"
          :data-test="`proposal-row-${row.view.proposalId}`"
        >
          <div class="proposals__what">
            <template v-if="summary">
              <VaultValue :value="summary.leaves" negative :details="detailsVisible" />
              <p v-if="summary.to" class="t-body-sm proposals__to">
                <span class="proposals__label">{{ $t('gerovault.spend.sheet.to') }}</span>
                <span class="g-mono proposals__address">{{ summary.to.address }}</span>
                <span v-if="summary.more > 0" class="proposals__label">
                  {{ $t('gerovault.proposals.row.more', { count: summary.more }) }}
                </span>
              </p>
            </template>
            <p v-else class="t-body proposals__pending">{{ $t(row.view.status === 'open' ? 'gerovault.proposals.row.reading' : stateKey(row.state)) }}</p>
            <p v-if="row.view.memo" class="t-body-sm proposals__memo" data-test="proposal-memo">{{ displayLabel(row.view.memo) }}</p>
          </div>

          <div class="proposals__where">
            <span class="t-caption proposals__chip" :class="`proposals__chip--${stateTone(row.state)}`" data-test="proposal-state">{{ $t(stateKey(row.state)) }}</span>
            <span class="t-caption g-num proposals__meter" data-test="proposal-meter">
              {{ $t('gerovault.proposals.row.signed', { signed: row.signed, threshold: row.threshold }) }}
            </span>
            <v-progress-linear
              :model-value="Math.min(row.signed, row.threshold)"
              :max="row.threshold"
              color="primary"
              bg-color="surface"
              rounded
              height="4"
              aria-hidden="true"
            />
            <span v-if="row.view.uploadFailed" class="t-caption proposals__expiry" data-test="proposal-upload-failed">
              {{ $t('gerovault.proposals.row.uploadFailed') }}
            </span>
            <span v-else-if="row.view.unsent > 0" class="t-caption proposals__expiry" data-test="proposal-sending">
              {{ $t(sendStalled ? 'gerovault.proposals.row.notSent' : 'gerovault.proposals.row.sending', { count: row.view.unsent }) }}
            </span>
            <span v-else-if="row.view.expiresAt !== undefined" class="t-caption g-num proposals__expiry">
              {{ $t(row.state === 'expired' ? 'gerovault.proposals.row.expired' : 'gerovault.proposals.row.expires', { time: timeText(row.view.expiresAt) }) }}
            </span>
          </div>
        </router-link>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, toRef } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { GEROVAULT_IMPORT_SIGNATURES_ROUTE, GEROVAULT_PROPOSAL_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import VaultValue from '@/modules/gerovault/spend/components/VaultValue.vue';
import { PROPOSAL_FILTERS, filterKey, filterRows, noRoomKey, stateKey, stateTone, syncErrorKey, type ProposalFilter } from './proposalModel';
import { useVaultProposals } from './useVaultProposals';

defineOptions({ name: 'ProposalsInbox' });

const props = withDefaults(defineProps<{
  record: VaultRecord;
  walletId: number;
  /** The vault's UTxOs from the chain reader, and whether that read answered. */
  utxos: readonly Cardano.Utxo[];
  utxosKnown: boolean;
  /** The Details layer is on: show each token's policy id. */
  detailsVisible?: boolean;
}>(), { detailsVisible: false });

const { t } = useTranslation();
const { state, syncing, room, rows, summaries, refresh, reload } = useVaultProposals({
  walletId: toRef(props, 'walletId'),
  record: toRef(props, 'record'),
  utxos: toRef(props, 'utxos'),
  utxosKnown: toRef(props, 'utxosKnown'),
});

const filter = ref<ProposalFilter>('all');
function setFilter(next: ProposalFilter): void {
  filter.value = next;
}
const shown = computed(() => filterRows(rows.value, filter.value));
const counts = computed<Record<ProposalFilter, number>>(() => ({
  all: rows.value.length,
  needsMe: filterRows(rows.value, 'needsMe').length,
  closed: filterRows(rows.value, 'closed').length,
}));
const entries = computed(() => shown.value.map(row => ({ row, summary: summaries.value.get(row.view.proposalId) })));
const emptyKey = computed(() => (filter.value === 'all' ? 'gerovault.tabEmpty.proposals' : `gerovault.proposals.empty.${filter.value}`));

/** Where the room stands, in one line: a failed pull, an upload that is paced, or nothing. */
const statusText = computed(() => {
  const current = room.value;
  if (!current?.available) return '';
  const key = syncErrorKey(current.syncError);
  if (key) return t(key);
  return syncing.value ? t('gerovault.proposals.sync.checking') : '';
});

/** The room cannot take this device's frames now (switched off, unreachable): a row never says it is sending. */
const sendStalled = computed(() => !!room.value?.syncError && room.value.syncError !== 'rate_limited');

const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const timeText = (unixSeconds: number): string => formatter.format(new Date(unixSeconds * 1000));
</script>

<style scoped>
.proposals {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
}
.proposals__head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}
.proposals__title {
  flex: 1;
  margin: 0;
}
.proposals__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-1);
}
.proposals__count {
  margin-inline-start: var(--g-s-2);
  color: var(--g-text-3);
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
.proposals__item + .proposals__item {
  border-top: 1px solid var(--g-hairline-1);
}
.proposals__row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(160px, 220px);
  gap: var(--g-s-4);
  padding: var(--g-s-3) var(--g-s-2);
  color: inherit;
  text-decoration: none;
  border-radius: var(--g-r-control);
  transition: background-color var(--g-dur-fast);
}
.proposals__row:hover {
  background: var(--g-hairline-1);
}
.proposals__what,
.proposals__where {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.proposals__where {
  align-items: stretch;
}
.proposals__to,
.proposals__memo,
.proposals__pending {
  margin: 0;
  overflow-wrap: anywhere;
}
.proposals__label {
  color: var(--g-text-2);
}
.proposals__address {
  margin-inline: var(--g-s-1);
}
.proposals__memo {
  color: var(--g-text-2);
}
.proposals__chip {
  align-self: flex-start;
  padding: 0 var(--g-s-2);
  color: var(--g-text-2);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
}
.proposals__chip--warning {
  color: var(--g-warning);
  background: var(--g-warning-fill);
  border-color: var(--g-warning-line);
}
.proposals__chip--success {
  color: var(--g-success);
  background: var(--g-success-fill);
  border-color: var(--g-success-line);
}
.proposals__chip--error {
  color: var(--g-error);
  background: var(--g-error-fill);
  border-color: var(--g-error-line);
}
.proposals__meter,
.proposals__expiry {
  color: var(--g-text-2);
}
@media (max-width: 640px) {
  .proposals__row {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
