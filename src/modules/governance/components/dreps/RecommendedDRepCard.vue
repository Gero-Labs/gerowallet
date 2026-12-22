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
          <!-- The tag says what this is. Whose DRep it is, is said in the line under it. -->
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
        :title="$t('governance.recommended.hide')"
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
 * who it is, that it is recommended, one line that says it is Gero's own DRep and what it votes
 * for, and two things to do: delegate, or look at its record first. It decides nothing. The host puts it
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
@import '@/shared/styles/recommended';

/* The accent border, the wash and the light on the border are the suggestion's look on every
   screen: shared with the dashboard and staking line (shared/styles/_recommended.scss). */
@include g-recommended-motion;

.recommended-drep {
  @include g-recommended-surface;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}

.recommended-drep::before {
  @include g-recommended-light;
}

/* In a narrow column: a nested surface, laid out top to bottom. */
.recommended-drep--stacked {
  @include g-glass-tier(false);
  @include g-recommended-surface(160deg, 60%);
  flex-direction: column;
  align-items: stretch;
  gap: var(--g-s-3);
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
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

.recommended-drep__hide {
  color: var(--g-text-3);
}

/* Keep the close button reachable when the translated actions no longer fit beside it. */
@mixin stacked-actions {
  .recommended-drep__actions {
    flex-direction: column;
    align-items: stretch;
  }

  .recommended-drep__hide {
    position: absolute;
    top: var(--g-s-1);
    right: var(--g-s-1);
  }

  &.recommended-drep--dismissible .recommended-drep__name {
    padding-right: var(--g-s-6);
  }
}

.recommended-drep--stacked {
  @include stacked-actions;
}

/* Both My governance and Browse DReps expose their available width as a container. */
@container (max-width: 380px) {
  .recommended-drep {
    @include stacked-actions;
  }
}

@media (max-width: 720px) {
  .recommended-drep:not(.recommended-drep--stacked) {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
