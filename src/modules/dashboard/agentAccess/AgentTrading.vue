<template>
  <section class="research glass-panel pa-4">
    <div class="d-flex align-center ga-2">
      <v-icon color="var(--g-accent)" size="20">mdi-chart-line</v-icon>
      <h2 class="t-heading">{{ t('agentWallet.compare') }}</h2>
    </div>
    <p class="t-body-sm">{{ t('agentWallet.indicative') }}</p>
    <v-progress-linear v-if="loading" indeterminate :aria-label="t('common.loading')" />
    <GNote v-else-if="!assets.length" tone="error" role="alert">
      {{ t('agentWallet.marketsDown') }}
      <GButton compact @click="load">{{ t('common.retry') }}</GButton>
    </GNote>
    <form v-else class="d-flex flex-column ga-4" @submit.prevent="compare">
      <div class="pair">
        <div v-for="(asset, index) in pair" :key="index">
          <v-autocomplete v-model="pair[index]" :items="assets" :item-title="title" item-value="unit" return-object
            :label="t(index === 0 ? 'swap.selling' : 'swap.buying')" hide-details variant="outlined" density="comfortable"
            :disabled="busy" attach />
          <small v-if="asset && asset.unit !== 'lovelace'" class="g-mono t-caption">{{ asset.unit }}</small>
        </div>
      </div>
      <div class="sizes">
        <v-text-field v-for="(_, i) in sizes" :key="i" v-model="sizes[i]" :label="t('agentWallet.size', { n: i + 1 })"
          :suffix="pair[0]?.ticker" inputmode="decimal" maxlength="40" :disabled="busy" density="compact" hide-details variant="outlined" />
        <v-select v-model="bps" :items="slippage" :label="t('swap.slippage')" density="compact" hide-details variant="outlined" :disabled="busy" attach />
      </div>
      <div class="d-flex flex-wrap align-center justify-space-between ga-2">
        <span class="t-caption">{{ t('agentWallet.sizesHint') }}</span>
        <GButton tier="primary" type="submit" :disabled="!valid" :loading="busy">{{ t('agentWallet.compare') }}</GButton>
      </div>
    </form>
    <GNote v-if="failed" tone="error" role="alert">{{ t('agentWallet.marketsDown') }}</GNote>
    <template v-if="report && pair[0] && pair[1]">
      <p class="t-caption" role="status">{{ t('agentWallet.quoted', { time: time(report.quotedAt) }) }}</p>
      <GNote v-if="now - report.quotedAt > 60000" tone="info">{{ t('agentWallet.stale') }}</GNote>
      <div v-for="size in report.sizes" :key="size.amountIn" class="glass-tier pa-3">
        <h3 class="t-body-lg g-num">{{ display(size.amountIn, pair[0]) }}</h3>
        <p v-if="!size.routes.length" class="t-caption">{{ t('agentWallet.noRoute') }}</p>
        <details v-for="(route, i) in size.routes" :key="i">
          <summary>
            <span>{{ route.dex }} <small v-if="!route.verified">{{ t('gerovault.assets.unverified') }}</small></span>
            <span class="g-num">{{ display(route.expected, pair[1]) }}</span>
            <span class="t-caption">{{ t('common.labelValue', { label: t('swap.priceImpact'), value: percent(route.priceImpactPercent) }) }}</span>
            <v-icon size="16">mdi-chevron-down</v-icon>
          </summary>
          <dl class="t-body-sm g-num">
            <div><dt>{{ t('swap.minimumReceived') }}</dt><dd>{{ display(route.minimum, pair[1]) }}</dd></div>
            <div><dt>{{ t('agentWallet.lpFee') }}</dt><dd>{{ percent(route.lpFeePercent) }}</dd></div>
            <div><dt>{{ t('swap.batcherFee') }}</dt><dd>{{ ada(route.batcherFeeLovelace) }}</dd></div>
            <div><dt>{{ t('agentWallet.aggregator') }}</dt><dd>{{ ada(route.aggregatorFeeLovelace) }}</dd></div>
            <div><dt>{{ t('swap.partnerFee') }}</dt><dd>{{ ada(route.partnerFeeLovelace) }}</dd></div>
            <div><dt>{{ t('signTx.networkFee') }}</dt><dd>{{ ada(route.networkFeeLovelace) }}</dd></div>
            <div><dt>{{ t('swap.deposits') }}</dt><dd>{{ ada(route.depositLovelace) }}</dd></div>
          </dl>
        </details>
        <span v-if="size.truncated" class="t-caption">{{ t('agentWallet.topEight') }}</span>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { decimalToBaseUnits, exceedsDecimals, baseUnitsToDecimalString } from '@/shared/utils/amount';
import type { MarketAsset, MarketReport } from '@/chrome/agentBridge/market';
import { createAgentAccessClient } from './agentAccessClient';

const props = defineProps<{ walletId: number; now: number }>();
const { t } = useTranslation();
const client = createAgentAccessClient();
const assets = shallowRef<MarketAsset[]>([]);
const pair = ref<(MarketAsset | null)[]>([null, null]);
const sizes = ref(['100', '500', '1000']);
const bps = ref(50);
const slippage = [10, 50, 100, 200, 500].map(value => ({ title: value / 100 + '%', value }));
const report = shallowRef<MarketReport>();
const busy = ref(false);
const failed = ref(false);
const loading = ref(false);
const title = (a: MarketAsset) => a.unit === 'lovelace' ? a.ticker : a.ticker + ' · ' + a.unit.slice(0, 8);
const time = (at: number) => new Date(at).toLocaleTimeString(getLocaleCode(i18n.locale));
const display = (value: string, asset: MarketAsset) => baseUnitsToDecimalString(value, asset.decimals) + ' ' + asset.ticker;
const ada = (value: string | null) => value === null ? '—' : baseUnitsToDecimalString(value, 6) + ' ADA';
const percent = (value: number | null) => value === null ? '—' : value + '%';

const amounts = computed(() => sizes.value.filter(Boolean).map(input => {
  const value = input.trim().replace(',', '.');
  const decimals = pair.value[0]?.decimals ?? 0;
  if (!/^\d{1,20}(\.\d{1,18})?$/.test(value) || exceedsDecimals(value, decimals)) return '';
  const raw = decimalToBaseUnits(value, decimals);
  return raw > 0n && raw <= 18_446_744_073_709_551_615n ? String(raw) : '';
}));
const valid = computed(() => pair.value[0] && pair.value[1] && pair.value[0].unit !== pair.value[1].unit
  && amounts.value.length > 0 && amounts.value.every(Boolean) && new Set(amounts.value).size === amounts.value.length);
watch([pair, sizes, bps], () => { report.value = undefined; failed.value = false; }, { deep: true });

async function load() {
  loading.value = true;
  try {
    const list = await client.assets(props.walletId);
    if (list.length < 2) return;
    assets.value = list;
    pair.value = [list[0], list.find(asset => asset.ticker === 'GERO') ?? list[1]];
  } catch {
    assets.value = [];
  } finally {
    loading.value = false;
  }
}
async function compare() {
  const [sell, buy] = pair.value;
  if (!valid.value || busy.value || !sell || !buy) return;
  busy.value = true;
  failed.value = false;
  report.value = undefined;
  try {
    report.value = await client.compare(props.walletId, { tokenIn: sell.unit, tokenOut: buy.unit, amounts: amounts.value, slippageBps: bps.value });
  } catch {
    failed.value = true;
  } finally {
    busy.value = false;
  }
}
onMounted(load);
</script>

<style scoped lang="scss">
.research { display: grid; gap: var(--g-s-4); min-width: 0; }
.pair, .sizes, dl { display: grid; gap: var(--g-s-3); grid-template-columns: repeat(2, minmax(0, 1fr)); }
.sizes { grid-template-columns: repeat(4, minmax(0, 1fr)); }
small { overflow-wrap: anywhere; color: var(--g-text-3); }
summary { cursor: pointer; display: grid; grid-template-columns: 1fr 1fr 1fr auto; gap: var(--g-s-2); align-items: center; padding: var(--g-s-3) 0; }
summary .g-num { color: var(--g-accent); }
details { border-top: 1px solid var(--g-hairline-1); margin-top: var(--g-s-2); overflow-wrap: anywhere; }
details[open] .v-icon { transform: rotate(180deg); }
dl > div { display: flex; justify-content: space-between; gap: var(--g-s-2); }
dt, p { color: var(--g-text-2); }
@media (max-width: 780px) {
  .sizes, summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .pair, dl { grid-template-columns: minmax(0, 1fr); }
}
</style>
