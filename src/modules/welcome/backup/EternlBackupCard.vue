<template>
  <div>
    <!-- The whole card is the file input's label, so a click anywhere on it opens the picker. -->
    <label class="file-card">
      <input
        class="restore-file"
        type="file"
        accept=".json,application/json"
        :aria-label="t('reconnect.eternlFile')"
        @change="emit('choose', $event)"
      />
      <span class="art" aria-hidden="true"><IsoFeatureScene kind="security" /></span>
      <span class="text">
        <strong class="t-body-lg" role="status">{{ fileName || t('walletImport.eternlFileTitle') }}</strong>
        <span class="t-body-sm">{{ t('walletImport.eternlFileDetail') }}</span>
      </span>
      <span class="choose t-body-sm">{{ t(fileName ? 'walletImport.eternlChange' : 'walletImport.eternlChoose') }}</span>
    </label>
    <details class="instructions">
      <summary class="t-body">
        <v-icon size="18" aria-hidden="true">mdi-help-circle-outline</v-icon>
        {{ t('walletImport.eternlExport') }}
        <v-icon class="chevron" size="18" aria-hidden="true">mdi-chevron-down</v-icon>
      </summary>
      <p class="t-body-sm">{{ t('walletImport.eternlExportSteps') }}</p>
    </details>
  </div>
</template>

<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import IsoFeatureScene from '../components/onboarding/IsoFeatureScene.vue';

defineProps<{ fileName?: string }>();
const emit = defineEmits<{ choose: [event: Event] }>();
const { t } = useTranslation();
</script>

<style scoped lang="scss">
.file-card {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  min-height: 114px;
  padding: var(--g-s-2) var(--g-s-4);
  cursor: pointer;
  border-radius: var(--g-r-card);
  border: 1px solid color-mix(in srgb, var(--g-accent) 28%, transparent);
  background:
    radial-gradient(ellipse 48% 160% at 10% 100%, color-mix(in srgb, var(--g-accent) 17%, transparent), transparent),
    color-mix(in srgb, var(--g-accent) 3%, transparent);
  transition: border-color var(--g-dur-fast) var(--g-ease);
}
.file-card:hover {
  border-color: color-mix(in srgb, var(--g-accent) 55%, transparent);
}
/* Over the card and see-through: keyboard focus, clicks and a dropped file all reach the real input. */
.restore-file {
  position: absolute;
  inset: 0;
  width: 100%;
  opacity: 0;
  cursor: pointer;
}
.file-card:focus-within,
summary:focus-visible {
  outline: 2px solid var(--g-accent);
  outline-offset: 2px;
}
.art {
  width: 96px;
  flex-shrink: 0;
}
.text {
  display: grid;
  flex: 1;
  gap: var(--g-s-1);
  min-width: 0;
  overflow-wrap: anywhere;
}
.text strong {
  font-weight: 600;
}
.text span {
  color: var(--g-text-2);
}
.choose {
  flex-shrink: 0;
  padding: var(--g-s-2) var(--g-s-3);
  font-weight: 600;
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-pill);
  background: var(--g-raised);
}
.instructions {
  margin-top: var(--g-s-3);
}
summary {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  width: fit-content;
  padding: var(--g-s-1) 0;
  cursor: pointer;
  list-style: none;
  color: var(--g-accent);
}
details[open] .chevron {
  transform: rotate(180deg);
}
.instructions p {
  margin: var(--g-s-2) 0;
}
@media (max-width: 480px) {
  .file-card {
    flex-wrap: wrap;
    padding-inline: var(--g-s-2);
  }
  .art {
    width: 64px;
  }
  .choose {
    flex: 1 1 100%;
    text-align: center;
  }
}
</style>
