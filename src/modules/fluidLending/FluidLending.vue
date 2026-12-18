<template>
  <div class="fl-page" data-test="fluid-lending">
    <header class="fl-head">
      <div>
        <h2 class="t-heading">{{ $t('fluidLending.title') }}</h2>
        <p class="t-body-sm fl-muted">{{ $t('fluidLending.subtitle') }}</p>
      </div>
      <GButton tier="tertiary" compact :loading="isLoading" @click="load()">{{ $t('common.refresh') }}</GButton>
    </header>

    <p v-if="snapshot?.source === 'sample'" class="t-body-sm fl-note fl-note--info" data-test="fluid-sample-note">
      {{ $t('fluidLending.sampleNote') }}
    </p>

    <div v-if="isLoading && !snapshot" class="fl-grid">
      <div class="g-skeleton fl-skeleton"></div>
      <div class="g-skeleton fl-skeleton"></div>
    </div>

    <section v-else-if="unavailable" class="fl-card fl-empty">
      <p class="t-body-lg">{{ $t(`fluidLending.unavailable.${unavailable}.title`) }}</p>
      <p class="t-body fl-muted">{{ $t(`fluidLending.unavailable.${unavailable}.body`) }}</p>
      <GButton v-if="unavailable === 'request-failed'" tier="secondary" class="mt-4" @click="load()">
        {{ $t('common.tryAgain') }}
      </GButton>
    </section>

    <template v-else-if="snapshot && totals">
      <!-- Summary: what the wallet has supplied, can take back now, and owes -->
      <section class="fl-summary" :aria-label="$t('fluidLending.summary.label')">
        <div class="fl-tile">
          <span class="t-caption fl-muted">{{ $t('fluidLending.summary.supplied') }}</span>
          <span v-for="line in byTicker(totals.supplied)" :key="line" class="t-title g-num">{{ line }}</span>
        </div>
        <div class="fl-tile">
          <span class="t-caption fl-muted">{{ $t('fluidLending.summary.available') }}</span>
          <span v-for="line in byTicker(totals.available)" :key="line" class="t-title g-num">{{ line }}</span>
        </div>
        <div class="fl-tile">
          <span class="t-caption fl-muted">{{ $t('fluidLending.summary.debt') }}</span>
          <span v-for="line in byTicker(totals.debt)" :key="line" class="t-title g-num">{{ line }}</span>
        </div>
        <div class="fl-tile">
          <span class="t-caption fl-muted">{{ $t('fluidLending.summary.health') }}</span>
          <span class="t-title g-num" :class="`fl-tone--${lowestTone}`">{{ health(totals.lowestHealth) }}</span>
        </div>
      </section>

      <!-- Markets -->
      <section class="fl-card">
        <div class="fl-card__head">
          <h3 class="t-body-lg">{{ $t('fluidLending.markets.title') }}</h3>
          <div class="fl-filter" role="group" :aria-label="$t('fluidLending.markets.filterLabel')">
            <button
              v-for="p in principals"
              :key="p"
              type="button"
              class="t-body-sm fl-filter__option"
              :class="{ 'fl-filter__option--on': principalFilter === p }"
              :aria-pressed="principalFilter === p"
              @click="principalFilter = p"
            >{{ p === 'all' ? $t('common.all') : p }}</button>
          </div>
        </div>
        <div class="fl-table-wrap">
          <table class="fl-table">
            <thead>
              <tr class="t-caption">
                <th scope="col">{{ $t('fluidLending.markets.colMarket') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.markets.colBorrowable') }}</th>
                <th scope="col">{{ $t('fluidLending.markets.colUtilization') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.markets.colBorrowApr') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.markets.colLendYield') }}</th>
                <th scope="col">{{ $t('common.status') }}</th>
                <th scope="col"><span class="fl-sr">{{ $t('fluidLending.markets.colActions') }}</span></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="m in visibleMarkets" :key="m.id" class="t-body-sm" :data-test="`fluid-market-${m.id}`">
                <td>
                  <span class="fl-strong">{{ m.principal.ticker }}</span>
                  <span class="fl-muted">{{ $t('fluidLending.markets.against', { collateral: m.collateral.ticker }) }}</span>
                </td>
                <td class="fl-num g-num">{{ amount(m.borrowable, m.principal.ticker) }}</td>
                <td>
                  <div class="fl-bar" role="img" :aria-label="pct(m.utilization)">
                    <span class="fl-bar__fill" :style="{ width: `${Math.round(m.utilization * 100)}%` }"></span>
                  </div>
                  <span class="t-caption g-num fl-muted">{{ pct(m.utilization) }}</span>
                </td>
                <td class="fl-num g-num">{{ pct(m.borrowApr) }}</td>
                <td class="fl-num g-num">{{ pct(m.lendApy) }}</td>
                <td><span class="t-caption fl-chip" :class="`fl-chip--${statusTone(m.status)}`">{{ $t(`fluidLending.status.${m.status}`) }}</span></td>
                <td class="fl-actions">
                  <GButton tier="tertiary" compact @click="openSupply(m)">{{ $t('fluidLending.supply') }}</GButton>
                  <GButton
                    tier="secondary"
                    compact
                    :disabled="m.status !== 'ok' && m.status !== 'low-liquidity'"
                    @click="openBorrow(m)"
                  >{{ $t('fluidLending.borrow') }}</GButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- Positions -->
      <section class="fl-card">
        <h3 class="t-body-lg mb-3">{{ $t('fluidLending.positions.lendingTitle') }}</h3>
        <p v-if="!snapshot.lending.length" class="t-body-sm fl-muted">{{ $t('fluidLending.positions.noLending') }}</p>
        <div v-else class="fl-table-wrap">
          <table class="fl-table">
            <thead>
              <tr class="t-caption">
                <th scope="col">{{ $t('fluidLending.positions.colPool') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.positions.colSupplied') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.positions.colLentOut') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.positions.colAvailable') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.positions.colEarnings') }}</th>
                <th scope="col">{{ $t('common.status') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in snapshot.lending" :key="p.id" class="t-body-sm">
                <td>
                  <span class="fl-strong">{{ $t('fluidLending.positions.pool', { ticker: p.principal.ticker }) }}</span>
                  <span class="fl-muted">{{ $t('fluidLending.markets.against', { collateral: p.collateral.join(', ') }) }}</span>
                </td>
                <td class="fl-num g-num">{{ amount(p.supplied, p.principal.ticker) }}</td>
                <td class="fl-num g-num">{{ amount(p.lentOut, p.principal.ticker) }}</td>
                <td class="fl-num g-num">{{ amount(availableToWithdraw(p), p.principal.ticker) }}</td>
                <td class="fl-num g-num">{{ p.earnings === null ? '—' : amount(p.earnings, p.principal.ticker) }}</td>
                <td><span class="t-caption fl-chip" :class="p.status === 'active' ? 'fl-chip--good' : 'fl-chip--neutral'">{{ $t(`fluidLending.lendingStatus.${p.status}`) }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>

        <h3 class="t-body-lg mt-5 mb-3">{{ $t('fluidLending.positions.loansTitle') }}</h3>
        <p v-if="!snapshot.loans.length" class="t-body-sm fl-muted">{{ $t('fluidLending.positions.noLoans') }}</p>
        <div v-else class="fl-table-wrap">
          <table class="fl-table">
            <thead>
              <tr class="t-caption">
                <th scope="col">{{ $t('fluidLending.positions.colLoan') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.positions.colCollateral') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.positions.colDebt') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.positions.colRate') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.positions.colHealth') }}</th>
                <th scope="col" class="fl-num">{{ $t('fluidLending.positions.colLiquidation') }}</th>
                <th scope="col">{{ $t('common.status') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in loanRows" :key="row.loan.id" class="t-body-sm">
                <td><span class="fl-strong">{{ amount(row.loan.borrowed, row.loan.principal.ticker) }}</span></td>
                <td class="fl-num g-num">{{ row.loan.status === 'closed' ? '—' : amount(row.loan.collateralAmount, row.loan.collateral.ticker) }}</td>
                <td class="fl-num g-num">{{ row.open ? amount(row.loan.debt, row.loan.principal.ticker) : '—' }}</td>
                <td class="fl-num g-num">{{ row.open ? pct(row.loan.rateApr) : '—' }}</td>
                <td class="fl-num g-num" :class="`fl-tone--${row.tone}`">{{ row.open ? health(row.health) : '—' }}</td>
                <td class="fl-num g-num">{{ row.open ? price(row.liquidation) : '—' }}</td>
                <td><span class="t-caption fl-chip" :class="`fl-chip--${row.chip}`">{{ $t(`fluidLending.loanStatus.${row.loan.status}`) }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <p class="t-body-sm fl-note fl-note--warning">{{ $t('fluidLending.riskNote') }}</p>
    </template>

    <FluidSupplyDialog :market="supplyMarket" @close="supplyMarket = null" />
    <FluidBorrowDialog :market="borrowMarket" @close="borrowMarket = null" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { walletStore } from '@/stores/walletStore';
import GButton from '@/shared/components/GButton/GButton.vue';
import FluidSupplyDialog from './components/FluidSupplyDialog.vue';
import FluidBorrowDialog from './components/FluidBorrowDialog.vue';
import { useFluidLending } from './composables/useFluidLending';
import { amount, health, pct, price } from './fluidDisplay';
import { availableToWithdraw, healthTone, liquidationPrice, loanHealth } from './lendingMath';
import type { FluidMarket, FluidMarketStatus } from './types';

defineOptions({ name: 'FluidLending' });

const { snapshot, totals, isLoading, unavailable, load } = useFluidLending();
// Read again when another wallet logs in while the tab is open.
watch(() => walletStore.loggedWallet?.stakeAddress, () => { void load(); }, { immediate: true });

const supplyMarket = ref<FluidMarket | null>(null);
const borrowMarket = ref<FluidMarket | null>(null);
const openSupply = (m: FluidMarket) => { supplyMarket.value = m; };
const openBorrow = (m: FluidMarket) => { borrowMarket.value = m; };

const principalFilter = ref<string>('all');
const principals = computed(() => ['all', ...new Set((snapshot.value?.markets ?? []).map((m) => m.principal.ticker))]);
const visibleMarkets = computed(() => (snapshot.value?.markets ?? [])
  .filter((m) => principalFilter.value === 'all' || m.principal.ticker === principalFilter.value));

/** One line per asset, zero lines left out unless every one is zero. */
function byTicker(sums: Record<string, number>): string[] {
  const entries = Object.entries(sums);
  const nonZero = entries.filter(([, v]) => v > 0);
  const shown = nonZero.length ? nonZero : entries.slice(0, 1);
  return shown.length ? shown.map(([ticker, v]) => amount(v, ticker)) : ['—'];
}

function statusTone(s: FluidMarketStatus): 'good' | 'warning' | 'critical' | 'neutral' {
  if (s === 'ok') return 'good';
  if (s === 'oracle-stale') return 'critical';
  if (s === 'permissioned') return 'neutral';
  return 'warning';
}

const lowestTone = computed(() => {
  const s = snapshot.value;
  const h = totals.value?.lowestHealth;
  if (!s || h === null || h === undefined) return 'neutral';
  const ratios = s.loans
    .filter((l) => l.status === 'healthy' || l.status === 'at-risk')
    .map((l) => s.markets.find((m) => m.id === l.marketId)?.liquidationRatio ?? 0);
  return healthTone(h, Math.max(0, ...ratios));
});

const loanRows = computed(() => {
  const s = snapshot.value;
  if (!s) return [];
  return s.loans.map((loan) => {
    const market = s.markets.find((m) => m.id === loan.marketId);
    const open = loan.status === 'healthy' || loan.status === 'at-risk';
    const h = market ? loanHealth(loan.collateralAmount, market.collateralPrice, loan.debt) : null;
    const tone = open && market && h !== null ? healthTone(h, market.liquidationRatio) : 'neutral';
    const chip = loan.status === 'closed' || loan.status === 'submitted' ? 'neutral' : tone;
    return {
      loan,
      open,
      health: h,
      tone,
      chip,
      liquidation: market ? liquidationPrice(loan.debt, loan.collateralAmount, market.liquidationRatio) : Number.NaN,
    };
  });
});
</script>

<style lang="scss" scoped>
.fl-page {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}
.fl-head,
.fl-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.fl-card__head { margin-bottom: var(--g-s-3); }
.fl-muted { color: var(--g-text-2); }
.fl-strong { color: var(--g-text-1); margin-right: var(--g-s-2); }
.fl-card,
.fl-tile {
  @include g-glass-panel(false);
  padding: var(--g-s-4);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-card);
}
.fl-empty { text-align: center; }
.fl-summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: var(--g-s-3);
}
.fl-tile {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}
.fl-grid {
  display: grid;
  gap: var(--g-s-3);
}
.fl-skeleton {
  height: 160px;
  border-radius: var(--g-r-card);
}
.fl-note {
  margin: 0;
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-1);
}
.fl-note--info { border-color: var(--g-hairline-3); }
.fl-note--warning {
  border-color: var(--g-warning-line);
  background: var(--g-warning-fill);
}
/* A control, so a solid fill (no glass), as History's view switch. */
.fl-filter {
  display: inline-flex;
  gap: 2px;
  padding: var(--g-s-1);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.fl-filter__option {
  padding: var(--g-s-1) var(--g-s-3);
  border: 0;
  border-radius: var(--g-r-chip);
  background: transparent;
  color: var(--g-text-2);
  cursor: pointer;
}
.fl-filter__option--on {
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
  color: var(--g-accent);
}
.fl-table-wrap { overflow-x: auto; }
.fl-table {
  width: 100%;
  border-collapse: collapse;
  th {
    text-align: left;
    font-weight: 500;
    color: var(--g-text-2);
    padding: var(--g-s-2);
    border-bottom: 1px solid var(--g-hairline-2);
    white-space: nowrap;
  }
  td {
    padding: var(--g-s-2);
    border-bottom: 1px solid var(--g-hairline-1);
    vertical-align: middle;
    white-space: nowrap;
  }
  tr:last-child td { border-bottom: 0; }
}
.fl-num { text-align: right; }
.fl-table th.fl-num { text-align: right; }
.fl-actions {
  display: flex;
  gap: var(--g-s-2);
  justify-content: flex-end;
}
.fl-bar {
  width: 96px;
  height: 4px;
  border-radius: var(--g-r-pill);
  background: var(--g-bar-track);
  overflow: hidden;
}
.fl-bar__fill {
  display: block;
  height: 100%;
  background: var(--g-accent);
}
.fl-chip {
  display: inline-block;
  padding: 2px var(--g-s-2);
  border-radius: var(--g-r-chip);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
}
.fl-chip--good { border-color: var(--g-success-line); color: var(--g-success); }
.fl-chip--warning { border-color: var(--g-warning-line); color: var(--g-warning); }
.fl-chip--critical { border-color: var(--g-error-line); color: var(--g-error-bright); }
.fl-tone--good { color: var(--g-success); }
.fl-tone--warning { color: var(--g-warning); }
.fl-tone--critical { color: var(--g-error-bright); }
.fl-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>
