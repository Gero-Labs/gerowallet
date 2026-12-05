<template>
  <!-- The vault's address on its overview card, only once its first-spend drill is known to be over
       (GV-21, GV-134). Every state takes the same room: the address, a stand-in of the address's own
       length in the same mono face (never the address itself), and the drill's line are stacked in
       one grid cell, so the card never changes height when the answer arrives. -->
  <span class="t-caption vault-card-address" :data-state="phase" data-test="vault-card-address-slot">
    <span v-if="shown" class="vault-card-address__layer" data-test="vault-card-address">
      <ChunkedValue :value="address" bech32 />
    </span>
    <span v-else class="vault-card-address__layer vault-card-address__layer--off" aria-hidden="true">
      <ChunkedValue :value="standIn" bech32 />
    </span>
    <span
      class="vault-card-address__layer vault-card-address__note"
      :class="{ 'vault-card-address__layer--off': phase !== 'drill' }"
      :aria-hidden="phase !== 'drill'"
      data-test="vault-card-address-hidden"
    >{{ $t('gerovault.drill.cardAddressHidden') }}</span>
    <!-- Reading: a placeholder line inside the same cell, as the balance line has. -->
    <span v-if="phase === 'reading'" class="vault-card-address__layer g-skeleton vault-card-address__skeleton" role="status" :aria-label="$t('common.loading')"></span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import ChunkedValue from './ChunkedValue.vue';

defineOptions({ name: 'VaultCardAddress' });

const props = defineProps<{
  address: string;
  /** `shown`: the drill is over (or does not apply); `drill`: in force or not readable; `reading`: not answered yet. */
  phase: 'reading' | 'drill' | 'shown';
}>();

const shown = computed(() => props.phase === 'shown');
/** The address's prefix (its network, not the vault) and a filler of the same length: it only takes the address's room. */
const standIn = computed(() => {
  const at = props.address.lastIndexOf('1');
  const head = at > 0 ? props.address.slice(0, at + 1) : '';
  return head + 'x'.repeat(props.address.length - head.length);
});
</script>

<style scoped>
.vault-card-address {
  display: grid;
  min-width: 0;
}
/* Every layer in the one cell: the cell is as tall as the tallest of them, in every state. */
.vault-card-address__layer {
  grid-area: 1 / 1;
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-all;
}
.vault-card-address__note {
  word-break: normal;
}
.vault-card-address__skeleton {
  align-self: start;
  width: 60%;
  height: var(--g-s-4);
}
.vault-card-address__layer--off {
  visibility: hidden;
}
</style>
