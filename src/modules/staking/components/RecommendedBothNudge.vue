<template>
  <RecommendedNudge
    v-if="both"
    v-bind="$attrs"
    v-model:open="open"
    size="lg"
    :line="$t(lineKey)"
    test-id="both-nudge"
    @hide="hide($event)"
  >
    <div class="both-nudge__choices">
      <div class="both-nudge__choice glass-tier" data-test="both-nudge-pool">
        <h3 class="t-body both-nudge__title">{{ $t('staking.recommended.poolTitle') }}</h3>
        <RecommendedReasons :reasons="poolReasons" />
        <GButton v-if="browsable" tier="tertiary" compact class="both-nudge__more" data-test="both-nudge-browse-pools" @click="go('staking')">
          {{ $t('staking.choosePool') }}
        </GButton>
      </div>
      <div class="both-nudge__choice glass-tier" data-test="both-nudge-drep">
        <h3 class="t-body both-nudge__title">{{ $t('staking.recommended.drepTitle') }}</h3>
        <RecommendedReasons :reasons="[$t('governance.recommended.whyGrowth'), $t('governance.recommended.whyOpen')]" />
        <GButton tier="tertiary" compact class="both-nudge__more" data-test="both-nudge-browse-dreps" @click="go('governanceDReps')">
          {{ $t('governance.browseDReps') }}
        </GButton>
      </div>
    </div>

    <template #actions>
      <GButton tier="secondary" compact :loading="busy === 'both'" :disabled="!!busy" data-test="both-nudge-both" @click="start('both')">
        {{ $t('staking.recommended.both') }}
      </GButton>
      <GButton tier="tertiary" compact :loading="busy === 'pool'" :disabled="!!busy" data-test="both-nudge-only-pool" @click="start('pool')">
        {{ $t('staking.recommended.onlyPool') }}
      </GButton>
      <GButton tier="tertiary" compact :loading="busy === 'drep'" :disabled="!!busy" data-test="both-nudge-only-drep" @click="start('drep')">
        {{ $t('staking.recommended.onlyDRep') }}
      </GButton>
    </template>
  </RecommendedNudge>

  <!-- Outside the line, so that the line going away never takes an open dialog with it. -->
  <DelegateDialog
    v-if="txData"
    :isOpen="isDelegateDialogOpen"
    :pool="selectedPool ?? undefined"
    :vote="selectedVote ?? undefined"
    :tx="txData"
    @close="closeDelegateDialog()"
    @submitted="onSubmitted"
  />
  <DRepDelegateDialog :isOpen="isDialogOpen" :drep="selectedDRep" :tx="tx" @close="closeDialog()" />
</template>

<script lang="ts">
// Several roots (the line and its dialogs): the host's class goes on the line, by hand.
export default { inheritAttrs: false };
</script>

<script setup lang="ts">
/**
 * Gero's own stake pool and DRep in ONE closable line, for a wallet both would be suggested to
 * (composables/useRecommendedBoth.ts). The rules are the ones of the single lines.
 *
 * Pressed, it shows the two side by side in a dialog, and three ways to answer: both, in one transaction
 * with one signature, or only one of them. Nothing is ticked beforehand, and closing it closes
 * both suggestions.
 */
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import RecommendedNudge from '@/shared/components/RecommendedNudge.vue';
import RecommendedReasons from '@/shared/components/RecommendedReasons.vue';
import DelegateDialog from '@/modules/staking/dialogs/DelegateDialog.vue';
import DRepDelegateDialog from '@/modules/governance/dialogs/DRepDelegateDialog.vue';
import { useRecommendationDismissal } from '@/shared/composables/recommendationDismissal';
import { useDelegation } from '@/shared/composables/useDelegation';
import { useDRepDelegation } from '@/modules/governance/composables/useDRepDelegation';
import { delegateTargetOf } from '@/modules/governance/composables/useRecommendedDRep';
import { useRecommendedBoth } from '@/modules/staking/composables/useRecommendedBoth';
import { useRecommendedPoolReasons } from '@/modules/staking/composables/useRecommendedPoolReasons';

withDefaults(
  defineProps<{
    /** Offer the way to every other pool. Off where the pool list is already on the screen. */
    browsable?: boolean;
  }>(),
  { browsable: false }
);

const emit = defineEmits<{ (event: 'submitted', poolId: string): void }>();

const router = useRouter();
const { pool, drep, both } = useRecommendedBoth();
const hide = useRecommendationDismissal('both');
const poolReasons = useRecommendedPoolReasons(pool.suggestion);
const { selectedPool, selectedVote, txData, isDelegateDialogOpen, delegate, closeDelegateDialog } = useDelegation();
const { selectedDRep, tx, isDialogOpen, delegateToDRep, closeDialog } = useDRepDelegation();

type Answer = 'both' | 'pool' | 'drep';
const busy = ref<Answer | null>(null);
const open = ref(false);
// The review-and-sign dialog takes over from the reasons. A build that failed leaves them open.
watch([isDelegateDialogOpen, isDialogOpen], (signing) => { if (signing.some(Boolean)) open.value = false; });

/** Says only what is true of this wallet: it can have one of the two and not the other. */
const lineKey = computed(() => {
  const noPool = pool.audience.value === 'none';
  const noDRep = drep.audience.value === 'none';
  if (noPool && noDRep) return 'staking.recommended.bothNone';
  if (noPool) return 'staking.recommended.bothNoPool';
  if (noDRep) return 'staking.recommended.bothNoDRep';
  return 'staking.recommended.bothOther';
});

async function start(answer: Answer): Promise<void> {
  const geroPool = pool.suggestion.value;
  const record = drep.suggestion.value;
  if (busy.value || !geroPool || !record) return;
  busy.value = answer;
  try {
    if (answer === 'drep') await delegateToDRep(delegateTargetOf(record));
    else if (answer === 'both') await delegate(geroPool, delegateTargetOf(record));
    else await delegate(geroPool);
  } finally {
    busy.value = null;
  }
}

function onSubmitted(poolId: string): void {
  if (selectedVote.value) drep.accept();
  pool.accept();
  emit('submitted', poolId);
}

function go(name: string): void {
  open.value = false;
  void router.push({ name });
}
</script>

<style scoped>
.both-nudge__choices {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(280px, 100%), 1fr));
  gap: var(--g-s-3);
}

.both-nudge__choice {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
  min-width: 0;
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
}

.both-nudge__title {
  margin: 0;
  font-weight: 600;
  color: var(--g-text-1);
}

/* Level in both boxes, whichever has more reasons, and its text in line with the reasons. */
.both-nudge__more {
  margin-top: auto;
  margin-inline-start: calc(-1 * var(--g-s-3));
}
</style>
