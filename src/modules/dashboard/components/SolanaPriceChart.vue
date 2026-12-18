<template>
  <!-- The Solana dashboard's price hero: the same card as Cardano's ADA hero and
       Bitcoin's, with Kraken's SOL/USD candles. A Solana wallet's history carries
       no balance changes, so this is SOL's price, never the wallet's value over time. -->
  <PriceHeroCard
    :name="$t('assets.solana')"
    ticker="SOL"
    :price="ticker?.lastPrice ?? null"
    :change="ticker ? ticker.priceChangePercentage : null"
    :load-points="loadPoints"
    :format-value="formatUsd"
    :price-precision="2"
  />
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import krakenApi, { type KrakenTickerSnapshot } from '@/api/kraken-api';
import { formatUsd } from '@/shared/utils/format';
import PriceHeroCard from '@/modules/portfolio/components/PriceHeroCard.vue';
import type { PricePointsLoader, PriceRangeKey } from '@/modules/portfolio/components/priceHero';

/** How often the price and 24h change are read again while the card is shown. */
const TICKER_REFRESH_MS = 60_000;

// Kraken OHLC: candle interval in minutes, and how many of the latest candles cover the range
const CANDLES: Record<PriceRangeKey, { interval: number; count: number }> = {
  '24h': { interval: 15, count: 96 },
  '7d': { interval: 60, count: 168 },
  '30d': { interval: 240, count: 180 },
  '1y': { interval: 1440, count: 365 },
};

const loadPoints: PricePointsLoader = (range) =>
  krakenApi.fetchOhlc('SOL', CANDLES[range.key].interval, CANDLES[range.key].count);

const ticker = ref<KrakenTickerSnapshot | null>(null);

async function fetchTicker(): Promise<void> {
  try {
    ticker.value = await krakenApi.fetchTicker('SOL');
  } catch (error) {
    // Keeps the last price shown; the next read tries again.
    console.warn('SolanaPriceChart: failed to fetch the SOL ticker', error);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  void fetchTicker();
  timer = setInterval(() => void fetchTicker(), TICKER_REFRESH_MS);
});

onUnmounted(() => {
  if (timer) clearInterval(timer);
  timer = null;
});
</script>
