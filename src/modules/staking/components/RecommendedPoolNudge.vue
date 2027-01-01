<template>
  <RecommendedNudge
    v-if="shown"
    v-bind="$attrs"
    v-model:open="open"
    :line="$t(shown === 'none' ? 'staking.recommended.nudgeNone' : 'staking.recommended.nudgeOther')"
    :reasons="reasons"
    test-id="pool-nudge"
    :data-audience="shown"
    @hide="hide($event)"
  >
    <template #actions>
      <GButton tier="secondary" compact :loading="building" data-test="pool-nudge-stake" @click="stake()">
        {{ $t('staking.stakeWithGero') }}
      </GButton>
      <GButton v-if="browsable" tier="tertiary" compact data-test="pool-nudge-browse" @click="browse()">
        {{ $t('staking.choosePool') }}
      </GButton>
    </template>
  </RecommendedNudge>

  <!-- Outside the line, so that the line going away never takes an open dialog with it. -->
  <DelegateDialog
    v-if="txData"
    :isOpen="isDelegateDialogOpen"
    :pool="selectedPool ?? undefined"
    :tx="txData"
    @close="closeDelegateDialog()"
    @submitted="onSubmitted"
  />
</template>

<script lang="ts">
// Two roots (the line and its dialog): the host's class goes on the line, by hand.
export default { inheritAttrs: false };
</script>

<script setup lang="ts">
/**
 * Gero's own stake pool, in one closable line: the dashboard, the staking page and the side
 * panel's pool list. composables/useRecommendedPool.ts decides who sees it and has the rules.
 *
 * "Stake with Gero" opens the same review-and-sign dialog as any other pool. The side panel
 * cannot sign a certificate, so there (`handoff`) it opens the staking page on this pool.
 */
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import RecommendedNudge from '@/shared/components/RecommendedNudge.vue';
import DelegateDialog from '@/modules/staking/dialogs/DelegateDialog.vue';
import { useDelegation } from '@/shared/composables/useDelegation';
import { useRecommendedPool } from '@/modules/staking/composables/useRecommendedPool';
import { useRecommendedPoolReasons } from '@/modules/staking/composables/useRecommendedPoolReasons';
import { useRecommendedBoth } from '@/modules/staking/composables/useRecommendedBoth';

const props = withDefaults(
  defineProps<{
    /** Offer the way to every other pool. Off where the pool list is already on the screen. */
    browsable?: boolean;
    /** Finish on the dashboard's staking page instead of signing here. */
    handoff?: boolean;
    /** The combined line is on this screen too: step aside for it (useRecommendedBoth.ts). */
    joint?: boolean;
  }>(),
  { browsable: false, handoff: false, joint: false }
);

const emit = defineEmits<{ (event: 'submitted', poolId: string): void }>();

const router = useRouter();
const { suggestion, audience, accept, hide } = useRecommendedPool();
const { selectedPool, txData, isDelegateDialogOpen, isDelegationPending, delegate, closeDelegateDialog } = useDelegation();

const stepAside = props.joint ? useRecommendedBoth().stepAside : null;

const building = ref(false);
const open = ref(false);
// The review-and-sign dialog takes over from the reasons. A build that failed leaves them open.
watch(isDelegateDialogOpen, (signing) => { if (signing) open.value = false; });

/** Nobody is asked while a delegation is on its way: they have just answered. */
const shown = computed(() => (isDelegationPending.value || stepAside?.value ? null : audience.value));

const reasons = useRecommendedPoolReasons(suggestion);

async function stake(): Promise<void> {
  const pool = suggestion.value;
  if (!pool || building.value) return;
  if (props.handoff) {
    open.value = false;
    void chrome.tabs.create({ url: chrome.runtime.getURL(`index.html#/staking?pool=${pool.pool_id_bech32}`) });
    return;
  }
  building.value = true;
  try {
    await delegate(pool);
  } finally {
    building.value = false;
  }
}

function onSubmitted(poolId: string): void {
  accept();
  emit('submitted', poolId);
}

function browse(): void {
  open.value = false;
  void router.push({ name: 'staking' });
}
</script>
