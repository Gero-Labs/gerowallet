<template>
  <v-card-text class="px-0 justify-center text-center" style="z-index: 1">
    <div class="utxo-info text-left pb-4">
      <!-- UTxO Reference -->
      <div style="display: flex; align-items: center">
        {{ $t('common.labelColon', { label: $t('transactions.transactionId') }) }}
        <a
          class="ml-1"
          style="color: var(--g-cyan-text); align-items: center"
          :href="txUrl"
          target="_blank"
        >{{ filters.truncate(utxo.txHash) }}</a>
        <CopyButton x-small :value="utxo.txHash" class="ml-1" />
      </div>

      <div>
        {{ $t('common.labelColon', { label: $t('transactions.outputIndex') }) }} <span class="value-text">{{ utxo.outputIndex }}</span>
      </div>

      <!-- Address -->
      <div class="mt-2" style="display: flex; align-items: center">
        {{ $t('common.labelColon', { label: $t('transactions.address') }) }}
        <span class="ml-1 value-text" style="font-family: monospace; font-size: 11px; word-break: break-all">
          {{ utxo.address }}
        </span>
        <CopyButton x-small :value="utxo.address" class="ml-1 flex-shrink-0" />
        <ExplorerLink type="address" :id="utxo.address" x-small class="flex-shrink-0" />
      </div>

      <!-- ADA Amount -->
      <div class="mt-2">
        {{ $t('common.labelColon', { label: $t('transactions.amount') }) }}
        <span style="color: var(--g-cyan-text); font-size: 14px">
          {{ formatAda(utxo.lovelace) }} ADA
        </span>
        <span class="ml-1 value-text" style="font-size: 11px">
          {{ t('transactions.lovelaceAmount', { amount: utxo.lovelace.toString() }) }}
        </span>
      </div>

      <!-- Collateral badge -->
      <div v-if="utxo.isCollateral" class="mt-1">
        <v-chip size="small" variant="outlined" color="orange">
          <v-icon size="small" class="mr-1">mdi-shield-check</v-icon>
          {{ $t('transactions.collateral') }}
        </v-chip>
      </div>

      <!-- Native Tokens -->
      <div v-if="utxo.tokenCount > 0" class="mt-3">
        <div style="font-weight: 500; margin-bottom: 4px">
          {{ $t('common.labelParens', { label: $t('transactions.nativeTokens'), value: utxo.tokenCount }) }}
        </div>
        <div class="token-list">
          <div
            v-for="[assetId, quantity] in tokenEntries"
            :key="assetId"
            class="token-row d-flex align-center py-1"
          >
            <div class="flex-grow-1" style="min-width: 0">
              <div style="font-size: 12px; font-weight: 500">
                {{ getTokenName(assetId) }}
              </div>
              <div style="font-size: 11px; opacity: 0.5; font-family: monospace" class="text-truncate">
                {{ assetId }}
              </div>
            </div>
            <div class="ml-2 flex-shrink-0 text-right" style="font-size: 13px; font-family: monospace">
              {{ formatTokenQuantity(quantity) }}
            </div>
          </div>
        </div>
      </div>

      <!-- Datum -->
      <div v-if="utxo.datumHash || utxo.datum" class="mt-3">
        <div style="font-weight: 500; margin-bottom: 4px">{{ $t('transactions.datum') }}</div>
        <div v-if="utxo.datumHash" style="font-size: 11px">
          <span style="opacity: 0.6">{{ $t('common.labelColon', { label: $t('transactions.datumHash') }) }}</span>
          <span class="ml-1" style="font-family: monospace; word-break: break-all">{{ utxo.datumHash }}</span>
          <CopyButton x-small :value="utxo.datumHash" class="ml-1" />
        </div>
        <div v-if="utxo.datum" style="font-size: 11px" class="mt-1">
          <span style="opacity: 0.6">{{ $t('common.labelColon', { label: $t('transactions.inlineDatum') }) }}</span>
          <div style="font-family: monospace; word-break: break-all; max-height: 120px; overflow-y: auto; background: var(--g-veil-20); border-radius: 4px; padding: 4px 6px; margin-top: 2px; font-size: 10px">
            {{ JSON.stringify(utxo.datum, null, 2) }}
          </div>
        </div>
      </div>

      <!-- Script Reference -->
      <div v-if="utxo.scriptReference" class="mt-3">
        <div style="font-weight: 500; margin-bottom: 4px">{{ $t('transactions.scriptReference') }}</div>
        <div style="font-family: monospace; font-size: 10px; word-break: break-all; max-height: 80px; overflow-y: auto; background: var(--g-veil-20); border-radius: 4px; padding: 4px 6px">
          {{ JSON.stringify(utxo.scriptReference) }}
        </div>
      </div>
    </div>
  </v-card-text>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import filters from '@/shared/utils/filters';
import CopyButton from '@/shared/components/CopyButton.vue';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import NetworkStore from '@/stores/networkStore';
import { useExplorer } from '@/shared/composables/useExplorer';
import { useTranslation } from '@/shared/composables/useTranslation';

const { t } = useTranslation();

const props = defineProps<{
  utxo: {
    id: string;
    txHash: string;
    outputIndex: number;
    address: string;
    lovelace: bigint;
    ada: number;
    tokenCount: number;
    assets: Map<string, bigint> | undefined;
    datumHash: string | null;
    // Only ever rendered through JSON.stringify.
    datum: unknown;
    scriptReference: unknown;
    isCollateral: boolean;
  };
}>();

// No explorer has a page for a single UTxO, so link the transaction that made it.
// Shared helper: inline logic here once sent UTxOs to the wrong chain's explorer (bug 954).
const { explorerUrl } = useExplorer();
const txUrl = computed(() => explorerUrl('tx', props.utxo.txHash));

const tokenEntries = computed(() => {
  if (!props.utxo.assets) return [];
  return Array.from(props.utxo.assets.entries());
});

function formatAda(lovelace: bigint): string {
  const ada = Number(lovelace) / 1_000_000;
  return ada.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}

function getTokenName(assetId: string): string {
  const asset = NetworkStore.getAsset(assetId);
  if (asset) {
    return asset.ticker || asset.name || assetId.slice(0, 20);
  }
  // Fallback: extract asset name hex from policy.assetName and decode
  const dotIndex = assetId.indexOf('.');
  if (dotIndex > 0) {
    const hexName = assetId.slice(dotIndex + 1);
    try {
      const bytes = hexName.match(/.{1,2}/g)?.map(b => parseInt(b, 16)) || [];
      const decoded = String.fromCharCode(...bytes);
      if (/^[\x20-\x7E]+$/.test(decoded)) return decoded;
    } catch { /* fall through */ }
  }
  return assetId.slice(0, 16) + '...';
}

function formatTokenQuantity(quantity: bigint): string {
  return Number(quantity).toLocaleString();
}
</script>

<style scoped>
.utxo-info {
  font-size: 13px;
  line-height: 1.8;
}
.value-text {
  color: var(--g-icon-muted);
}
.token-list {
  max-height: 300px;
  overflow-y: auto;
}
.token-row {
  border-bottom: 1px solid var(--g-tint-05);
}
.token-row:last-child {
  border-bottom: none;
}
</style>
