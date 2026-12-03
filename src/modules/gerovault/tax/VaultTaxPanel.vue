<template>
  <!-- History › Tax, as the design canvas "GeroVault — Tax section design" draws it: the window,
       what Nexus's events add up to by type, its coverage, and the events. Nexus labels and values
       each event; nothing here is a gain or tax due (DECISION 11). -->
  <section class="vault-tax glass-panel" data-test="vault-tax" :aria-busy="reading ? 'true' : 'false'">
    <div class="vault-tax__top">
      <div class="vault-tax__head">
        <h2 class="t-heading">{{ $t('gerovault.tabs.history') }}</h2>
        <HistoryViewSwitch :model-value="'tax'" @update:model-value="emit('view', $event)" />
      </div>
      <div class="vault-tax__notax">
        <span class="t-body-sm vault-tax__pill">{{ $t('gerovault.tax.notAdvice') }}</span>
        <InfoTooltip :label="$t('gerovault.tax.notAdvice')" :text="$t('gerovault.tax.notAdviceAbout')" />
      </div>
    </div>

    <!-- Off mainnet there is nothing to ask. -->
    <div v-if="state.kind === 'mainnetOnly'" class="glass-tier vault-tax__state" data-test="vault-tax-mainnet-only">
      <v-icon size="24" color="var(--g-text-3)" aria-hidden="true">mdi-web</v-icon>
      <h3 class="t-body vault-tax__strong">{{ $t('gerovault.tax.state.mainnetOnly.title') }}</h3>
      <p class="t-body-sm">{{ $t('gerovault.tax.state.mainnetOnly.body') }}</p>
      <GButton tier="secondary" compact data-test="vault-tax-open-ledger" @click="emit('view', 'ledger')">{{ $t('gerovault.tax.state.mainnetOnly.action') }}</GButton>
    </div>

    <template v-else>
      <!-- The window: country, year, currency, the vaults read together, and the file. -->
      <div class="vault-tax__controls" data-test="vault-tax-controls">
        <v-select
          v-model="country"
          :items="countryItems"
          item-title="title"
          item-value="value"
          :label="$t('gerovault.tax.country')"
          density="compact"
          variant="outlined"
          hide-details
          attach
          class="vault-tax__control"
          data-test="vault-tax-country"
        />
        <v-select
          v-model="year"
          :items="yearItems"
          item-title="title"
          item-value="value"
          :label="$t('gerovault.tax.year')"
          density="compact"
          variant="outlined"
          hide-details
          attach
          class="vault-tax__control"
          data-test="vault-tax-year"
        />
        <v-select
          v-model="currency"
          :items="TAX_CURRENCIES"
          :label="$t('gerovault.tax.currency')"
          density="compact"
          variant="outlined"
          hide-details
          attach
          class="vault-tax__control vault-tax__control--narrow"
          data-test="vault-tax-currency"
        />
        <v-select
          v-if="others.length > 0"
          v-model="together"
          :items="togetherItems"
          item-title="title"
          item-value="value"
          :label="$t('gerovault.tax.together')"
          :placeholder="$t('gerovault.tax.togetherNone')"
          persistent-placeholder
          multiple
          density="compact"
          variant="outlined"
          hide-details
          attach
          class="vault-tax__control"
          data-test="vault-tax-together"
        />
        <span class="vault-tax__grow" aria-hidden="true"></span>
        <GButton tier="secondary" :disabled="!canDownload" data-test="vault-tax-download" @click="exportOpen = true">
          <v-icon size="16" aria-hidden="true">mdi-download</v-icon>{{ $t('gerovault.tax.download') }}
        </GButton>
      </div>

      <div v-if="summary" class="vault-tax__window">
        <p class="t-caption" data-test="vault-tax-window">{{ windowText }}</p>
        <GButton tier="tertiary" compact data-test="vault-tax-reload" @click="tax.reload()">{{ $t('gerovault.tax.readAgain') }}</GButton>
      </div>
      <GNote v-if="summary && endsEarly(summary.window)" tone="warning" role="status" data-test="vault-tax-ends-early">
        {{ $t('gerovault.tax.endsEarly', { year: yearName, end: windowEnd(summary.window) }) }}
      </GNote>

      <!-- Reading: holds the room the tiles and first rows take. -->
      <div v-if="state.kind === 'reading'" class="vault-tax__loading" data-test="vault-tax-reading">
        <div class="vault-tax__tiles">
          <div v-for="n in 4" :key="n" class="g-skeleton vault-tax__tile-skeleton"></div>
        </div>
        <div v-for="n in 3" :key="n" class="g-skeleton vault-tax__row-skeleton"></div>
        <div class="vault-tax__progress" role="status">
          <span class="t-caption g-num">{{ $t('gerovault.tax.state.reading', { page: state.pages + 1, events: state.events }) }}</span>
          <GButton tier="secondary" compact data-test="vault-tax-stop" @click="tax.stop()">{{ $t('gerovault.tax.stop') }}</GButton>
        </div>
      </div>

      <!-- Waiting before the next try. -->
      <div v-else-if="state.kind === 'waiting'" class="glass-tier vault-tax__state" :data-test="`vault-tax-waiting-${state.info.reason}`">
        <v-icon size="24" :color="state.info.reason === 'pending' ? 'var(--g-warning)' : 'var(--g-text-2)'" aria-hidden="true">{{ WAIT_ICON[state.info.reason] }}</v-icon>
        <h3 class="t-body vault-tax__strong">{{ $t(`gerovault.tax.state.${state.info.reason}.title`) }}</h3>
        <p class="t-body-sm">{{ $t(`gerovault.tax.state.${state.info.reason}.body`) }}</p>
        <p class="t-caption g-num" role="status" data-test="vault-tax-countdown">{{ countdownText }}</p>
        <div class="vault-tax__actions">
          <GButton tier="secondary" compact data-test="vault-tax-try-now" @click="tax.tryNow()">{{ $t('gerovault.tax.tryNow') }}</GButton>
          <GButton tier="tertiary" compact @click="tax.stop()">{{ $t('gerovault.tax.stop') }}</GButton>
        </div>
      </div>

      <!-- Stopped: why, what was kept, and a way on. -->
      <div v-else-if="state.kind === 'stopped'" class="vault-tax__stopped" :data-test="`vault-tax-stopped-${state.reason}`">
        <GNote :tone="state.reason === 'cancelled' ? 'warning' : 'error'" role="alert">
          <strong>{{ $t(`gerovault.tax.stopped.${stopKey(state.reason)}`) }}</strong>
          <span class="vault-tax__note-body">{{ stoppedBody }}</span>
        </GNote>
        <div v-if="state.reason !== 'unavailable' && state.reason !== 'tooLong'" class="vault-tax__actions">
          <GButton tier="secondary" compact data-test="vault-tax-try-again" @click="tax.tryAgain()">{{ $t('gerovault.tax.tryAgain') }}</GButton>
        </div>
      </div>

      <EmptyState
        v-else-if="summary && summary.events === 0"
        icon="mdi-calendar-blank-outline"
        :message="$t('gerovault.tax.state.empty', { year: yearName })"
        data-test="vault-tax-empty"
      />

      <template v-else-if="summary">
        <!-- Sums of Nexus's values at the time; never gains. -->
        <div class="vault-tax__tiles" data-test="vault-tax-tiles">
          <div v-for="tile in tiles" :key="tile.id" class="glass-tier vault-tax__tile" :data-test="`vault-tax-tile-${tile.id}`">
            <span class="t-label">{{ tile.label }}</span>
            <span class="t-heading g-num" :class="tile.tone">{{ tile.value }}</span>
            <span class="t-caption g-num">{{ tile.caption }}</span>
          </div>
        </div>

        <div class="vault-tax__split">
          <div class="glass-tier vault-tax__types" data-test="vault-tax-types">
            <div class="vault-tax__card-head">
              <h3 class="t-body vault-tax__strong">{{ $t('gerovault.tax.byType') }}</h3>
              <span class="t-caption">{{ $t('gerovault.tax.byTypeNote') }}</span>
            </div>
            <table class="vault-tax__table">
              <thead>
                <tr class="t-label">
                  <th scope="col">{{ $t('gerovault.tax.col.type') }}</th>
                  <th scope="col" class="vault-tax__num">{{ $t('gerovault.tax.col.events') }}</th>
                  <th scope="col" class="vault-tax__num vault-tax__wide">{{ $t('gerovault.tax.col.amount') }}</th>
                  <th scope="col" class="vault-tax__num">{{ $t('gerovault.tax.col.value') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="g in typeRows" :key="g.group" :data-test="`vault-tax-type-${g.group}`">
                  <td>
                    <span class="vault-tax__strong">{{ $t(`gerovault.tax.group.${g.group}`) }}</span>
                    <span class="t-caption vault-tax__block">{{ g.note }}</span>
                  </td>
                  <td class="vault-tax__num g-num">{{ g.events }}</td>
                  <td class="vault-tax__num vault-tax__wide g-mono t-body-sm">{{ g.amount }}</td>
                  <td class="vault-tax__num g-num" :class="g.tone">{{ g.value }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="vault-tax__aside">
            <dl class="glass-tier vault-tax__coverage" data-test="vault-tax-coverage">
              <div class="vault-tax__card-head">
                <h3 class="t-body vault-tax__strong">{{ $t('gerovault.tax.coverage.title') }}</h3>
                <span class="t-caption">{{ $t('gerovault.tax.coverage.note') }}</span>
              </div>
              <div v-for="c in coverageRows" :key="c.id" class="vault-tax__cov" :data-test="`vault-tax-cov-${c.id}`">
                <dt>{{ c.label }}</dt>
                <dd>
                  <StateChip v-if="c.chip !== undefined" :tone="c.warn ? 'warning' : 'neutral'" class="t-caption g-num">{{ c.chip }}</StateChip>
                  <span class="t-caption">{{ c.text }}</span>
                </dd>
              </div>
            </dl>
            <div class="glass-tier vault-tax__notdone" data-test="vault-tax-not-done">
              <h3 class="t-body vault-tax__strong">{{ $t('gerovault.tax.notDone.title') }}</h3>
              <p class="t-body-sm">{{ $t('gerovault.tax.notDone.body') }}</p>
              <p class="t-caption">{{ $t('gerovault.tax.notDone.never') }}</p>
              <p class="t-caption" data-test="vault-tax-scope">{{ $t('gerovault.tax.notDone.scope') }}</p>
            </div>
          </div>
        </div>

        <!-- The events, newest first; a month's staking rewards are one row here (one each in the file). -->
        <div class="glass-tier vault-tax__events" data-test="vault-tax-events">
          <div class="vault-tax__card-head vault-tax__events-head">
            <h3 class="t-body vault-tax__strong">{{ $t('gerovault.tax.events') }}</h3>
            <div class="vault-tax__filters" role="group" :aria-label="$t('gerovault.tax.filter.label')">
              <button
                v-for="f in TAX_FILTERS"
                :key="f"
                type="button"
                class="t-body-sm vault-tax__filter"
                :class="{ 'vault-tax__filter--on': filter === f }"
                :aria-pressed="filter === f"
                :data-test="`vault-tax-filter-${f}`"
                @click="setFilter(f)"
              >{{ $t(`gerovault.tax.filter.${f}`) }}</button>
            </div>
          </div>
          <p v-if="shownRows.length === 0" class="t-body-sm vault-tax__none" data-test="vault-tax-none">{{ $t('gerovault.tax.filter.none') }}</p>
          <ul class="vault-tax__list">
            <li v-for="row in shownRows" :key="row.key" class="vault-tax__item" data-test="vault-tax-row">
              <button
                type="button"
                class="vault-tax__row"
                :aria-expanded="openKey === row.key"
                :data-test="`vault-tax-row-${row.group}`"
                @click="openKey = openKey === row.key ? null : row.key"
              >
                <span class="vault-tax__when">
                  <span class="t-body-sm g-num vault-tax__strong">{{ row.when }}</span>
                  <span class="t-caption g-num">{{ row.sub }}</span>
                </span>
                <span class="vault-tax__what">
                  <span class="vault-tax__line">
                    <StateChip :tone="row.tone" class="t-caption">{{ $t(`gerovault.tax.group.${row.group}`) }}</StateChip>
                    <span class="t-body-sm vault-tax__title">{{ row.title }}</span>
                  </span>
                  <span v-if="row.note" class="t-caption vault-tax__title">{{ row.note }}</span>
                </span>
                <span class="g-mono t-body-sm vault-tax__amount vault-tax__wide">
                  <span v-for="a in row.amounts" :key="a" class="vault-tax__block">{{ a }}</span>
                </span>
                <span class="g-num t-body-sm vault-tax__num" :class="row.valueTone" data-test="vault-tax-row-value">{{ row.value }}</span>
                <span class="vault-tax__wide"><StateChip :tone="row.priceWarn ? 'warning' : 'neutral'" class="t-caption">{{ $t(`gerovault.tax.price.${row.price}`) }}</StateChip></span>
                <v-icon size="18" class="vault-tax__chevron" :class="{ 'vault-tax__chevron--open': openKey === row.key }" aria-hidden="true">mdi-chevron-right</v-icon>
              </button>
              <div v-if="openKey === row.key" class="vault-tax__detail" data-test="vault-tax-detail">
                <table class="vault-tax__table vault-tax__legs">
                  <thead>
                    <tr class="t-label">
                      <th scope="col">{{ $t('gerovault.tax.leg.direction') }}</th>
                      <th scope="col">{{ $t('gerovault.tax.leg.asset') }}</th>
                      <th scope="col" class="vault-tax__num">{{ $t('gerovault.tax.leg.quantity') }}</th>
                      <th scope="col" class="vault-tax__num vault-tax__wide">{{ $t('gerovault.tax.leg.ada') }}</th>
                      <th scope="col" class="vault-tax__num">{{ $t('gerovault.tax.col.value') }}</th>
                      <th scope="col" class="vault-tax__wide">{{ $t('gerovault.tax.leg.price') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(leg, i) in row.legs" :key="i" data-test="vault-tax-leg">
                      <td><StateChip :tone="leg.direction === 'in' ? 'success' : 'error'" class="t-caption">{{ $t(`gerovault.tax.leg.${leg.direction}`) }}</StateChip></td>
                      <td class="vault-tax__strong">{{ leg.asset }}</td>
                      <td class="vault-tax__num g-mono">{{ leg.quantity }}</td>
                      <td class="vault-tax__num vault-tax__wide g-mono">{{ leg.ada }}</td>
                      <td class="vault-tax__num g-num vault-tax__strong">{{ leg.value }}</td>
                      <td class="vault-tax__wide t-caption">{{ leg.price }}</td>
                    </tr>
                  </tbody>
                </table>
                <dl class="vault-tax__facts t-caption">
                  <div v-if="row.txHash"><dt>{{ $t('gerovault.tax.fact.tx') }}</dt><dd><ExplorerLink type="tx" :id="row.txHash" x-small network="mainnet" /></dd></div>
                  <div><dt>{{ $t('gerovault.tax.fact.id') }}</dt><dd class="g-mono vault-tax__break">{{ row.idText }}</dd></div>
                  <div><dt>{{ $t('gerovault.tax.fact.type') }}</dt><dd class="g-mono">{{ row.typeText }}</dd></div>
                  <div v-if="row.pools"><dt>{{ $t('gerovault.tax.fact.pool') }}</dt><dd class="g-mono vault-tax__break" data-test="vault-tax-pool">{{ row.pools }}</dd></div>
                </dl>
                <p v-for="f in row.flagTexts" :key="f" class="t-caption vault-tax__flag">{{ f }}</p>
              </div>
            </li>
          </ul>
          <div v-if="filteredRows.length > shownRows.length" class="vault-tax__more">
            <GButton tier="tertiary" compact data-test="vault-tax-more" @click="limit += PAGE_ROWS">{{ $t('gerovault.tax.more', { n: Math.min(PAGE_ROWS, filteredRows.length - shownRows.length) }) }}</GButton>
          </div>
        </div>
      </template>

      <p class="t-caption vault-tax__foot">{{ $t('gerovault.tax.foot') }}</p>
    </template>

    <VaultTaxExportDialog
      v-if="exportOpen && summary"
      :is-open="exportOpen"
      :vault-id="record.vaultId"
      :vault-names="readVaultNames"
      :wallet="ownStake ?? ''"
      :label="fileLabel"
      :title-label="`${countryName} ${yearName}`"
      :pages="donePages"
      :summary="summary"
      :save="save"
      @close="exportOpen = false"
    />
  </section>
</template>

<script setup lang="ts">
/**
 * History › Tax (the Tax section of a vault's audit): Nexus's tax-data add-on read through
 * gero-backend's Nexus proxy for this vault (and the mainnet vaults the owner adds), a window by
 * country preset and tax year. What is shown is Nexus's classification and its values at the time,
 * and sums of those values; the wallet never works out a gain or tax due (DECISION 11). Memos and
 * proposal titles come from this device only, and never go into a request or a file.
 */
import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import type { HistoryProposal } from '@/modules/gerovault/history/historyDisplay';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import HistoryViewSwitch, { type HistoryView } from './HistoryViewSwitch.vue';
import VaultTaxExportDialog from './VaultTaxExportDialog.vue';
import type { TaxTransport } from './taxClient';
import { subtractDecimals } from './taxDecimal';
import { endsEarly, eventDay, formatAmountBothWays, formatFiat, formatQuantity, poolIdText, windowDays, windowEnd } from './taxDisplay';
import type { TaxStopReason, TaxWaitReason } from './taxReader';
import { OTHER_COUNTRY, TAX_COUNTRIES, TAX_CURRENCIES, currentTaxYear, defaultCurrency, taxCountry, taxYearName, taxYears } from './taxPresets';
import { TAX_FILTERS, allEvents, assetName, isOneWay, matchesFilter, priceSourceOf, summarize, taxRows, type TaxFilter, type TaxGroup, type TaxGroupSummary, type TaxRow } from './taxSummary';
import { vaultStakeAddress, type TaxVault } from './taxVaults';
import { useVaultTax } from './useVaultTax';

defineOptions({ name: 'VaultTaxPanel' });

const props = withDefaults(defineProps<{
  record: Pick<VaultRecord, 'vaultId' | 'network' | 'name' | 'stakeScriptHash'>;
  /** Other mainnet vaults of this wallet the owner may read together with this one. */
  others?: readonly TaxVault[];
  /** Proposals by transaction (this device's): their memos title the rows. */
  proposals?: ReadonlyMap<string, HistoryProposal>;
  /** Tests hand these in. */
  transport?: TaxTransport;
  now?: () => number;
  debounceMs?: number;
  save?: (bytes: Uint8Array, fileName: string) => void;
}>(), { others: () => [], proposals: () => new Map(), transport: undefined, now: undefined, save: undefined, debounceMs: undefined });
const emit = defineEmits<{ view: [view: HistoryView] }>();

const { t } = useTranslation();
const now = props.now ?? Date.now;
const PAGE_ROWS = 40;
const WAIT_ICON: Readonly<Record<TaxWaitReason, string>> = {
  pending: 'mdi-clock-outline',
  busy: 'mdi-pulse',
  timeout: 'mdi-restore',
  chainNotReady: 'mdi-link-variant-off',
};

// ── The window, remembered on this device (a preference, nothing secret).
const PREFS_KEY = 'gerovault.tax.prefs';
function readPrefs(): { country?: string; currency?: string } {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(PREFS_KEY) ?? '{}') as Record<string, unknown>;
    return {
      ...(typeof raw['country'] === 'string' ? { country: raw['country'] } : {}),
      ...(typeof raw['currency'] === 'string' ? { currency: raw['currency'] } : {}),
    };
  } catch {
    return {};
  }
}
function guessCountry(): string {
  const region = (globalThis.navigator?.language ?? '').split('-')[1]?.toUpperCase();
  return region && taxCountry(region) ? region : OTHER_COUNTRY;
}
const prefs = readPrefs();
const country = ref<string>(prefs.country && (taxCountry(prefs.country) || prefs.country === OTHER_COUNTRY) ? prefs.country : guessCountry());
const currency = ref<string>(prefs.currency && TAX_CURRENCIES.includes(prefs.currency) ? prefs.currency : defaultCurrency(country.value));
/** The last finished tax year: the one a return is about. */
const year = ref<number>(currentTaxYear(country.value, now()) - 1);
const together = ref<string[]>([]);
watch(country, (code, old) => {
  if (currency.value === defaultCurrency(old)) currency.value = defaultCurrency(code);
  const years = taxYears(code, now());
  if (!years.includes(year.value)) year.value = years[Math.min(1, years.length - 1)];
});
watch([country, currency], () => {
  try {
    globalThis.localStorage?.setItem(PREFS_KEY, JSON.stringify({ country: country.value, currency: currency.value }));
  } catch {
    // A preference that is not kept is asked again next time.
  }
});

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(undefined, { type: 'region' });
  } catch {
    return null;
  }
})();
const countryItems = computed(() => [
  ...TAX_COUNTRIES.map(c => ({ title: regionNames?.of(c.code) ?? c.code, value: c.code })).sort((a, b) => a.title.localeCompare(b.title)),
  { title: t('gerovault.tax.countryOther'), value: OTHER_COUNTRY },
]);
const running = computed(() => currentTaxYear(country.value, now()));
const yearItems = computed(() => taxYears(country.value, now()).map(y => ({
  title: y === running.value ? t('gerovault.tax.yearRunning', { year: taxYearName(country.value, y) }) : taxYearName(country.value, y),
  value: y,
})));
const yearName = computed(() => taxYearName(country.value, year.value));
const togetherItems = computed(() => props.others.map(o => ({ title: o.name, value: o.vaultId })));
const vaultName = computed(() => (props.record.name ? displayLabel(props.record.name) : t('gerovault.vault.title')));

// ── The read.
const network = computed(() => props.record.network);
const stakeAddresses = computed<readonly string[]>(() => {
  const own = vaultStakeAddress(props.record);
  if (!own) return [];
  const extra = props.others.filter(o => together.value.includes(o.vaultId)).map(o => o.stakeAddress);
  return [own, ...extra];
});
const tax = useVaultTax({ network, stakeAddresses, country, year, currency, transport: props.transport, now, debounceMs: props.debounceMs });
const ownStake = computed(() => vaultStakeAddress(props.record));
/** The vaults the read covers, this one first, for the file's dialog. */
const readVaultNames = computed(() => [vaultName.value, ...props.others.filter(o => together.value.includes(o.vaultId)).map(o => o.name)]);
const countryName = computed(() => countryItems.value.find(c => c.value === country.value)?.title ?? country.value);
/** The preset in the file name: the country code, or "calendar" for no country. */
const fileLabel = computed(() => `${country.value === OTHER_COUNTRY ? 'calendar' : country.value} ${yearName.value}`);
const state = tax.state;
const reading = computed(() => state.value.kind === 'reading' || state.value.kind === 'waiting');
const donePages = computed(() => (state.value.kind === 'done' ? state.value.pages : []));
const summary = computed(() => summarize(donePages.value));
const canDownload = computed(() => !!summary.value && summary.value.events > 0);
const exportOpen = ref(false);

// A second's clock while waiting, for the countdown.
const clock = ref(now());
let ticker: ReturnType<typeof setInterval> | null = null;
watch(() => state.value.kind, kind => {
  if (kind === 'waiting' && ticker === null) ticker = setInterval(() => { clock.value = now(); }, 1000);
  if (kind !== 'waiting' && ticker !== null) {
    clearInterval(ticker);
    ticker = null;
  }
  clock.value = now();
}, { immediate: true });
if (getCurrentScope()) onScopeDispose(() => { if (ticker !== null) clearInterval(ticker); });
const countdownText = computed(() => {
  const s = state.value;
  if (s.kind !== 'waiting') return '';
  const seconds = Math.max(0, Math.ceil((s.info.until - clock.value) / 1000));
  const left = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return s.info.of === null
    ? t('gerovault.tax.state.retryIn', { left, page: s.pages + 1 })
    : t('gerovault.tax.state.tryOf', { left, n: s.info.attempt, of: s.info.of });
});

function stopKey(reason: TaxStopReason): string {
  return reason === 'pending' || reason === 'busy' || reason === 'timeout' || reason === 'chainNotReady' ? 'stillBusy'
    : reason === 'unavailable' ? 'unavailable' : reason === 'cancelled' ? 'cancelled' : 'failed';
}
const stoppedBody = computed(() => {
  const s = state.value;
  if (s.kind !== 'stopped') return '';
  if (s.reason === 'unavailable') return t('gerovault.tax.stopped.unavailableBody');
  if (s.reason === 'tooLong') return t('gerovault.tax.stopped.tooLongBody');
  return s.pages > 0 ? t('gerovault.tax.stopped.kept', { n: s.pages }) : t('gerovault.tax.stopped.nothingKept');
});

// ── What it shows.
const windowText = computed(() => {
  const s = summary.value;
  if (!s) return '';
  const days = windowDays(s.window);
  const readAt = state.value.kind === 'done' ? new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(state.value.readAt)) : '';
  return t('gerovault.tax.window', { from: days.from, to: days.to, zone: s.window.timezone, currency: s.currency, pages: s.pages, version: s.classifierVersion, read: readAt });
});

const group = (g: TaxGroup): TaxGroupSummary | undefined => summary.value?.groups.find(x => x.group === g);
const fiat = (v: string, signed = false): string => formatFiat(v, summary.value?.currency ?? 'USD', signed);
/** Value that moved both ways (a trade, an internal transfer): each way, unsigned, never netted. */
function bothWays(fiatIn: string, fiatOut: string): string {
  const parts: string[] = [];
  if (Number(fiatIn) !== 0) parts.push(t('gerovault.tax.valueIn', { value: fiat(fiatIn) }));
  if (Number(fiatOut) !== 0) parts.push(t('gerovault.tax.valueOut', { value: fiat(fiatOut) }));
  return parts.join(' · ') || fiat('0');
}

const tiles = computed(() => {
  const s = summary.value;
  if (!s) return [];
  const received = group('received');
  const sent = group('sent');
  const reward = group('reward');
  const rewardAda = reward?.amounts.find(a => a.unit === 'lovelace');
  const counts = s.groups.filter(g => g.group === 'received' || g.group === 'sent' || g.group === 'reward');
  const otherCount = s.events - counts.reduce((n, g) => n + g.events, 0);
  return [
    { id: 'events', label: t('gerovault.tax.tile.events'), value: String(s.events), tone: '',
      caption: t('gerovault.tax.tile.eventsCaption', { received: received?.events ?? 0, sent: sent?.events ?? 0, rewards: reward?.events ?? 0, other: otherCount }) },
    { id: 'received', label: t('gerovault.tax.tile.received'), value: fiat(received?.fiatIn ?? '0', true), tone: received ? 'delta-up' : '',
      caption: t('gerovault.tax.tile.priced', { n: received?.pricedEvents ?? 0, total: received?.events ?? 0 }) },
    { id: 'sent', label: t('gerovault.tax.tile.sent'), value: fiat(subtractDecimals('0', sent?.fiatOut ?? '0'), true), tone: sent ? 'delta-down' : '',
      caption: s.coverage.feesInsideSends ? t('gerovault.tax.tile.pricedFees', { n: sent?.pricedEvents ?? 0, total: sent?.events ?? 0 }) : t('gerovault.tax.tile.priced', { n: sent?.pricedEvents ?? 0, total: sent?.events ?? 0 }) },
    { id: 'rewards', label: t('gerovault.tax.tile.rewards'), value: fiat(reward?.fiatIn ?? '0', true), tone: reward ? 'delta-up' : '',
      caption: t('gerovault.tax.tile.rewardsCaption', { ada: rewardAda ? formatQuantity(rewardAda.inRaw, 6, 2) : '0', n: reward?.events ?? 0 }) },
  ];
});

const nameOf = (a: { unit: string; ticker: string | null }): string => assetName(a);
function amountText(g: { amounts: TaxGroupSummary['amounts'] }, max = 3): string {
  const parts = g.amounts.flatMap(a => formatAmountBothWays(a, nameOf(a)));
  return parts.length > max ? `${parts.slice(0, max).join(' · ')} · ${t('gerovault.tax.moreAssets', { n: parts.length - max })}` : parts.join(' · ') || '—';
}
const typeRows = computed(() => (summary.value?.groups ?? []).map(g => {
  const net = subtractDecimals(g.fiatIn, g.fiatOut);
  const note = g.group === 'withdrawal' ? t('gerovault.tax.note.withdrawal')
    : g.group === 'sent' && summary.value?.coverage.feesInsideSends ? t('gerovault.tax.note.feesInside', { n: g.pricedEvents, total: g.events })
      : t('gerovault.tax.tile.priced', { n: g.pricedEvents, total: g.events });
  return {
    group: g.group,
    events: g.events,
    note,
    amount: amountText(g),
    value: !g.valued ? t('gerovault.tax.notValued') : isOneWay(g.group) ? fiat(net, true) : bothWays(g.fiatIn, g.fiatOut),
    tone: !g.valued || !isOneWay(g.group) ? '' : Number(net) > 0 ? 'delta-up' : Number(net) < 0 ? 'delta-down' : '',
  };
}));

const coverageRows = computed(() => {
  const c = summary.value?.coverage;
  if (!c) return [];
  const rows: { id: string; label: string; chip?: string; warn?: boolean; text: string }[] = [
    { id: 'priced', label: t('gerovault.tax.coverage.priced'), text: t('gerovault.tax.coverage.ofTotal', { n: c.pricedLegs, total: c.legs }) },
    { id: 'noPrice', label: t('gerovault.tax.coverage.noPrice'), chip: String(c.noPriceLegs), warn: c.noPriceLegs > 0, text: c.noPriceLegs > 0 ? t('gerovault.tax.coverage.noPriceAssets', { assets: c.noPriceAssets.join(', ') }) : '' },
    { id: 'stale', label: t('gerovault.tax.coverage.stale'), chip: String(c.staleLegs), text: c.staleAssets.join(', ') },
    { id: 'unclassified', label: t('gerovault.tax.coverage.unclassified'), chip: String(c.unclassified), warn: c.unclassified > 0, text: '' },
  ];
  if (c.flagged > 0) rows.push({ id: 'flagged', label: t('gerovault.tax.coverage.flagged'), chip: String(c.flagged), warn: true, text: '' });
  if (c.feesInsideSends) rows.push({ id: 'fees', label: t('gerovault.tax.coverage.fees'), text: t('gerovault.tax.coverage.feesInside') });
  return rows;
});

// ── The list.
const filter = ref<TaxFilter>('all');
const limit = ref(PAGE_ROWS);
const openKey = ref<string | null>(null);
function setFilter(f: TaxFilter): void {
  filter.value = f;
  limit.value = PAGE_ROWS;
}
watch(summary, () => {
  limit.value = PAGE_ROWS;
  openKey.value = null;
});
const vaultNames = computed(() => {
  const own = vaultStakeAddress(props.record);
  const map = new Map<string, string>(props.others.map(o => [o.stakeAddress, o.name]));
  if (own) map.set(own, vaultName.value);
  return map;
});
const rows = computed(() => (summary.value ? taxRows(allEvents(donePages.value), summary.value.window.timezone) : []));
const filteredRows = computed(() => rows.value.filter(r => matchesFilter(r, filter.value)));

const TONE: Partial<Record<TaxGroup, 'success' | 'error' | 'warning'>> = { received: 'success', reward: 'success', refund: 'success', sent: 'error', unclassified: 'warning', other: 'warning' };
const KNOWN_FLAGS = new Set(['MULTI_TOKEN_TX', 'SHARED_FEE_TX', 'LIKELY_SWAP_UNCLASSIFIED', 'UNLINKED_ORDER', 'UNCLASSIFIED']);

function rowView(row: TaxRow) {
  const tz = summary.value?.window.timezone ?? 'UTC';
  const day = eventDay(row.blockTimeUnix, tz);
  const memo = row.txHash ? props.proposals.get(row.txHash)?.memo : undefined;
  const parts = row.amounts.flatMap(a => formatAmountBothWays(a, nameOf(a)));
  const title = memo ? displayLabel(memo)
    : row.rewardCount > 0 ? t('gerovault.tax.row.rewards', { from: row.firstEpoch ?? '', to: row.lastEpoch ?? '', n: row.rewardCount })
      : parts.map(p => p.replace(/^[+−]/, '')).join(', ');
  const notes: string[] = [];
  if (stakeAddresses.value.length > 1) notes.push(vaultNames.value.get(row.wallet) ?? '');
  if (row.group === 'sent' && summary.value?.coverage.feesInsideSends) notes.push(t('gerovault.tax.row.feeInside'));
  if (row.group === 'withdrawal') notes.push(t('gerovault.tax.note.withdrawal'));
  if (row.group === 'unclassified' || row.group === 'other') notes.push(t('gerovault.tax.row.check'));
  if (row.rewardCount > 1) notes.push(t('gerovault.tax.row.rewardsGrouped'));
  if (row.partlyPriced && row.value !== null) notes.push(t('gerovault.tax.row.partlyPriced'));
  return {
    key: row.key,
    group: row.group,
    tone: (TONE[row.group] ?? 'neutral') as 'success' | 'error' | 'warning' | 'neutral',
    when: row.rewardCount > 0 ? day.month : day.day,
    sub: row.rewardCount > 0 ? t('gerovault.tax.row.epochs', { n: row.rewardCount }) : day.time,
    title,
    note: notes.filter(Boolean).join(' · '),
    amounts: parts.length > 2 ? [...parts.slice(0, 2), t('gerovault.tax.moreAssets', { n: parts.length - 2 })] : parts,
    value: row.group === 'withdrawal' ? '—' : row.value === null ? t('gerovault.tax.noValue') : isOneWay(row.group) ? fiat(row.value, true) : bothWays(row.fiatIn, row.fiatOut),
    valueTone: row.value === null || row.group === 'withdrawal' ? 'vault-tax__dim' : !isOneWay(row.group) ? '' : Number(row.value) > 0 ? 'delta-up' : Number(row.value) < 0 ? 'delta-down' : '',
    pools: [...new Set(row.pools.map(poolIdText))].join(', '),
    price: row.price,
    priceWarn: row.price === 'none' || row.price === 'stale',
    txHash: row.txHash,
    idText: row.ids.length > 1 ? t('gerovault.tax.fact.ids', { first: row.ids[0], n: row.ids.length }) : row.ids[0],
    typeText: row.rewardCount > 1 ? `${row.type} × ${row.rewardCount}` : row.type,
    flagTexts: row.flags.map(f => (KNOWN_FLAGS.has(f) ? t(`gerovault.tax.flag.${f}`) : t('gerovault.tax.flag.other', { code: f }))),
    legs: row.legs.map(leg => ({
      direction: leg.direction,
      asset: nameOf(leg),
      quantity: formatQuantity(BigInt(leg.quantityRaw), leg.unit === 'lovelace' ? 6 : leg.decimals, leg.unit === 'lovelace' ? 2 : 0),
      ada: leg.valueAda === null ? '—' : formatQuantity(adaUnits(leg.valueAda), 6, 2),
      value: leg.valueFiat === null ? '—' : fiat(leg.valueFiat),
      price: t(`gerovault.tax.price.${priceSourceOf(leg)}`),
    })),
  };
}
/** An exact ADA decimal string as lovelace, for `formatQuantity`. */
function adaUnits(value: string): bigint {
  const [whole, frac = ''] = value.split('.');
  return BigInt(whole) * 1_000_000n + BigInt(frac.slice(0, 6).padEnd(6, '0'));
}
const shownRows = computed(() => filteredRows.value.slice(0, limit.value).map(rowView));

</script>

<style scoped>
.vault-tax {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  min-width: 0;
  container-type: inline-size;
}
.vault-tax h2,
.vault-tax h3,
.vault-tax p {
  margin: 0;
}
.vault-tax__top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
  min-height: var(--g-row-h-table);
}
.vault-tax__head,
.vault-tax__notax,
.vault-tax__actions,
.vault-tax__line {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-width: 0;
}
.vault-tax__head {
  gap: var(--g-s-4);
  flex-wrap: wrap;
}
.vault-tax__pill {
  display: inline-flex;
  align-items: center;
  padding: var(--g-s-1) var(--g-s-3);
  border-radius: var(--g-r-chip);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
}
.vault-tax__strong {
  color: var(--g-text-1);
  font-weight: 500;
}
.vault-tax__dim {
  color: var(--g-text-3);
}
.vault-tax__block {
  display: block;
}
.vault-tax__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-3);
}
.vault-tax__control {
  flex: 1 1 180px;
  min-width: 0;
}
.vault-tax__control--narrow {
  flex: 0 1 120px;
}
.vault-tax__grow {
  flex: 1 1 0;
}
.vault-tax__window {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
  margin-top: calc(-1 * var(--g-s-2));
}
.vault-tax__tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--g-s-3);
}
.vault-tax__tile {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-4);
  min-width: 0;
}
.vault-tax__tile-skeleton {
  height: 88px;
  border-radius: var(--g-r-card);
}
.vault-tax__row-skeleton {
  height: var(--g-row-h-panel);
  border-radius: var(--g-r-control);
}
.vault-tax__loading {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.vault-tax__progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.vault-tax__state {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
  padding: var(--g-s-5);
}
.vault-tax__stopped {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.vault-tax__note-body {
  display: block;
  color: var(--g-text-2);
}
.vault-tax__split {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-4);
  align-items: flex-start;
}
.vault-tax__types {
  flex: 2 1 480px;
  min-width: 0;
  padding: var(--g-s-2) 0;
  overflow-x: auto;
}
.vault-tax__aside {
  flex: 1 1 280px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}
.vault-tax__card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-4);
}
/* Table rows are solid by design: the card carries the material. */
.vault-tax__table {
  width: 100%;
  border-collapse: collapse;
}
.vault-tax__table th {
  text-align: left;
  font-weight: inherit;
  padding: var(--g-s-2) var(--g-s-4);
  border-bottom: 1px solid var(--g-hairline-1);
}
.vault-tax__table td {
  padding: var(--g-s-2) var(--g-s-4);
  vertical-align: middle;
  color: var(--g-text-2);
}
.vault-tax__table tbody tr + tr td {
  border-top: 1px solid var(--g-hairline-1);
}
.vault-tax__table .vault-tax__num {
  text-align: right;
}
.vault-tax__num {
  text-align: right;
}
.vault-tax__coverage {
  margin: 0;
  padding: var(--g-s-1) 0 var(--g-s-2);
}
.vault-tax__cov {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-4);
}
.vault-tax__cov + .vault-tax__cov {
  border-top: 1px solid var(--g-hairline-1);
}
.vault-tax__cov dt {
  color: var(--g-text-2);
}
.vault-tax__cov dd {
  margin: 0;
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  text-align: right;
}
.vault-tax__notdone {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-4);
}
.vault-tax__events {
  padding: var(--g-s-2) 0;
}
.vault-tax__events-head {
  flex-wrap: wrap;
}
/* A control, so a solid fill (no glass), as History's filters. */
.vault-tax__filters {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: var(--g-s-1);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.vault-tax__filter {
  padding: var(--g-s-1) var(--g-s-3);
  border: 0;
  border-radius: var(--g-r-chip);
  background: transparent;
  color: var(--g-text-2);
  cursor: pointer;
}
.vault-tax__filter--on {
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
  color: var(--g-accent);
}
.vault-tax__none {
  padding: var(--g-s-3) var(--g-s-4);
  color: var(--g-text-3);
}
.vault-tax__list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.vault-tax__item + .vault-tax__item {
  border-top: 1px solid var(--g-hairline-1);
}
.vault-tax__row {
  display: grid;
  grid-template-columns: 112px minmax(0, 2.2fr) minmax(0, 1.6fr) 128px 112px 24px;
  gap: var(--g-s-3);
  align-items: center;
  width: 100%;
  min-height: var(--g-row-h-panel);
  padding: var(--g-s-2) var(--g-s-4);
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  font: inherit;
}
.vault-tax__row:hover {
  background: var(--g-hairline-1);
}
.vault-tax__when,
.vault-tax__what {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.vault-tax__title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--g-text-1);
}
.vault-tax__what .t-caption.vault-tax__title {
  color: var(--g-text-3);
}
.vault-tax__amount {
  color: var(--g-text-1);
  min-width: 0;
}
.vault-tax__chevron {
  color: var(--g-text-3);
  transition: transform var(--g-dur-fast) var(--g-ease);
}
.vault-tax__chevron--open {
  transform: rotate(90deg);
}
/* A code-like inset inside the card: solid for legibility of the figures. */
.vault-tax__detail {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  margin: 0 var(--g-s-4) var(--g-s-3);
  padding: var(--g-s-3) 0;
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-1);
  background: var(--g-surface);
  overflow-x: auto;
}
.vault-tax__facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2) var(--g-s-5);
  margin: 0;
  padding: 0 var(--g-s-4);
}
.vault-tax__facts > div {
  display: flex;
  gap: var(--g-s-1);
  align-items: center;
  min-width: 0;
}
.vault-tax__facts dt {
  color: var(--g-text-3);
}
.vault-tax__facts dd {
  margin: 0;
  color: var(--g-text-2);
}
.vault-tax__break {
  overflow-wrap: anywhere;
}
.vault-tax__flag {
  padding: 0 var(--g-s-4);
  color: var(--g-warning);
}
.vault-tax__more {
  display: flex;
  justify-content: center;
  padding: var(--g-s-2) var(--g-s-4) 0;
  border-top: 1px solid var(--g-hairline-1);
}
.vault-tax__foot {
  color: var(--g-text-3);
}
@container (max-width: 760px) {
  .vault-tax__tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .vault-tax__row {
    grid-template-columns: 88px minmax(0, 1fr) 104px 24px;
  }
  .vault-tax__wide {
    display: none;
  }
}
</style>
