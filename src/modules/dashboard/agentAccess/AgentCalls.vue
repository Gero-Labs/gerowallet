<script setup lang="ts">
import { computed } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import { type LogItem, type Assistant, resultOf } from './agentUsage';
const props = defineProps<{ entries: LogItem[]; apps: Assistant[]; now: number; full?: boolean; hidden?: boolean }>();
defineEmits<{ select: [entry: LogItem] }>();
const { t } = useTranslation();
const locale = computed(() => getLocaleCode(i18n.locale));
const relativeTime = computed(() => new Intl.RelativeTimeFormat(locale.value, { numeric: 'auto', style: 'short' }));
function relative(at: number) {
  const minutes = Math.floor((props.now - at) / 60000);
  if (minutes < 1) return relativeTime.value.format(0, 'second');
  if (minutes < 60) return relativeTime.value.format(-minutes, 'minute');
  if (minutes < 1440) return relativeTime.value.format(-Math.floor(minutes / 60), 'hour');
  return new Date(at).toLocaleDateString(locale.value, { month: 'short', day: 'numeric' });
}
const icons: Record<string, string> = {
  get_balance: 'wallet-outline',
  list_tokens: 'circle-multiple-outline',
  get_receive_address: 'qrcode',
  list_transactions: 'swap-horizontal',
  get_staking: 'bank-outline',
  wallet_status: 'information-outline',
  request_unlock: 'lock-open-outline',
  lock_wallet: 'lock-outline',
  find_market_assets: 'magnify',
  compare_swap_quotes: 'chart-line',
  get_x402_status: 'receipt-text-outline',
};
const category = { success: 'var(--g-success)', blocked: 'var(--g-warning)', error: 'var(--g-error)' };
</script>
<template>
  <div v-if="hidden || !entries.length" class="d-flex flex-column align-center justify-center py-12 ga-2">
    <v-icon color="var(--g-text-3)">{{ hidden ? 'mdi-eye-off-outline' : 'mdi-clipboard-text-outline' }}</v-icon>
    <span class="t-body-sm">{{
      t(hidden ? 'agentWallet.hidden' : full ? 'agentWallet.noMatch' : 'agentWallet.empty')
    }}</span>
  </div>
  <div v-else class="records" :class="{ 'records--full': full }">
    <button
      type="button"
      class="call"
      v-for="(entry, i) in entries"
      :key="entry.at + '-' + i"
      @click="$emit('select', entry)"
    >
      <v-avatar class="call-glyph" size="32"
        ><v-icon color="var(--g-accent)" size="17">{{
          'mdi-' + (Object.hasOwn(icons, entry.method) ? icons[entry.method] : 'wrench-outline')
        }}</v-icon></v-avatar
      >
      <span class="call-data">
        <span class="g-mono t-body-sm text-truncate">{{ entry.method }}</span>
        <span class="t-caption text-truncate"
          >{{ apps.find(a => a.id === entry.appId)?.label }} · {{ relative(entry.at) }}</span
        >
      </span>
      <span v-if="full" class="long t-caption">{{ new Date(entry.at).toLocaleString(locale) }}</span>
      <span v-if="full" class="long g-mono t-caption">{{ entry.outcome }}</span>
      <span class="t-caption result" :style="{ color: category[resultOf(entry.outcome)] }">
        <v-icon size="14">{{ entry.outcome === 'ok' ? 'mdi-check-circle-outline' : 'mdi-block-helper' }}</v-icon>
        {{ t('agentWallet.result.' + resultOf(entry.outcome)) }}
      </span>
      <v-icon size="16" color="var(--g-text-3)">mdi-chevron-right</v-icon>
    </button>
  </div>
</template>
<style scoped>
.records {
  display: flex;
  flex-direction: column;
  padding: 0 var(--g-s-2) var(--g-s-2);
}
.call {
  display: flex;
  gap: var(--g-s-3);
  align-items: center;
  text-align: left;
  padding: var(--g-s-3) var(--g-s-2);
  border-radius: var(--g-r-control);
  min-height: 60px;
  position: relative;
}
.call + .call::before {
  position: absolute;
  content: '';
  top: 0;
  left: var(--g-s-2);
  right: var(--g-s-2);
  border-top: 1px solid var(--g-hairline-1);
}
.call:hover {
  background: var(--g-hairline-1);
}
.call-glyph {
  background: var(--g-hairline-1);
}
.call-data {
  display: grid;
  min-width: 0;
  gap: 2px;
  flex: 1;
}
.call-data .g-mono {
  color: var(--g-text-1);
}
.result {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
  min-width: 74px;
  justify-content: flex-end;
}
.long {
  width: 24%;
  overflow-wrap: anywhere;
}
@media (max-width: 900px) {
  .long {
    display: none;
  }
}
@media (max-width: 520px) {
  .call {
    gap: var(--g-s-2);
    padding-inline: var(--g-s-1);
  }
  .call-data .g-mono {
    font-size: 12px;
  }
  .call .v-icon:last-child {
    display: none;
  }
  .call .call-glyph .v-icon {
    display: inline-flex;
  }
}
@media (max-width: 375px) {
  .call .call-glyph {
    display: none;
  }
}
</style>
