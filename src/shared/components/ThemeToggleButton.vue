<template>
  <!-- One tap between Dark and Light from the header. "Match system" stays in
       Settings → Profile; a tap here stores the explicit theme it switches to. -->
  <v-tooltip location="bottom" content-class="custom-tooltip">
    <template #activator="{ props: activatorProps }">
      <v-btn
        v-bind="{ ...activatorProps, ...$attrs }"
        icon
        variant="text"
        :aria-label="label"
        data-test="theme-toggle"
        @click="toggle()"
      >
        <v-icon size="20" aria-hidden="true">{{ isLight ? 'mdi-weather-night' : 'mdi-white-balance-sunny' }}</v-icon>
      </v-btn>
    </template>
    <span>{{ failed ? $t('settings.appearanceSaveFailed') : label }}</span>
  </v-tooltip>
  <span class="g-sr-only" role="status">{{ failed ? $t('settings.appearanceSaveFailed') : '' }}</span>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import GeroStore from '@/stores/geroStore';
import { resolvedTheme } from '@/shared/appearance/useAppearance';

defineOptions({ name: 'ThemeToggleButton', inheritAttrs: false });

const { t } = useI18n();
const failed = ref(false);
const isLight = computed(() => resolvedTheme.value === 'light');
const label = computed(() => t(isLight.value ? 'settings.appearanceSwitchToDark' : 'settings.appearanceSwitchToLight'));

async function toggle(): Promise<void> {
  // Cleared first, so a second failure in a row is announced again.
  failed.value = false;
  try {
    await GeroStore.setAppearance(isLight.value ? 'dark' : 'light');
  } catch {
    // The store has already put the saved theme back on screen.
    failed.value = true;
  }
}
</script>
