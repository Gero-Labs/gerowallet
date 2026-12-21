<template>
  <section
    v-if="shown && record"
    v-bind="$attrs"
    class="drep-nudge"
    :class="nested ? 'drep-nudge--nested glass-tier' : 'glass-panel'"
    data-test="drep-nudge"
    :data-audience="shown"
  >
    <div class="drep-nudge__bar">
      <!-- The whole line is the switch: pressing it shows the reasons, pressing again puts them
           away. It says who is asking before anything else, with Gero's own mark. -->
      <button
        type="button"
        class="drep-nudge__toggle"
        :aria-expanded="open"
        :aria-controls="panelId"
        data-test="drep-nudge-toggle"
        @click="open = !open"
      >
        <span class="drep-nudge__mark" aria-hidden="true">
          <img :src="geroMark" alt="" class="drep-nudge__mark-img" />
        </span>
        <span class="t-body-sm drep-nudge__line">{{ $t(lineKey) }}</span>
        <span class="t-body-sm drep-nudge__why">
          {{ $t('governance.recommended.why') }}
          <v-icon size="16">{{ open ? 'mdi-chevron-up' : 'mdi-chevron-down' }}</v-icon>
        </span>
      </button>
      <v-btn
        icon
        variant="text"
        size="small"
        class="drep-nudge__hide"
        :aria-label="$t('governance.recommended.hide')"
        :title="$t('governance.recommended.hide')"
        data-test="drep-nudge-hide"
        @click="hide()"
      >
        <v-icon size="16">mdi-close</v-icon>
      </v-btn>
    </div>

    <div v-if="open" :id="panelId" class="drep-nudge__panel" data-test="drep-nudge-panel">
      <ul class="drep-nudge__reasons">
        <li v-for="key in REASONS" :key="key" class="t-body-sm drep-nudge__reason">
          <v-icon size="16" color="var(--g-accent)" class="drep-nudge__check">mdi-check</v-icon>
          <span>{{ $t(key) }}</span>
        </li>
      </ul>
      <!-- Delegate is an ordinary secondary button, and the way to every other DRep is on the
           same row: this is one option, offered, not the answer. -->
      <div class="drep-nudge__actions">
        <GButton
          tier="secondary"
          compact
          :loading="building === id"
          data-test="drep-nudge-delegate"
          @click="delegate()"
        >
          {{ $t('governance.recommended.delegate', { name }) }}
        </GButton>
        <GButton tier="tertiary" compact data-test="drep-nudge-record" @click="openRecord()">
          {{ $t('governance.recommended.record') }}
        </GButton>
        <GButton tier="tertiary" compact data-test="drep-nudge-browse" @click="browse()">
          {{ $t('governance.browseDReps') }}
        </GButton>
      </div>
    </div>
  </section>

  <!-- Outside the line, so that the line going away (a delegation on its way, or the suggestion
       hidden) never takes an open dialog with it. -->
  <DRepDelegateDialog :isOpen="isDialogOpen" :drep="selectedDRep" :tx="tx" @close="closeDialog()" />
</template>

<script lang="ts">
// Two roots (the line and its dialog): the host's class goes on the line, by hand.
export default { inheritAttrs: false };
</script>

<script setup lang="ts">
/**
 * Gero's own DRep, mentioned on a screen where the user is NOT choosing a DRep: the dashboard and
 * the staking page (utils/recommendedDRep.ts has the rules).
 *
 * One line, with the suggestion's own look (the accent border and the light that travels round
 * it), and it says different things to two wallets:
 *
 *  - a wallet with no DRep is told so, and that Gero recommends its own;
 *  - a wallet that delegates elsewhere is asked to consider it.
 *
 * Neither is told why until they press the line. Then: three plain reasons, Delegate (which
 * opens the same review-and-sign dialog as any DRep), the DRep's record, and the way to every
 * other DRep. Nothing is selected, nothing opens by itself, and the close button hides the
 * suggestion on every screen for good.
 *
 * It takes one line of room and no more until pressed. It is gone while a vote delegation is on
 * its way, so it never repeats a question the user has just answered.
 */
import { computed, ref, useId, watch } from 'vue';
import { useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import DRepDelegateDialog from '@/modules/governance/dialogs/DRepDelegateDialog.vue';
import { useDRepDelegation } from '@/modules/governance/composables/useDRepDelegation';
import { delegateTargetOf, useRecommendedDRep } from '@/modules/governance/composables/useRecommendedDRep';
import { usePendingVoteDelegation } from '@/shared/composables/usePendingVoteDelegation';
import { drepDisplayName } from '@/shared/utils/drepView';
import geroMark from '@/assets/svg/gero-notext.svg';

const props = withDefaults(
  defineProps<{
    /** Inside another card: the nested material and a tighter corner. */
    nested?: boolean;
    /** The host already says the wallet has no DRep (the staking card's vote line does). */
    statusShown?: boolean;
  }>(),
  { nested: false, statusShown: false }
);

/** Why, in the order a reader asks: who runs it, what it votes for, what it costs to change. */
const REASONS = [
  'governance.recommended.whyTeam',
  'governance.recommended.whyGrowth',
  'governance.recommended.whyOpen',
] as const;

const { suggestion: record, audience, hide } = useRecommendedDRep();
const pending = usePendingVoteDelegation();
const { selectedDRep, tx, isDialogOpen, building, delegateToDRep, closeDialog } = useDRepDelegation();
const router = useRouter();

const open = ref(false);
const panelId = useId();

/** Who is being asked, or null when there is nothing to say right now. */
const shown = computed(() => (pending.value ? null : audience.value));
// Shown again later (another wallet, say), it starts as one line.
watch(shown, (now) => {
  if (!now) open.value = false;
});

const lineKey = computed(() => {
  if (shown.value === 'other') return 'governance.recommended.nudgeOther';
  return props.statusShown ? 'governance.recommended.nudgeNoneShort' : 'governance.recommended.nudgeNone';
});

const id = computed(() => String(record.value?.drep_id ?? ''));
const name = computed(() => (record.value ? drepDisplayName(record.value) ?? id.value : ''));

function delegate(): void {
  if (record.value) void delegateToDRep(delegateTargetOf(record.value));
}

function openRecord(): void {
  if (id.value) void router.push({ name: 'governanceDRep', params: { drepId: id.value } });
}

function browse(): void {
  void router.push({ name: 'governanceDReps' });
}
</script>

<style scoped lang="scss">
@import '@/shared/styles/recommended';

/* The same accent border, wash and border light as the suggestion card on the governance screens
   (shared/styles/_recommended.scss), so it is recognisably the same thing here. */
@include g-recommended-motion;

.drep-nudge {
  @include g-recommended-surface;
  border-radius: var(--g-r-card);
  min-width: 0;
}

.drep-nudge::before {
  @include g-recommended-light;
}

.drep-nudge--nested {
  border-radius: var(--g-r-control);
}

.drep-nudge__bar {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  padding: var(--g-s-2) var(--g-s-2) var(--g-s-2) var(--g-s-3);
}

/* A plain button that looks like the line it is. The focus ring is the house one. */
.drep-nudge__toggle {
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

.drep-nudge__toggle:focus-visible {
  outline: 2px solid var(--g-accent);
  outline-offset: var(--g-s-1);
}

/* Gero's cyan mark on the theme-invariant dark ink, as on the suggestion card: it washes out on
   a light plate. Solid on purpose, a small plate for a logo. */
.drep-nudge__mark {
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

.drep-nudge__mark-img {
  width: 18px;
  height: 18px;
  display: block;
}

.drep-nudge__line {
  flex: 0 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}

.drep-nudge__why {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  color: var(--g-accent);
  font-weight: 600;
}

.drep-nudge__hide {
  flex: none;
  color: var(--g-text-3);
}

/* Under the line, in line with its text (past the mark). */
.drep-nudge__panel {
  padding: 0 var(--g-s-3) var(--g-s-3) calc(var(--g-s-3) + 28px + var(--g-s-3));
}

.drep-nudge__reasons {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}

.drep-nudge__reason {
  display: flex;
  align-items: flex-start;
  gap: var(--g-s-2);
  color: var(--g-text-2);
}

.drep-nudge__check {
  flex: none;
  margin-top: 2px;
}

.drep-nudge__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-2);
  margin-top: var(--g-s-3);
}

@media (max-width: 720px) {
  .drep-nudge__panel {
    padding-left: var(--g-s-3);
  }
}
</style>
