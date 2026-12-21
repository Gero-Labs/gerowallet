<template>
  <section
    class="recommended-drep"
    :class="stacked ? 'recommended-drep--stacked' : 'glass-panel'"
    data-test="recommended-drep"
  >
    <div class="recommended-drep__who">
      <DRepAvatar :image-url="image" :name="name" :size="36" />
      <span class="recommended-drep__text">
        <span class="recommended-drep__name">
          <span class="t-body">{{ name }}</span>
          <!-- Who is recommending is the first thing said, in the tag itself. -->
          <span class="t-caption recommended-drep__tag">{{ $t('governance.recommended.tag') }}</span>
        </span>
        <span class="t-caption recommended-drep__reason">{{ $t('governance.recommended.reason') }}</span>
      </span>
    </div>

    <div class="recommended-drep__actions">
      <!-- Secondary, never the gradient: the same weight as the choices beside it. -->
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
 * `stacked` is for a narrow column inside another card; otherwise it is a row of its own.
 */
import { computed } from 'vue';
import type { DRepRecord } from '@/shared/utils/drepStats';
import { drepDisplayName } from '@/shared/utils/drepView';
import { drepImageSource } from '@/modules/governance/utils/govAnchor';
import DRepAvatar from '@/modules/governance/components/dreps/DRepAvatar.vue';
import GButton from '@/shared/components/GButton/GButton.vue';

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
const image = computed(() => drepImageSource(props.record));
</script>

<style scoped lang="scss">
.recommended-drep {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-card);
}

/* Inside another card: a quieter nested surface, laid out top to bottom. */
.recommended-drep--stacked {
  @include g-glass-tier(false);
  flex-direction: column;
  align-items: stretch;
  gap: var(--g-s-3);
  padding: var(--g-s-3);
  border-color: var(--g-hairline-1);
  border-radius: var(--g-r-control);
}

.recommended-drep__who {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  min-width: 0;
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

/* A plain outlined tag in the accent, the directory's own "Yours" tag. No fill, no gradient. */
.recommended-drep__tag {
  padding: 0 var(--g-s-2);
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-chip);
  color: var(--g-accent);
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

@media (max-width: 720px) {
  .recommended-drep:not(.recommended-drep--stacked) {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
