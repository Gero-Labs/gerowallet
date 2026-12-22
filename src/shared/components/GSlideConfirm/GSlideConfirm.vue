<template>
  <div
    ref="trackEl"
    class="g-slide"
    :class="rootClass"
    :style="rootStyle"
    @pointerdown.stop="onPointerDown"
  >
    <!-- The track, the single root (a comment beside it would make a fragment, and a caller's
         class would not reach it). A pointer pressed anywhere on it stops here: the side
         panel's BottomSheet would otherwise start a sheet drag from it. The track takes the
         press, so one at home grabs a thumb that is still springing back to it. -->
    <!-- The fill inside a clip of the track's own pill shape: a narrow fill (a short drag, the
         spring home) never pokes out of the rounded end. -->
    <span class="g-slide__clip" aria-hidden="true"><span class="g-slide__fill" /></span>
    <!-- Pending and success: the state's label on the full fill. Otherwise the instruction,
         wiped by the thumb as it passes, so no text ever sits under the thumb. -->
    <span v-if="shownState" class="g-slide__status" aria-hidden="true" data-test="g-slide-status">
      <span class="g-slide__text">{{ statusFaceText }}</span>
    </span>
    <span v-else class="g-slide__label" aria-hidden="true" data-test="g-slide-label">
      <span class="g-slide__text">{{ trackText }}</span>
    </span>
    <div
      ref="thumbEl"
      role="slider"
      tabindex="0"
      class="g-slide__thumb"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="valueNow"
      :aria-valuetext="valueText"
      :aria-label="accessibleName"
      :aria-describedby="hintId"
      :aria-disabled="locked ? 'true' : undefined"
      :aria-busy="current === 'pending' ? 'true' : undefined"
      :data-test="dataTest"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerLost"
      @lostpointercapture="onPointerLost"
      @keydown="onKeydown"
      @blur="onBlur"
    >
      <v-progress-circular v-if="current === 'pending'" indeterminate :size="16" :width="2" aria-hidden="true" />
      <svg v-else-if="current === 'success'" class="g-slide__glyph g-slide__check" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M3.5 8.5 6.5 11.5 12.5 5" pathLength="1" />
      </svg>
      <svg v-else class="g-slide__glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M3.5 4 7.5 8 3.5 12M8.5 4 12.5 8 8.5 12" />
      </svg>
    </div>
    <span :id="hintId" class="g-sr-only">{{ t('slideConfirm.keyboardHint') }}</span>
    <span class="g-sr-only" role="status" aria-live="polite" aria-atomic="true" data-g-slide-live="status">{{ statusText }}</span>
    <span class="g-sr-only" role="alert" aria-live="assertive" aria-atomic="true" data-g-slide-live="alert">{{ alertText }}</span>
  </div>
</template>

<script setup lang="ts">
// Slide to confirm: the final tap of a send the user started, made deliberate. The component
// only emits `confirm`; what is built, signed and submitted stays the parent's. The thumb is a
// focusable element with the slider role (the ARIA slider pattern: a button may not take that
// role, and a native range input jumps to wherever it is clicked, which would make a tap near
// the end a confirm). Enter or Space confirm at once, so the gesture is never the only way.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';

export type GSlideConfirmState = 'idle' | 'pending' | 'success' | 'error';

defineOptions({ name: 'GSlideConfirm' });

const props = withDefaults(defineProps<{
  /** The instruction in the track, and the control's accessible name ("Slide to sign and send"). */
  label: string;
  /** The result of the confirmed action. pending: the fill stays full with a spinner, input is
      ignored. success: a check, input is ignored until the parent moves the state on. error: the
      thumb goes home and the error label shows; sliding again retries. */
  state?: GSlideConfirmState;
  /** Shown while pending; the label when absent. */
  pendingLabel?: string;
  /** Shown on success; the label when absent. */
  successLabel?: string;
  /** Shown on error, in place of the label. Say what to do ("Slide to try again"). */
  errorLabel?: string;
  disabled?: boolean;
  /** How far (0 to 1) a released thumb must have travelled to confirm. Reaching the end always does. */
  threshold?: number;
  /** Put on the focusable control, for tests. */
  dataTest?: string;
}>(), { state: 'idle', disabled: false, threshold: 0.9 });

const emit = defineEmits<{ confirm: [] }>();

const { t } = useTranslation();

/** Px between the track's edge and the thumb. The track is 48px with a 1px edge: 46 inside. */
const PAD = 3;
/** The thumb at rest: a 48px glass pill (the trading terminal canvas). */
const KNOB = 48;
/** The thumb while held: wider, so the lens it becomes reads as glass. */
const HELD = 56;
/** Px past the knob's home slot that still grab it: a press at home while it springs back. */
const HOME_SLOP = 8;
/** Keyboard steps: tenths of the travel. */
const STEPS = 10;

const trackEl = ref<HTMLElement | null>(null);
const thumbEl = ref<HTMLElement | null>(null);
const hintId = `g-slide-hint-${useId()}`;

/** Where the thumb is while it is the user's, 0 (home) to 1 (the end). */
const progress = ref(0);
/** A pointer holds the thumb. */
const held = ref(false);
/** A confirm went out: the thumb waits at the end until the parent answers. */
const done = ref(false);
/** prefers-reduced-motion: no spring, no lens, no stroke drawing. */
const still = ref(prefersReducedMotion());

const current = computed<GSlideConfirmState>(() => props.state ?? 'idle');
/** Pending and success: the parent holds the control at the end. */
const shownState = computed(() => current.value === 'pending' || current.value === 'success');
/** Nothing the user does here can confirm. */
const locked = computed(() => props.disabled || shownState.value);
const threshold = computed(() => Math.min(1, Math.max(0.05, Number.isFinite(props.threshold) ? props.threshold : 0.9)));

const position = computed(() => (shownState.value || done.value ? 1 : progress.value));
const valueNow = computed(() => Math.round(position.value * 100));

const trackText = computed(() => (current.value === 'error' ? props.errorLabel ?? props.label : props.label));
const statusFaceText = computed(() => (current.value === 'success' ? props.successLabel ?? props.label : props.pendingLabel ?? props.label));
/** The name follows the text on screen, as a GButton's does: the instruction, or the state's label. */
const accessibleName = computed(() => (shownState.value ? statusFaceText.value : trackText.value));
const valueText = computed(() => (shownState.value ? statusFaceText.value : t('slideConfirm.progress', { percent: valueNow.value })));

const thumbWidth = computed(() => (held.value && !still.value ? HELD : KNOB));

const rootClass = computed(() => [
  `g-slide--${current.value}`,
  {
    'g-slide--held': held.value,
    'g-slide--lens': held.value && !still.value,
    'g-slide--disabled': props.disabled && !shownState.value,
    'g-slide--still': still.value,
  },
]);
const rootStyle = computed(() => ({
  '--slide-p': String(position.value),
  '--slide-w': `${thumbWidth.value}px`,
  '--slide-knob-w': `${KNOB}px`,
  '--slide-pad': `${PAD}px`,
}));

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function goHome(): void {
  done.value = false;
  progress.value = 0;
}

/** The one place `confirm` is emitted: once per gesture or key press, never while locked. */
function complete(): void {
  if (locked.value || done.value) return;
  endHold();
  done.value = true;
  progress.value = 1;
  emit('confirm');
  // A parent that starts its work goes pending before the next render. One that did not (a
  // check refused it, a notice opened first) gets the thumb back home.
  void nextTick(() => {
    if (done.value && !shownState.value) goHome();
  });
}

// ---- Pointer: drag the thumb ----
let pointerId: number | null = null;
let startX = 0;
let startProgress = 0;
let travelPx = 0;

function onPointerDown(event: PointerEvent): void {
  if (locked.value || done.value || held.value) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  const track = trackEl.value;
  const thumb = thumbEl.value;
  if (!track || !thumb) return;
  // The padding box: where the thumb travels. Measured with the held width, as it is dragged held.
  travelPx = track.clientWidth - 2 * PAD - (still.value ? KNOB : HELD);
  if (travelPx <= 0) return;
  const from = grabFrom(event, track, thumb);
  if (from === null) return;
  pointerId = event.pointerId;
  startX = event.clientX;
  startProgress = from;
  progress.value = from;
  held.value = true;
  if (typeof thumb.setPointerCapture === 'function') {
    try { thumb.setPointerCapture(event.pointerId); } catch { /* a pointer that already left: moves still arrive */ }
  }
  thumb.focus({ preventScroll: true });
}

/**
 * Where a press takes the thumb from (0 home, 1 the end), or null for a press on the bare track
 * (a tap never jumps the thumb). Read from where the thumb is DRAWN: after a release it springs
 * home over --g-dur-slow while its state is already 0, so a press on the moving knob keeps it
 * under the pointer, and a press at home grabs it there (it snaps home: held, nothing eases).
 */
function grabFrom(event: PointerEvent, track: HTMLElement, thumb: HTMLElement): number | null {
  const onThumb = event.target instanceof Node && thumb.contains(event.target);
  const drawn = thumb.getBoundingClientRect();
  // No layout (a test without boxes): the state is the position.
  if (drawn.width === 0) return onThumb ? progress.value : null;
  const inner = track.getBoundingClientRect().left + track.clientLeft;
  if (onThumb) return Math.min(1, Math.max(0, (drawn.left - inner - PAD) / travelPx));
  return event.clientX - inner <= PAD + KNOB + HOME_SLOP ? 0 : null;
}

function onPointerMove(event: PointerEvent): void {
  if (!held.value || event.pointerId !== pointerId) return;
  progress.value = Math.min(1, Math.max(0, startProgress + (event.clientX - startX) / travelPx));
  if (progress.value >= 1) complete();
}

function onPointerUp(event: PointerEvent): void {
  if (!held.value || event.pointerId !== pointerId) return;
  const reached = progress.value;
  endHold();
  if (reached >= threshold.value) complete();
  else goHome();
}

/** Cancelled, or the capture taken away: never a confirm. */
function onPointerLost(event: PointerEvent): void {
  if (!held.value || event.pointerId !== pointerId) return;
  endHold();
  goHome();
}

function endHold(): void {
  const thumb = thumbEl.value;
  if (pointerId !== null && thumb && typeof thumb.hasPointerCapture === 'function' && thumb.hasPointerCapture(pointerId)) {
    thumb.releasePointerCapture(pointerId);
  }
  pointerId = null;
  held.value = false;
}

// ---- Keyboard: the equivalent of the gesture ----
const KEYS = new Set(['Enter', ' ', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'Home', 'End']);

function onKeydown(event: KeyboardEvent): void {
  if (!KEYS.has(event.key)) return;
  // Also keeps Space from scrolling the page and arrows from moving it.
  event.preventDefault();
  if (locked.value || done.value || held.value) return;
  const step = Math.round(progress.value * STEPS);
  switch (event.key) {
    case 'Enter':
    case ' ':
    case 'End':
      // A held-down key repeats: only the press itself confirms.
      if (!event.repeat) complete();
      return;
    case 'ArrowRight':
    case 'ArrowUp':
      if (step + 1 >= STEPS) {
        // The end confirms, from a fresh press; a repeating key waits one step short.
        if (event.repeat) progress.value = (STEPS - 1) / STEPS;
        else complete();
      } else {
        progress.value = (step + 1) / STEPS;
      }
      return;
    case 'ArrowLeft':
    case 'ArrowDown':
      progress.value = Math.max(0, step - 1) / STEPS;
      return;
    case 'Home':
      progress.value = 0;
  }
}

/** Leaving the control part way: the thumb goes home. */
function onBlur(): void {
  if (!held.value && !done.value) progress.value = 0;
}

// ---- The parent's answer ----
watch(current, (state) => {
  // Pending and success hold the thumb at the end. Back to idle or error: home.
  if (state === 'idle' || state === 'error') {
    endHold();
    goHome();
  }
});
watch(() => props.disabled, (disabled) => {
  if (!disabled) return;
  endHold();
  goHome();
});

// Announce the label the control now shows: polite for pending and success, an alert for an error.
const statusText = ref('');
const alertText = ref('');
watch([current, statusFaceText, trackText], ([state]) => {
  statusText.value = state === 'pending' || state === 'success' ? statusFaceText.value : '';
  alertText.value = state === 'error' ? trackText.value : '';
}, { flush: 'post' });

// ---- Reduced motion, followed live ----
let motionQuery: MediaQueryList | null = null;
function onMotionChange(): void {
  still.value = !!motionQuery?.matches;
}
onMounted(() => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  still.value = motionQuery.matches;
  motionQuery.addEventListener?.('change', onMotionChange);
});
onBeforeUnmount(() => {
  motionQuery?.removeEventListener?.('change', onMotionChange);
  endHold();
});
</script>

<style scoped lang="scss">
/* A control on a flat track, the CTA gradient as the fill the thumb leaves behind. Three
   values position everything, set from the script: --slide-p (0 home, 1 the end), --slide-w
   (the thumb's width) and --slide-pad. 100% is the track's padding box in each use: the
   thumb's left, the fill's width, the label's clip. */
.g-slide {
  --slide-travel: calc(var(--slide-p) * (100% - var(--slide-w) - 2 * var(--slide-pad)));
  position: relative;
  isolation: isolate;
  box-sizing: border-box;
  width: 100%;
  height: 48px;
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
  background: var(--g-seg-track);
  user-select: none;
  -webkit-user-select: none;
  touch-action: pan-y;
  -webkit-tap-highlight-color: transparent;
  transition: background-color var(--g-dur-fast) var(--g-ease), border-color var(--g-dur-fast) var(--g-ease);
}
/* Behind the thumb as it travels, the whole track at the end. At home there is none: the
   glass pill rests on the bare track (the trading terminal canvas); the first move shows it. */
.g-slide__clip {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
}
.g-slide__fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: calc(var(--slide-travel) + (var(--slide-w) + 2 * var(--slide-pad)) * min(1, var(--slide-p) * 20));
  border-radius: var(--g-r-pill);
  background: linear-gradient(90deg, var(--g-grad-1), var(--g-grad-2));
  pointer-events: none;
  transition: width var(--g-dur-slow) var(--g-ease-spring);
}

/* Centred in the room beside the knob (the whole track less the knob's place), so longer
   German and Spanish instructions fit; clipped at the thumb's right edge, so the thumb wipes
   the text it passes. */
.g-slide__label,
.g-slide__status {
  --slide-clear: calc(var(--slide-knob-w) + 2 * var(--slide-pad) + var(--g-s-1));
  position: absolute;
  z-index: 1;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--g-font-ui);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0;
  pointer-events: none;
}
.g-slide__label {
  padding: 0 var(--g-s-3) 0 var(--slide-clear);
  color: var(--g-text-1);
  clip-path: inset(0 0 0 calc(var(--slide-pad) + var(--slide-travel) + var(--slide-w)));
  transition: clip-path var(--g-dur-slow) var(--g-ease-spring), color var(--g-dur-fast) var(--g-ease);
}
/* Pending and success: the knob is at the end, the text on the full fill beside it, in the
   gradient's own text colour. */
.g-slide__status {
  padding: 0 var(--slide-clear) 0 var(--g-s-3);
  color: var(--g-on-grad);
}
.g-slide__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.g-slide__thumb {
  position: absolute;
  z-index: 2;
  top: var(--slide-pad);
  left: calc(var(--slide-pad) + var(--slide-travel));
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--slide-w);
  height: calc(100% - 2 * var(--slide-pad));
  margin: 0;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--g-r-pill);
  /* At rest: the lit glass pill (the trading terminal canvas), its chevrons in the text tone. */
  @include g-glass-pill;
  color: var(--g-text-1);
  cursor: grab;
  touch-action: pan-y;
  transition:
    left var(--g-dur-slow) var(--g-ease-spring),
    width var(--g-dur-slow) var(--g-ease-spring),
    background-color var(--g-dur-fast) var(--g-ease),
    color var(--g-dur-fast) var(--g-ease);
}
.g-slide__glyph {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* Held: a clear lens over the fill, wider, the chevron in the fill's text colour. No text is
   under it: the label is clipped at its right edge. Following the pointer, nothing eases. */
.g-slide--held .g-slide__thumb { cursor: grabbing; }
.g-slide--held .g-slide__thumb,
.g-slide--held .g-slide__fill,
.g-slide--held .g-slide__label {
  transition: none;
}
.g-slide--lens .g-slide__thumb {
  color: var(--g-on-grad);
  @include g-glass-lens(false);
  /* The lens falls back to an opaque pane: ink that reads on it. */
  @media (prefers-reduced-transparency: reduce) { color: var(--g-text-1); }
  @media (prefers-contrast: more) { color: var(--g-text-1); }
}

/* Pending and success: held at the end, a spinner or a check on the knob. */
.g-slide--pending .g-slide__thumb,
.g-slide--success .g-slide__thumb {
  cursor: default;
}
/* The check is drawn once, each time success is reached. */
.g-slide__check path {
  stroke-dasharray: 1;
  stroke-dashoffset: 0;
  animation: g-slide-draw var(--g-dur-base) var(--g-ease) both;
}
@keyframes g-slide-draw {
  from { stroke-dashoffset: 1; }
  to { stroke-dashoffset: 0; }
}

/* The fill follows the state: the chain gradient while sliding and sending, the success tint
   once sent (its label in the success colour, as GButton's), the error tint while a failed
   send is slid again. */
.g-slide--success .g-slide__fill { background: var(--g-success-fill); }
.g-slide--success .g-slide__status { color: var(--g-success); }
.g-slide--error .g-slide__fill { background: color-mix(in srgb, var(--g-error) 40%, transparent); }

/* Error: the thumb is home, the edge and the instruction in the error tint. */
.g-slide--error {
  border-color: var(--g-error-line);
  background: var(--g-error-fill);
}
.g-slide--error .g-slide__label { color: var(--g-error); }

/* Disabled: no gradient, a muted knob and instruction. Still focusable (aria-disabled). */
.g-slide--disabled .g-slide__fill { visibility: hidden; }
.g-slide--disabled .g-slide__thumb {
  background: var(--g-raised);
  box-shadow: none;
  color: var(--g-text-3);
  cursor: not-allowed;
}
.g-slide--disabled .g-slide__label { color: var(--g-text-3); }

/* Reduced motion: states and the release switch at once; no lens (see --slide-w), no drawing. */
.g-slide--still,
.g-slide--still .g-slide__thumb,
.g-slide--still .g-slide__fill,
.g-slide--still .g-slide__label {
  transition: none;
}
.g-slide--still .g-slide__check path { animation: none; }

/* Forced colours drop the fill and the knob's paint: system colours instead. */
@media (forced-colors: active) {
  .g-slide__fill {
    forced-color-adjust: none;
    background: Highlight;
  }
  .g-slide__status {
    forced-color-adjust: none;
    color: HighlightText;
  }
  .g-slide__thumb { border-color: ButtonText; }
}
</style>
