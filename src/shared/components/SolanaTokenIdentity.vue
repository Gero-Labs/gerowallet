<template>
  <!-- A Solana token as a row names it: its logo, its own name and symbol (the creator's text,
       shown as text), and always its shortened mint, linked to Solscan, since a name proves
       nothing. A token that takes a well-known token's name gets a visible warning. One component
       for the dashboard and mini-Gero, so both say the same. -->
  <div class="sol-token" :class="{ 'sol-token--compact': compact }" data-test="sol-token">
    <img
      v-if="image && !imageFailed"
      :src="assets.resolveIcon(image)"
      class="sol-token__logo"
      alt=""
      loading="lazy"
      referrerpolicy="no-referrer"
      @error="imageFailed = true"
    />
    <span v-else class="sol-token__logo sol-token__logo--blank" aria-hidden="true">
      <v-icon :size="compact ? 14 : 16">mdi-circle-outline</v-icon>
    </span>
    <div class="sol-token__names">
      <span class="sol-token__name" :title="row.name ?? row.mint" data-test="sol-token-name">{{ row.name ?? shortMint }}</span>
      <span class="sol-token__meta t-caption">
        <span v-if="row.symbol" class="sol-token__symbol g-mono" data-test="sol-token-symbol">{{ row.symbol }}</span>
        <a
          :href="solscanUrl('account', row.mint, networkName) || undefined"
          target="_blank"
          rel="noopener noreferrer"
          class="sol-token__mint g-mono"
          :title="row.mint"
        >{{ shortMint }}</a>
      </span>
      <span
        v-if="row.lookalike"
        class="sol-token__lookalike t-caption"
        :title="$t('solana.token.lookalikeHint')"
        data-test="sol-token-lookalike"
      >
        <v-icon size="12" aria-hidden="true">mdi-alert-outline</v-icon>
        {{ $t('solana.token.lookalike') }}
        <span class="g-sr-only">{{ $t('solana.token.lookalikeHint') }}</span>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import assets from '@/utils/assets';
import { solscanUrl } from '@/chains/solana/solanaExplorer';
import type { SolanaHoldingRow } from '@/shared/composables/useSolanaTokenInfo';

const props = defineProps<{
  row: Pick<SolanaHoldingRow, 'mint' | 'name' | 'symbol' | 'image' | 'lookalike'>;
  networkName: string;
  compact?: boolean;
}>();

const image = computed(() => props.row.image);
const imageFailed = ref(false);
watch(image, () => { imageFailed.value = false; });

const shortMint = computed(() => `${props.row.mint.slice(0, 4)}…${props.row.mint.slice(-4)}`);
</script>

<style scoped>
.sol-token {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-width: 0;
}

/* A token logo is a control-sized avatar, not a surface: solid fill behind transparent logos. */
.sol-token__logo {
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: var(--g-r-pill);
  object-fit: cover;
  background: var(--g-raised);
}

.sol-token--compact .sol-token__logo {
  width: 24px;
  height: 24px;
}

.sol-token__logo--blank {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--g-text-3);
}

.sol-token__names {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.sol-token__name {
  overflow: hidden;
  color: var(--g-text-1);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sol-token__meta {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  color: var(--g-text-3);
}

.sol-token__mint {
  color: var(--g-text-3);
  text-decoration: none;
}

.sol-token__mint:hover {
  color: var(--g-text-2);
  text-decoration: underline;
}

.sol-token__lookalike {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--g-warning);
}
</style>
