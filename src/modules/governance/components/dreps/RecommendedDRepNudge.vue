<template>
  <RecommendedNudge
    v-if="shown && record"
    v-bind="$attrs"
    v-model:open="open"
    :line="$t(lineKey)"
    :reasons="REASONS.map((key) => $t(key))"
    :nested="nested"
    test-id="drep-nudge"
    :data-audience="shown"
    @hide="hide($event)"
  >
    <!-- Delegate is an ordinary secondary button, and the way to every other DRep is on the
         same row: this is one option, offered, not the answer. -->
    <template #actions>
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
    </template>
  </RecommendedNudge>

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
 * suggestion on every screen until the browser restarts.
 *
 * It takes one line of room and no more: the reasons open in a dialog. It is gone while a vote delegation is on
 * its way, so it never repeats a question the user has just answered.
 */
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import RecommendedNudge from '@/shared/components/RecommendedNudge.vue';
import DRepDelegateDialog from '@/modules/governance/dialogs/DRepDelegateDialog.vue';
import { useDRepDelegation } from '@/modules/governance/composables/useDRepDelegation';
import { delegateTargetOf, useRecommendedDRep } from '@/modules/governance/composables/useRecommendedDRep';
import { useRecommendedBoth } from '@/modules/staking/composables/useRecommendedBoth';
import { usePendingVoteDelegation } from '@/shared/composables/usePendingVoteDelegation';
import { drepDisplayName } from '@/shared/utils/drepView';

const props = withDefaults(
  defineProps<{
    /** Inside another card: the nested material and a tighter corner. */
    nested?: boolean;
    /** The host already says the wallet has no DRep (the staking card's vote line does). */
    statusShown?: boolean;
    /** The combined line is on this screen too: step aside for it (useRecommendedBoth.ts). */
    joint?: boolean;
  }>(),
  { nested: false, statusShown: false, joint: false }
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
const stepAside = props.joint ? useRecommendedBoth().stepAside : null;

/** Who is being asked, or null when there is nothing to say right now. */
const shown = computed(() => (pending.value || stepAside?.value ? null : audience.value));

const lineKey = computed(() => {
  if (shown.value === 'other') return 'governance.recommended.nudgeOther';
  return props.statusShown ? 'governance.recommended.nudgeNoneShort' : 'governance.recommended.nudgeNone';
});

const id = computed(() => String(record.value?.drep_id ?? ''));
const name = computed(() => (record.value ? drepDisplayName(record.value) ?? id.value : ''));

function delegate(): void {
  if (record.value) void delegateToDRep(delegateTargetOf(record.value));
}

const open = ref(false);
// The review-and-sign dialog takes over from the reasons. A build that failed leaves them open.
watch(isDialogOpen, (signing) => { if (signing) open.value = false; });

function openRecord(): void {
  open.value = false;
  if (id.value) void router.push({ name: 'governanceDRep', params: { drepId: id.value } });
}

function browse(): void {
  open.value = false;
  void router.push({ name: 'governanceDReps' });
}
</script>
