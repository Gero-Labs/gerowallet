<template>
  <section
    class="rec-nudge"
    :class="nested ? 'rec-nudge--nested glass-tier' : 'glass-panel'"
    :data-test="testId"
  >
    <div class="rec-nudge__bar">
      <!-- The whole line is the switch: pressing it opens the reasons in a dialog.
           It says who is asking before anything else, with Gero's own mark. -->
      <button
        type="button"
        class="rec-nudge__toggle"
        aria-haspopup="dialog"
        :data-test="`${testId}-toggle`"
        @click="open = true"
      >
        <span class="rec-nudge__mark" aria-hidden="true">
          <img :src="geroMark" alt="" class="rec-nudge__mark-img" />
        </span>
        <span class="t-body-sm rec-nudge__line">{{ line }}</span>
        <span class="t-body-sm rec-nudge__why">
          {{ $t('governance.recommended.why') }}
          <v-icon size="16">mdi-chevron-right</v-icon>
        </span>
      </button>
      <v-btn
        icon
        variant="text"
        size="small"
        class="rec-nudge__hide"
        :aria-label="$t('governance.recommended.hide')"
        :title="$t('governance.recommended.hide')"
        :data-test="`${testId}-hide`"
        @click="emit('hide', 'session')"
      >
        <v-icon size="16">mdi-close</v-icon>
      </v-btn>
    </div>

    <!-- In a dialog, never under the line: pressing it must not move the page. -->
    <BaseDialog
      :isOpen="open"
      :title="line"
      :title-lines="6"
      :img="geroMark"
      img-color="var(--g-accent)"
      :img-size="44"
      :size="size"
      :min-height="0"
      @close="open = false"
    >
      <v-card-text class="px-0 pt-2 pb-0 rec-nudge__panel" :data-test="`${testId}-panel`">
        <slot><RecommendedReasons :reasons="reasons" /></slot>
      </v-card-text>
      <div class="rec-nudge__actions">
        <slot name="actions" />
      </div>
      <div class="rec-nudge__preference">
        <button type="button" :data-test="`${testId}-never`" @click="emit('hide', 'permanent')">
          {{ $t('governance.recommended.neverShow') }}
        </button>
      </div>
    </BaseDialog>
  </section>
</template>

<script setup lang="ts">
/**
 * The one closable line Gero suggests something of its own with: its DRep
 * (RecommendedDRepNudge.vue), its stake pool (RecommendedPoolNudge.vue), or both at once
 * (RecommendedBothNudge.vue, which fills the dialog itself through the default slot).
 *
 * It only draws: the line, the dialog with the reasons once pressed, and the host's buttons. Whether there is
 * anything to suggest, to whom, and what the buttons do is the host's. The host closes
 * the dialog (`open`) when a button leads somewhere else, so two dialogs never stack. It starts
 * closed every time the line is shown.
 */
import { onBeforeUnmount } from 'vue';
import type { Dismissal } from '@/shared/composables/recommendationDismissal';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import RecommendedReasons from '@/shared/components/RecommendedReasons.vue';
import geroMark from '@/assets/svg/gero-notext.svg';

withDefaults(
  defineProps<{
    line: string;
    reasons?: string[];
    /** Prefix of every `data-test` here. */
    testId: string;
    /** Inside another card: the nested material and a tighter corner. */
    nested?: boolean;
    /** The dialog's width. */
    size?: 'md' | 'lg';
  }>(),
  { nested: false, size: 'md', reasons: () => [] }
);

const emit = defineEmits<{ (event: 'hide', duration: Dismissal): void }>();

const open = defineModel<boolean>('open', { default: false });
onBeforeUnmount(() => { open.value = false; });
</script>

<style scoped lang="scss">
@import '@/shared/styles/recommended';

/* The same accent border, wash and border light as the suggestion card on the governance screens
   (shared/styles/_recommended.scss), so it is recognisably the same thing everywhere. */
@include g-recommended-motion;

.rec-nudge {
  @include g-recommended-surface;
  border-radius: var(--g-r-card);
  min-width: 0;
}

.rec-nudge::before {
  @include g-recommended-light;
}

.rec-nudge--nested {
  border-radius: var(--g-r-control);
}

.rec-nudge__bar {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  padding: var(--g-s-2) var(--g-s-2) var(--g-s-2) var(--g-s-3);
}

/* A plain button that looks like the line it is. The focus ring is the house one. */
.rec-nudge__toggle {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-1) 0;
  border: 0;
  border-radius: var(--g-r-chip);
  background: transparent;
  color: var(--g-text-1);
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.rec-nudge__toggle:focus-visible {
  outline: 2px solid var(--g-accent);
  outline-offset: var(--g-s-1);
}

/* Gero's cyan mark on the theme-invariant dark ink, as on the suggestion card: it washes out on
   a light plate. Solid on purpose, a small plate for a logo. */
.rec-nudge__mark {
  width: 28px;
  height: 28px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--g-r-chip);
  background: var(--g-on-grad);
  border: 1px solid color-mix(in srgb, var(--g-accent) 40%, transparent);
}

.rec-nudge__mark-img {
  width: 18px;
  height: 18px;
  display: block;
}

.rec-nudge__line {
  flex: 0 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}

.rec-nudge__why {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  color: var(--g-accent);
  font-weight: 600;
}

.rec-nudge__hide {
  flex: none;
  color: var(--g-text-3);
}

/* Above the dialog's own decoration. */
.rec-nudge__panel {
  position: relative;
  z-index: 1;
}

.rec-nudge__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-2);
  position: relative;
  z-index: 1;
  padding-top: var(--g-s-4);
}

.rec-nudge__preference {
  position: relative;
  z-index: 1;
  margin-top: var(--g-s-3);
  padding-top: var(--g-s-2);
  border-top: 1px solid var(--g-hairline-1);
  text-align: start;
}
.rec-nudge__preference button {
  padding-block: var(--g-s-2);
  font-size: 13px;
  color: var(--g-text-2);
}
.rec-nudge__preference button:hover { text-decoration: underline; }
</style>
