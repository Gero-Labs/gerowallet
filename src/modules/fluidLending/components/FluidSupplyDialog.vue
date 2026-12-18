<template>
  <BaseDialog
    :isOpen="!!market"
    size="sm"
    :min-height="0"
    :title="market ? $t('fluidLending.supplyDialog.title', { ticker: market.principal.ticker }) : ''"
    @close="close()"
  >
    <v-card-text v-if="market" class="pt-4 px-0" data-test="fluid-supply-dialog">
      <ol class="fl-steps t-body-sm">
        <li v-for="(s, i) in STEPS" :key="s" class="fl-step" :class="{ 'fl-step--on': i === step, 'fl-step--done': i < step }">
          {{ $t(`fluidLending.steps.${s}`) }}
        </li>
      </ol>

      <template v-if="step === 0">
        <v-text-field
          v-model="input"
          variant="outlined"
          density="compact"
          autofocus
          inputmode="decimal"
          class="g-num"
          :label="$t('common.amount')"
          :suffix="market.principal.ticker"
          :error-messages="error"
          @keydown.enter="next()"
        />
        <p class="t-caption fl-hint">
          {{ $t('fluidLending.supplyDialog.minimum', { amount: amount(market.minSupply, market.principal.ticker) }) }}
        </p>
        <dl class="fl-rows t-body-sm">
          <div class="fl-row"><dt>{{ $t('fluidLending.review.collateralAccepted') }}</dt><dd>{{ market.collateral.ticker }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.lendYield') }}</dt><dd class="g-num">{{ pct(market.lendApy) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.deposit') }}</dt><dd class="g-num">{{ amount(market.supplyDeposit, 'ADA') }}</dd></div>
        </dl>
        <div class="fl-actions">
          <GButton tier="tertiary" @click="close()">{{ $t('common.cancel') }}</GButton>
          <GButton tier="primary" :disabled="!valid" @click="next()">{{ $t('fluidLending.supplyDialog.review') }}</GButton>
        </div>
      </template>

      <template v-else-if="preview">
        <dl class="fl-rows t-body-sm">
          <div class="fl-row"><dt>{{ $t('fluidLending.review.youSupply') }}</dt><dd class="g-num">{{ amount(preview.amount, market.principal.ticker) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.to') }}</dt><dd>{{ $t('fluidLending.review.toMarket', { ticker: market.principal.ticker, collateral: market.collateral.ticker }) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.term') }}</dt><dd>{{ $t('fluidLending.review.supplyTerm') }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.lendYield') }}</dt><dd class="g-num">{{ $t('fluidLending.review.variable', { rate: pct(market.lendApy) }) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.deposit') }}</dt><dd class="g-num">{{ amount(preview.deposit, 'ADA') }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.networkFee') }}</dt><dd class="g-num">{{ amount(preview.networkFee, 'ADA') }}</dd></div>
          <div class="fl-row fl-row--total"><dt>{{ $t('fluidLending.review.walletDebit') }}</dt><dd class="g-num">{{ debitLabel }}</dd></div>
        </dl>
        <p class="t-body-sm fl-warn">{{ $t('fluidLending.supplyDialog.risk', { ticker: market.principal.ticker }) }}</p>
        <p class="t-caption fl-fine">{{ $t('fluidLending.signingSoon') }}</p>
        <div class="fl-actions">
          <GButton tier="tertiary" @click="step = 0">{{ $t('common.back') }}</GButton>
          <GButton tier="primary" disabled>{{ $t('fluidLending.continueToSign') }}</GButton>
        </div>
      </template>
    </v-card-text>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import i18n from '@/plugins/i18n';
import { amount, pct } from '../fluidDisplay';
import { supplyPreview } from '../lendingMath';
import { parseAmount } from '../parseAmount';
import type { FluidMarket } from '../types';

defineOptions({ name: 'FluidSupplyDialog' });
const props = defineProps<{ market: FluidMarket | null }>();
const emit = defineEmits<{ close: [] }>();

const STEPS = ['amount', 'review', 'sign'] as const;
const step = ref(0);
const input = ref('');

watch(() => props.market, () => { step.value = 0; input.value = ''; });

const value = computed(() => parseAmount(input.value, props.market?.principal.decimals ?? 6));
const error = computed(() => {
  const m = props.market;
  if (!m || !input.value.trim()) return '';
  if (value.value === null) return i18n.t('fluidLending.errors.invalidAmount');
  if (value.value < m.minSupply) return i18n.t('fluidLending.errors.belowMinimum', { amount: amount(m.minSupply, m.principal.ticker) });
  return '';
});
const valid = computed(() => value.value !== null && !error.value);
const preview = computed(() => (props.market && value.value !== null ? supplyPreview(props.market, value.value) : null));

/** ADA supplied adds to the deposit and fee; any other asset is debited beside the ADA. */
const debitLabel = computed(() => {
  const m = props.market;
  const p = preview.value;
  if (!m || !p) return '';
  if (m.principal.unit === '') return amount(p.walletDebit, 'ADA');
  return `${amount(p.amount, m.principal.ticker)} · ${amount(p.deposit + p.networkFee, 'ADA')}`;
});

function next(): void {
  if (valid.value) step.value = 1;
}
function close(): void {
  emit('close');
}
</script>

<style lang="scss" scoped src="./fluidDialog.scss"></style>
