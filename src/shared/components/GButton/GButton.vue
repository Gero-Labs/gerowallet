<template>
  <v-btn
    v-if="!stateful"
    :class="['g-btn', `g-btn--${tier}`, { 'g-btn--compact': compact }]"
    :disabled="disabled || loading"
    :loading="loading"
    :block="block"
    variant="flat"
    v-bind="$attrs"

  >
    <slot />
  </v-btn>
  <!-- Opt-in (a `state` or a state label): the result shows on the button itself. Every label
       sits in one grid cell, so the button is as wide as the widest and never resizes; the
       announcements live beside the button, because a button's content is its name. -->
  <template v-else>
    <v-btn
      :class="['g-btn', `g-btn--${tier}`, 'g-btn--stateful', stateClass, { 'g-btn--compact': compact }]"
      :disabled="disabled || loading"
      :loading="loading"
      :block="block"
      variant="flat"
      v-bind="stateAttrs($attrs)"
    >
      <span class="g-btn__faces">
        <span ref="idleFace" :class="faceClass('idle')" :aria-hidden="faceHidden('idle')"><slot /></span>
        <span ref="pendingFace" :class="faceClass('pending')" :aria-hidden="faceHidden('pending')">
          <span class="g-btn__icon" aria-hidden="true">
            <v-progress-circular v-if="current === 'pending'" indeterminate :size="16" :width="2" />
          </span>
          <span v-if="pendingLabel">{{ pendingLabel }}</span><slot v-else />
        </span>
        <span ref="successFace" :class="faceClass('success')" :aria-hidden="faceHidden('success')">
          <svg class="g-btn__icon g-btn__glyph g-btn__check" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M3.5 8.5 6.5 11.5 12.5 5" pathLength="1" />
          </svg>
          <span v-if="successLabel">{{ successLabel }}</span><slot v-else />
        </span>
        <span ref="errorFace" :class="faceClass('error')" :aria-hidden="faceHidden('error')">
          <svg class="g-btn__icon g-btn__glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <circle cx="8" cy="8" r="6.25" />
            <path d="M8 4.75v3.75M8 11.25v.01" />
          </svg>
          <span v-if="errorLabel">{{ errorLabel }}</span><slot v-else />
        </span>
      </span>
    </v-btn>
    <span class="g-sr-only" role="status" aria-live="polite" aria-atomic="true" data-g-btn-live="status">{{ statusText }}</span>
    <span class="g-sr-only" role="alert" aria-live="assertive" aria-atomic="true" data-g-btn-live="alert">{{ alertText }}</span>
  </template>
</template>

<script lang="ts">
// Forward attributes and listeners together, once, to the Vuetify button.
export default { inheritAttrs: false };
</script>

<script setup lang="ts">
import { computed, getCurrentInstance, ref, watch } from 'vue';

type ButtonState = 'idle' | 'pending' | 'success' | 'error';

const props = withDefaults(defineProps<{
  /** primary: THE one gradient CTA per screen. secondary: outlined neutral.
      tertiary: text-only accent. destructive: error-tinted. */
  tier?: 'primary' | 'secondary' | 'tertiary' | 'destructive';
  compact?: boolean;
  block?: boolean;
  disabled?: boolean;
  loading?: boolean;
  /** The result of the button's own action, shown on the button. Passing it (or any label
      below) opts in. pending: a spinner, focus stays, clicks are ignored. success: a check,
      clicks are ignored until the parent moves the state on. error: an alert icon, clickable
      again (a retry). The default slot stays the idle label. */
  state?: ButtonState;
  /** Shown while pending; the idle label when absent. */
  pendingLabel?: string;
  /** Shown on success; the idle label when absent. */
  successLabel?: string;
  /** Shown on error. Say what to do ("Not sent. Try again"); the idle label when absent. */
  errorLabel?: string;
}>(), { tier: 'secondary', compact: false, block: false, disabled: false, loading: false });

const stateful = computed(() => props.state !== undefined
  || props.pendingLabel !== undefined || props.successLabel !== undefined || props.errorLabel !== undefined);
const current = computed<ButtonState>(() => props.state ?? 'idle');
/** Pending and success hold the button: still focusable, but a press does nothing. */
const held = computed(() => current.value === 'pending' || current.value === 'success');
/** The state's look, only on a live button: a disabled or loading one keeps baseline's and
    Vuetify's looks, whatever its state. */
const stateClass = computed(() => (props.disabled || props.loading ? undefined : `g-btn--state-${current.value}`));

function faceClass(face: ButtonState): string[] {
  return ['g-btn__face', face === current.value ? 'g-btn__face--on' : 'g-btn__face--off'];
}
function faceHidden(face: ButtonState): 'true' | undefined {
  return face === current.value ? undefined : 'true';
}

// Vue gives the caller's scoped-style attribute to a single-root child only. With the live
// regions beside it this root is a fragment, so the button gets the attribute here, or a
// caller's scoped class on a stateful button would silently stop matching. (Only the public
// scopeId: no component here styles a GButton through `:slotted()`.)
const callerScopeId = getCurrentInstance()?.vnode.scopeId;
const callerScope: Record<string, ''> = callerScopeId ? { [callerScopeId]: '' } : {};

function forward(handler: unknown, event: MouseEvent): unknown {
  if (Array.isArray(handler)) return Promise.all(handler.map(h => forward(h, event)));
  return typeof handler === 'function' ? handler(event) : undefined;
}

/** The caller's attributes, with the click held back while pending or done. Keys are only
    set when they carry a value: an undefined one would overwrite Vuetify's own aria-busy. */
function stateAttrs(attrs: Record<string, unknown>): Record<string, unknown> {
  const { onClick, ...rest } = attrs;
  const out: Record<string, unknown> = {
    ...callerScope,
    ...rest,
    onClick: (event: MouseEvent) => {
      if (!held.value) return forward(onClick, event);
      // As a disabled button: no submit, no click reaching a row behind it.
      event.preventDefault();
      event.stopPropagation();
      return undefined;
    },
  };
  if (current.value === 'pending') out['aria-busy'] = 'true';
  if (held.value) {
    out['aria-disabled'] = 'true';
    out['ripple'] = false;
  }
  return out;
}

// Announce the label the button now shows: polite for pending and success, an alert for an
// error. Read from the visible face, so a state without its own label still says something.
const idleFace = ref<HTMLElement | null>(null);
const pendingFace = ref<HTMLElement | null>(null);
const successFace = ref<HTMLElement | null>(null);
const errorFace = ref<HTMLElement | null>(null);
const statusText = ref('');
const alertText = ref('');
const faces = { idle: idleFace, pending: pendingFace, success: successFace, error: errorFace };
const stateLabel = computed(() => ({
  idle: undefined, pending: props.pendingLabel, success: props.successLabel, error: props.errorLabel,
}[current.value]));

watch([current, stateLabel], ([state, label]) => {
  const text = (label ?? faces[state].value?.textContent ?? '').trim();
  statusText.value = state === 'pending' || state === 'success' ? text : '';
  alertText.value = state === 'error' ? text : '';
}, { flush: 'post' });
</script>

<style scoped lang="scss">
/* For the ENABLED states, no override flags: Vuetify's competing rules
   `.theme--dark.v-btn.v-btn--has-bg` and
   `.v-btn:not(.v-btn--round).v-size--default` are (0,3,0) and carry no flag, so
   the rules below -- (0,4,0) or better once the scoped [data-v] attribute is
   appended -- win outright without joining the specificity arms race this design
   system exists to end.

   The DISABLED state is styled in baseline.css, together with `.geroButton`, so
   every tier and the bare gradient class share one disabled look (raised fill,
   muted text, hairline border, no lift) and one place to keep it beating
   Vuetify's own disabled rules. Every tier is has-bg (no tier passes
   text/plain/outlined/icon).

   The look (2026-12-10): every tier is a pill. The tinted tiers (primary,
   destructive) are a sheen over their fill, a 1px edge, an inset highlight and
   a small lift; the secondary is clear glass with the same lift; the tertiary
   is text only. Every value is a `--g-btn-*` token, one set per theme.

   Consumers that need a different foreground override the --g-btn-fg seam
   custom property rather than out-specify these rules. */
.v-btn.g-btn:not(.v-btn--round) {
  height: var(--g-btn-h);
  border-radius: var(--g-r-pill);
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
  padding: 0 var(--g-s-4);
  /* Baseline's colour transitions, plus the scale and the lift. */
  transition: transform var(--g-btn-settle) var(--g-ease-spring),
              box-shadow var(--g-dur-fast) var(--g-ease),
              color var(--g-dur-fast) ease-out,
              border-color var(--g-dur-fast) ease-out,
              background-color var(--g-dur-fast) ease-out,
              filter var(--g-dur-fast) ease-out;
}
.v-btn.g-btn.g-btn--compact:not(.v-btn--round) { height: var(--g-btn-h-compact); }

.v-btn.g-btn.g-btn--primary {
  background: var(--g-btn-sheen), linear-gradient(90deg, var(--g-grad-1), var(--g-grad-2));
  border: 1px solid var(--g-btn-edge);
  box-shadow: var(--g-btn-highlight), var(--g-btn-lift);
  color: var(--g-btn-fg, var(--g-on-grad));
}
/* Secondary: clear glass (the lens material, which bends what is behind), with
   its own sheen, rim and highlight and the same lift. The second rule sits
   after the lens's own fallbacks, so it states them again: opaque under reduced
   transparency or more contrast. Hover is the scale below, never a repaint. */
.v-btn.g-btn.g-btn--secondary {
  @include g-glass-lens(false);
}
.v-btn.g-btn.g-btn--secondary {
  background: var(--g-btn-clear-sheen), var(--g-glass-clear);
  border: 1px solid var(--g-glass-rim);
  box-shadow: var(--g-btn-clear-highlight), var(--g-btn-lift);
  color: var(--g-btn-fg, var(--g-text-1));
  @include g-glass-fallbacks(var(--g-seg-pill));
}
.v-btn.g-btn.g-btn--tertiary {
  background: transparent;
  color: var(--g-btn-fg, var(--g-accent));
  padding: 0 var(--g-s-3);
}
.v-btn.g-btn.g-btn--destructive {
  background: var(--g-btn-sheen), var(--g-error);
  border: 1px solid var(--g-btn-edge);
  box-shadow: var(--g-btn-highlight), var(--g-btn-lift);
  color: var(--g-btn-fg, var(--g-on-error));
}
/* Disabled (and aria-disabled) for every tier lives in baseline.css, beside the
   `.geroButton` rule, so the two can't drift: raised fill, muted text,
   hairline border, no lift, full opacity, no Vuetify overlay. */

/* Motion is feedback: a live button grows a little under the pointer and a
   little more while pressed, and settles back. Never on a disabled, held
   (aria-disabled) or loading button. These beat baseline's pointer-down
   translate (0,5,0); its brightness press stays. Reduced motion: no scale,
   the brightness press alone. */
.v-btn.g-btn:not(:disabled):not([aria-disabled='true']):not(.v-btn--loading):hover {
  transform: scale(1.04);
}
.v-btn.g-btn:not(:disabled):not([aria-disabled='true']):not(.v-btn--loading):active {
  transform: scale(1.08);
}
@media (prefers-reduced-motion: reduce) {
  .v-btn.g-btn:not(:disabled):not([aria-disabled='true']):not(.v-btn--loading):is(:hover, :active) {
    transform: none;
  }
}

/* ---- States: pending, success, error (opt-in, `.g-btn--stateful`) ----
   Every label is a face in ONE grid cell: the button takes the widest and never
   resizes. The visible face crossfades; the hidden ones keep their width. */
.g-btn__faces {
  display: grid;
  /* Positioned so the faces paint above the state layer (::before) below. */
  position: relative;
}
.g-btn__face {
  grid-area: 1 / 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--g-s-2);
  transition: opacity var(--g-dur-fast) var(--g-ease), visibility var(--g-dur-fast) var(--g-ease);
}
.g-btn__face--off {
  opacity: 0;
  visibility: hidden;
}
.g-btn__icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
}
.g-btn__glyph {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linecap: round;
  stroke-linejoin: round;
}
/* The check is drawn once, each time success is reached. */
.g-btn__check path {
  stroke-dasharray: 1;
  stroke-dashoffset: 0;
}
.g-btn__face--on .g-btn__check path {
  animation: g-btn-draw var(--g-dur-base) var(--g-ease) both;
}
@keyframes g-btn-draw {
  from { stroke-dashoffset: 1; }
  to { stroke-dashoffset: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .g-btn__face--on .g-btn__check path { animation: none; }
}

/* Pending and success are aria-disabled (focus stays on the button), and
   baseline.css paints every aria-disabled g-btn raised, muted and without its
   lift, with a flag on the fill and the text. Their own look is drawn above
   that, with no flag: the fill (and the ring of the borderless tertiary) on
   this layer, the text colour on the faces, the border and the lift of the
   bordered tiers at (0,6,0), which beats baseline's (0,5,0).
   The layer inherits the button's own radius: the button clips its content to
   its radius, so a square layer lost its ring and fill at the rounded ends,
   and a pill showed the success ring as two broken lines.
   The `g-btn--state-*` class is only set on a live button, so a disabled or
   loading one keeps baseline's and Vuetify's looks. */
.v-btn.g-btn.g-btn--stateful::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  background: var(--g-btn-state-bg, transparent);
  box-shadow: var(--g-btn-state-ring, none);
}
.v-btn.g-btn--state-pending .g-btn__faces,
.v-btn.g-btn--state-success .g-btn__faces {
  color: var(--g-btn-state-fg);
}

/* Pending keeps the tier's own look: its fill and sheen on the layer, its
   edge, highlight and lift on the button. */
.v-btn.g-btn--state-pending.g-btn--primary {
  --g-btn-state-bg: var(--g-btn-sheen), linear-gradient(90deg, var(--g-grad-1), var(--g-grad-2));
  --g-btn-state-fg: var(--g-btn-fg, var(--g-on-grad));
}
.v-btn.g-btn--state-pending.g-btn--secondary { --g-btn-state-fg: var(--g-btn-fg, var(--g-text-1)); }
.v-btn.g-btn--state-pending.g-btn--tertiary { --g-btn-state-fg: var(--g-btn-fg, var(--g-accent)); }
.v-btn.g-btn--state-pending.g-btn--destructive {
  --g-btn-state-bg: var(--g-btn-sheen), var(--g-error);
  --g-btn-state-fg: var(--g-btn-fg, var(--g-on-error));
}
.v-btn.g-btn.g-btn--stateful.g-btn--state-pending:is(.g-btn--primary, .g-btn--destructive) {
  border-color: var(--g-btn-edge);
  box-shadow: var(--g-btn-highlight), var(--g-btn-lift);
}
.v-btn.g-btn.g-btn--stateful.g-btn--state-pending.g-btn--secondary {
  border-color: var(--g-glass-rim);
  box-shadow: var(--g-btn-clear-highlight), var(--g-btn-lift);
}

/* Success: one look for every tier, success text on its fill (contrast.mjs
   checks --g-success on raised in both themes; the 10-12% fill keeps it above),
   never the tier's gradient or sheen. The bordered tiers recolour their border
   into the ring and keep the lift; the borderless tertiary draws its ring on
   the layer, inside, so the button does not grow. */
.v-btn.g-btn--state-success {
  --g-btn-state-bg: var(--g-success-fill);
  --g-btn-state-fg: var(--g-success);
}
.v-btn.g-btn--state-success.g-btn--tertiary {
  --g-btn-state-ring: inset 0 0 0 1px var(--g-success-line);
}
.v-btn.g-btn.g-btn--stateful.g-btn--state-success:is(.g-btn--primary, .g-btn--secondary, .g-btn--destructive) {
  border-color: var(--g-success-line);
  box-shadow: var(--g-btn-lift);
}

/* Error: clickable (a retry), so not aria-disabled and nothing to draw around
   baseline: the error tint on the button itself, in place of the tier's
   gradient or sheen, at (0,6,0) so it beats the tier rules. The bordered tiers
   recolour their border and keep the lift; the borderless tertiary gets its
   ring inset, so the button does not grow. */
.v-btn.g-btn.g-btn--stateful.g-btn--state-error.g-btn--tertiary {
  background: var(--g-error-fill);
  color: var(--g-error);
  box-shadow: inset 0 0 0 1px var(--g-error-line);
}
.v-btn.g-btn.g-btn--stateful.g-btn--state-error:is(.g-btn--primary, .g-btn--secondary, .g-btn--destructive) {
  background: var(--g-error-fill);
  color: var(--g-error);
  border-color: var(--g-error-line);
  box-shadow: var(--g-btn-lift);
}
</style>
