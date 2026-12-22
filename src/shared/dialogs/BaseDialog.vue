<template>
  <!-- An alert (see the `alert` prop) is persistent to Vuetify, so a press outside does nothing
       (and without the bounce); its Escape is answered here instead, as Cancel. -->
  <v-dialog
    v-model="isDialogOpen"
    :persistent="persistent || loading || alert"
    :no-click-animation="alert"
    width="90%"
    :max-width="resolvedWidth"
    :scrollable="scrollable"
    transition="g-dialog-transition"
    scrim="var(--g-scrim)"
    opacity="0.6"
    :content-class="['base-dialog', { 'base-dialog--with-drawer': drawerBeside, 'base-dialog--drawer-lg': drawerLarge }]"
    v-bind="alertAttrs()"
    @keydown="onKeydown"
    @after-enter="focusInitial"
    @after-leave="onAfterLeave"
  >
    <v-card class="pa-5 liquid-glass-dialog base-dialog__card" :class="{ 'liquid-glass-dialog--solid': solid }" :min-height="alert ? undefined : minHeight" :max-height="height" :disabled="loading">
      <!-- Decoration, clipped to the card: the rings are a fixed 180px, taller than a
           short dialog, and unclipped they overflowed it and gave it a scrollbar. -->
      <div class="rings-clip" aria-hidden="true">
        <div class="rings-container">
          <div class="rings"></div>
          <div class="rings"></div>
          <div class="rings"></div>
          <div class="rings"></div>
        </div>
      </div>
      <v-card-title class="pa-0 pb-0">
        <!-- Fills the title row: v-card-title is a flex row, and a shrink-wrapped item
             gave the title's 90% max-width too little room, so a title with no longer
             subtitle beside it wrapped and was clamped to "Transaction…". -->
        <v-list-item class="px-0" :lines="subtitle ? 'two' : 'one'" style="z-index: 1; flex: 1 1 auto; min-width: 0;">
          <v-avatar class="ml-5 mr-3 my-4" v-if="img" :size="imgSize" rounded="0">
            <!-- imgColor paints the icon in an exact token via mask (crisp,
                 chain-aware); imgStyle is the legacy filter path. -->
            <span
              v-if="imgColor"
              class="base-dialog-img-mask"
              :style="{ '--bd-img': cssUrl(img), backgroundColor: imgColor }"
            ></span>
            <v-img v-else :src="img" :cover="false" :style="headerImgStyle" :class="{ 'base-dialog-img--pale': whitensImg }"></v-img>
          </v-avatar>
          <div class="ml-5 mr-3 my-4 g-list-icon" v-if="icon">
            <v-icon style="font-size: 56px" :color="iconColor">{{icon}}</v-icon>
          </div>
          <!-- Header illustration (e.g. an IsoScene) in place of img/icon. -->
          <div v-if="$slots['art']" class="base-dialog-art ml-5 mr-3 my-3" aria-hidden="true">
            <slot name="art"></slot>
          </div>
          <div class="g-list-content">
            <v-list-item-title :id="alert ? titleId : undefined" class="t-heading" style="max-width: 90%; display: -webkit-box; -webkit-box-orient: vertical;overflow: hidden;text-overflow: ellipsis;white-space: normal;" :style="titleStyle">
              {{ title }}
              <v-tooltip location="bottom" v-if="titleInfo"  max-width="300" content-class="custom-tooltip">
                <template v-slot:activator="{ props: activatorProps }">
                  <v-icon
                    size="small"
                    color="primary"
                    v-bind="activatorProps"

                    class="ml-1"
                  >
                    mdi-information-outline
                  </v-icon>
                </template>
                <span>{{ titleInfo }}</span>
              </v-tooltip>
            </v-list-item-title>
            <!-- Never clamped: `lines="two"` gives Vuetify's subtitle a 2-line clamp, which cut
                 explanations off with nothing to recover them ("Signing does…" in the cashback
                 claim prompt hid "Signing does not move any funds."). No hyphenation either:
                 v-card-title (around it) sets `hyphens: auto`, which split "wal-let". -->
            <v-list-item-subtitle style="white-space: normal; word-break: break-word; -webkit-line-clamp: unset; hyphens: manual;">
              {{subtitle}}
            </v-list-item-subtitle>
            <v-list-item-subtitle style="white-space: normal;" v-if="subtitle2">
              {{ truncate(subtitle2) }}<CopyButton x-small :value="subtitle2" class="ml-1" />
            </v-list-item-subtitle>
            <!-- Under the title, for a line that is more than text (chips, a date). -->
            <div v-if="$slots['meta']" class="base-dialog__meta">
              <slot name="meta"></slot>
            </div>
          </div>
        </v-list-item>
      </v-card-title>
      <!-- An alert keeps its title and its answers in view: only the message between them
           scrolls, so the card itself never has to. -->
      <template v-if="alert">
        <div v-if="$slots['default']" :id="bodyId" class="base-dialog__alert-body">
          <slot></slot>
        </div>
        <div ref="actionsEl" class="base-dialog__alert-actions">
          <slot name="actions"></slot>
        </div>
      </template>
      <slot v-else></slot>
      <!-- z-index 1, not 999: this only has to sit above the card's own content,
           and it shares a stacking context with .close-button, which uses 1. -->
      <v-progress-linear v-show="loading" indeterminate width="3" style="position: absolute; top: 0; left: 0; z-index: 1;"/>
      <!-- An alert has no close button: Cancel is its way out, and an X would be a third, unnamed answer. -->
      <v-btn v-if="!alert" icon variant="text" @click="$emit('close')" class="close-button" :disabled="loading" :aria-label="$t('common.close')">
        <v-icon color="var(--g-text-2)">mdi-window-close</v-icon>
      </v-btn>
    </v-card>
    <!-- Beside the card's right edge: a DialogDrawer inside the dialog opens here, so what it
         holds sits next to the dialog instead of making the dialog taller. -->
    <div ref="drawerHost" class="base-dialog__drawer-host"></div>
  </v-dialog>
</template>
<script setup lang="ts">
import { computed, provide, ref, useId, useSlots, watch, type CSSProperties, type PropType } from 'vue';
import { useMediaQuery } from '@vueuse/core';
import { cssUrl } from '@/shared/utils/cssUrl';
import { DIALOG_DRAWER_GAP, DIALOG_DRAWER_HOST, DIALOG_DRAWER_WIDTHS, type DialogDrawerSize } from './dialogDrawer';
import filters from '@/shared/utils/filters';
import CopyButton from '@/shared/components/CopyButton.vue';

const props = defineProps({
  isOpen: {
    type: Boolean,
    default: false,
  },
  img: {
    type: String,
  },
  imgStyle: {
    type: [String, Object],
  },
  /** When set, the header icon is mask-painted this exact color (e.g.
   *  'var(--g-accent)') instead of using the imgStyle filter. */
  imgColor: {
    type: String,
  },
  /** Solid opaque surface instead of translucent glass. Use for dialogs that
   *  reopen (glass backdrop-filter re-composites lighter on the 2nd open). */
  solid: {
    type: Boolean,
    default: false,
  },
  imgSize: {
    type: [Number, String],
    default: 54,
  },
  icon: {
    type: String,
  },
  /** The colour of `icon`, e.g. 'var(--g-error)'. Absent: the theme's own. */
  iconColor: {
    type: String,
  },
  title: {
    type: String,
  },
  titleInfo: {
    type: String,
  },
  /** Lines the title may take before it is clamped with an ellipsis. */
  titleLines: {
    type: Number,
    default: 1,
  },
  subtitle: {
    type: String
  },
  subtitle2: {
    type: String
  },
  /** The card's max-height: pixels, or a CSS length such as '90vh'. */
  height: {
    type: [Number, String],
    default: 800
  },
  /** The card's min-height: pixels, or a CSS length. A multi-step dialog passes
   *  stepDialogHeight(<its tallest step>) here and as `height`, so it keeps one size. */
  minHeight: {
    type: [Number, String],
    default: 800
  },
  /** Token widths. `width` still wins when passed, for the transition. */
  size: {
    type: String,
    default: 'md',
    validator: (v: string) => ['sm', 'md', 'lg', 'xl'].includes(v),
  },
  width: {
    type: Number,
    default: undefined,
  },
  /** How wide a DialogDrawer beside this dialog is. 'lg' is for a drawer that shows a
   *  picture: it is used where the window has room for it, and 'md' where it has not. */
  drawerSize: {
    type: String as PropType<DialogDrawerSize>,
    default: 'md',
    validator: (v: string) => ['md', 'lg'].includes(v),
  },
  loading: {
    type: Boolean,
    default: false
  },
  /**
   * Escape and scrim-click close the dialog by default. Pass `persistent` only
   * where dismissing would lose real mid-flight state (an in-progress signing
   * flow, a displayed seed phrase) or defeat a security gate. A dialog
   * auto-persists while `loading` is true regardless.
   */
  persistent: {
    type: Boolean,
    default: false
  },
  scrollable: {
    type: Boolean,
    default: true
  },
  /**
   * A question about an irreversible action, asked before it happens (see useConfirm and
   * ConfirmDialog for the usual way to ask one). The dialog is an `alertdialog` named by its
   * title and described by its default slot (the message; leave the slot out when the title
   * says it all). The answers go in the `actions` slot, Cancel first: focus starts on the
   * first of them, Escape answers `close` (Cancel), and a press outside does nothing. There is
   * no close button. Only the default slot scrolls; the title and the answers stay in view.
   * An alert is one step: it takes its content's height (`minHeight` is not applied), up to
   * `height`. `persistent` and `loading` also hold Escape.
   */
  alert: {
    type: Boolean,
    default: false
  }
});

/** `close`: the user asked to close (or, in an alert, answered Cancel). `closed`: the dialog
 *  has left the screen, after its leave transition. */
const emit = defineEmits(['close', 'closed']);

// ── Alert (see the `alert` prop) ──
const slots = useSlots();
const uid = useId();
const titleId = `${uid}-title`;
const bodyId = `${uid}-body`;
const actionsEl = ref<HTMLElement | null>(null);

/** The role and names, on the overlay that Vuetify already marks `aria-modal`. A function, not
 *  a computed, so the description follows the slots the parent passes on each render. */
function alertAttrs(): Record<string, string> {
  if (!props.alert) return {};
  return {
    role: 'alertdialog',
    'aria-labelledby': titleId,
    ...(slots['default'] ? { 'aria-describedby': bodyId } : {}),
  };
}

const titleStyle = computed<CSSProperties>(() => (props.alert
  // The question is read in full, never clamped or hyphenated.
  ? { WebkitLineClamp: 'unset', hyphens: 'manual' }
  : { WebkitLineClamp: props.titleLines }));

// Vuetify's overlay emits `keydown` for the top overlay only (a menu open above it gets the
// Escape), whether focus is inside the dialog or not.
function onKeydown(event: KeyboardEvent) {
  if (!props.alert || event.key !== 'Escape' || props.persistent || props.loading) return;
  emit('close');
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
/** Initial focus on the first answer, which the writing rules make Cancel: the answer that
 *  loses nothing. Runs before Vuetify's own after-enter step, which then leaves it there. */
function focusInitial() {
  if (!props.alert) return;
  actionsEl.value?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
}

function onAfterLeave() {
  restoreFocus();
  emit('closed');
}

// The legacy imgStyle filters whiten a header icon for the dark surface
// (`invert(100%)`); on the light glass that icon vanishes. Such a filter moves to
// a class instead of an inline style, so the stylesheet can draw it as ink in light
// (an inline filter would win over any theme rule). Any other style passes through.
const whitensImg = computed(() => typeof props.imgStyle === 'string' && /invert\(100%\)/.test(props.imgStyle));
const headerImgStyle = computed(() => (whitensImg.value ? undefined : props.imgStyle));

const { truncate } = filters;

const SIZE_WIDTHS: Record<string, number> = { sm: 420, md: 560, lg: 720, xl: 960 };
/** Explicit `width` wins; otherwise the size token decides. */
const resolvedWidth = computed(() => props.width ?? SIZE_WIDTHS[props.size] ?? SIZE_WIDTHS['md']);

// ── Drawer beside the dialog (see DialogDrawer) ──
// The pair needs the dialog, the gap and the drawer side by side, plus the overlay's 24px
// margin on each side; a narrower window gets the drawer in place instead. A dialog that
// asks for the large drawer gets it only where that fits too, and the usual one until then.
const VIEWPORT_MARGINS = 48;
const drawerHost = ref<HTMLElement | null>(null);
const roomFor = (drawer: number) => useMediaQuery(() => `(min-width: ${resolvedWidth.value + DIALOG_DRAWER_GAP + drawer + VIEWPORT_MARGINS}px)`);
const roomBeside = roomFor(DIALOG_DRAWER_WIDTHS.md);
const roomForLarge = roomFor(DIALOG_DRAWER_WIDTHS.lg);
const drawerLarge = computed(() => props.drawerSize === 'lg' && roomForLarge.value);
const openDrawers = ref(new Set<symbol>());
const drawerBeside = computed(() => roomBeside.value && openDrawers.value.size > 0);
provide(DIALOG_DRAWER_HOST, {
  el: drawerHost,
  roomBeside,
  setOpen: (id, open) => {
    const next = new Set(openDrawers.value);
    if (open) next.add(id);
    else next.delete(id);
    openDrawers.value = next;
  },
});

// ── Focus back to the opener ──
// The dialog is opened by `isOpen`, not a Vuetify activator, so Vuetify has nowhere to
// return focus when it closes and a keyboard user lands at the top of the page. Remember
// what had focus as it opened, and focus it again once the leave transition ends, unless
// the user has since moved focus somewhere else or that control is gone.
let returnFocusTo: HTMLElement | null = null;
watch(() => props.isOpen, (open) => {
  if (!open || typeof document === 'undefined') return;
  const active = document.activeElement;
  returnFocusTo = active instanceof HTMLElement && active !== document.body ? active : null;
}, { flush: 'sync', immediate: true });

function restoreFocus() {
  const target = returnFocusTo;
  returnFocusTo = null;
  if (!target || !target.isConnected) return;
  // Focus left on the page body, or inside an overlay that has since closed (this
  // dialog's own content), is "nowhere": anything else is the user's own choice.
  const active = document.activeElement;
  const stranded = !active || active === document.body || !active.isConnected
    || (!!active.closest('.v-overlay') && !active.closest('.v-overlay--active'));
  if (stranded) target.focus({ preventScroll: true });
}

const isDialogOpen = computed({
  get() {
    return props.isOpen;
  },
  set(val: boolean) {
    if (!val) {
      emit('close');
    }
  }
});
</script>
<style>
/* The overlay content holds the card and, beside it, the drawer host. While a drawer is
   open the pair is centred: the dialog moves left by half of what the drawer adds. The
   widths and gap mirror DIALOG_DRAWER_WIDTHS and DIALOG_DRAWER_GAP. */
.base-dialog {
  --dialog-drawer-width: 320px;
  --dialog-drawer-gap: var(--g-s-3);
  transition: translate var(--g-dur-slow) var(--g-ease-sheet);
}

.base-dialog--drawer-lg {
  --dialog-drawer-width: 440px;
}

.base-dialog--with-drawer {
  translate: calc((var(--dialog-drawer-width) + var(--dialog-drawer-gap)) / -2) 0;
}
</style>

<style scoped>
/* Above the drawer host, so a drawer slides out from behind the card's edge. */
.base-dialog__card {
  z-index: 1;
}

.base-dialog__drawer-host {
  position: absolute;
  top: 0;
  left: calc(100% + var(--dialog-drawer-gap));
  width: var(--dialog-drawer-width);
  /* The card's own height: a drawer in it is as tall as it needs, shrinking to fit, and one
     that fills takes all of it. */
  height: 100%;
  display: flex;
  flex-direction: column;
  pointer-events: none;
}

.close-button {
  position: absolute;
  top: 26px;
  right: 20px;
  z-index: 1;
}

.base-dialog-art {
  flex: none;
  width: 96px;
}

/* Alert: the card is a column (Vuetify's, for a dialog's card). The message takes what the
   window leaves and scrolls; the answers never shrink. Above the rings, as the title is. */
.base-dialog__alert-body {
  position: relative;
  z-index: 1;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

.base-dialog__alert-actions {
  position: relative;
  z-index: 1;
  flex: none;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--g-s-2);
  padding-top: var(--g-s-4);
}

.base-dialog__meta {
  margin-top: var(--g-s-1);
}

/* The whitening filter the dialogs pass as imgStyle (see whitensImg): pale on the
   dark surface as before, ink on the light glass. */
.base-dialog-img--pale {
  filter: brightness(0) saturate(100%) invert(100%) sepia(49%) saturate(2%) hue-rotate(47deg) brightness(118%) contrast(101%);
}
:root[data-theme='light'] .base-dialog-img--pale {
  filter: brightness(0);
  opacity: 0.85;
}
.base-dialog-img-mask {
  display: block;
  width: 100%;
  height: 100%;
  -webkit-mask: var(--bd-img) no-repeat center / contain;
  mask: var(--bd-img) no-repeat center / contain;
}

.dialog-children-container {
  position: relative;
  z-index: 1;
  height: 100%;
}

.rings-clip {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: inherit;
  pointer-events: none;
}

.rings-container {
  position: absolute;
  top: -7px;
  left: -7px;
  width: 150px;
  height: 150px;
  display: flex;
  justify-content: center;
  align-items: center;

  .rings {
    border: 1px solid var(--g-hairline-1);
    border-radius: 50%;
    position: absolute;
    z-index: 0;

    &:first-child {
      width: 90px;
      height: 90px;
      opacity: 0.8;
    }

    &:nth-child(2) {
      width: 120px;
      height: 120px;
      opacity: 0.6;
    }

    &:nth-child(3) {
      width: 150px;
      height: 150px;
      opacity: 0.4;
    }

    &:last-child {
      width: 180px;
      height: 180px;
      opacity: 0.2;
    }
  }
}


</style>
