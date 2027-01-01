<template>
  <!-- Visual mirror of RecentTransactionsCard.vue (Cardano) and MidnightTransactionsCard.vue:
       same DOM hierarchy and class names. A Solana record carries no amounts, so a row names
       the transaction, when it landed and whether it failed; a click opens its details (the
       History page's panel, with the Solscan link) in a dialog, as Cardano's rows do. -->
  <v-card variant="outlined" class="fill-height d-flex flex-column glass-panel table-frost recent-tx-card" data-test="sol-activity">
    <div class="recent-tx-header flex-grow-0">
      <span class="recent-tx-heading">{{ $t('dashboard.recentTransactions') }}</span>
      <router-link to="/transactions" class="recent-tx-view-all">{{ $t('dashboard.viewAll') }}</router-link>
    </div>

    <v-card-text class="pa-0 flex-grow-1 d-flex flex-column recent-tx-body">
      <div v-if="recent.length === 0" class="recent-tx-empty d-flex flex-column align-center justify-center flex-grow-1">
        <v-icon size="small" color="var(--g-icon-faint)">mdi-clipboard-text-outline</v-icon>
        <span class="text-caption text--secondary mt-1">{{ $t('transactions.noTransactionsFound') }}</span>
      </div>

      <div v-else class="recent-tx-list flex-grow-1">
        <button
          v-for="tx in recent"
          :key="tx.signature"
          type="button"
          class="recent-tx-row"
          :title="tx.signature"
          data-test="sol-recent-tx"
          @click="openDetails(tx)"
        >
          <div class="recent-tx-meta">
            <div class="recent-tx-status g-mono">{{ shortId(tx.signature) }}</div>
            <div class="recent-tx-time">{{ tx.blockTime ? formatTime(tx.blockTime) : $t('solana.pending') }}</div>
          </div>
          <span v-if="!tx.success" class="recent-tx-failed">{{ $t('transactions.failed') }}</span>
          <v-icon v-else size="x-small" class="recent-tx-open">mdi-chevron-right</v-icon>
        </button>
      </div>
    </v-card-text>

    <SolanaTransactionDetailsDialog :transaction-info="selected" @close="selected = null" />
  </v-card>
</template>

<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { walletStore } from '@/stores/walletStore';
import type { SolanaTransaction } from '@/chains/solana/solanaWireSync';
import SolanaTransactionDetailsDialog from '@/modules/dashboard/dialogs/SolanaTransactionDetailsDialog.vue';
import i18n, { getLocaleCode } from '@/plugins/i18n';

/** Rows the hero card has room for; the rest is under View all. */
const RECENT_LIMIT = 6;

const recent = computed(() => (walletStore.solanaTransactions ?? []).slice(0, RECENT_LIMIT));

const selected = shallowRef<SolanaTransaction | null>(null);

function openDetails(tx: SolanaTransaction): void {
  selected.value = tx;
}

function shortId(id: string): string {
  return id.length > 20 ? `${id.slice(0, 8)}…${id.slice(-8)}` : id;
}

function formatTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(getLocaleCode(i18n.locale), { dateStyle: 'medium', timeStyle: 'short' });
}
</script>

<style scoped lang="scss">
.recent-tx-card {
  /* Surface from the shared .glass-panel material, as the other chains' cards. */
  overflow: hidden;
}

.recent-tx-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px 6px 12px;
  line-height: 1;
}

.recent-tx-heading {
  font-size: 13px;
  font-weight: 600;
  color: var(--g-text-1);
  line-height: 1;
}

.recent-tx-view-all {
  font-size: 11px;
  color: var(--g-icon-muted);
  text-decoration: none;
  line-height: 1;
}

.recent-tx-view-all:hover {
  color: var(--g-text-0);
}

.recent-tx-body {
  overflow: hidden;
}

.recent-tx-empty {
  opacity: 0.7;
}

.recent-tx-list {
  display: flex;
  flex-direction: column;
  padding: 2px 6px 6px 6px;
  overflow: hidden;
}

.recent-tx-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 6px;
  min-height: 30px;
  width: 100%;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.recent-tx-row:hover {
  background: var(--g-tint-05);
}

.recent-tx-meta {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 1px;
}

.recent-tx-status {
  font-size: 11px;
  font-weight: 500;
  color: var(--g-text-1);
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.recent-tx-time {
  font-size: 10px;
  color: var(--g-text-dim);
  line-height: 1;
}

.recent-tx-failed {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 600;
  color: var(--g-error);
}

.recent-tx-open {
  flex: 0 0 auto;
  color: var(--g-text-3);
}
</style>
