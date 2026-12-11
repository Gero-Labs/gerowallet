<template>
  <div class="g-toast glass-liquid" :class="`g-toast--${theme}`" :role="ariaRole">
    <div class="g-toast__inner">
      <span v-if="hasTile" class="g-toast__tile" :class="[`g-toast__tile--${theme}`, tileClass]">
        <slot name="icon">
          <v-progress-circular v-if="theme === 'pending'" indeterminate :size="16" :width="2"
            color="var(--g-accent)" aria-hidden="true" />
          <v-icon v-else :size="16" :color="iconColor">{{ icon }}</v-icon>
        </slot>
      </span>
      <div class="g-toast__content">
        <slot>{{ text }}</slot>
      </div>
      <button type="button" class="g-toast__close" :aria-label="$t('common.close')" @click="emit('close')">
        <v-icon :size="16" color="var(--g-text-2)">mdi-close</v-icon>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
// The one toast card: liquid glass, a tinted tile for its kind, its text and a close button.
// The snackbar stack (ToastNotifications) and the push snackbar (NotifySnackbar) both draw it.
// An error is announced assertively (role="alert"), anything else politely (role="status").
import { computed, useSlots } from 'vue';

export type GToastTheme = 'error' | 'success' | 'info' | 'pending' | 'warning' | 'neutral';

const props = withDefaults(defineProps<{
  theme?: GToastTheme;
  /** Plain text; the default slot replaces it for richer content. */
  text?: string;
  /** Extra classes for the tile (the push snackbar keeps its own hooks on it). */
  tileClass?: string | string[];
  /** Overrides the role the theme implies. */
  role?: 'alert' | 'status';
}>(), { theme: 'neutral', text: '', tileClass: undefined, role: undefined });

const emit = defineEmits<{ close: [] }>();
const slots = useSlots();

const ICONS: Record<Exclude<GToastTheme, 'pending' | 'neutral'>, string> = {
  error: 'mdi-alert-circle-outline',
  success: 'mdi-check',
  info: 'mdi-information-outline',
  warning: 'mdi-alert-outline',
};

const ariaRole = computed(() => props.role ?? (props.theme === 'error' ? 'alert' : 'status'));
/** A neutral toast has a tile only when it brings its own icon. */
const hasTile = computed(() => props.theme !== 'neutral' || !!slots['icon']);
const icon = computed(() => (props.theme === 'pending' || props.theme === 'neutral' ? '' : ICONS[props.theme]));
const iconColor = computed(() => (props.theme === 'pending' || props.theme === 'neutral' ? undefined : `var(--g-${props.theme})`));
</script>

<style scoped lang="scss">
.g-toast {
  // The liquid material (the `glass-liquid` class, as on the trading terminal canvas): a lit
  // card floating above the page.
  box-sizing: border-box;
  border-radius: var(--g-r-card);
  color: var(--g-text-1);
  font-size: 14px;
  line-height: 1.5;
  pointer-events: auto;
}
.g-toast__inner {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-3);
  padding: var(--g-s-3) var(--g-s-4);
  padding-inline-end: var(--g-s-3);
}
.g-toast__tile {
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--g-r-control);
  background: var(--g-hairline-1);
  border: 1px solid var(--g-hairline-2);
  &--error { background: var(--g-error-fill); border-color: var(--g-error-line); }
  &--success { background: var(--g-success-fill); border-color: var(--g-success-line); }
  &--warning { background: var(--g-warning-fill); border-color: var(--g-warning-line); }
  &--info {
    background: color-mix(in srgb, var(--g-info) 12%, transparent);
    border-color: color-mix(in srgb, var(--g-info) 25%, transparent);
  }
}
/* Centred against the tile when it is one line; a longer text sets the height itself. */
.g-toast__content {
  flex: 1 1 auto;
  min-width: 0;
  align-self: center;
  overflow-wrap: anywhere;
}
.g-toast__close {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--g-r-control);
  background: none;
  cursor: pointer;
  transition: background-color var(--g-dur-fast) var(--g-ease);
  &:hover { background: var(--g-hairline-1); }
}
</style>
