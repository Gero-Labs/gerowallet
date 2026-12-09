<template>
  <!-- A CIP-103 batch (issue 1108): says how many transactions one approval signs, then reviews
       each in order. `blocked` holds while any of them is blocked, so one Sign signs them all
       only when every one is clear. -->
  <div class="batch-tx-review" data-test="batch-tx-review">
    <p class="batch-tx-review__count t-body mb-3" data-test="batch-tx-count">
      {{ $t('signTxs.count', { count: txCbors.length }, txCbors.length) }}
    </p>
    <BatchTxReviewItem
      v-for="(item, index) in items"
      :key="index"
      :tx-cbor="item.cbor"
      :tx="item.tx"
      :index="index"
      :total="items.length"
      :chained="item.chained"
      :batch-records="records"
      :website="website"
      :token-info="tokenInfo"
      :primary-color="primaryColor"
      @update:blocked="(value: boolean) => setBlocked(index, value)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue';
import type { Cardano } from '@cardano-sdk/core';
import BatchTxReviewItem from '@/shared/components/BatchTxReviewItem.vue';
import { batchHistoryRecords, chainedOwnUtxos, type DecodedBatchTx } from '@/shared/utils/cip103Batch';
import { deserializeCardanoJsSdkTx } from '@/chrome/cardanoJsSdkCbor';
import { keyAtAddress } from '@/shared/utils/keyCreds';
import WalletStore from '@/stores/walletStore';

const props = defineProps<{
  txCbors: readonly string[];
  website: string;
  tokenInfo: (unit: string) => { name: string; decimals: number };
  primaryColor?: string;
}>();
const emit = defineEmits<{ (e: 'update:blocked', blocked: boolean): void }>();

// Each transaction decoded from its own CBOR; one that does not decode is reviewed as such
// (the item's decode-failed banner) and pays nothing forward to later ones.
const decoded = computed(() => props.txCbors.map((cbor): DecodedBatchTx | null => {
  try {
    const tx = deserializeCardanoJsSdkTx(cbor);
    return tx?.body && tx.id ? { cbor, tx, id: tx.id } : null;
  } catch {
    return null;
  }
}));
const okBatch = computed(() => decoded.value.filter((d): d is DecodedBatchTx => d !== null));
const records = computed(() => batchHistoryRecords(okBatch.value));

const isOwn = (address: string) => !!keyAtAddress(WalletStore.state.keys, address);

const items = computed(() => decoded.value.map((d, index) => {
  // The decoded transactions before this one, as chainedOwnUtxos reads them.
  const earlier = decoded.value.slice(0, index).filter((e): e is DecodedBatchTx => e !== null);
  return {
    cbor: props.txCbors[index],
    tx: (d?.tx ?? null) as Cardano.Tx | null,
    chained: chainedOwnUtxos(earlier, earlier.length, isOwn),
  };
}));

// Blocked until each item has reported; an item is clear only once it says so.
const blockedByIndex = reactive<Record<number, boolean>>({});
function setBlocked(index: number, value: boolean) {
  blockedByIndex[index] = value;
}
const blocked = computed(() => props.txCbors.length === 0
  || props.txCbors.some((_, index) => blockedByIndex[index] !== false));
watch(blocked, (value) => emit('update:blocked', value), { immediate: true });
</script>

<style scoped lang="scss">
.batch-tx-review__count {
  color: var(--g-text-1);
}
</style>
