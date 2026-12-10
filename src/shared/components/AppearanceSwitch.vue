<template>
  <!-- Dark / Light at a glance. "Match system" lives in Settings → Profile; here
       the checked option is the theme shown now, whatever the stored mode. -->
  <div class="appearance-switch">
    <div class="appearance-switch__group" role="radiogroup" :aria-label="$t('settings.appearance')" data-test="appearance-switch">
      <button
        v-for="(option, index) in OPTIONS"
        :key="option.theme"
        :ref="(el) => { buttons[index] = el as HTMLButtonElement | null; }"
        type="button"
        role="radio"
        class="appearance-switch__option"
        :class="{ 'appearance-switch__option--on': resolvedTheme === option.theme }"
        :aria-checked="resolvedTheme === option.theme ? 'true' : 'false'"
        :aria-label="$t(option.label)"
        :tabindex="resolvedTheme === option.theme ? 0 : -1"
        :data-test="`appearance-switch-${option.theme}`"
        @click="choose(option.theme)"
        @keydown="onKeydown($event, index)"
      >
        <v-icon size="18" aria-hidden="true">{{ option.icon }}</v-icon>
      </button>
    </div>
    <span class="g-sr-only" role="status">{{ failed ? $t('settings.appearanceSaveFailed') : '' }}</span>
    <p v-if="failed" class="t-caption appearance-switch__error" aria-hidden="true" data-test="appearance-switch-error">
      {{ $t('settings.appearanceSaveFailed') }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import GeroStore from '@/stores/geroStore';
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import type { ResolvedTheme } from '@/shared/appearance/appearance';

defineOptions({ name: 'AppearanceSwitch' });

const OPTIONS: readonly { theme: ResolvedTheme; icon: string; label: string }[] = [
  { theme: 'dark', icon: 'mdi-weather-night', label: 'settings.appearanceDark' },
  { theme: 'light', icon: 'mdi-white-balance-sunny', label: 'settings.appearanceLight' },
];

const buttons = ref<(HTMLButtonElement | null)[]>([]);
const failed = ref(false);

async function choose(theme: ResolvedTheme): Promise<void> {
  if (theme === resolvedTheme.value) return;
  // Cleared first, so a second failure in a row is announced again.
  failed.value = false;
  try {
    await GeroStore.setAppearance(theme);
  } catch {
    // The store has already put the saved theme back on screen.
    failed.value = true;
  }
}

// Radio group keys: an arrow moves the choice and the focus to the other option.
function onKeydown(event: KeyboardEvent, index: number): void {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  const next = (index + step + OPTIONS.length) % OPTIONS.length;
  buttons.value[next]?.focus();
  void choose(OPTIONS[next].theme);
}
</script>

<style scoped>
/* The caption hangs below the pill so the toolbar row keeps its height. */
.appearance-switch {
  position: relative;
  display: inline-flex;
}
.appearance-switch__error {
  position: absolute;
  top: 100%;
  right: 0;
  margin: var(--g-s-1) 0 0;
  width: max-content;
  max-width: 240px;
  color: var(--g-error);
  text-align: right;
}
/* A control, so a solid fill (no glass), as History's view switch. */
.appearance-switch__group {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.appearance-switch__option {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 28px;
  border: 0;
  border-radius: var(--g-r-pill);
  background: transparent;
  color: var(--g-text-2);
  cursor: pointer;
  transition: background-color var(--g-dur-fast) var(--g-ease), color var(--g-dur-fast) var(--g-ease);
}
.appearance-switch__option:hover {
  color: var(--g-text-1);
}
.appearance-switch__option--on {
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
  color: var(--g-accent);
}
</style>
