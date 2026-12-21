<template>
  <section
    class="recommended-drep"
    :class="[stacked ? 'recommended-drep--stacked' : 'glass-panel', { 'recommended-drep--dismissible': dismissible }]"
    data-test="recommended-drep"
  >
    <div class="recommended-drep__who">
      <!-- Gero's own mark, from the wallet itself: this card is only ever about Gero's DRep, and
           the picture in its published profile reaches the directory hours after the chain. -->
      <span class="recommended-drep__mark" aria-hidden="true">
        <img :src="geroMark" alt="" class="recommended-drep__mark-img" data-test="recommended-drep-mark" />
      </span>
      <span class="recommended-drep__text">
        <span class="recommended-drep__name">
          <span class="t-body recommended-drep__name-text">{{ name }}</span>
          <!-- Who is recommending is the first thing said, in the tag itself. -->
          <span class="t-caption recommended-drep__tag">{{ $t('governance.recommended.tag') }}</span>
        </span>
        <span class="t-caption recommended-drep__reason">{{ $t('governance.recommended.reason') }}</span>
      </span>
    </div>

    <div class="recommended-drep__actions">
      <!-- Secondary, never the gradient: the card may catch the eye, the button stays the same
           weight as the choices beside it. -->
      <GButton
        tier="secondary"
        compact
        :block="stacked"
        :loading="building"
        data-test="recommended-drep-delegate"
        @click="emit('delegate', record)"
      >
        {{ $t('governance.recommended.delegate', { name }) }}
      </GButton>
      <GButton tier="tertiary" compact :block="stacked" data-test="recommended-drep-record" @click="emit('open', id)">
        {{ $t('governance.recommended.record') }}
      </GButton>
      <v-btn
        v-if="dismissible"
        icon
        variant="text"
        size="small"
        class="recommended-drep__hide"
        :aria-label="$t('governance.recommended.hide')"
        data-test="recommended-drep-hide"
        @click="emit('hide')"
      >
        <v-icon size="16">mdi-close</v-icon>
      </v-btn>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * Gero's own DRep, offered as a suggestion (utils/recommendedDRep.ts has the rules).
 *
 * One card, the same on every screen that shows it, so the suggestion always reads the same way:
 * who it is, that Gero is the one recommending its own DRep, one line on what it votes for, and
 * two things to do: delegate, or look at its record first. It decides nothing. The host puts it
 * next to the other choices and performs whatever the user picks.
 *
 * It is meant to be noticed (an accent tint, a filled tag and a slow light travelling round the
 * border), and that is all the emphasis it gets: its Delegate button is an ordinary secondary
 * one, and nothing about it is selected for the user.
 *
 * `stacked` is for a narrow column (inside another card, or the side panel); otherwise it is a
 * row of its own.
 */
import { computed } from 'vue';
import type { DRepRecord } from '@/shared/utils/drepStats';
import { drepDisplayName } from '@/shared/utils/drepView';
import GButton from '@/shared/components/GButton/GButton.vue';
import geroMark from '@/assets/svg/gero-notext.svg';

const props = withDefaults(
  defineProps<{
    record: DRepRecord;
    /** This DRep's delegation is being built: the button spins. */
    building?: boolean;
    /** Offer "hide this suggestion". */
    dismissible?: boolean;
    stacked?: boolean;
  }>(),
  { building: false, dismissible: false, stacked: false }
);

const emit = defineEmits<{
  (event: 'delegate', record: DRepRecord): void;
  (event: 'open', drepId: string): void;
  (event: 'hide'): void;
}>();

const id = computed(() => String(props.record?.drep_id ?? ''));
/** The name the DRep published. The id only if it published none. */
const name = computed(() => drepDisplayName(props.record) ?? id.value);
</script>

<style scoped lang="scss">
/* The angle the border light has travelled. A registered property, so it can be animated. */
@property --g-recommended-turn {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}

.recommended-drep {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
  /* A resting border in the accent, so the card is set apart in both themes even with motion
     off, and a faint wash of the same colour over the glass. Both read off the theme's own
     accent tokens: brighter on dark, deeper on light. */
  border: 1px solid color-mix(in srgb, var(--g-accent) 40%, transparent);
  border-radius: var(--g-r-card);
  background-image: linear-gradient(
    120deg,
    color-mix(in srgb, var(--g-grad-1) 12%, transparent),
    color-mix(in srgb, var(--g-grad-2) 4%, transparent) 55%,
    transparent
  );
}

/* The light on the border: two soft arcs of the accent gradient, opposite each other, that go
   round once every few seconds. The one decorative loop on these screens, asked for by name, and
   it is drawn only in a 2px ring over the border (the mask cuts the middle out), so nothing moves
   over the text or the buttons. Reduced motion stops it (baseline.css) and leaves the resting
   border. */
.recommended-drep::before {
  content: '';
  position: absolute;
  inset: -1px;
  padding: 2px;
  border-radius: inherit;
  background: conic-gradient(
    from var(--g-recommended-turn),
    transparent 0deg,
    var(--g-grad-1) 55deg,
    var(--g-grad-2) 90deg,
    transparent 150deg,
    transparent 180deg,
    var(--g-grad-2) 235deg,
    var(--g-grad-1) 270deg,
    transparent 330deg,
    transparent 360deg
  );
  /* Any opaque colour does for a mask; a token keeps raw colours out of the component. */
  -webkit-mask:
    linear-gradient(var(--g-canvas) 0 0) content-box,
    linear-gradient(var(--g-canvas) 0 0);
  -webkit-mask-composite: xor;
  mask:
    linear-gradient(var(--g-canvas) 0 0) content-box,
    linear-gradient(var(--g-canvas) 0 0);
  mask-composite: exclude;
  pointer-events: none;
  animation: recommended-drep-turn 7s linear infinite;
}

@keyframes recommended-drep-turn {
  to {
    --g-recommended-turn: 360deg;
  }
}

/* In a narrow column: a nested surface, laid out top to bottom. */
.recommended-drep--stacked {
  @include g-glass-tier(false);
  flex-direction: column;
  align-items: stretch;
  gap: var(--g-s-3);
  padding: var(--g-s-3);
  border: 1px solid color-mix(in srgb, var(--g-accent) 40%, transparent);
  border-radius: var(--g-r-control);
  background-image: linear-gradient(
    160deg,
    color-mix(in srgb, var(--g-grad-1) 12%, transparent),
    color-mix(in srgb, var(--g-grad-2) 4%, transparent) 60%,
    transparent
  );
}

.recommended-drep__who {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  min-width: 0;
}

/* A fixed box, so nothing on the row moves while the mark loads. Solid and dark in BOTH themes on
   purpose: the mark is Gero's bright cyan, which needs the dark ground of the app icon to read,
   and on a light plate it washed out. `--g-on-grad` is the theme-invariant dark ink. */
.recommended-drep__mark {
  width: 40px;
  height: 40px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--g-r-control);
  background: var(--g-on-grad);
  border: 1px solid color-mix(in srgb, var(--g-accent) 40%, transparent);
}

.recommended-drep__mark-img {
  width: 70%;
  height: 70%;
  object-fit: contain;
}

.recommended-drep__text {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}

.recommended-drep__name {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}

.recommended-drep__name-text {
  font-weight: 600;
  color: var(--g-text-1);
}

/* Filled in the accent with the theme's own on-accent text: the pair the contrast gate checks
   in both themes. */
.recommended-drep__tag {
  padding: 0 var(--g-s-2);
  border-radius: var(--g-r-chip);
  background: var(--g-accent);
  color: var(--g-on-accent);
  font-weight: 600;
  white-space: nowrap;
}

.recommended-drep__reason {
  color: var(--g-text-2);
}

.recommended-drep__actions {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  flex: none;
}

.recommended-drep--stacked .recommended-drep__actions {
  flex-direction: column;
  align-items: stretch;
}

.recommended-drep__hide {
  color: var(--g-text-3);
}

/* In a narrow column the close button sits in the corner, and the name leaves it room. */
.recommended-drep--stacked .recommended-drep__hide {
  position: absolute;
  top: var(--g-s-1);
  right: var(--g-s-1);
}

.recommended-drep--stacked.recommended-drep--dismissible .recommended-drep__name {
  padding-right: var(--g-s-6);
}

@media (max-width: 720px) {
  .recommended-drep:not(.recommended-drep--stacked) {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
