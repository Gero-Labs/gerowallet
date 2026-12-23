/**
 * When Gero's pool AND Gero's DRep would both be suggested to this wallet, they are one
 * suggestion (RecommendedBothNudge.vue), never two lines. This is the one place that decides it:
 * the combined line shows while `both` holds, and on the same screen the single lines
 * (`joint` on RecommendedPoolNudge.vue and RecommendedDRepNudge.vue) step aside while
 * `stepAside` does.
 */
import { computed, type ComputedRef } from 'vue';
import { useDelegation } from '@/shared/composables/useDelegation';
import { usePendingVoteDelegation } from '@/shared/composables/usePendingVoteDelegation';
import { useRecommendedDRep, type UseRecommendedDRep } from '@/modules/governance/composables/useRecommendedDRep';
import { useRecommendedPool, type UseRecommendedPool } from './useRecommendedPool';

export interface UseRecommendedBoth {
  pool: UseRecommendedPool;
  drep: UseRecommendedDRep;
  both: ComputedRef<boolean>;
  /** Also while either record is still being read, so a single line never flashes before the combined one. */
  stepAside: ComputedRef<boolean>;
}

export function useRecommendedBoth(): UseRecommendedBoth {
  const pool = useRecommendedPool();
  const drep = useRecommendedDRep();
  const { isDelegationPending } = useDelegation();
  const votePending = usePendingVoteDelegation();

  const both = computed(
    () => !!pool.audience.value && !!drep.audience.value && !isDelegationPending.value && !votePending.value
  );
  const stepAside = computed(() => both.value || pool.loading.value || drep.loading.value);

  return { pool, drep, both, stepAside };
}
