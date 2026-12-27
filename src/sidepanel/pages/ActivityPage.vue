<template>
  <div class="activity-page">
    <!-- Midnight: history from midnightStore (walletStore.transactions is
         Cardano-only). Same row styling, Midnight tx semantics. -->
    <template v-if="isMidnight">
      <div v-if="midnightTxs.length === 0" class="empty-state">
        <v-icon size="56" color="var(--g-text-3)">mdi-history</v-icon>
        <div class="text-body-1 white--text mt-3">{{ $t('miniGero.noTransactions') }}</div>
      </div>
      <!-- Focus lands on the list after a pending row is dismissed (MidnightPendingRowStatus.vue). -->
      <div v-else class="tx-list table-frost" :class="{ 'g-stale': midnightRefreshing }" tabindex="-1" data-pending-list data-pending-list-heading>
        <div
          v-for="tx in midnightTxs"
          :key="tx.hash"
          class="tx-item"
        >
          <div class="tx-icon-wrapper" :class="tx.type === 'receive' ? 'icon-receive' : tx.type === 'send' ? 'icon-send' : 'icon-neutral'">
            <v-icon size="18" color="var(--g-text-0)">
              {{ tx.type === 'receive' ? 'mdi-arrow-bottom-left' : tx.type === 'register_dust' ? 'mdi-shield-star' : tx.type === 'self' ? 'mdi-swap-horizontal' : 'mdi-arrow-top-right' }}
            </v-icon>
          </div>
          <div class="tx-info">
            <div class="tx-title tx-title--midnight text-body-2">{{ midnightTxLabel(tx) }}</div>
            <div class="tx-time text-caption grey--text">{{ formatTimestamp(tx.timestamp) }}</div>
            <!-- A pending send past its time limit: "Not confirmed", Check again, Dismiss. -->
            <MidnightPendingRowStatus v-if="tx.status === 'pending' || hasPendingOutcome(tx)" :tx="tx" />
          </div>
          <div class="tx-amount-col text-right">
            <div
              class="text-body-2 font-weight-medium"
              :class="midnightRefreshing ? 'stale-amount' : tx.type === 'receive' ? 'accent-text' : tx.type === 'send' ? 'error-text' : 'grey--text'"
            >
              {{ formatMidnightAmount(tx) }}
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- Solana: history from Gero Sync (walletStore.solanaTransactions), each row
         opening on Solscan; older history than Gero Sync sends is there too. -->
    <template v-else-if="isSolana">
      <div v-if="solanaTxs.length === 0" class="empty-state">
        <v-icon size="56" color="var(--g-text-3)">mdi-history</v-icon>
        <div class="text-body-1 white--text mt-3">{{ $t('solana.noActivity') }}</div>
      </div>
      <div v-else class="tx-list table-frost" data-test="sol-activity">
        <a
          v-for="tx in solanaTxs"
          :key="tx.signature"
          :href="solscanUrl('tx', tx.signature, solanaNetwork) || undefined"
          target="_blank"
          rel="noopener noreferrer"
          class="tx-item tx-item--link"
          :title="tx.signature"
        >
          <div class="tx-icon-wrapper" :class="tx.success ? 'icon-neutral' : 'icon-send'">
            <v-icon size="18" color="var(--g-text-0)">{{ tx.success ? 'mdi-swap-vertical' : 'mdi-alert-circle-outline' }}</v-icon>
          </div>
          <div class="tx-info">
            <div class="tx-title text-body-2 g-mono">{{ shortSignature(tx.signature) }}</div>
            <div class="tx-time text-caption grey--text">
              {{ tx.blockTime ? formatSolanaTime(tx.blockTime) : $t('solana.pending') }}
            </div>
          </div>
          <div class="tx-amount-col text-right">
            <div v-if="!tx.success" class="text-caption error-text">{{ $t('transactions.failed') }}</div>
            <v-icon size="x-small" color="var(--g-text-3)">mdi-open-in-new</v-icon>
          </div>
        </a>
        <a
          v-if="solanaHistoryTruncated && solanaAccountUrl"
          :href="solanaAccountUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="sol-more t-caption"
        >
          {{ $t('solana.olderActivity') }}
          <v-icon size="x-small">mdi-open-in-new</v-icon>
        </a>
      </div>
    </template>

    <!-- Loading skeleton -->
    <div v-else-if="loading" class="pa-4">
      <v-skeleton-loader v-for="i in 6" :key="i" type="list-item-two-line" class="mb-2" />
    </div>

    <!-- Empty state -->
    <div v-else-if="groupedTransactions.length === 0" class="empty-state">
      <v-icon size="56" color="var(--g-text-3)">mdi-history</v-icon>
      <div class="text-body-1 white--text mt-3">{{ $t('miniGero.noTransactions') }}</div>
      <div class="text-caption grey--text mt-1">{{ $t('miniGero.noTransactionsDesc') }}</div>
    </div>

    <!-- Transaction list grouped by date -->
    <div v-else class="tx-list table-frost">
      <!-- Gero Sync held back older Bitcoin history (`history_truncated`). -->
      <GNote
        v-if="bitcoinHistoryTruncated"
        icon="mdi-information-outline"
        role="status"
        class="mx-4 mt-3"
        data-test="btc-history-incomplete"
      >
        {{ $t('bitcoin.historyIncomplete') }}
      </GNote>
      <div v-for="group in groupedTransactions" :key="group.label" class="tx-group">
        <div class="t-label px-4 pt-3 pb-1">{{ group.label }}</div>
        <div
          v-for="tx in group.transactions"
          :key="tx.id"
          class="tx-item"
          @click="openTxDetail(tx)"
        >
          <div class="tx-icon-wrapper" :class="getTxIconClass(tx)">
            <v-icon size="18" color="var(--g-text-0)">{{ getTxIcon(tx) }}</v-icon>
          </div>
          <div class="tx-info">
            <div class="tx-title white--text text-body-2">{{ getTxLabel(tx) }}</div>
            <div class="tx-time text-caption grey--text">{{ formatTimestamp(tx.tx_timestamp) }}</div>
          </div>
          <div class="tx-amount-col text-right">
            <div
              class="text-body-2 font-weight-medium"
              :class="isSelfTransfer(tx) ? 'grey--text' : Number(tx.ada) >= 0 ? 'accent-text' : 'error-text'"
            >
              {{ formatTxAmount(tx.ada) }}
            </div>
            <div v-if="tx.pending" class="text-caption warning--text">Pending</div>
          </div>
        </div>
      </div>
    </div>

    <!-- Transaction detail sheet -->
    <TxDetailSheet v-model="showTxDetail" :tx="selectedTx" />
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, computed } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { midnightStore } from '@/stores/midnightStore';
import { useMidnightRefresh } from '@/shared/composables/useMidnightRefresh';
import MidnightPendingRowStatus from '@/modules/dashboard/components/MidnightPendingRowStatus.vue';
import { compareNewestFirst } from '@/modules/dashboard/utils/transactionClassifier';
import { hasPendingOutcome } from '@/shared/composables/useMidnightPendingActions';
import { Blockchain, Network } from '@/models/types';
import { MIDNIGHT_DECIMALS } from '@/chains/midnight/midnightTypes';
import { formatTokenAmount } from '@/chains/midnight/midnightAmount';
import { midnightTokenMeta } from '@/chains/midnight/midnightTokenRegistry';
import type { MidnightTransaction } from '@/chains/midnight/midnightTypes';
import { solscanUrl } from '@/chains/solana/solanaExplorer';
import type { StoredTransaction, TxAsset } from '@/models/transaction.types';
import { isCardanoTx } from '@/models/transaction.types';
import TxDetailSheet from '../components/flows/TxDetailSheet.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTxAmount } from '../composables/useTxAmount';
import { useTranslation } from '@/shared/composables/useTranslation';
import i18n, { getLocaleCode } from '@/plugins/i18n';

const { t } = useTranslation();
const { formatTxAmount, isSelfTransfer } = useTxAmount();

const showTxDetail = ref(false);
const selectedTx = shallowRef<StoredTransaction | null>(null);

const loading = computed(() => !walletStore.transactions);

// ── Solana branch ─────────────────────────────────────────────────────────────
/** Rows shown; the rest is on Solscan (as on the dashboard's History). */
const SOLANA_ACTIVITY_LIMIT = 50;
const isSolana = computed(() => walletStore.loggedWallet?.chain === Blockchain.SOLANA);
const solanaNetwork = computed(() => walletStore.loggedWallet?.network ?? '');
const solanaAccountUrl = computed(() => solscanUrl('account', walletStore.loggedWallet?.publicKey ?? '', solanaNetwork.value));
const solanaTxs = computed(() => (walletStore.solanaTransactions ?? []).slice(0, SOLANA_ACTIVITY_LIMIT));
const solanaHistoryTruncated = computed(() =>
  !!walletStore.solana?.historyTruncated || (walletStore.solanaTransactions?.length ?? 0) > SOLANA_ACTIVITY_LIMIT);

/** Not grouped by day like Cardano's list, so each row carries its date. */
function formatSolanaTime(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString(getLocaleCode(i18n.locale), {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function shortSignature(signature: string): string {
  return signature.length > 20 ? `${signature.slice(0, 8)}…${signature.slice(-8)}` : signature;
}

// ── Midnight branch ───────────────────────────────────────────────────────────
const isMidnight = computed(() => walletStore.loggedWallet?.chain === Blockchain.MIDNIGHT);
const bitcoinHistoryTruncated = computed(() =>
  walletStore.loggedWallet?.chain === Blockchain.BITCOIN && !!walletStore.bitcoinHistoryTruncated);
// While Midnight data is rebuilt the list is the last one the wallet knew, greyed.
const { refreshing: midnightRefreshing } = useMidnightRefresh();
const isMidnightMainnet = computed(() => isMidnight.value && walletStore.loggedWallet?.network === Network.MAINNET);

const midnightTxs = computed<MidnightTransaction[]>(() =>
  [...midnightStore.transactions].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0)));

function midnightTxLabel(tx: MidnightTransaction): string {
  switch (tx.type) {
    case 'send': return t('transactions.sent');
    case 'receive': return t('transactions.received');
    case 'self': return t('midnight.txSelf');
    case 'register_dust': return t('midnight.txRegisterDust');
    case 'deregister_dust': return t('midnight.txDeregisterDust');
    case 'shield': return t('midnight.txShield');
    case 'unshield': return t('midnight.txUnshield');
    default: return t('transactions.transaction');
  }
}

// Same token rules as the dashboard card: NIGHT and DUST by name, any other
// colour through the registry, and a colour the registry does not know shown
// as raw base units rather than scaled by a guessed exponent.
function formatMidnightAmount(tx: MidnightTransaction): string {
  const sign = tx.type === 'receive' ? '+' : tx.type === 'send' ? '−' : '';
  if (tx.token === 'NIGHT' || tx.token === 'DUST') {
    const ticker = isMidnightMainnet.value ? tx.token : `t${tx.token}`;
    return `${sign}${formatTokenAmount(tx.amount, MIDNIGHT_DECIMALS[tx.token], tx.token === 'DUST' ? 4 : 2)} ${ticker}`;
  }
  const meta = midnightTokenMeta(tx.token);
  const ticker = meta?.symbol ?? `${tx.token.slice(0, 8)}…${tx.token.slice(-6)}`;
  return `${sign}${formatTokenAmount(tx.amount, meta?.decimals ?? null)} ${ticker}`;
}

interface TxGroup {
  label: string;
  transactions: StoredTransaction[];
}

const groupedTransactions = computed<TxGroup[]>(() => {
  const txs = walletStore.transactions;
  if (!txs || txs.length === 0) return [];

  const sorted = [...txs].sort(compareNewestFirst);

  const groups: Map<string, StoredTransaction[]> = new Map();
  const now = new Date();
  const todayStr = now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = yesterday.toDateString();

  for (const tx of sorted) {
    const date = new Date(tx.tx_timestamp * 1000);
    const dateStr = date.toDateString();

    let label: string;
    if (dateStr === todayStr) {
      label = t('miniGero.today');
    } else if (dateStr === yesterdayStr) {
      label = t('miniGero.yesterday');
    } else {
      label = date.toLocaleDateString(getLocaleCode(i18n.locale), { month: 'short', day: 'numeric', year: 'numeric' });
    }

    if (!groups.has(label)) {
      groups.set(label, []);
    }
    groups.get(label)!.push(tx);
  }

  return Array.from(groups.entries()).map(([label, transactions]) => ({
    label,
    transactions,
  }));
});

// Only a row stored with its body can carry certificates.
function hasCertificates(tx: StoredTransaction): boolean {
  return isCardanoTx(tx) && (tx.body.certificates?.length ?? 0) > 0;
}

function receivedTokens(assets?: TxAsset[]): boolean {
  return assets?.some((a) => a.unit !== 'lovelace' && a.quantity > 0) ?? false;
}

function sentTokens(assets?: TxAsset[]): boolean {
  return assets?.some((a) => a.unit !== 'lovelace' && a.quantity < 0) ?? false;
}

function getTxIcon(tx: StoredTransaction): string {
  const adaAmount = Number(tx.ada);
  if (hasCertificates(tx)) return 'mdi-vote';
  if (isSelfTransfer(tx)) return 'mdi-swap-horizontal';
  if (adaAmount > 0) return 'mdi-arrow-bottom-left';
  if (adaAmount < 0) return 'mdi-arrow-top-right';
  // Token-only
  if (receivedTokens(tx.assets)) return 'mdi-arrow-bottom-left';
  return 'mdi-arrow-top-right';
}

function getTxIconClass(tx: StoredTransaction): string {
  const adaAmount = Number(tx.ada);
  if (hasCertificates(tx)) return 'icon-stake';
  if (isSelfTransfer(tx)) return 'icon-neutral';
  if (adaAmount > 0) return 'icon-receive';
  if (adaAmount < 0) return 'icon-send';
  if (receivedTokens(tx.assets)) return 'icon-receive';
  return 'icon-send';
}

function getTxLabel(tx: StoredTransaction): string {
  if (hasCertificates(tx)) {
    return 'Staking Operation';
  }
  if (isSelfTransfer(tx)) return t('transactions.selfTransfer');
  const adaAmount = Number(tx.ada);
  const hasSentTokens = sentTokens(tx.assets);
  const hasReceivedTokens = receivedTokens(tx.assets);

  if (adaAmount > 0 && hasReceivedTokens) return t('transactions.receivedFundsAndTokens');
  if (adaAmount < 0 && hasSentTokens) return t('transactions.sentFundsAndTokens');
  if (adaAmount > 0) return t('transactions.receivedFunds');
  if (adaAmount < 0) return t('transactions.sentFunds');
  if (hasReceivedTokens) return t('transactions.receivedTokens');
  if (hasSentTokens) return t('transactions.sentTokens');
  return 'Transaction';
}

function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp * 1000);
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function openTxDetail(tx: StoredTransaction) {
  selectedTx.value = tx;
  showTxDetail.value = true;
}
</script>

<style scoped lang="scss">
/* Midnight rows: tokens, so the last-known history greys with .g-stale while it is rebuilt. */
.tx-title--midnight {
  color: var(--g-text-1);
}

/* An amount from the last-known history: metadata, not news. */
.stale-amount {
  color: var(--g-text-3);
}

.activity-page {
  min-height: 100%;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 80px 24px;
}

.tx-list {
  padding-bottom: 16px;
}

.tx-item {
  display: flex;
  align-items: center;
  padding: 12px 16px;
  cursor: pointer;
  transition: background 0.15s;
}

.tx-item--link {
  color: inherit;
  text-decoration: none;
}

.sol-more {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  padding: var(--g-s-3) var(--g-s-4);
  color: var(--g-accent);
}

.tx-item:hover {
  @include g-glass-tier-hover(false);
}

.tx-item:active {
  @include g-glass-tier-active(false);
}

.tx-icon-wrapper {
  width: 36px;
  height: 36px;
  border-radius: var(--g-r-control);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-right: 12px;
  flex-shrink: 0;
}

.icon-receive {
  background: color-mix(in srgb, var(--g-accent) 15%, transparent);
}

.icon-send {
  background: var(--g-error-fill);
}

.icon-stake {
  background: color-mix(in srgb, var(--g-info) 15%, transparent);
}

.icon-neutral {
  background: color-mix(in srgb, var(--g-text-3) 20%, transparent);
}

.tx-info {
  flex: 1;
  min-width: 0;
}

.tx-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tx-amount-col {
  flex-shrink: 0;
  margin-left: 8px;
}

.accent-text {
  color: var(--g-accent);
}

.error-text {
  color: var(--g-error);
}
</style>
