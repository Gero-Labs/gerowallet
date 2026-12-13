<template>
  <section class="vault-history glass-liquid glass-actions" data-test="vault-history" :aria-busy="state === 'loading' ? 'true' : 'false'">
    <div class="vault-history__head">
      <h2 class="t-heading">{{ $t('gerovault.tabs.history') }}</h2>
      <InfoTooltip :label="$t('gerovault.detail.history.aboutLabel')" :text="$t('gerovault.detail.history.about')" />
    </div>

    <div v-if="state === 'loading' || state === 'idle'" class="g-skeleton vault-history__skeleton" role="status" :aria-label="$t('common.loading')"></div>
    <p v-else-if="state === 'unavailable'" class="t-body-sm">{{ $t('gerovault.detail.chainUnavailable') }}</p>
    <ErrorState v-else-if="state === 'error'" :message="$t('gerovault.detail.history.failed')" retryable @retry="$emit('retry')" />
    <EmptyState v-else-if="entries.length === 0" icon="mdi-history" :message="$t('gerovault.tabEmpty.history')" />
    <template v-else>
      <ul class="vault-history__list" data-test="vault-history-list">
        <li v-for="{ entry, event } in rows" :key="entry.txHash" class="vault-history__row" data-test="vault-history-row">
          <div class="vault-history__when">
            <span class="t-body-sm g-num">{{ entry.blockTime !== null ? formatTime(entry.blockTime) : $t('gerovault.detail.history.pending') }}</span>
            <span v-if="entry.blockHeight !== null" class="t-caption g-num">{{ $t('gerovault.detail.history.block', { height: entry.blockHeight.toLocaleString(locale) }) }}</span>
          </div>
          <div class="vault-history__body">
            <!-- A policy event moves no value of its own: no amount, and nothing counted in or out. -->
            <p v-if="event" class="vault-history__event" data-test="vault-history-policy-event">
              <span class="vault-history__kind t-caption">
                <v-icon size="14" aria-hidden="true">mdi-shield-check-outline</v-icon>
                {{ $t('gerovault.detail.history.policyEvent') }}
              </span>
              <span class="t-body-sm">{{ $t(EVENT_LABEL[event.kind]) }}</span>
              <span class="vault-history__destination">
                <span class="g-mono t-body-sm">
                  <span :title="event.dustAddress" data-test="vault-history-dust-address" aria-hidden="true">{{ shortAddress(event.dustAddress) }}</span>
                  <span class="g-sr-only">{{ event.dustAddress }}</span>
                </span>
                <CopyButton small :value="event.dustAddress" :label="$t('gerovault.detail.history.copyDust')" />
              </span>
            </p>
            <div class="vault-history__tx">
              <ChunkedValue :value="entry.txHash" copy :copy-label="$t('gerovault.detail.history.copyTx')" />
              <ExplorerLink type="tx" :id="entry.txHash" x-small :network="explorerNetwork" />
            </div>
          </div>
        </li>
      </ul>
      <GButton v-if="more" tier="secondary" compact :loading="loadingMore" data-test="vault-history-more" @click="$emit('more')">
        {{ $t('gerovault.detail.history.more') }}
      </GButton>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import '@/shared/styles/glass-actions.css';
import GButton from '@/shared/components/GButton/GButton.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import type { VaultNetwork } from '@/shared/gerovault';
import type { ChainReadState } from '@/modules/gerovault/detail/useVaultChain';
import type { DustPolicyEvent, DustPolicyEventKind } from '@/modules/gerovault/dust/historyEvents';
import ChunkedValue from './ChunkedValue.vue';

defineOptions({ name: 'VaultHistoryList' });

const props = withDefaults(defineProps<{
  state: ChainReadState;
  entries: readonly VaultHistoryEntry[];
  more: boolean;
  loadingMore: boolean;
  network: VaultNetwork;
  /** Policy events by transaction hash, read from each transaction's bytes. */
  policyEvents?: ReadonlyMap<string, DustPolicyEvent>;
}>(), { policyEvents: () => new Map() });
defineEmits<{ (e: 'retry'): void; (e: 'more'): void }>();

const EVENT_LABEL: Readonly<Record<DustPolicyEventKind, string>> = {
  dust_registered: 'gerovault.detail.history.dustRegistered',
  dust_deregistered: 'gerovault.detail.history.dustDeregistered',
};

const rows = computed(() => props.entries.map(entry => ({ entry, event: props.policyEvents.get(entry.txHash) })));

/** The start and end of a long address; the copy button and the tooltip carry it in full. */
function shortAddress(address: string): string {
  return address.length > 30 ? `${address.slice(0, 18)}…${address.slice(-8)}` : address;
}

/** The explorer names networks as the wallet record does ('Preprod'). */
const explorerNetwork = computed(() => props.network.charAt(0).toUpperCase() + props.network.slice(1));

const locale = computed(() => getLocaleCode(i18n.locale));
const formatter = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }));
function formatTime(unixSeconds: number): string {
  return formatter.value.format(new Date(unixSeconds * 1000));
}
</script>

<style scoped>
.vault-history {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  container-type: inline-size;
  min-width: 0;
  overflow-wrap: anywhere;
}
.vault-history__head {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
}
.vault-history__head h2,
.vault-history p {
  margin: 0;
}
.vault-history__skeleton {
  height: var(--g-row-h-panel);
}
.vault-history__list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.vault-history__row {
  display: grid;
  grid-template-columns: minmax(140px, 1fr) minmax(0, 3fr);
  gap: var(--g-s-3);
  padding: var(--g-s-3) 0;
  border-top: 1px solid var(--g-hairline-1);
}
.vault-history__when {
  display: flex;
  flex-direction: column;
}
.vault-history__body {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}
.vault-history__event {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-1) var(--g-s-2);
}
.vault-history__kind, .vault-history__destination {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  max-width: 100%;
}
.vault-history__kind {
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-glass-fill-tier);
  color: var(--g-accent);
  padding: var(--g-s-1) var(--g-s-2);
  font-weight: 600;
}
.vault-history__destination .g-mono { color: var(--g-text-1); min-width: 0; }
.vault-history__when .t-caption { color: var(--g-text-2); }
.vault-history__tx {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-1);
  min-width: 0;
}
@container (max-width: 640px) {
  .vault-history__row {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--g-s-2);
  }
}
</style>
