<template>
  <!-- The limited release's cap for this vault (GV-37, the design canvas's "Vault caps"). Nothing on an uncapped network. -->
  <section v-if="capUsd !== null" class="glass-panel cap-meter" :aria-labelledby="titleId" data-test="vault-cap-meter">
    <div class="cap-meter__head">
      <h2 :id="titleId" class="t-body-lg">{{ $t('gerovault.release.title') }}</h2>
      <span class="cap-meter__pill" data-test="vault-cap-stage">{{ $t(`gerovault.release.stage${stage}`) }}</span>
    </div>
    <template v-if="valueUsd !== null">
      <div class="cap-meter__figures">
        <span class="t-title g-num" data-test="vault-cap-value">{{ usdText(valueUsd) }}</span>
        <span class="t-body-sm cap-meter__muted">{{ $t('gerovault.release.of', { cap: usdText(capUsd) }) }}</span>
      </div>
      <div class="cap-meter__bar" role="img" :aria-label="`${usdText(valueUsd)} / ${usdText(capUsd)}`">
        <i :style="{ width: `${percent}%` }" :class="{ 'cap-meter__fill--full': full }"></i>
      </div>
      <span class="t-caption cap-meter__muted">
        {{ $t('gerovault.release.atPrices') }}
        <template v-if="assets > 0">{{ $t('gerovault.release.unpriced', { n: assets }) }}</template>
      </span>
      <GNote v-if="full" role="status" data-test="vault-cap-full">{{ $t('gerovault.release.full') }}</GNote>
    </template>
    <GNote v-else role="status" data-test="vault-cap-no-price">{{ $t('gerovault.release.noPrice') }}</GNote>
    <p class="t-caption cap-meter__muted cap-meter__text">{{ $t('gerovault.release.exposureLimit') }}</p>
  </section>
</template>

<script setup lang="ts">
/**
 * How much of its release-stage cap the vault holds (GV-37), at this wallet's ADA price. Tokens
 * are not counted and are said so. An exposure limit for Gero builds, not a security control.
 */
import { computed, useId } from 'vue';
import GNote from '@/shared/components/GNote.vue';
import { priceStore } from '@/stores/priceStore';
import type { VaultNetwork } from '@/shared/gerovault';
import { lovelaceUsd, releaseCapUsd, releaseStage, usdText } from './releaseCaps';

defineOptions({ name: 'VaultCapMeter' });

const props = defineProps<{
  network: VaultNetwork;
  lovelace: bigint;
  /** Kinds of token the vault holds. */
  assets: number;
  /** A test passes the price; otherwise the one this wallet shows. */
  adaUsd?: number | null;
}>();

// Drawn on the vault page and again in its Receive dialog: each heading has its own id.
const titleId = useId();
const capUsd = computed(() => releaseCapUsd(props.network));
const stage = computed(() => releaseStage(props.network));
const price = computed(() => {
  if (props.adaUsd !== undefined) return props.adaUsd;
  const p = (priceStore.adaUsd as { lastPrice?: unknown } | null)?.lastPrice;
  return typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : null;
});
const valueUsd = computed(() => (price.value === null ? null : lovelaceUsd(props.lovelace, price.value)));
const percent = computed(() => (capUsd.value && valueUsd.value !== null ? Math.min(100, (valueUsd.value / capUsd.value) * 100) : 0));
const full = computed(() => capUsd.value !== null && valueUsd.value !== null && valueUsd.value >= capUsd.value);
</script>

<style scoped lang="scss">
.cap-meter { display: flex; flex-direction: column; gap: var(--g-s-3); padding: var(--g-s-4); }
.cap-meter__head { display: flex; justify-content: space-between; align-items: center; gap: var(--g-s-3); flex-wrap: wrap; }
.cap-meter__head h2 { margin: 0; }
.cap-meter__pill { display: inline-flex; align-items: center; height: 22px; padding: 0 var(--g-s-3); border-radius: var(--g-r-pill); border: 1px solid var(--g-hairline-2); color: var(--g-text-2); font-size: 12px; }
.cap-meter__figures { display: flex; justify-content: space-between; align-items: baseline; gap: var(--g-s-3); }
.cap-meter__muted { color: var(--g-text-2); }
.cap-meter__bar { height: 8px; border-radius: var(--g-r-pill); background: var(--g-hairline-1); overflow: hidden; }
.cap-meter__bar i { display: block; height: 100%; border-radius: var(--g-r-pill); background: var(--g-accent); }
.cap-meter__bar i.cap-meter__fill--full { background: var(--g-warning); }
.cap-meter__text { margin: 0; }
</style>
