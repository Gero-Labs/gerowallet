<template>
  <!-- History › Tax, as the design canvas "GeroVault — Tax section design" draws it: the window,
       what Nexus's events add up to by type, its coverage, and the events. Nexus labels and values
       each event; nothing here is a gain or tax due (DECISION 11). -->
  <section class="tax-panel glass-panel table-frost" data-test="tax-panel" :aria-busy="reading ? 'true' : 'false'">
    <div class="tax-panel__top">
      <div class="tax-panel__head">
        <h2 class="t-heading">{{ $t(subject === 'vault' ? 'gerovault.tabs.history' : 'transactions.history') }}</h2>
        <HistoryViewSwitch :model-value="'tax'" @update:model-value="emit('view', $event)" />
      </div>
      <div class="tax-panel__notax">
        <span class="t-body-sm tax-panel__pill">{{ $t('tax.notAdvice') }}</span>
        <InfoTooltip :label="$t('tax.notAdvice')" :text="$t('tax.notAdviceAbout')" />
      </div>
    </div>

    <!-- Off mainnet there is nothing to ask. -->
    <div v-if="state.kind === 'mainnetOnly'" class="glass-tier tax-panel__state" data-test="tax-mainnet-only">
      <v-icon size="24" color="var(--g-text-3)" aria-hidden="true">mdi-web</v-icon>
      <h3 class="t-body tax-panel__strong">{{ $t('tax.state.mainnetOnly.title') }}</h3>
      <p class="t-body-sm">{{ $t(`tax.${subject}.state.mainnetOnly.body`) }}</p>
      <GButton tier="secondary" compact data-test="tax-open-ledger" @click="emit('view', 'ledger')">{{ $t('tax.state.mainnetOnly.action') }}</GButton>
    </div>

    <template v-else>
      <!-- The window: country, year, currency, the vaults read together, and the file. -->
      <div class="tax-panel__controls" data-test="tax-controls">
        <v-select
          v-model="country"
          :items="countryItems"
          item-title="title"
          item-value="value"
          :label="$t('tax.country')"
          density="compact"
          variant="outlined"
          hide-details
          attach
          class="tax-panel__control"
          data-test="tax-country"
        />
        <v-select
          v-model="year"
          :items="yearItems"
          item-title="title"
          item-value="value"
          :label="$t('tax.year')"
          density="compact"
          variant="outlined"
          hide-details
          attach
          class="tax-panel__control"
          data-test="tax-year"
        />
        <v-select
          v-model="currency"
          :items="TAX_CURRENCIES"
          :label="$t('tax.currency')"
          density="compact"
          variant="outlined"
          hide-details
          attach
          class="tax-panel__control tax-panel__control--narrow"
          data-test="tax-currency"
        />
        <v-select
          v-if="others.length > 0"
          v-model="together"
          :items="togetherItems"
          item-title="title"
          item-value="value"
          :label="$t('tax.together')"
          :placeholder="$t(`tax.${subject}.togetherNone`)"
          persistent-placeholder
          multiple
          density="compact"
          variant="outlined"
          hide-details
          attach
          class="tax-panel__control"
          data-test="tax-together"
        />
        <span class="tax-panel__grow" aria-hidden="true"></span>
        <GButton tier="secondary" :disabled="!canDownload" data-test="tax-download" @click="exportOpen = true">
          <v-icon size="16" aria-hidden="true">mdi-download</v-icon>{{ $t('tax.download') }}
        </GButton>
      </div>

      <p v-if="togetherHint" class="t-caption tax-panel__hint" data-test="tax-together-hint">{{ togetherHint }}</p>

      <div v-if="summary" class="tax-panel__window">
        <p class="t-caption" data-test="tax-window">{{ windowText }}</p>
        <GButton tier="tertiary" compact data-test="tax-reload" @click="tax.reload()">{{ $t('tax.readAgain') }}</GButton>
      </div>
      <GNote v-if="summary && endsEarly(summary.window)" tone="warning" role="status" data-test="tax-ends-early">
        {{ $t('tax.endsEarly', { year: yearName, end: windowEnd(summary.window) }) }}
      </GNote>

      <!-- Reading: holds the room the tiles and first rows take. -->
      <div v-if="state.kind === 'reading'" class="tax-panel__loading" data-test="tax-reading">
        <div class="tax-panel__tiles">
          <div v-for="n in 4" :key="n" class="g-skeleton tax-panel__tile-skeleton"></div>
        </div>
        <div v-for="n in 3" :key="n" class="g-skeleton tax-panel__row-skeleton"></div>
        <div class="tax-panel__progress" role="status">
          <span class="t-caption g-num">{{ $t('tax.state.reading', { page: state.pages + 1, events: state.events }) }}</span>
          <GButton tier="secondary" compact data-test="tax-stop" @click="tax.stop()">{{ $t('tax.stop') }}</GButton>
        </div>
      </div>

      <!-- Waiting before the next try. -->
      <div v-else-if="state.kind === 'waiting'" class="glass-tier tax-panel__state" :data-test="`tax-waiting-${state.info.reason}`">
        <v-icon size="24" :color="state.info.reason === 'pending' ? 'var(--g-warning)' : 'var(--g-text-2)'" aria-hidden="true">{{ WAIT_ICON[state.info.reason] }}</v-icon>
        <h3 class="t-body tax-panel__strong">{{ $t(`tax.state.${state.info.reason}.title`) }}</h3>
        <p class="t-body-sm" data-test="tax-waiting-body">{{ $t(waitBodyKey(state.info.reason)) }}</p>
        <p class="t-caption g-num" role="status" data-test="tax-countdown">{{ countdownText }}</p>
        <div class="tax-panel__actions">
          <GButton tier="secondary" compact data-test="tax-try-now" @click="tax.tryNow()">{{ $t('tax.tryNow') }}</GButton>
          <GButton tier="tertiary" compact @click="tax.stop()">{{ $t('tax.stop') }}</GButton>
        </div>
      </div>

      <!-- Stopped: why, what was kept, and a way on. -->
      <div v-else-if="state.kind === 'stopped'" class="tax-panel__stopped" :data-test="`tax-stopped-${state.reason}`">
        <GNote :tone="state.reason === 'cancelled' ? 'warning' : 'error'" role="alert">
          <strong>{{ $t(`tax.stopped.${stopKey(state.reason)}`) }}</strong>
          <span class="tax-panel__note-body">{{ stoppedBody }}</span>
        </GNote>
        <div v-if="state.reason !== 'unavailable' && state.reason !== 'tooLong'" class="tax-panel__actions">
          <GButton tier="secondary" compact data-test="tax-try-again" @click="tax.tryAgain()">{{ $t('tax.tryAgain') }}</GButton>
        </div>
      </div>

      <!-- An account's year is read only for whoever proves its stake key; the host draws how. -->
      <div v-else-if="state.kind === 'needsProof'" class="glass-tier tax-panel__state" data-test="tax-needs-proof">
        <v-icon size="24" color="var(--g-text-2)" aria-hidden="true">mdi-key-outline</v-icon>
        <h3 class="t-body tax-panel__strong">{{ $t('tax.proof.title') }}</h3>
        <p class="t-body-sm">{{ $t('tax.proof.body') }}</p>
        <slot name="proof" :stake-addresses="state.stakeAddresses" />
      </div>

      <EmptyState
        v-else-if="summary && summary.events === 0"
        icon="mdi-calendar-blank-outline"
        :message="$t(`tax.${subject}.state.empty`, { year: yearName })"
        data-test="tax-empty"
      />

      <template v-else-if="summary">
        <!-- Sums of Nexus's values at the time; never gains. -->
        <div class="tax-panel__tiles" data-test="tax-tiles">
          <div v-for="tile in tiles" :key="tile.id" class="glass-tier tax-panel__tile" :data-test="`tax-tile-${tile.id}`">
            <span class="t-label">{{ tile.label }}</span>
            <span class="t-heading g-num" :class="tile.tone">{{ tile.value }}</span>
            <span class="t-caption g-num">{{ tile.caption }}</span>
          </div>
        </div>

        <div class="tax-panel__split">
          <div class="glass-tier tax-panel__types" data-test="tax-types">
            <div class="tax-panel__card-head">
              <h3 class="t-body tax-panel__strong">{{ $t('tax.byType') }}</h3>
              <span class="t-caption">{{ $t('tax.byTypeNote') }}</span>
            </div>
            <table class="tax-panel__table">
              <thead>
                <tr class="t-label">
                  <th scope="col">{{ $t('tax.col.type') }}</th>
                  <th scope="col" class="tax-panel__num">{{ $t('tax.col.events') }}</th>
                  <th scope="col" class="tax-panel__num tax-panel__wide">{{ $t('tax.col.amount') }}</th>
                  <th scope="col" class="tax-panel__num">{{ $t('tax.col.value') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="g in typeRows" :key="g.group" :data-test="`tax-type-${g.group}`">
                  <td>
                    <span class="tax-panel__strong">{{ $t(`tax.group.${g.group}`) }}</span>
                    <span class="t-caption tax-panel__block">{{ g.note }}</span>
                  </td>
                  <td class="tax-panel__num g-num">{{ g.events }}</td>
                  <td class="tax-panel__num tax-panel__wide g-mono t-body-sm">{{ g.amount }}</td>
                  <td class="tax-panel__num g-num" :class="g.tone">{{ g.value }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="tax-panel__aside">
            <dl class="glass-tier tax-panel__coverage" data-test="tax-coverage">
              <div class="tax-panel__card-head">
                <h3 class="t-body tax-panel__strong">{{ $t('tax.coverage.title') }}</h3>
                <span class="t-caption">{{ $t('tax.coverage.note') }}</span>
              </div>
              <div v-for="c in coverageRows" :key="c.id" class="tax-panel__cov" :data-test="`tax-cov-${c.id}`">
                <dt>{{ c.label }}</dt>
                <dd>
                  <StateChip v-if="c.chip !== undefined" :tone="c.warn ? 'warning' : 'neutral'" class="t-caption g-num">{{ c.chip }}</StateChip>
                  <span class="t-caption">{{ c.text }}</span>
                </dd>
              </div>
            </dl>
            <div class="glass-tier tax-panel__notdone" data-test="tax-not-done">
              <h3 class="t-body tax-panel__strong">{{ $t('tax.notDone.title') }}</h3>
              <p class="t-body-sm">{{ $t('tax.notDone.body') }}</p>
              <p class="t-caption">{{ $t('tax.notDone.never') }}</p>
              <p class="t-caption" data-test="tax-scope">{{ $t(`tax.${subject}.notDone.scope`) }}</p>
            </div>
          </div>
        </div>

        <!-- The events, newest first; a month's staking rewards are one row here (one each in the file). -->
        <div class="glass-tier tax-panel__events" data-test="tax-events">
          <div class="tax-panel__card-head tax-panel__events-head">
            <h3 class="t-body tax-panel__strong">{{ $t('tax.events') }}</h3>
            <div class="tax-panel__filters" role="group" :aria-label="$t('tax.filter.label')">
              <button
                v-for="f in TAX_FILTERS"
                :key="f"
                type="button"
                class="t-body-sm tax-panel__filter"
                :class="{ 'tax-panel__filter--on': filter === f }"
                :aria-pressed="filter === f"
                :data-test="`tax-filter-${f}`"
                @click="setFilter(f)"
              >{{ $t(`tax.filter.${f}`) }}</button>
            </div>
          </div>
          <p v-if="shownRows.length === 0" class="t-body-sm tax-panel__none" data-test="tax-none">{{ $t('tax.filter.none') }}</p>
          <ul class="tax-panel__list">
            <li v-for="row in shownRows" :key="row.key" class="tax-panel__item" data-test="tax-row">
              <button
                type="button"
                class="tax-panel__row"
                :aria-expanded="openKey === row.key"
                :data-test="`tax-row-${row.group}`"
                @click="openKey = openKey === row.key ? null : row.key"
              >
                <span class="tax-panel__when">
                  <span class="t-body-sm g-num tax-panel__strong">{{ row.when }}</span>
                  <span class="t-caption g-num">{{ row.sub }}</span>
                </span>
                <span class="tax-panel__what">
                  <span class="tax-panel__line">
                    <StateChip :tone="row.tone" class="t-caption">{{ $t(`tax.group.${row.group}`) }}</StateChip>
                    <span class="t-body-sm tax-panel__title">{{ row.title }}</span>
                  </span>
                  <span v-if="row.note" class="t-caption tax-panel__title">{{ row.note }}</span>
                  <span v-if="row.metadataPreview" class="t-caption tax-panel__title" data-test="tax-metadata-preview">
                    <v-icon size="14" aria-hidden="true">mdi-tag-outline</v-icon>
                    {{ row.metadataPreview }}
                  </span>
                </span>
                <span class="g-mono t-body-sm tax-panel__amount tax-panel__wide">
                  <span v-for="a in row.amounts" :key="a" class="tax-panel__block">{{ a }}</span>
                </span>
                <span class="g-num t-body-sm tax-panel__num" :class="row.valueTone" data-test="tax-row-value">{{ row.value }}</span>
                <span class="tax-panel__wide"><StateChip :tone="row.priceWarn ? 'warning' : 'neutral'" class="t-caption">{{ $t(`tax.price.${row.price}`) }}</StateChip></span>
                <v-icon size="18" class="tax-panel__chevron" :class="{ 'tax-panel__chevron--open': openKey === row.key }" aria-hidden="true">mdi-chevron-right</v-icon>
              </button>
              <div v-if="openKey === row.key" class="tax-panel__detail" data-test="tax-detail">
                <table class="tax-panel__table tax-panel__legs">
                  <thead>
                    <tr class="t-label">
                      <th scope="col">{{ $t('tax.leg.direction') }}</th>
                      <th scope="col">{{ $t('tax.leg.asset') }}</th>
                      <th scope="col" class="tax-panel__num">{{ $t('tax.leg.quantity') }}</th>
                      <th scope="col" class="tax-panel__num tax-panel__wide">{{ $t('tax.leg.ada') }}</th>
                      <th scope="col" class="tax-panel__num">{{ $t('tax.col.value') }}</th>
                      <th scope="col" class="tax-panel__wide">{{ $t('tax.leg.price') }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(leg, i) in row.legs" :key="i" data-test="tax-leg">
                      <td><StateChip :tone="leg.direction === 'in' ? 'success' : 'error'" class="t-caption">{{ $t(`tax.leg.${leg.direction}`) }}</StateChip></td>
                      <td class="tax-panel__strong">{{ leg.asset }}</td>
                      <td class="tax-panel__num g-mono">{{ leg.quantity }}</td>
                      <td class="tax-panel__num tax-panel__wide g-mono">{{ leg.ada }}</td>
                      <td class="tax-panel__num g-num tax-panel__strong">{{ leg.value }}</td>
                      <td class="tax-panel__wide t-caption">{{ leg.price }}</td>
                    </tr>
                  </tbody>
                </table>
                <dl class="tax-panel__facts t-caption">
                  <div v-if="row.txHash"><dt>{{ $t('tax.fact.tx') }}</dt><dd><ExplorerLink type="tx" :id="row.txHash" x-small network="mainnet" /></dd></div>
                  <div><dt>{{ $t('tax.fact.id') }}</dt><dd class="g-mono tax-panel__break">{{ row.idText }}</dd></div>
                  <div><dt>{{ $t('tax.fact.type') }}</dt><dd class="g-mono">{{ row.typeText }}</dd></div>
                  <div v-if="row.pools"><dt>{{ $t('tax.fact.pool') }}</dt><dd class="g-mono tax-panel__break" data-test="tax-pool">{{ row.pools }}</dd></div>
                </dl>
                <p v-for="f in row.flagTexts" :key="f" class="t-caption tax-panel__flag">{{ f }}</p>
                <PublicMessage :lines="row.publicMessage" />
                <div v-if="row.vaultTx" class="tax-panel__metadata" data-test="tax-metadata">
                  <p v-if="row.memo" class="t-body-sm">{{ $t('gerovault.proposals.memoLabel') }} · {{ displayLabel(row.memo) }}</p>
                  <p v-if="row.reference" class="t-caption">{{ $t('gerovault.notes.reference', { reference: displayLabel(row.reference) }) }}</p>
                  <slot name="transaction" :tx-hash="row.vaultTx" />
                </div>
              </div>
            </li>
          </ul>
          <div v-if="filteredRows.length > shownRows.length" class="tax-panel__more">
            <GButton tier="tertiary" compact data-test="tax-more" @click="limit += PAGE_ROWS">{{ $t('tax.more', { n: Math.min(PAGE_ROWS, filteredRows.length - shownRows.length) }) }}</GButton>
          </div>
        </div>
      </template>

      <p class="t-caption tax-panel__foot">{{ $t(`tax.${subject}.foot`) }}</p>
    </template>

    <TaxExportDialog
      v-if="exportOpen && summary"
      :is-open="exportOpen"
      :subject="subject"
      :file-id="fileId"
      :names="readNames"
      :wallet="ownStake ?? ''"
      :label="fileLabel"
      :title-label="`${countryName} ${yearName}`"
      :pages="donePages"
      :summary="summary"
      :metadata="metadata"
      :save="save"
      @close="exportOpen = false"
    />
  </section>
</template>

<script setup lang="ts">
/**
 * History › Tax (the Tax section of a vault's audit, or of an account's History): Nexus's tax-data
 * add-on read through gero-backend's Nexus proxy for this wallet (and the mainnet wallets the owner
 * adds), a window by country preset and tax year. What is shown is Nexus's classification and its
 * values at the time, and sums of those values; the wallet never works out a gain or tax due
 * (DECISION 11). Vault metadata is joined locally, outside the request and the shared page cache.
 */
import { computed, getCurrentScope, onScopeDispose, ref, watch } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import EmptyState from '@/shared/components/feedback/EmptyState.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { metadataPreview } from '@/modules/gerovault/history/transactionMetadata';
import PublicMessage from '@/shared/components/PublicMessage.vue';
import StateChip from '@/modules/gerovault/proposals/StateChip.vue';
import HistoryViewSwitch, { type HistoryView } from './HistoryViewSwitch.vue';
import TaxExportDialog from './TaxExportDialog.vue';
import type { TaxTransport } from './taxClient';
import { taxMetadataFor, type TaxMetadata } from './taxCsv';
import { subtractDecimals } from './taxDecimal';
import { adaLovelace, endsEarly, eventDay, formatAmountBothWays, formatFiat, formatQuantity, poolIdText, windowDays, windowEnd } from './taxDisplay';
import type { TaxStopReason, TaxWaitReason } from './taxReader';
import { OTHER_COUNTRY, TAX_COUNTRIES, TAX_CURRENCIES, currentTaxYear, defaultCurrency, taxCountry, taxYearName, taxYears } from './taxPresets';
import { TAX_FILTERS, allEvents, assetName, isOneWay, matchesFilter, priceSourceOf, summarize, taxRows, type TaxFilter, type TaxGroup, type TaxGroupSummary, type TaxRow } from './taxSummary';
import type { TaxOwnWallet, TaxSubject, TaxWallet } from './taxWallets';
import { useTax } from './useTax';

defineOptions({ name: 'TaxPanel' });

const props = withDefaults(defineProps<{
  /** A vault's History or an account's: the copy and the file name follow it. */
  subject: TaxSubject;
  /** The wallet on screen. */
  wallet: TaxOwnWallet;
  /** Other mainnet wallets the owner may read together with this one. */
  others?: readonly TaxWallet[];
  /** Public messages for the selected account or vault, plus this vault's owner notes. */
  metadata?: TaxMetadata;
  /** A line under the window, about wallets not offered to read together yet. */
  togetherHint?: string;
  /** Tests hand these in. */
  transport?: TaxTransport;
  now?: () => number;
  debounceMs?: number;
  save?: (bytes: Uint8Array, fileName: string) => void;
}>(), { others: () => [], metadata: undefined, togetherHint: undefined, transport: undefined, now: undefined, save: undefined, debounceMs: undefined });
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
const PREFS_KEY = 'tax.prefs';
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
  { title: t('tax.countryOther'), value: OTHER_COUNTRY },
]);
const running = computed(() => currentTaxYear(country.value, now()));
const yearItems = computed(() => taxYears(country.value, now()).map(y => ({
  title: y === running.value ? t('tax.yearRunning', { year: taxYearName(country.value, y) }) : taxYearName(country.value, y),
  value: y,
})));
const yearName = computed(() => taxYearName(country.value, year.value));
const togetherItems = computed(() => props.others.map(o => ({ title: o.name, value: o.id })));

// ── The read.
const network = computed(() => props.wallet.network);
const stakeAddresses = computed<readonly string[]>(() => {
  const own = props.wallet.stakeAddress;
  if (!own) return [];
  const extra = props.others.filter(o => together.value.includes(o.id)).map(o => o.stakeAddress);
  return [own, ...extra];
});
const tax = useTax({ network, stakeAddresses, country, year, currency, transport: props.transport, now, debounceMs: props.debounceMs });
const ownStake = computed(() => props.wallet.stakeAddress);
/** The wallets the read covers, this one first, for the file's dialog. */
const readNames = computed(() => [props.wallet.name, ...props.others.filter(o => together.value.includes(o.id)).map(o => o.name)]);
/** The file name's id: a vault's id, or the end of an account's stake address. */
const fileId = computed(() => (props.subject === 'vault' ? props.wallet.id : (props.wallet.stakeAddress ?? '').slice(-8)));
const countryName = computed(() => countryItems.value.find(c => c.value === country.value)?.title ?? country.value);
/** The preset in the file name: the country code, or "calendar" for no country. */
const fileLabel = computed(() => `${country.value === OTHER_COUNTRY ? 'calendar' : country.value} ${yearName.value}`);
const state = tax.state;
const reading = computed(() => state.value.kind === 'reading' || state.value.kind === 'waiting');
const donePages = computed(() => (state.value.kind === 'done' ? state.value.pages : []));
const summary = computed(() => summarize(donePages.value));
/**
 * A vault's fees sit inside its sends (Nexus records a fee only for key-locked inputs). An account
 * spends key-locked inputs, so a send of its with no fee event is one someone else paid the fee of.
 */
const feesInside = computed(() => props.subject === 'vault' && !!summary.value?.coverage.feesInsideSends);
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
    ? t('tax.state.retryIn', { left, page: s.pages + 1 })
    : t('tax.state.tryOf', { left, n: s.info.attempt, of: s.info.of });
});

/** A wait's explanation; the chain one names the vault or the account, so it is the subject's own. */
function waitBodyKey(reason: TaxWaitReason): string {
  return reason === 'chainNotReady' ? `tax.${props.subject}.state.chainNotReady.body` : `tax.state.${reason}.body`;
}

function stopKey(reason: TaxStopReason): string {
  return reason === 'pending' || reason === 'busy' || reason === 'timeout' || reason === 'chainNotReady' ? 'stillBusy'
    : reason === 'unavailable' ? 'unavailable' : reason === 'cancelled' ? 'cancelled' : 'failed';
}
const stoppedBody = computed(() => {
  const s = state.value;
  if (s.kind !== 'stopped') return '';
  if (s.reason === 'unavailable') return t(`tax.${props.subject}.stopped.unavailableBody`);
  if (s.reason === 'tooLong') return t(`tax.${props.subject}.stopped.tooLongBody`);
  return s.pages > 0 ? t('tax.stopped.kept', { n: s.pages }) : t('tax.stopped.nothingKept');
});

// ── What it shows.
const windowText = computed(() => {
  const s = summary.value;
  if (!s) return '';
  const days = windowDays(s.window);
  const readAt = state.value.kind === 'done' ? new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(new Date(state.value.readAt)) : '';
  return t('tax.window', { from: days.from, to: days.to, zone: s.window.timezone, currency: s.currency, pages: s.pages, version: s.classifierVersion, read: readAt });
});

const group = (g: TaxGroup): TaxGroupSummary | undefined => summary.value?.groups.find(x => x.group === g);
const fiat = (v: string, signed = false): string => formatFiat(v, summary.value?.currency ?? 'USD', signed);
/** Value that moved both ways (a trade, an internal transfer): each way, unsigned, never netted. */
function bothWays(fiatIn: string, fiatOut: string): string {
  const parts: string[] = [];
  if (Number(fiatIn) !== 0) parts.push(t('tax.valueIn', { value: fiat(fiatIn) }));
  if (Number(fiatOut) !== 0) parts.push(t('tax.valueOut', { value: fiat(fiatOut) }));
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
    { id: 'events', label: t('tax.tile.events'), value: String(s.events), tone: '',
      caption: t('tax.tile.eventsCaption', { received: received?.events ?? 0, sent: sent?.events ?? 0, rewards: reward?.events ?? 0, other: otherCount }) },
    { id: 'received', label: t('tax.tile.received'), value: fiat(received?.fiatIn ?? '0', true), tone: received ? 'delta-up' : '',
      caption: t('tax.tile.priced', { n: received?.pricedEvents ?? 0, total: received?.events ?? 0 }) },
    { id: 'sent', label: t('tax.tile.sent'), value: fiat(subtractDecimals('0', sent?.fiatOut ?? '0'), true), tone: sent ? 'delta-down' : '',
      caption: feesInside.value ? t('tax.tile.pricedFees', { n: sent?.pricedEvents ?? 0, total: sent?.events ?? 0 }) : t('tax.tile.priced', { n: sent?.pricedEvents ?? 0, total: sent?.events ?? 0 }) },
    { id: 'rewards', label: t('tax.tile.rewards'), value: fiat(reward?.fiatIn ?? '0', true), tone: reward ? 'delta-up' : '',
      caption: t('tax.tile.rewardsCaption', { ada: rewardAda ? formatQuantity(rewardAda.inRaw, 6, 2) : '0', n: reward?.events ?? 0 }) },
  ];
});

const nameOf = (a: { unit: string; ticker: string | null }): string => assetName(a);
function amountText(g: { amounts: TaxGroupSummary['amounts'] }, max = 3): string {
  const parts = g.amounts.flatMap(a => formatAmountBothWays(a, nameOf(a)));
  return parts.length > max ? `${parts.slice(0, max).join(' · ')} · ${t('tax.moreAssets', { n: parts.length - max })}` : parts.join(' · ') || '—';
}
const typeRows = computed(() => (summary.value?.groups ?? []).map(g => {
  const net = subtractDecimals(g.fiatIn, g.fiatOut);
  const note = g.group === 'withdrawal' ? t('tax.note.withdrawal')
    : g.group === 'sent' && feesInside.value ? t('tax.note.feesInside', { n: g.pricedEvents, total: g.events })
      : t('tax.tile.priced', { n: g.pricedEvents, total: g.events });
  return {
    group: g.group,
    events: g.events,
    note,
    amount: amountText(g),
    value: !g.valued ? t('tax.notValued') : isOneWay(g.group) ? fiat(net, true) : bothWays(g.fiatIn, g.fiatOut),
    tone: !g.valued || !isOneWay(g.group) ? '' : Number(net) > 0 ? 'delta-up' : Number(net) < 0 ? 'delta-down' : '',
  };
}));

const coverageRows = computed(() => {
  const c = summary.value?.coverage;
  if (!c) return [];
  const rows: { id: string; label: string; chip?: string; warn?: boolean; text: string }[] = [
    { id: 'priced', label: t('tax.coverage.priced'), text: t('tax.coverage.ofTotal', { n: c.pricedLegs, total: c.legs }) },
    { id: 'noPrice', label: t('tax.coverage.noPrice'), chip: String(c.noPriceLegs), warn: c.noPriceLegs > 0, text: c.noPriceLegs > 0 ? t('tax.coverage.noPriceAssets', { assets: c.noPriceAssets.join(', ') }) : '' },
    { id: 'stale', label: t('tax.coverage.stale'), chip: String(c.staleLegs), text: c.staleAssets.join(', ') },
    { id: 'unclassified', label: t('tax.coverage.unclassified'), chip: String(c.unclassified), warn: c.unclassified > 0, text: '' },
  ];
  if (c.flagged > 0) rows.push({ id: 'flagged', label: t('tax.coverage.flagged'), chip: String(c.flagged), warn: true, text: '' });
  if (feesInside.value) rows.push({ id: 'fees', label: t('tax.coverage.fees'), text: t('tax.coverage.feesInside') });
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
const walletNames = computed(() => {
  const own = props.wallet.stakeAddress;
  const map = new Map<string, string>(props.others.map(o => [o.stakeAddress, o.name]));
  if (own) map.set(own, props.wallet.name);
  return map;
});
const rows = computed(() => (summary.value ? taxRows(allEvents(donePages.value), summary.value.window.timezone) : []));
const filteredRows = computed(() => rows.value.filter(r => matchesFilter(r, filter.value)));

const TONE: Partial<Record<TaxGroup, 'success' | 'error' | 'warning'>> = { received: 'success', reward: 'success', refund: 'success', sent: 'error', unclassified: 'warning', other: 'warning' };
const KNOWN_FLAGS = new Set(['MULTI_TOKEN_TX', 'SHARED_FEE_TX', 'LIKELY_SWAP_UNCLASSIFIED', 'UNLINKED_ORDER', 'UNCLASSIFIED']);

function rowView(row: TaxRow) {
  const tz = summary.value?.window.timezone ?? 'UTC';
  const day = eventDay(row.blockTimeUnix, tz);
  const vaultTx = props.subject === 'vault' && row.wallet === ownStake.value && !row.rewardCount ? row.txHash : null;
  const data = row.wallet === ownStake.value && !row.rewardCount ? taxMetadataFor(row, props.metadata) : undefined;
  const memo = data?.memo;
  const parts = row.amounts.flatMap(a => formatAmountBothWays(a, nameOf(a)));
  const title = memo ? displayLabel(memo)
    : row.rewardCount > 0 ? t('tax.row.rewards', { from: row.firstEpoch ?? '', to: row.lastEpoch ?? '', n: row.rewardCount })
      : parts.map(p => p.replace(/^[+−]/, '')).join(', ');
  const notes: string[] = [];
  if (stakeAddresses.value.length > 1) notes.push(walletNames.value.get(row.wallet) ?? '');
  if (row.group === 'sent' && feesInside.value) notes.push(t('tax.row.feeInside'));
  if (row.group === 'withdrawal') notes.push(t('tax.note.withdrawal'));
  if (row.group === 'unclassified' || row.group === 'other') notes.push(t('tax.row.check'));
  if (row.rewardCount > 1) notes.push(t('tax.row.rewardsGrouped'));
  if (row.partlyPriced && row.value !== null) notes.push(t('tax.row.partlyPriced'));
  return {
    key: row.key,
    group: row.group,
    tone: (TONE[row.group] ?? 'neutral') as 'success' | 'error' | 'warning' | 'neutral',
    when: row.rewardCount > 0 ? day.month : day.day,
    sub: row.rewardCount > 0 ? t('tax.row.epochs', { n: row.rewardCount }) : day.time,
    title,
    vaultTx,
    publicMessage: data?.publicMessage,
    memo,
    reference: data?.reference,
    metadataPreview: data ? metadataPreview(data, data.notes ?? []) : '',
    note: notes.filter(Boolean).join(' · '),
    amounts: parts.length > 2 ? [...parts.slice(0, 2), t('tax.moreAssets', { n: parts.length - 2 })] : parts,
    value: row.group === 'withdrawal' ? '—' : row.value === null ? t('tax.noValue') : isOneWay(row.group) ? fiat(row.value, true) : bothWays(row.fiatIn, row.fiatOut),
    valueTone: row.value === null || row.group === 'withdrawal' ? 'tax-panel__dim' : !isOneWay(row.group) ? '' : Number(row.value) > 0 ? 'delta-up' : Number(row.value) < 0 ? 'delta-down' : '',
    pools: [...new Set(row.pools.map(poolIdText))].join(', '),
    price: row.price,
    priceWarn: row.price === 'none' || row.price === 'stale',
    txHash: row.txHash,
    idText: row.ids.length > 1 ? t('tax.fact.ids', { first: row.ids[0], n: row.ids.length }) : row.ids[0],
    typeText: row.rewardCount > 1 ? `${row.type} × ${row.rewardCount}` : row.type,
    flagTexts: row.flags.map(f => (KNOWN_FLAGS.has(f) ? t(`tax.flag.${f}`) : t('tax.flag.other', { code: f }))),
    legs: row.legs.map(leg => ({
      direction: leg.direction,
      asset: nameOf(leg),
      quantity: formatQuantity(BigInt(leg.quantityRaw), leg.unit === 'lovelace' ? 6 : leg.decimals, leg.unit === 'lovelace' ? 2 : 0),
      ada: leg.valueAda === null ? '—' : formatQuantity(adaLovelace(leg.valueAda), 6, 2),
      value: leg.valueFiat === null ? '—' : fiat(leg.valueFiat),
      price: t(`tax.price.${priceSourceOf(leg)}`),
    })),
  };
}
const shownRows = computed(() => filteredRows.value.slice(0, limit.value).map(rowView));

</script>

<style scoped>
.tax-panel {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  min-width: 0;
  container-type: inline-size;
}
.tax-panel h2,
.tax-panel h3,
.tax-panel p {
  margin: 0;
}
.tax-panel__top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
  min-height: var(--g-row-h-table);
}
.tax-panel__head,
.tax-panel__notax,
.tax-panel__actions,
.tax-panel__line {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-width: 0;
}
.tax-panel__head {
  gap: var(--g-s-4);
  flex-wrap: wrap;
}
.tax-panel__pill {
  display: inline-flex;
  align-items: center;
  padding: var(--g-s-1) var(--g-s-3);
  border-radius: var(--g-r-chip);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
}
.tax-panel__strong {
  color: var(--g-text-1);
  font-weight: 500;
}
.tax-panel__dim {
  color: var(--g-text-3);
}
.tax-panel__block {
  display: block;
}
.tax-panel__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-3);
}
.tax-panel__control {
  flex: 1 1 180px;
  min-width: 0;
}
.tax-panel__control--narrow {
  flex: 0 1 120px;
}
.tax-panel__grow {
  flex: 1 1 0;
}
.tax-panel__hint {
  color: var(--g-text-3);
  margin-top: calc(-1 * var(--g-s-2));
}
.tax-panel__window {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
  margin-top: calc(-1 * var(--g-s-2));
}
.tax-panel__tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--g-s-3);
}
.tax-panel__tile {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-4);
  min-width: 0;
}
.tax-panel__tile-skeleton {
  height: 88px;
  border-radius: var(--g-r-card);
}
.tax-panel__row-skeleton {
  height: var(--g-row-h-panel);
  border-radius: var(--g-r-control);
}
.tax-panel__loading {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.tax-panel__progress {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.tax-panel__state {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
  padding: var(--g-s-5);
}
.tax-panel__stopped {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.tax-panel__note-body {
  display: block;
  color: var(--g-text-2);
}
.tax-panel__split {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-4);
  align-items: flex-start;
}
.tax-panel__types {
  flex: 2 1 480px;
  min-width: 0;
  padding: var(--g-s-2) 0;
  overflow-x: auto;
}
.tax-panel__aside {
  flex: 1 1 280px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}
.tax-panel__card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-4);
}
/* Table rows are solid by design: the card carries the material. */
.tax-panel__table {
  width: 100%;
  border-collapse: collapse;
}
.tax-panel__table th {
  text-align: left;
  font-weight: inherit;
  padding: var(--g-s-2) var(--g-s-4);
  border-bottom: 1px solid var(--g-hairline-1);
}
.tax-panel__table td {
  padding: var(--g-s-2) var(--g-s-4);
  vertical-align: middle;
  color: var(--g-text-2);
}
.tax-panel__table tbody tr + tr td {
  border-top: 1px solid var(--g-hairline-1);
}
.tax-panel__table .tax-panel__num {
  text-align: right;
}
.tax-panel__num {
  text-align: right;
}
.tax-panel__coverage {
  margin: 0;
  padding: var(--g-s-1) 0 var(--g-s-2);
}
.tax-panel__cov {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--g-s-3);
  padding: var(--g-s-2) var(--g-s-4);
}
.tax-panel__cov + .tax-panel__cov {
  border-top: 1px solid var(--g-hairline-1);
}
.tax-panel__cov dt {
  color: var(--g-text-2);
}
.tax-panel__cov dd {
  margin: 0;
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  text-align: right;
}
.tax-panel__notdone {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-4);
}
.tax-panel__events {
  padding: var(--g-s-2) 0;
}
.tax-panel__events-head {
  flex-wrap: wrap;
}
/* A control, so a solid fill (no glass), as History's filters. */
.tax-panel__filters {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: var(--g-s-1);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.tax-panel__filter {
  padding: var(--g-s-1) var(--g-s-3);
  border: 0;
  border-radius: var(--g-r-chip);
  background: transparent;
  color: var(--g-text-2);
  cursor: pointer;
}
.tax-panel__filter--on {
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
  color: var(--g-accent);
}
.tax-panel__none {
  padding: var(--g-s-3) var(--g-s-4);
  color: var(--g-text-3);
}
.tax-panel__list {
  list-style: none;
  margin: 0;
  padding: 0;
}
.tax-panel__item + .tax-panel__item {
  border-top: 1px solid var(--g-hairline-1);
}
.tax-panel__row {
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
.tax-panel__row:hover {
  background: var(--g-hairline-1);
}
.tax-panel__when,
.tax-panel__what {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.tax-panel__title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--g-text-1);
}
.tax-panel__what .t-caption.tax-panel__title {
  color: var(--g-text-3);
}
.tax-panel__amount {
  color: var(--g-text-1);
  min-width: 0;
}
.tax-panel__chevron {
  color: var(--g-text-3);
  transition: transform var(--g-dur-fast) var(--g-ease);
}
.tax-panel__chevron--open {
  transform: rotate(90deg);
}
/* A code-like inset inside the card: solid for legibility of the figures. */
.tax-panel__detail {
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
.tax-panel__metadata {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-3) var(--g-s-4) 0;
  border-top: 1px solid var(--g-hairline-1);
  overflow-wrap: anywhere;
}
.tax-panel__facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2) var(--g-s-5);
  margin: 0;
  padding: 0 var(--g-s-4);
}
.tax-panel__facts > div {
  display: flex;
  gap: var(--g-s-1);
  align-items: center;
  min-width: 0;
}
.tax-panel__facts dt {
  color: var(--g-text-3);
}
.tax-panel__facts dd {
  margin: 0;
  color: var(--g-text-2);
}
.tax-panel__break {
  overflow-wrap: anywhere;
}
.tax-panel__flag {
  padding: 0 var(--g-s-4);
  color: var(--g-warning);
}
.tax-panel__more {
  display: flex;
  justify-content: center;
  padding: var(--g-s-2) var(--g-s-4) 0;
  border-top: 1px solid var(--g-hairline-1);
}
.tax-panel__foot {
  color: var(--g-text-3);
}
@container (max-width: 760px) {
  .tax-panel__tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .tax-panel__row {
    grid-template-columns: 88px minmax(0, 1fr) 104px 24px;
  }
  .tax-panel__wide {
    display: none;
  }
}
</style>
