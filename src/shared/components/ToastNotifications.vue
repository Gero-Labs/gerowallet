<template>
  <div ref="host" class="gero-toast-host" :class="{ 'gero-toast-host--list': expanded }" :style="hostStyle"
    aria-live="polite" aria-atomic="false"
    @pointerenter="pointerInside = true" @pointerleave="pointerInside = false"
    @focusin="focusInside = true" @focusout="onFocusOut">
    <transition-group name="gero-toast">
      <GToast v-for="(message, index) in visible" :key="message.id"
        class="gero-toast gero-toast-stack__item"
        :class="[`gero-toast--${message.theme}`, { 'gero-toast-stack__item--behind': index < visible.length - 1 }]"
        :data-toast-id="String(message.id)" :style="itemStyle(index)"
        :theme="message.theme" @close="dismissToast(message.id)">
        <span>{{ message.text }}</span>
        <button v-if="message.action" type="button" class="gero-toast__action"
          @click="dismissToast(message.id); message.action.run()">
          {{ message.action.label }}
        </button>
      </GToast>
    </transition-group>
  </div>
</template>

<script setup lang="ts">
// The snackbar stack, bottom right: the visible toasts of @/plugins/snackbar, oldest first in the
// DOM so the newest paints in front. At rest the older ones sit behind the newest as a pile, each
// peeking out above it and slightly smaller; with the pointer or keyboard focus inside, the pile
// opens into a plain list (and the model stops the clocks). Under reduced motion it is always the
// list. Cards share one grid cell and are placed with `translate` from their measured heights, so
// a card moving never moves anything else on the page.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import GToast from '@/shared/components/toast/GToast.vue';
import { MAX_VISIBLE_TOASTS, dismissToast, setToastsPaused, toastMessages } from '@/plugins/snackbar';

/** How much smaller each card behind the newest one is drawn. */
const PILE_SCALE_STEP = 0.05;

const host = ref<HTMLElement | null>(null);
const pointerInside = ref(false);
const focusInside = ref(false);
const reducedMotion = ref(false);

const visible = computed(() => toastMessages.slice(0, MAX_VISIBLE_TOASTS));
const expanded = computed(() => pointerInside.value || focusInside.value || reducedMotion.value);

watch(pointerInside, (inside) => setToastsPaused('pointer', inside));
watch(focusInside, (inside) => setToastsPaused('focus', inside));

// ---- measured heights (natural, unclipped), keyed by toast id ----
const heights = reactive<Record<string, number>>({});
const observed = new Map<Element, string>();
let observer: ResizeObserver | null = null;

function measure(inner: Element, id: string): void {
  const card = inner.parentElement;
  if (!(inner instanceof HTMLElement) || !card) return;
  // The inner block is never clipped, the card is while it sits behind: add the card's borders.
  const natural = inner.offsetHeight + (card.offsetHeight - card.clientHeight);
  if (natural > 0 && heights[id] !== natural) heights[id] = natural;
}

function observeCards(): void {
  const ids = new Set(visible.value.map((toast) => String(toast.id)));
  for (const [inner, id] of observed) {
    if (ids.has(id) && inner.isConnected) continue;
    observer?.unobserve(inner);
    observed.delete(inner);
  }
  for (const id of Object.keys(heights)) if (!ids.has(id)) delete heights[id];
  host.value?.querySelectorAll<HTMLElement>('[data-toast-id]').forEach((card) => {
    const id = card.dataset['toastId'] ?? '';
    const inner = card.querySelector('.g-toast__inner');
    if (!ids.has(id) || !inner || observed.has(inner)) return;
    observed.set(inner, id);
    observer?.observe(inner);
    measure(inner, id);
  });
}

const heightOf = (index: number): number => heights[String(visible.value[index]?.id)] ?? 0;

/** Card `index`'s place: in the list it rises above every newer card, in the pile it peeks. */
function itemStyle(index: number): Record<string, string> {
  const last = visible.value.length - 1;
  const depth = last - index;
  let above = 0;
  for (let newer = index + 1; newer <= last; newer++) above += heightOf(newer);
  const own = heightOf(index);
  const front = heightOf(last);
  return {
    '--g-toast-list-y': `calc(${-above}px - var(--g-s-2) * ${depth})`,
    '--g-toast-pile-y': `calc(var(--g-s-2) * ${-depth})`,
    '--g-toast-pile-scale': String(1 - PILE_SCALE_STEP * depth),
    '--g-toast-h': own > 0 ? `${own}px` : 'auto',
    // Behind the newest card, every card takes its height, so only its top edge shows.
    '--g-toast-pile-h': depth > 0 && front > 0 ? `${front}px` : (own > 0 ? `${own}px` : 'auto'),
  };
}

/** The open list's full height: the hover area that keeps it open across the gaps. */
const hostStyle = computed(() => {
  let total = 0;
  visible.value.forEach((_, index) => { total += heightOf(index); });
  return { '--g-toast-stack-h': `calc(${total}px + var(--g-s-2) * ${Math.max(0, visible.value.length - 1)})` };
});

function onFocusOut(event: FocusEvent): void {
  const next = event.relatedTarget;
  focusInside.value = next instanceof Node && !!host.value?.contains(next);
}

// A card that leaves under the pointer or with focus inside it fires no leave event of its own.
watch(() => visible.value.map((toast) => toast.id), (ids) => {
  observeCards();
  if (!ids.length) pointerInside.value = false;
  focusInside.value = !!host.value && host.value.contains(document.activeElement);
}, { flush: 'post' });

let motionQuery: MediaQueryList | null = null;
const onMotionChange = () => { reducedMotion.value = !!motionQuery?.matches; };

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const id = observed.get(entry.target);
        if (id !== undefined) measure(entry.target, id);
      }
    });
  }
  if (typeof window.matchMedia === 'function') {
    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    onMotionChange();
    motionQuery.addEventListener?.('change', onMotionChange);
  }
  observeCards();
});

onBeforeUnmount(() => {
  observer?.disconnect();
  observed.clear();
  motionQuery?.removeEventListener?.('change', onMotionChange);
  setToastsPaused('pointer', false);
  setToastsPaused('focus', false);
});
</script>

<style scoped lang="scss">
.gero-toast-host {
  position: fixed;
  bottom: var(--g-s-4);
  right: var(--g-s-4);
  z-index: var(--g-z-toast);
  display: grid;
  width: max-content;
  max-width: min(480px, calc(100vw - 32px));
  pointer-events: none;
}
/* While open, the gaps between cards still count as inside, so the list does not snap shut. */
.gero-toast-host--list::before {
  content: '';
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  height: var(--g-toast-stack-h);
  pointer-events: auto;
}
.gero-toast__action {
  display: block;
  margin-top: var(--g-s-1);
  padding: var(--g-s-1) 0;
  /* Toasts render outside .v-application, where the wallet's button reset does not reach. */
  background: none;
  border: 0;
  color: var(--g-accent);
  font-weight: 600;
  text-align: start;
}
.gero-toast__action:hover { text-decoration: underline; }
.gero-toast-stack__item {
  grid-area: 1 / 1;
  align-self: end;
  overflow: hidden;
  transform-origin: top center;
  translate: 0 var(--g-toast-pile-y);
  scale: var(--g-toast-pile-scale);
  height: var(--g-toast-pile-h);
  transition:
    translate var(--g-dur-base) var(--g-ease),
    scale var(--g-dur-base) var(--g-ease),
    height var(--g-dur-base) var(--g-ease),
    opacity var(--g-dur-fast) var(--g-ease);
  :deep(.g-toast__inner) { transition: opacity var(--g-dur-fast) var(--g-ease); }
}
/* In the pile only the newest card's words show; the others are its edges. */
.gero-toast-host:not(.gero-toast-host--list) .gero-toast-stack__item--behind :deep(.g-toast__inner) { opacity: 0; }
.gero-toast-host--list .gero-toast-stack__item {
  translate: 0 var(--g-toast-list-y);
  scale: 1;
  height: var(--g-toast-h);
}

/* Enter: a short rise and fade. Leave: a quick fade. Nothing else on the page moves. */
.gero-toast-enter-active {
  transition:
    translate var(--g-dur-base) var(--g-ease-spring),
    opacity var(--g-dur-base) var(--g-ease);
}
.gero-toast-enter-from { opacity: 0; translate: 0 calc(var(--g-toast-pile-y) + var(--g-s-2)); }
.gero-toast-host--list .gero-toast-enter-from { translate: 0 calc(var(--g-toast-list-y) + var(--g-s-2)); }
.gero-toast-leave-active { transition: opacity var(--g-dur-fast) var(--g-ease); }
.gero-toast-leave-to { opacity: 0; }
</style>
