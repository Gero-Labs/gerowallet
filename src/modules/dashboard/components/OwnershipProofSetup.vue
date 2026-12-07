<template>
  <section class="proof-setup">
    <h3 class="t-body">
      <v-icon size="19" aria-hidden="true">mdi-chip</v-icon>
      {{ t('settings.ownership.cpu') }}
    </h3>
    <p class="t-body-sm">{{ t('settings.ownership.guide.cpu') }}</p>
    <details class="download-info">
      <summary class="t-body-sm">
        <v-icon size="18" aria-hidden="true">{{ cached ? 'mdi-database-check-outline' : 'mdi-download-outline' }}</v-icon>
        <span>
          <span v-if="!cached" class="file-size">{{ t('settings.ownership.download') }}</span>
          {{ t(cached ? 'settings.ownership.files.about' : 'settings.ownership.files.what') }}
        </span>
        <v-icon class="arrow" size="18" aria-hidden="true">mdi-chevron-down</v-icon>
      </summary>
      <div class="explanation">
        <p class="t-body-sm">{{ t('settings.ownership.files.data') }}</p>
        <p class="t-body-sm">{{ t('settings.ownership.files.source', { domain }) }}</p>
        <p class="t-body-sm">{{ t('settings.ownership.files.integrity') }}</p>
        <p class="t-body-sm">{{ t('settings.ownership.files.network') }}</p>
        <GButton type="button" compact tier="tertiary" class="download-guide" @click="emit('guide')">
          {{ t('settings.ownership.intro.learn') }}
          <v-icon end size="16" aria-hidden="true">mdi-arrow-right</v-icon>
        </GButton>
      </div>
    </details>
  </section>
</template>

<script setup lang="ts">
import { OWNERSHIP_ASSET_BASE } from '@/chains/cardano/ownership/assetInventory';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

defineProps<{ cached: boolean }>();
const emit = defineEmits<{ guide: [] }>();
const { t } = useTranslation();
const domain = new URL(OWNERSHIP_ASSET_BASE).hostname;
</script>

<style scoped>
.proof-setup { margin-bottom: var(--g-s-3); }
h3, summary { display: flex; align-items: center; gap: var(--g-s-2); }
h3 { font-weight: 600; margin-bottom: var(--g-s-2); }
h3 .v-icon { color: var(--g-accent); }
.proof-setup > p { color: var(--g-text-2); margin-bottom: var(--g-s-4); }
.download-info { background: var(--g-raised); border-radius: var(--g-r-control); }
summary { list-style: none; cursor: pointer; padding: var(--g-s-2) var(--g-s-3); color: var(--g-accent); }
summary:focus-visible { outline: 2px solid var(--g-accent); outline-offset: 2px; }
summary::-webkit-details-marker { display: none; }
.arrow { margin-inline-start: auto; }
details[open] .arrow { transform: rotate(180deg); }
.file-size { display: block; color: var(--g-text-1); }
.explanation { padding: 0 var(--g-s-3) var(--g-s-2); overflow-wrap: anywhere; }
.explanation p { margin-bottom: var(--g-s-2); }
</style>
