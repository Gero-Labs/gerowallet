<template>
  <div
    ref="rootEl"
    class="g-seg"
    :class="[`g-seg--${size}`, { 'g-seg--block': block }]"
    role="radiogroup"
    :aria-label="ariaLabel"
  >
    <span
      ref="pillEl"
      class="g-seg__pill"
      :class="{ 'g-seg__pill--lens': moving }"
      aria-hidden="true"
      data-test="g-seg-pill"
    />
    <button
      v-for="(option, index) in options"
      :key="String(option.value)"
      :ref="(el) => setButton(index, el)"
      type="button"
      role="radio"
      class="g-seg__option"
      :class="{ 'g-seg__option--on': option.value === modelValue }"
      :aria-checked="option.value === modelValue ? 'true' : 'false'"
      :aria-label="option.ariaLabel"
      :tabindex="index === focusIndex ? 0 : -1"
      :disabled="option.disabled"
      :data-test="option.dataTest"
      @click="choose(option)"
      @keydown="onKeydown($event, index)"
    >
      <v-icon v-if="option.icon" :size="size === 'sm' ? 14 : 16" aria-hidden="true">{{ option.icon }}</v-icon>
      <span v-if="option.label" class="g-seg__label">{{ option.label }}</span>
    </button>
  </div>
</template>

<script setup lang="ts" generic="T extends string | number">
// One choice out of a few, as a radio group. The selection is ONE pill that travels to the
// checked option; while it moves it is a lens above the labels, at rest a solid pill under
// them. A single root element (no template comment beside it), so a tooltip activator bound
// to this component finds the group itself.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';

export interface GSegmentedOption<V extends string | number = string | number> {
  value: V;
  /** Visible text. Leave empty for an icon-only option and give it `ariaLabel`. */
  label?: string;
  icon?: string;
  /** The option's accessible name when the label alone does not say it (an icon, a symbol). */
  ariaLabel?: string;
  disabled?: boolean;
  dataTest?: string;
}

defineOptions({ name: 'GSegmented' });

const props = withDefaults(defineProps<{
  modelValue: T;
  options: ReadonlyArray<GSegmentedOption<T>>;
  /** The group's name. Pass it as `:ariaLabel`: vue-tsc does not read `aria-label` as this prop. */
  ariaLabel: string;
  size?: 'sm' | 'md';
  /** Fill the width, every option the same width. */
  block?: boolean;
}>(), { size: 'md', block: false });

const emit = defineEmits<{ 'update:modelValue': [value: T] }>();

/** How long the pill stays a lens after the selection changes: its travel (--g-dur-slow) plus the settle. */
const LENS_MS = 420;

const rootEl = ref<HTMLElement | null>(null);
const pillEl = ref<HTMLElement | null>(null);
const buttons: (HTMLButtonElement | null)[] = [];
const moving = ref(false);
let lensTimer: ReturnType<typeof setTimeout> | undefined;
let observer: ResizeObserver | undefined;
let placed = false;

function setButton(index: number, el: unknown): void {
  buttons[index] = el instanceof HTMLButtonElement ? el : null;
}

const checkedIndex = computed(() => props.options.findIndex((o) => o.value === props.modelValue));

// Roving tab stop: the checked option, or the first enabled one when nothing usable is checked.
const focusIndex = computed(() => {
  const checked = checkedIndex.value;
  if (checked >= 0 && !props.options[checked].disabled) return checked;
  return props.options.findIndex((o) => !o.disabled);
});

function choose(option: GSegmentedOption<T>): void {
  if (option.disabled || option.value === props.modelValue) return;
  emit('update:modelValue', option.value);
}

/** The next enabled option from `from` in `step` direction, wrapping; -1 when none. */
function enabledFrom(from: number, step: 1 | -1): number {
  const n = props.options.length;
  for (let i = 1; i <= n; i++) {
    const at = (((from + step * i) % n) + n) % n;
    if (!props.options[at].disabled) return at;
  }
  return -1;
}

// Radio group keys: arrows move the focus AND the choice, skipping disabled options; Home/End go to the ends.
function onKeydown(event: KeyboardEvent, index: number): void {
  let target = -1;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      target = enabledFrom(index, 1);
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      target = enabledFrom(index, -1);
      break;
    case 'Home':
      target = props.options.findIndex((o) => !o.disabled);
      break;
    case 'End':
      target = enabledFrom(0, -1);
      break;
    default:
      return;
  }
  event.preventDefault();
  if (target < 0) return;
  buttons[target]?.focus();
  choose(props.options[target]);
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Places the pill under the checked option, from that button's own box (options can differ in
// width). Without `animate` the transition is switched off for this one placement: first render,
// a resize, reduced motion.
function place(animate: boolean): void {
  const pill = pillEl.value;
  if (!pill) return;
  const button = buttons[checkedIndex.value];
  if (!button) {
    pill.style.visibility = 'hidden';
    placed = false;
    return;
  }
  const still = !animate || !placed;
  if (still) pill.style.transition = 'none';
  pill.style.setProperty('--seg-x', `${button.offsetLeft}px`);
  pill.style.width = `${button.offsetWidth}px`;
  pill.style.visibility = '';
  placed = true;
  if (still) {
    // Commit the new box before the transition comes back, so it does not run.
    void pill.offsetWidth;
    pill.style.transition = '';
  }
}

watch(() => props.modelValue, () => {
  clearTimeout(lensTimer);
  const travel = placed && checkedIndex.value >= 0 && !prefersReducedMotion();
  moving.value = travel;
  place(travel);
  if (travel) lensTimer = setTimeout(() => { moving.value = false; }, LENS_MS);
}, { flush: 'post' });

function observe(): void {
  if (!observer || !rootEl.value) return;
  observer.disconnect();
  observer.observe(rootEl.value);
  for (const button of buttons) if (button) observer.observe(button);
}

// New or changed options (a language switch): observe the new buttons and measure again. Keyed
// by content, so a parent that re-renders an equal array does not re-measure.
const optionsKey = computed(() => props.options.map((o) => `${o.value}\u0000${o.label ?? ''}\u0000${o.icon ?? ''}`).join('\u0001'));
watch(optionsKey, async () => {
  await nextTick();
  observe();
  place(moving.value);
}, { flush: 'post' });

onMounted(() => {
  place(false);
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => place(moving.value));
    observe();
  }
});

onBeforeUnmount(() => {
  clearTimeout(lensTimer);
  observer?.disconnect();
  observer = undefined;
});
</script>

<style scoped lang="scss">
/* A control: a flat track and one pill, no shadow at rest. Isolated, so the pill lifting
   above the labels never reaches past the control. */
.g-seg {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: stretch;
  box-sizing: border-box;
  padding: 2px;
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-pill);
  background: var(--g-seg-track);
  vertical-align: middle;
}
.g-seg--md { height: 32px; }
.g-seg--sm { height: 28px; }
.g-seg--block {
  display: flex;
  width: 100%;
}

.g-seg__option {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  box-sizing: border-box;
  min-width: 0;
  padding: 0 var(--g-s-3);
  border: 0;
  border-radius: var(--g-r-pill);
  background: transparent;
  color: var(--g-text-2);
  font-family: var(--g-font-ui);
  font-size: 13px;
  font-weight: 550;
  line-height: 1;
  letter-spacing: 0;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--g-dur-fast) var(--g-ease);
}
.g-seg--sm .g-seg__option { padding: 0 var(--g-s-2); }
.g-seg--block .g-seg__option { flex: 1 1 0; }
.g-seg__option:hover:not(:disabled) { color: var(--g-text-1); }
.g-seg__option--on { color: var(--g-text-1); }
.g-seg__option:disabled {
  color: var(--g-text-3);
  cursor: not-allowed;
}
.g-seg__label {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The resting pill, under the checked label. Its 1px edge is always there (transparent
   in dark), so the lens rim never changes its size. */
.g-seg__pill {
  position: absolute;
  top: 2px;
  bottom: 2px;
  left: 0;
  box-sizing: border-box;
  border: 1px solid transparent;
  border-radius: var(--g-r-pill);
  background: var(--g-seg-pill);
  transform: translateX(var(--seg-x, 0));
  transition: transform var(--g-dur-slow) var(--g-ease-spring), width var(--g-dur-slow) var(--g-ease-spring);
  pointer-events: none;
}
/* Light: the pill is as light as the page, so it needs its edge to read on the track. */
:root[data-theme='light'] .g-seg__pill:not(.g-seg__pill--lens) { border-color: var(--g-hairline-2); }

/* Moving: a clear lens ABOVE the labels, slightly swollen, so the labels it crosses show
   through it. Only for LENS_MS after a change, never at rest. */
.g-seg__pill--lens {
  z-index: 2;
  transform: translateX(var(--seg-x, 0)) scale(1.06, 1.14);
  @include g-glass-lens(true);
}

@media (prefers-reduced-motion: reduce) {
  .g-seg__pill { transition: none; }
}

/* Forced colours drop the pill's fill: mark the checked option with the system colours. */
@media (forced-colors: active) {
  .g-seg__pill {
    forced-color-adjust: none;
    background: Highlight;
  }
  .g-seg__option--on {
    forced-color-adjust: none;
    color: HighlightText;
  }
}
</style>
