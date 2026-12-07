<template>
  <fieldset class="methods" aria-describedby="ownership-method-hint">
    <legend class="t-body">{{ t('settings.ownership.method.title') }}</legend>
    <div class="methods-list">
      <label v-for="option in options" :key="option.id" class="method" :class="{ selected: modelValue === option.id }">
        <input
          type="radio"
          name="ownership-method"
          :value="option.id"
          :checked="modelValue === option.id"
          @change="emit('update:modelValue', option.id)"
        />
        <v-icon class="method-icon" size="20" aria-hidden="true">{{ option.icon }}</v-icon>
        <span class="method-name t-body">{{ t('settings.ownership.method.' + option.id) }}</span>
        <time class="method-time t-body-sm g-num" :datetime="'PT' + option.seconds + 'S'">
          ≈ {{ sampleTime(option.seconds) }}
        </time>
        <span class="method-help t-body-sm">{{ t('settings.ownership.method.' + option.help) }}</span>
      </label>
    </div>
    <details class="benchmark-info">
      <summary id="ownership-method-hint" class="t-caption">
        <v-icon size="15" aria-hidden="true">mdi-information-outline</v-icon>
        {{ t('settings.ownership.method.timing') }}
        <v-icon class="arrow" size="16" aria-hidden="true">mdi-chevron-down</v-icon>
      </summary>
      <p class="t-body-sm">{{ t('settings.ownership.method.benchmark') }}</p>
    </details>
    <details class="local-note t-body-sm">
      <summary>
        <v-icon aria-hidden="true" size="18">mdi-shield-lock-outline</v-icon>
        <span>{{ t('settings.ownership.privacy') }}</span>
        <v-icon class="arrow" size="16" aria-hidden="true">mdi-chevron-down</v-icon>
      </summary>
      <p>{{ t('settings.ownership.guide.gpuPrivacy') }}</p>
    </details>
    <details class="download-info">
      <summary class="t-body-sm">
        <v-icon size="18" aria-hidden="true">{{ cached ? 'mdi-database-check-outline' : 'mdi-download-outline' }}</v-icon>
        <span>
          <span v-if="!cached" class="file-size">{{ t('settings.ownership.download') }}</span>
          {{ t(cached ? 'settings.ownership.method.saved' : 'settings.ownership.method.what') }}
        </span>
        <v-icon class="arrow" size="18" aria-hidden="true">mdi-chevron-down</v-icon>
      </summary>
      <div class="explanation">
        <p class="t-body-sm">{{ t('settings.ownership.method.data') }}</p>
        <p class="t-body-sm">{{ t('settings.ownership.method.source', { domain }) }}</p>
        <p class="t-body-sm">{{ t('settings.ownership.method.integrity') }}</p>
        <p class="t-body-sm">{{ t('settings.ownership.method.network') }}</p>
        <GButton type="button" compact tier="tertiary" class="download-guide" @click="emit('guide')">
          {{ t('settings.ownership.method.guide') }}
          <v-icon end size="16" aria-hidden="true">mdi-arrow-right</v-icon>
        </GButton>
      </div>
    </details>
  </fieldset>
</template>

<script setup lang="ts">
import { OWNERSHIP_ASSET_BASE } from '@/chains/cardano/ownership/assetInventory';
import type { OwnershipMethod } from '@/chains/cardano/ownership/protocol';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

defineProps<{ modelValue: OwnershipMethod; cached: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [OwnershipMethod]; guide: [] }>();
const { t } = useTranslation();
const domain = new URL(OWNERSHIP_ASSET_BASE).hostname;
function sampleTime(seconds: number): string {
  if (seconds < 60) return t('settings.ownership.seconds', { seconds });
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 === 0
    ? t('settings.ownership.minutes', { minutes })
    : t('settings.ownership.duration', { minutes, seconds: seconds % 60 });
}
// Rounded PRF measurements from docs/ownership-proof-beta.md, excluding setup.
const options = [
  { id: 'browser', icon: 'mdi-expansion-card', help: 'autoHelp', seconds: 21 },
  { id: 'browser-cpu', icon: 'mdi-chip', help: 'cpuHelp', seconds: 60 },
] as const;
</script>

<style scoped>
.methods { border: 0; min-width: 0; margin: 0 0 var(--g-s-3); padding: 0; }
.methods legend { font-weight: 600; color: var(--g-text-1); margin-bottom: var(--g-s-2); }
.methods-list { display: grid; gap: var(--g-s-2); }
.method {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--g-s-1) var(--g-s-2);
  padding: var(--g-s-3);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-control);
  color: var(--g-text-2);
  cursor: pointer;
}
.method:hover { background: var(--g-raised); }
.method.selected {
  background: color-mix(in srgb, var(--g-accent) 8%, transparent);
  border-color: var(--g-accent);
}
.method-name { font-weight: 600; color: var(--g-text-1); overflow-wrap: anywhere; }
.method-help { grid-column: 3 / -1; }
.method-time { white-space: nowrap; }
.selected .method-icon, .selected .method-time, .local-note .v-icon { color: var(--g-accent); }
.method input { appearance: auto; width: 16px; height: 16px; accent-color: var(--g-accent); }
.method input:focus-visible { outline: 0; }
.method:has(input:focus-visible), summary:focus-visible { outline: 2px solid var(--g-accent); outline-offset: 2px; }
.benchmark-info, .local-note { color: var(--g-text-2); }
.benchmark-info summary, .local-note summary { padding-block: var(--g-s-2); }
.benchmark-info p, .local-note p { margin: 0 0 var(--g-s-2); }
.local-note { margin-bottom: var(--g-s-1); }
.local-note summary { color: var(--g-text-1); }
summary { display: flex; align-items: center; gap: var(--g-s-2); list-style: none; cursor: pointer; }
summary::-webkit-details-marker { display: none; }
.arrow { margin-inline-start: auto; }
details[open] .arrow { transform: rotate(180deg); }
.download-info { background: var(--g-raised); border-radius: var(--g-r-control); }
.download-info summary { padding: var(--g-s-2) var(--g-s-3); color: var(--g-accent); }
.file-size { display: block; color: var(--g-text-1); }
.explanation { padding: 0 var(--g-s-3) var(--g-s-2); overflow-wrap: anywhere; }
.explanation p { margin-bottom: var(--g-s-2); }
@media (max-width: 500px) {
  .method { grid-template-columns: auto minmax(0, 1fr) auto; padding: var(--g-s-2); }
  .method-icon { display: none; }
  .method-help { grid-column: 2 / -1; }
}
</style>
