<template>
  <BaseDialog
    :isOpen="!!market"
    size="md"
    :min-height="0"
    :title="market ? $t('fluidLending.borrowDialog.title', { ticker: market.principal.ticker }) : ''"
    @close="close()"
  >
    <v-card-text v-if="market" class="pt-4 px-0" data-test="fluid-borrow-dialog">
      <ol class="fl-steps t-body-sm">
        <li v-for="(s, i) in STEPS" :key="s" class="fl-step" :class="{ 'fl-step--on': i === step, 'fl-step--done': i < step }">
          {{ $t(`fluidLending.steps.${s}`) }}
        </li>
      </ol>

      <!-- 1. Amounts -->
      <template v-if="step === 0">
        <div class="fl-inputs">
          <v-text-field
            v-model="collateralInput"
            variant="outlined"
            density="compact"
            autofocus
            inputmode="decimal"
            class="g-num"
            :label="$t('fluidLending.borrowDialog.collateral')"
            :suffix="market.collateral.ticker"
            :error-messages="collateralError"
          />
          <v-text-field
            v-model="borrowInput"
            variant="outlined"
            density="compact"
            inputmode="decimal"
            class="g-num"
            :label="$t('fluidLending.borrowDialog.borrow')"
            :suffix="market.principal.ticker"
            :error-messages="borrowError"
          />
        </div>
        <p class="t-caption fl-hint">
          {{ $t('fluidLending.borrowDialog.maxHint', { amount: amount(max, market.principal.ticker) }) }}
        </p>
        <div v-if="preview" class="fl-tiles">
          <div class="fl-tile">
            <span class="t-caption">{{ $t('fluidLending.review.youReceive') }}</span>
            <span class="t-body-lg g-num">{{ amount(preview.receive, market.principal.ticker) }}</span>
          </div>
          <div class="fl-tile">
            <span class="t-caption">{{ $t('fluidLending.review.youOwe') }}</span>
            <span class="t-body-lg g-num">{{ amount(preview.borrow, market.principal.ticker) }}</span>
          </div>
          <div class="fl-tile">
            <span class="t-caption">{{ $t('fluidLending.review.health') }}</span>
            <span class="t-body-lg g-num" :class="`fl-tone--${tone}`">{{ health(preview.health) }}</span>
          </div>
          <div class="fl-tile">
            <span class="t-caption">{{ $t('fluidLending.review.liquidationPrice') }}</span>
            <span class="t-body-lg g-num">{{ price(preview.liquidationPrice) }}</span>
          </div>
        </div>
        <div class="fl-actions">
          <GButton tier="tertiary" @click="close()">{{ $t('common.cancel') }}</GButton>
          <GButton tier="primary" :disabled="!valid" @click="step = 1">{{ $t('fluidLending.borrowDialog.toRisk') }}</GButton>
        </div>
      </template>

      <!-- 2. Risk -->
      <template v-else-if="step === 1 && preview">
        <div class="fl-distance">
          <div class="t-caption fl-distance__head">
            <span>{{ $t('fluidLending.borrowDialog.distance') }}</span>
            <span class="g-num">{{ $t('fluidLending.borrowDialog.priceNow', { now: price(market.collateralPrice), liq: price(preview.liquidationPrice) }) }}</span>
          </div>
          <div class="fl-distance__bar" role="img" :aria-label="dropLabel">
            <span class="fl-distance__fill" :style="{ width: `${Math.round(preview.priceDrop * 100)}%` }"></span>
          </div>
          <p class="t-body-sm fl-distance__label">{{ dropLabel }}</p>
        </div>
        <dl class="fl-rows t-body-sm">
          <div class="fl-row"><dt>{{ $t('fluidLending.review.collateralValue') }}</dt><dd class="g-num">{{ amount(preview.collateralValue, market.principal.ticker) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.borrowRate') }}</dt><dd class="g-num">{{ pct(market.borrowApr) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.liquidationThreshold') }}</dt><dd class="g-num">{{ pct(market.liquidationRatio) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.liquidationPenalty') }}</dt><dd class="g-num">{{ pct(market.liquidationPenalty) }}</dd></div>
        </dl>
        <h4 class="t-body-sm mt-4 mb-2">{{ $t('fluidLending.borrowDialog.forecast') }}</h4>
        <table class="fl-forecast t-body-sm">
          <thead>
            <tr class="t-caption">
              <th scope="col">{{ $t('fluidLending.borrowDialog.colDate') }}</th>
              <th scope="col" class="fl-num">{{ $t('fluidLending.borrowDialog.colInterest') }}</th>
              <th scope="col" class="fl-num">{{ $t('fluidLending.borrowDialog.colDebt') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in forecast" :key="r.date">
              <td>{{ formatDay(r.date) }}</td>
              <td class="fl-num g-num">{{ amount(r.interest, market.principal.ticker) }}</td>
              <td class="fl-num g-num">{{ amount(r.debt, market.principal.ticker) }}</td>
            </tr>
          </tbody>
        </table>
        <p class="t-caption fl-fine">{{ $t('fluidLending.borrowDialog.forecastNote') }}</p>
        <p class="t-body-sm fl-warn">
          {{ $t('fluidLending.borrowDialog.liquidationWarning', { ticker: market.collateral.ticker, price: price(preview.liquidationPrice), penalty: pct(market.liquidationPenalty) }) }}
        </p>
        <div class="fl-actions">
          <GButton tier="tertiary" @click="step = 0">{{ $t('common.back') }}</GButton>
          <GButton tier="primary" @click="step = 2">{{ $t('fluidLending.borrowDialog.understand') }}</GButton>
        </div>
      </template>

      <!-- 3. Review -->
      <template v-else-if="preview">
        <dl class="fl-rows t-body-sm">
          <div class="fl-row fl-row--total"><dt>{{ $t('fluidLending.review.youBorrow') }}</dt><dd class="g-num">{{ amount(preview.borrow, market.principal.ticker) }}</dd></div>
          <div class="fl-row fl-row--total"><dt>{{ $t('fluidLending.review.youReceive') }}</dt><dd class="g-num">{{ amount(preview.receive, market.principal.ticker) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.collateralLocked') }}</dt><dd class="g-num">{{ amount(collateral ?? 0, market.collateral.ticker) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.protocolFee') }}</dt><dd class="g-num">{{ amount(preview.protocolFee, market.principal.ticker) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.deposit') }}</dt><dd class="g-num">{{ amount(preview.deposit, 'ADA') }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.networkFee') }}</dt><dd class="g-num">{{ amount(preview.networkFee, 'ADA') }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.borrowRate') }}</dt><dd class="g-num">{{ pct(market.borrowApr) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.liquidationPrice') }}</dt><dd class="g-num">{{ price(preview.liquidationPrice) }}</dd></div>
          <div class="fl-row"><dt>{{ $t('fluidLending.review.term') }}</dt><dd>{{ $t('fluidLending.review.loanTerm') }}</dd></div>
        </dl>
        <p class="t-caption fl-fine">{{ $t('fluidLending.borrowDialog.partnerNote') }}</p>
        <p class="t-caption fl-fine">{{ $t('fluidLending.signingSoon') }}</p>
        <div class="fl-actions">
          <GButton tier="tertiary" @click="step = 1">{{ $t('common.back') }}</GButton>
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
import i18n, { getLocaleCode } from '@/plugins/i18n';
import { amount, health, pct, price } from '../fluidDisplay';
import { borrowPreview, debtForecast, healthTone, maxBorrow } from '../lendingMath';
import { parseAmount } from '../parseAmount';
import type { FluidMarket } from '../types';

defineOptions({ name: 'FluidBorrowDialog' });
const props = defineProps<{ market: FluidMarket | null }>();
const emit = defineEmits<{ close: [] }>();

const STEPS = ['amounts', 'risk', 'review', 'sign'] as const;
const FORECAST_MONTHS = [1, 3, 6, 12] as const;

const step = ref(0);
const collateralInput = ref('');
const borrowInput = ref('');

watch(() => props.market, () => {
  step.value = 0;
  collateralInput.value = '';
  borrowInput.value = '';
});

const collateral = computed(() => parseAmount(collateralInput.value, props.market?.collateral.decimals ?? 6));
const borrow = computed(() => parseAmount(borrowInput.value, props.market?.principal.decimals ?? 6));
const max = computed(() => (props.market && collateral.value ? maxBorrow(props.market, collateral.value) : 0));

const collateralError = computed(() => (collateralInput.value.trim() && collateral.value === null ? i18n.t('fluidLending.errors.invalidAmount') : ''));
const borrowError = computed(() => {
  if (!borrowInput.value.trim()) return '';
  if (borrow.value === null) return i18n.t('fluidLending.errors.invalidAmount');
  if (collateral.value !== null && borrow.value > max.value) return i18n.t('fluidLending.errors.aboveMax');
  return '';
});

const preview = computed(() => (props.market && collateral.value !== null && borrow.value !== null
  ? borrowPreview(props.market, collateral.value, borrow.value)
  : null));
/** Nothing reaches the wallet after the fee, deposit and network fee: no point in the loan. */
const valid = computed(() => !!preview.value && !collateralError.value && !borrowError.value && preview.value.receive > 0);
const tone = computed(() => (preview.value && props.market ? healthTone(preview.value.health, props.market.liquidationRatio) : 'good'));
const dropLabel = computed(() => (preview.value ? i18n.t('fluidLending.borrowDialog.canFall', { drop: pct(preview.value.priceDrop) }) : ''));

const forecast = computed(() => (props.market && borrow.value
  ? debtForecast(borrow.value, props.market.borrowApr, new Date(), FORECAST_MONTHS)
  : []));

function formatDay(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(getLocaleCode(i18n.locale), { dateStyle: 'medium', timeZone: 'UTC' });
}
function close(): void {
  emit('close');
}
</script>

<style lang="scss" scoped src="./fluidDialog.scss"></style>

<style lang="scss" scoped>
.fl-inputs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--g-s-3);
}
.fl-tiles {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: var(--g-s-2);
  margin-top: var(--g-s-2);
}
.fl-tile {
  @include g-glass-tier(false);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-1);
  .t-caption { color: var(--g-text-2); }
}
.fl-tone--good { color: var(--g-success); }
.fl-tone--warning { color: var(--g-warning); }
.fl-tone--critical { color: var(--g-error-bright); }
.fl-distance {
  margin-bottom: var(--g-s-3);
}
.fl-distance__head {
  display: flex;
  justify-content: space-between;
  color: var(--g-text-2);
  margin-bottom: var(--g-s-2);
}
.fl-distance__bar {
  height: 6px;
  border-radius: var(--g-r-pill);
  background: var(--g-error-fill);
  overflow: hidden;
}
.fl-distance__fill {
  display: block;
  height: 100%;
  background: var(--g-success);
}
.fl-distance__label {
  margin: var(--g-s-2) 0 0;
  text-align: center;
}
.fl-forecast {
  width: 100%;
  border-collapse: collapse;
  th {
    text-align: left;
    font-weight: 500;
    color: var(--g-text-2);
    padding: var(--g-s-1) 0;
    border-bottom: 1px solid var(--g-hairline-2);
  }
  td {
    padding: var(--g-s-1) 0;
    border-bottom: 1px solid var(--g-hairline-1);
  }
}
.fl-num,
.fl-forecast th.fl-num { text-align: right; }
@media (max-width: 600px) {
  .fl-inputs { grid-template-columns: 1fr; }
  .fl-tiles { grid-template-columns: 1fr 1fr; }
}
</style>
