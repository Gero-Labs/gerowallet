<template>
  <!-- Rewards per epoch and the next payouts expected (the iOS Staking tab's maths, rewardMath.ts):
       the last 20 epochs as bars, then the coming ones at the estimate, drawn apart. -->
  <section class="glass-tier vault-rewards" :aria-labelledby="titleId" data-test="vault-rewards">
    <div class="vault-rewards__head">
      <h3 :id="titleId" class="t-label vault-rewards__title">{{ $t('gerovault.staking.chart.title') }}</h3>
      <div v-if="estimate" class="vault-rewards__estimate" data-test="vault-rewards-estimate">
        <span class="t-body-lg g-num">{{ $t('gerovault.staking.chart.expected', { amount: adaText(estimate.lovelace) }) }}</span>
        <span class="t-caption vault-rewards__muted">{{ $t('gerovault.staking.chart.expectedCaption', { n: estimate.sampleCount }) }}</span>
      </div>
    </div>

    <div v-if="state === 'loading'" class="g-skeleton vault-rewards__skeleton" role="status" :aria-label="$t('common.loading')"></div>
    <ErrorState v-else-if="state === 'error'" :message="$t('gerovault.staking.chart.failed')" retryable @retry="emit('retry')" />
    <p v-else-if="!estimate" class="t-body-sm vault-rewards__muted vault-rewards__empty" data-test="vault-rewards-none">
      {{ $t(registered ? 'gerovault.staking.chart.noneYet' : 'gerovault.staking.chart.notStaking') }}
    </p>
    <template v-else>
      <svg class="vault-rewards__chart" :viewBox="`0 0 ${WIDTH} ${HEIGHT}`" preserveAspectRatio="none" role="img" :aria-label="chartLabel" data-test="vault-rewards-chart">
        <line class="vault-rewards__base" x1="0" :y1="HEIGHT" :x2="WIDTH" :y2="HEIGHT" />
        <rect
          v-for="bar in bars"
          :key="bar.epoch"
          :class="bar.projected ? 'vault-rewards__bar vault-rewards__bar--projected' : 'vault-rewards__bar'"
          :x="bar.x"
          :y="bar.y"
          :width="bar.width"
          :height="bar.height"
          rx="0.6"
          :data-projected="bar.projected ? 'true' : 'false'"
        >
          <title>{{ bar.label }}</title>
        </rect>
      </svg>
      <div class="vault-rewards__axis t-caption g-num vault-rewards__muted" aria-hidden="true">
        <span>{{ $t('gerovault.staking.chart.epoch', { n: firstEpoch }) }}</span>
        <span>{{ $t('gerovault.staking.chart.epoch', { n: lastPaidEpoch }) }}</span>
        <span>{{ $t('gerovault.staking.chart.epoch', { n: lastEpoch }) }}</span>
      </div>
      <div class="vault-rewards__legend t-caption vault-rewards__muted">
        <span class="vault-rewards__key"><i class="vault-rewards__swatch" aria-hidden="true"></i>{{ $t('gerovault.staking.chart.paid') }}</span>
        <span class="vault-rewards__key"><i class="vault-rewards__swatch vault-rewards__swatch--projected" aria-hidden="true"></i>{{ $t('gerovault.staking.chart.projected') }}</span>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue';
import ErrorState from '@/shared/components/feedback/ErrorState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { VaultNetwork } from '@/shared/gerovault';
import { adaText } from '@/modules/gerovault/spend/display';
import { REWARD_PAYOUT_LAG, currentEpoch, lastEpochsSeries, nextRewardEstimate, type RewardRow } from './rewardMath';

defineOptions({ name: 'VaultRewardsChart' });

const props = withDefaults(defineProps<{
  rows: readonly RewardRow[];
  state: 'loading' | 'ready' | 'error';
  network: VaultNetwork;
  /** The vault's stake is registered: without it there is nothing to earn. */
  registered: boolean;
  /** How many coming payouts are drawn at the estimate. */
  projected?: number;
  now?: () => number;
}>(), { projected: 3, now: () => Date.now() });
const emit = defineEmits<{ retry: [] }>();

const WIDTH = 100;
const HEIGHT = 40;
const { t } = useTranslation();

const estimate = computed(() => nextRewardEstimate(props.rows));
const epochNow = computed(() => currentEpoch(props.network, props.now()));
const series = computed(() => lastEpochsSeries(props.rows, epochNow.value));
/** The coming payouts: the epochs after the series, each at the estimate. */
const coming = computed(() => {
  const e = estimate.value;
  const last = series.value.at(-1)?.epoch;
  if (!e || last === undefined) return [];
  return Array.from({ length: props.projected }, (_, i) => ({ epoch: last + 1 + i, lovelace: e.lovelace }));
});

const bars = computed(() => {
  const all = [...series.value.map(r => ({ ...r, projected: false })), ...coming.value.map(r => ({ ...r, projected: true }))];
  const max = all.reduce((m, r) => (r.lovelace > m ? r.lovelace : m), 0n);
  const slot = WIDTH / Math.max(1, all.length);
  const width = slot * 0.7;
  return all.map((r, i) => {
    // A paid epoch never shrinks to nothing: a thin bar still reads as "paid a little".
    const height = max > 0n ? Math.max(r.lovelace > 0n ? 1.2 : 0, (Number(r.lovelace) / Number(max)) * (HEIGHT - 2)) : 0;
    return {
      epoch: r.epoch,
      projected: r.projected,
      x: i * slot + (slot - width) / 2,
      width,
      y: HEIGHT - height,
      height,
      label: t(r.projected ? 'gerovault.staking.chart.barProjected' : 'gerovault.staking.chart.bar', { n: r.epoch, amount: adaText(r.lovelace) }),
    };
  });
});

const firstEpoch = computed(() => series.value[0]?.epoch ?? 0);
const lastPaidEpoch = computed(() => series.value.at(-1)?.epoch ?? 0);
const lastEpoch = computed(() => coming.value.at(-1)?.epoch ?? lastPaidEpoch.value);
const chartLabel = computed(() => t('gerovault.staking.chart.label', {
  count: series.value.length,
  from: firstEpoch.value,
  to: lastPaidEpoch.value,
  amount: estimate.value ? adaText(estimate.value.lovelace) : '0',
  lag: REWARD_PAYOUT_LAG,
}));

const titleId = `vault-rewards-${useId()}`;
</script>

<style scoped>
.vault-rewards {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  min-width: 0;
}
.vault-rewards__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--g-s-2);
}
.vault-rewards__title {
  margin: 0;
}
.vault-rewards__estimate {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}
.vault-rewards__muted {
  color: var(--g-text-2);
}
.vault-rewards__empty {
  margin: 0;
}
.vault-rewards__skeleton {
  height: 140px;
  border-radius: var(--g-r-control);
}
.vault-rewards__chart {
  width: 100%;
  height: 140px;
  display: block;
}
.vault-rewards__base {
  stroke: var(--g-hairline-2);
  stroke-width: 0.3;
}
.vault-rewards__bar {
  fill: var(--g-accent);
}
.vault-rewards__bar--projected {
  fill: var(--g-accent);
  fill-opacity: 0.28;
  stroke: var(--g-accent);
  stroke-width: 0.25;
  stroke-dasharray: 0.8 0.6;
}
.vault-rewards__axis,
.vault-rewards__legend {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-2);
}
.vault-rewards__legend {
  justify-content: flex-start;
  gap: var(--g-s-4);
}
.vault-rewards__key {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
}
.vault-rewards__swatch {
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 2px;
  background: var(--g-accent);
}
.vault-rewards__swatch--projected {
  background: transparent;
  border: 1px dashed var(--g-accent);
}
</style>
