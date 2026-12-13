<template>
  <!-- Addresses, ids and hashes in full, never shortened, in one mono face with the ends emphasised
       so two values that differ only in the middle still read differently. An address reads as one
       string, as wallets show it (its prefix and last characters bold); ids and hashes in groups of four. -->
  <span class="chunked-value g-mono" :data-test="testid">
    <template v-if="plain"><b>{{ plain.head }}</b>{{ plain.middle }}<b>{{ plain.tail }}</b></template>
    <template v-else v-for="(part, i) in parts" :key="i">
      <b v-if="i === 0 || i === parts.length - 1">{{ part }}</b><span v-else>{{ part }}</span>{{ i < parts.length - 1 ? ' ' : '' }}
    </template>
    <CopyButton v-if="copy" x-small :value="value" :label="copyLabel" class="chunked-value__copy" />
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import { chunk } from '@/modules/gerovault/detail/vaultFacts';

defineOptions({ name: 'ChunkedValue' });

const props = withDefaults(defineProps<{
  value: string;
  /** Splits a bech32 value after its human-readable part (`addr_test1`). */
  bech32?: boolean;
  copy?: boolean;
  copyLabel?: string;
  testid?: string;
}>(), { bech32: false, copy: false, copyLabel: undefined, testid: undefined });

/** The bold characters at the end of an address. */
const TAIL = 6;

/** A bech32 value (an address) split for display only: prefix through the `1`, the rest, its last characters. */
const plain = computed(() => {
  if (!props.bech32) return null;
  const at = props.value.lastIndexOf('1');
  if (at <= 0 || props.value.length - (at + 1) <= TAIL) return null;
  return { head: props.value.slice(0, at + 1), middle: props.value.slice(at + 1, -TAIL), tail: props.value.slice(-TAIL) };
});

const parts = computed(() => chunk(props.value));
</script>

<style scoped>
.chunked-value {
  overflow-wrap: anywhere;
}
.chunked-value__copy {
  margin-left: var(--g-s-1);
  vertical-align: middle;
}
</style>
