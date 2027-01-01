<template>
  <BottomSheet :model-value="modelValue" @update:model-value="$emit('update:modelValue', $event)" :title="String($t('miniGero.txDetail'))" height="85%">
    <div v-if="tx" class="tx-detail">
      <!-- Amount -->
      <div class="tx-amount-section">
        <v-icon :color="isReceive ? primaryColor : 'error'" size="36">
          {{ isReceive ? 'mdi-arrow-bottom-left' : 'mdi-arrow-top-right' }}
        </v-icon>
        <div class="tx-amount" :class="isReceive ? 'accent--text' : 'error--text'">
          {{ formatTxAmount(tx.ada) }}
        </div>
        <div class="tx-status grey--text text-caption">
          {{ txStatusLabel }}
        </div>
      </div>

      <!-- Details -->
      <div class="tx-details-list">
        <div class="detail-row">
          <span class="detail-label">{{ $t('miniGero.txId') }}</span>
          <span class="detail-value clickable" @click="copyToClipboard(tx.id)">
            {{ truncate(tx.id) }}
            <v-icon size="x-small" color="var(--g-text-3)" class="ml-1">mdi-content-copy</v-icon>
          </span>
        </div>

        <div class="detail-row">
          <span class="detail-label">{{ $t('miniGero.time') }}</span>
          <span class="detail-value">{{ formatTime(tx.tx_timestamp) }}</span>
        </div>

        <div v-if="tx.block_height" class="detail-row">
          <span class="detail-label">{{ $t('miniGero.block') }}</span>
          <span class="detail-value">{{ tx.block_height?.toLocaleString('en-US') }}</span>
        </div>

        <div v-if="fee" class="detail-row">
          <span class="detail-label">{{ $t('miniGero.fee') }}</span>
          <span class="detail-value fee-text">{{ formatTxValue(fee) }}</span>
        </div>

        <!-- Who paid, when another wallet covered the Midnight DUST fee.
             Absent for ordinary self-paid transactions. -->
        <template v-if="sponsorTx">
          <div class="detail-row">
            <span class="detail-label">{{ $t('midnight.sponsor.feePaidByLabel') }}</span>
            <span class="detail-value">
              <span class="mn-av">{{ sponsorInitials }}</span>
              {{ sponsorTx.sponsorName }}
            </span>
          </div>
          <div class="mn-fee-callout">
            <span class="mn-av">{{ sponsorInitials }}</span>
            <span class="mn-fee-callout__body">
              <span class="mn-fee-callout__title">
                {{ $t('midnight.sponsor.paidThisFee', { name: sponsorTx.sponsorName }) }}
              </span>
              <span class="mn-fee-callout__sub">
                {{ $t('midnight.sponsor.paidThisFeeSub', {
                  name: sponsorTx.sponsorName,
                  wallet: sponsorTx.sponsoredWalletName || '',
                }) }}
              </span>
            </span>
          </div>
        </template>

        <div v-if="tx.epoch_no" class="detail-row">
          <span class="detail-label">{{ $t('transactions.epoch') }}</span>
          <span class="detail-value">{{ tx.epoch_no }}</span>
        </div>
      </div>

      <!-- Assets -->
      <div v-if="txAssets.length > 0" class="tx-assets-section">
        <div class="detail-label mb-2">{{ $t('miniGero.tokens') }}</div>
        <div v-for="(asset, i) in txAssets" :key="i" class="asset-chip">
          <v-avatar v-if="asset.img" size="20" class="mr-2">
            <v-img :src="asset.img"  />
          </v-avatar>
          <span :class="Number(asset.quantity) > 0 ? 'accent--text' : 'error--text'">
            {{ formatAssetQty(asset) }}
          </span>
          <span class="grey--text ml-1 text-caption">{{ asset.name || truncate(asset.unit) }}</span>
        </div>
      </div>

      <!-- Flow diagram: too wide for the panel, so it opens in a popup window -->
      <v-btn
        v-if="flowModel"
        block
        variant="outlined"
        size="small"
        :color="primaryColor"
        class="mt-4 tx-flow-button"
        @click="openFlowWindow()"
      >
        <v-icon size="small" start>mdi-transit-connection-variant</v-icon>
        {{ $t('transactions.flow.open') }}
      </v-btn>

      <!-- Explorer link -->
      <v-btn
        block
        variant="outlined"
        size="small"
        :color="primaryColor"
        class="mt-2"
        @click="openExplorer"
      >
        <v-icon size="small" start>mdi-open-in-new</v-icon>
        {{ $t('miniGero.viewOnExplorer') }}
      </v-btn>
    </div>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import type { SponsoredTx } from '@/chains/midnight/midnightSponsorLinks';
import BottomSheet from '../BottomSheet.vue';
import type { FlowTxRecord } from '@/shared/utils/txFlow';
import { useTxFlow } from '@/shared/composables/useTxFlow';
import { openTxFlowWindow } from '@/shared/utils/openTxFlowWindow';
import filters from '@/shared/utils/filters';
import { useExplorer } from '@/shared/composables/useExplorer';
import { useChainContext } from '../../composables/useChainContext';
import { useTxAmount } from '../../composables/useTxAmount';
import { useTranslation } from '@/shared/composables/useTranslation';

const { t } = useTranslation();
const { themeColors } = useChainContext();
const { isBitcoin, formatTxAmount, formatTxValue, isSelfTransfer } = useTxAmount();
const primaryColor = computed(() => themeColors.value.primary);

type TxAsset = {
  unit: string;
  quantity: number | string;
  decimals?: number;
  name?: string;
  img?: string;
};

type TxDetail = {
  id: string;
  ada: number | string;
  pending?: boolean;
  tx_timestamp: number;
  block_height?: number;
  epoch_no?: number;
  // A stored Cardano row carries the SDK's TxBody, whose fee is a bigint;
  // formatTxValue coerces through Number() either way.
  body?: { fee?: number | string | bigint; certificates?: unknown[] };
  /** A Bitcoin record has no body: its fee, in satoshis, is here. */
  fee?: number;
  assets?: TxAsset[];
  isValid?: FlowTxRecord['isValid'];
  utxo?: FlowTxRecord['utxo'];
};

// Vue 2.7 compiles type-only defineProps to `{ tx: { type: Object, required: true } }`,
// which rejects the pre-selection `null` — declare the runtime default explicitly.
const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    tx?: TxDetail | null;
  }>(),
  { tx: null },
);

defineEmits<{
  (e: 'update:modelValue', value: boolean): void;
}>();

/**
 * The wallet that paid this transaction's DUST fee, when it was not this one.
 * Read from stored attribution — gero-sync does not forward the fee payer, and
 * the sponsor's inputs live in a separate intent, so chain data cannot say.
 */
const sponsorTx = ref<SponsoredTx | null>(null);

const sponsorInitials = computed(() => {
  const name = sponsorTx.value?.sponsorName ?? '';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
});

async function loadSponsorAttribution(): Promise<void> {
  sponsorTx.value = null;
  const hash = props.tx?.id;
  if (!hash) return;
  const { loadSponsoredTxs, sponsoredTxFor } = await import('@/chains/midnight/midnightSponsorLinks');
  sponsorTx.value = sponsoredTxFor(await loadSponsoredTxs(), hash);
}

onMounted(loadSponsorAttribution);
watch(() => props.tx?.id, loadSponsorAttribution);

const fee = computed(() => (isBitcoin.value ? props.tx?.fee : props.tx?.body?.fee));

const isReceive = computed(() => props.tx && Number(props.tx.ada) > 0);

const txStatusLabel = computed(() => {
  if (!props.tx) return '';
  if (props.tx.pending) return 'Pending';
  if (isSelfTransfer(props.tx)) return t('transactions.selfTransfer');

  const item = props.tx;
  if (item.body?.certificates?.length > 0) {
    return 'Staking Operation';
  }

  const hasSentTokens = item.assets?.some((a: TxAsset) => a.unit !== 'lovelace' && Number(a.quantity) < 0);
  const hasReceivedTokens = item.assets?.some((a: TxAsset) => a.unit !== 'lovelace' && Number(a.quantity) > 0);
  const adaAmount = Number(item.ada);

  if (adaAmount > 0 && hasReceivedTokens) return 'Received Funds & Tokens';
  if (adaAmount < 0 && hasSentTokens) return 'Sent Funds & Tokens';
  if (adaAmount > 0) return 'Received';
  if (adaAmount < 0) return 'Sent';
  if (hasReceivedTokens) return 'Received Tokens';
  if (hasSentTokens) return 'Sent Tokens';
  return 'Transaction';
});

const txAssets = computed(() => {
  if (!props.tx?.assets) return [];
  return props.tx.assets.filter((a: TxAsset) => a.unit !== 'lovelace');
});

function formatAssetQty(asset: TxAsset): string {
  const qty = Number(asset.quantity);
  const decimals = asset.decimals || 0;
  const val = qty / Math.pow(10, decimals);
  return (qty > 0 ? '+' : '') + val.toLocaleString('en-US', { maximumFractionDigits: decimals || 2 });
}

function truncate(value: string): string {
  return filters.truncate(value);
}

function formatTime(timestamp: number): string {
  return new Date(timestamp * 1000).toLocaleString();
}

function copyToClipboard(text: string) {
  navigator.clipboard.writeText(text);
}

// The flow diagram opens in a popup window, offered only where there is one to draw
// (Cardano, both sides recorded: not while pending, not for failed scripts).
const { flowModel } = useTxFlow(computed(() => props.tx as FlowTxRecord | null));

function openFlowWindow() {
  if (props.tx?.id) void openTxFlowWindow(props.tx.id);
}

// Chain, network and chosen explorer all come from the logged wallet.
const { explorerUrl } = useExplorer();

function openExplorer() {
  const url = explorerUrl('tx', props.tx?.id);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}
</script>

<style scoped lang="scss">
.tx-detail {
  padding-bottom: 16px;
}

.tx-amount-section {
  text-align: center;
  padding: 16px 0 24px;
}

.tx-amount {
  font-size: 32px;
  font-weight: 700;
  margin-top: 8px;
}

.accent--text {
  color: var(--g-accent) !important;
}

.error--text {
  color: var(--g-error) !important;
}

.tx-status {
  margin-top: 4px;
}

.tx-details-list {
  @include g-glass-tier(false);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-in);
  padding: 12px 16px;
}

.detail-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 0;
  border-bottom: 1px solid var(--g-hairline-1);
}

.detail-row:last-child {
  border-bottom: none;
}

.detail-label {
  color: var(--g-text-3);
  font-size: 13px;
}

.detail-value {
  color: var(--g-text-1);
  font-size: 13px;
  text-align: right;
}

.detail-value.clickable {
  cursor: pointer;
}

.detail-value.clickable:hover {
  color: var(--g-accent);
}

.fee-text {
  color: var(--g-error);
}

.tx-assets-section {
  @include g-glass-tier(false);
  margin-top: 16px;
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-in);
  padding: 12px 16px;
}

.asset-chip {
  display: flex;
  align-items: center;
  padding: 6px 0;
  border-bottom: 1px solid var(--g-hairline-1);
}

.asset-chip:last-child {
  border-bottom: none;
}

.mn-av {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: var(--g-r-pill);
  background: var(--g-overlay);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
}

.mn-fee-callout {
  @include g-glass-tier(false);
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-2);
  margin-top: var(--g-s-2);
  padding: var(--g-s-2);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-in);
}

.mn-fee-callout__body {
  display: flex;
  flex-direction: column;
}

.mn-fee-callout__title {
  color: var(--g-text-1);
}

.mn-fee-callout__sub {
  color: var(--g-text-3);
}
</style>
