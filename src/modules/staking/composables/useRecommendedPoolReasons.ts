import { computed, type ComputedRef } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import i18n from '@/plugins/i18n';
import { localeTag } from '@/plugins/i18n.config';
import type { RecommendedPool } from './useRecommendedPool';

/** Why Gero's pool, and what it really returns: that figure can be lower than the user's pool. */
export function useRecommendedPoolReasons(pool: ComputedRef<RecommendedPool | null>): ComputedRef<string[]> {
  const { t } = useTranslation();
  return computed(() => {
    const list = [t('staking.recommended.whyTeam'), t('staking.recommended.whyFree')];
    const ros = pool.value?.ros;
    if (ros != null) {
      const value = Number(ros).toLocaleString(localeTag(i18n.locale), { maximumFractionDigits: 2 });
      list.push(t('staking.recommended.currentReturn', { ros: value }));
    }
    return list;
  });
}
