<template>
  <div class="token-holders">
    <!-- Most active traders: each list hides when its route is not available here. -->
    <section v-if="tradersState === 'ready'" class="holders-block" data-test="token-top-traders">
      <span class="text-caption text--secondary font-weight-medium d-block mb-2">{{ $t('tokenInsights.mostActiveTraders') }}</span>
      <div v-if="!traders.length" class="text-center py-3 text--secondary text-caption">{{ $t('market.na') }}</div>
      <template v-else>
        <div class="holders-row holders-head traders-grid">
          <span>{{ $t('market.rank') }}</span>
          <span>{{ $t('common.wallet') }}</span>
          <span class="text-right">{{ $t('tokenInsights.buys') }}</span>
          <span class="text-right">{{ $t('tokenInsights.sells') }}</span>
        </div>
        <div v-for="trader in traders" :key="trader.ownerPkh" class="holders-row traders-grid" data-test="token-trader-row">
          <span class="holders-dim">{{ trader.rank }}</span>
          <!-- A wallet opens in the explorer the user chose. A bare key hash has no page there. -->
          <a
            v-if="walletUrl(trader.walletAddress)"
            class="holders-mono holders-link"
            :href="walletUrl(trader.walletAddress)"
            target="_blank"
            rel="noopener noreferrer"
            :title="trader.walletAddress ?? ''"
            data-test="token-trader-link"
          >{{ shortenAddress(trader.walletAddress ?? '') }}</a>
          <span v-else class="holders-mono" :title="trader.walletAddress ?? trader.ownerPkh">{{ shortenAddress(trader.walletAddress ?? trader.ownerPkh) }}</span>
          <span class="text-right delta-up">{{ formatInt(trader.buyCount) }}</span>
          <span class="text-right delta-down">{{ formatInt(trader.sellCount) }}</span>
        </div>
      </template>
    </section>

    <section v-if="holdersState !== 'unavailable' && holdersState !== 'failed' && holdersState !== 'loading'" class="holders-block" data-test="token-top-holders">
      <span class="text-caption text--secondary font-weight-medium d-block mb-2">{{ $t('tokenInsights.topHolders') }}</span>
      <div v-if="holdersState === 'pending'" class="text-center py-3 text--secondary text-caption" data-test="holders-pending">
        {{ $t('tokenInsights.holdersComputing') }}
      </div>
      <div v-else-if="holdersState === 'gaveUp'" class="text-center py-3 text--secondary text-caption" data-test="holders-gave-up">
        {{ $t('tokenInsights.holdersStillComputing') }}
      </div>
      <div v-else-if="!holders.length" class="text-center py-3 text--secondary text-caption">{{ $t('market.na') }}</div>
      <template v-else>
        <div class="holders-row holders-head holders-grid">
          <span>{{ $t('market.rank') }}</span>
          <span>{{ $t('common.wallet') }}</span>
          <span class="text-right">{{ $t('tokenInsights.share') }}</span>
        </div>
        <div v-for="(holder, i) in holders" :key="holder.address" class="holders-row holders-grid" data-test="token-holder-row">
          <span class="holders-dim">{{ i + 1 }}</span>
          <a
            v-if="walletUrl(holder.address)"
            class="holders-link"
            :class="{ 'holders-mono': !holder.handle }"
            :href="walletUrl(holder.address)"
            target="_blank"
            rel="noopener noreferrer"
            :title="holder.address"
            data-test="token-holder-link"
          >{{ holder.handle || shortenAddress(holder.address) }}</a>
          <span v-else :class="holder.handle ? '' : 'holders-mono'" :title="holder.address">{{ holder.handle || shortenAddress(holder.address) }}</span>
          <span class="text-right">{{ holder.pct == null ? '—' : formatPercentOfFraction(holder.pct / 100) + '%' }}</span>
        </div>
      </template>
    </section>
  </div>
</template>

<script setup lang="ts">
import type { TokenHolder, TopTrader } from '@/api/market-terminal-api';
import type { HoldersState, ListState } from '@/modules/market/composables/useTokenHolders';
import { shortenAddress } from '@/modules/market/composables/useTokenInsightFormat';
import { formatInt, formatPercentOfFraction } from '@/shared/utils/format';
import { useExplorer } from '@/shared/composables/useExplorer';
import { Blockchain } from '@/models/types';

defineProps<{
  traders: TopTrader[];
  tradersState: ListState;
  holders: TokenHolder[];
  holdersState: HoldersState;
}>();

const { explorerUrl } = useExplorer();

/**
 * The page of a holder or trader in the explorer chosen in Settings: a stake key or a payment
 * address. Anything else (a trader known only by a key hash) has no page, so it stays text.
 */
function walletUrl(id: string | null | undefined): string {
  if (!id) return '';
  if (id.startsWith('stake')) return explorerUrl('stake', id, { chain: Blockchain.CARDANO });
  if (id.startsWith('addr')) return explorerUrl('address', id, { chain: Blockchain.CARDANO });
  return '';
}
</script>

<style scoped>
.token-holders {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.holders-block {
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 12px;
}
.holders-row {
  display: grid;
  gap: 4px;
  padding: 3px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--g-hairline-1);
}
.holders-row:last-child { border-bottom: none; }
.traders-grid { grid-template-columns: 0.4fr 2fr 0.8fr 0.8fr; }
.holders-grid { grid-template-columns: 0.4fr 2fr 1fr; }
.holders-head {
  font-size: 11px;
  color: var(--g-text-3);
}
.holders-dim { color: var(--g-text-3); }
.holders-mono {
  font-family: var(--g-font-mono);
  color: var(--g-text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.holders-link {
  color: var(--g-text-1);
  text-decoration: none;
}
.holders-link:hover,
.holders-link:focus-visible {
  text-decoration: underline;
}
</style>
