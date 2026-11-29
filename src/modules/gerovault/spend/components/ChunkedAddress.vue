<template>
  <!-- The complete address, monospaced, as one string the way wallets show it: its prefix (through
       the `1`) and its last characters bold, the rest plain, wrapping anywhere. Never shortened. -->
  <div class="chunked-address">
    <span class="g-mono t-body-sm chunked-address__text" :aria-label="address" data-test="chunked-address">
      <template v-if="parts"><b>{{ parts.head }}</b>{{ parts.middle }}<b>{{ parts.tail }}</b></template>
      <template v-else>{{ address }}</template>
    </span>
    <CopyButton :value="address" x-small />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import CopyButton from '@/shared/components/CopyButton.vue';

const props = defineProps<{ address: string }>();

/** The bold characters at the end of an address. */
const TAIL = 6;

/** For display only: the bech32 prefix through its `1`, the middle, the last characters. Null for anything else. */
const parts = computed(() => {
  const at = props.address.lastIndexOf('1');
  if (at <= 0 || props.address.length - (at + 1) <= TAIL) return null;
  return { head: props.address.slice(0, at + 1), middle: props.address.slice(at + 1, -TAIL), tail: props.address.slice(-TAIL) };
});
</script>

<style scoped>
.chunked-address {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-1);
  min-width: 0;
}
.chunked-address__text {
  min-width: 0;
  color: var(--g-text-1);
  overflow-wrap: anywhere;
  user-select: all;
}
</style>
