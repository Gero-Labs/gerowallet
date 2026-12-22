<template>
  <div>
    <div class="d-flex align-center justify-space-between flex-wrap ga-2 mb-3">
      <span class="t-caption">{{ t('agentWallet.retention', retention) }}</span>
      <GButton compact :disabled="!filtered.length" @click="exportLog">
        <v-icon start size="16">mdi-download-outline</v-icon>{{ t('transactions.exportCsv') }}
      </GButton>
    </div>
    <section class="glass-panel table-frost">
      <div class="filters">
        <v-text-field
          v-model="filters.search"
          :label="t('agentWallet.search')"
          prepend-inner-icon="mdi-magnify"
          density="compact"
          variant="outlined"
          hide-details
        />
        <v-select
          v-model="filters.app"
          :label="t('agentWallet.app')"
          :items="[{ label: t('agentWallet.allApps'), id: '' }, ...apps]"
          item-title="label"
          item-value="id"
          density="compact"
          variant="outlined"
          hide-details
        />
        <v-select
          v-model="filters.result"
          :label="t('agentWallet.result')"
          :items="results"
          density="compact"
          variant="outlined"
          hide-details
        />
        <v-select
          v-model="filters.period"
          :label="t('agentWallet.period')"
          :items="periods"
          density="compact"
          variant="outlined"
          hide-details
        />
      </div>
      <v-chip v-if="filters.tool" class="mx-4 mt-2 g-mono" closable @click:close="filters.tool = ''">{{
        filters.tool
      }}</v-chip>
      <AgentCalls full :entries="shown" :apps="apps" :now="now" @select="$emit('select', $event)" />
      <div class="d-flex align-center flex-wrap ga-1 pa-3">
        <span class="t-body-sm g-num">{{
          t('agentWallet.page', {
            start: filtered.length ? page * pageSize + 1 : 0,
            end: page * pageSize + shown.length,
            total: filtered.length,
          })
        }}</span>
        <v-spacer />
        <v-btn variant="text" size="small" color="primary" @click="filters = { period: '90D', app: '', result: '' }">{{
          t('common.clearFilters')
        }}</v-btn>
        <v-btn icon size="small" variant="text" :aria-label="t('common.previous')" @click="page--" :disabled="!page">
          <v-icon>mdi-chevron-left</v-icon>
        </v-btn>
        <v-btn
          icon
          size="small"
          variant="text"
          :aria-label="t('common.next')"
          @click="page++"
          :disabled="(page + 1) * pageSize >= filtered.length"
        >
          <v-icon>mdi-chevron-right</v-icon>
        </v-btn>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import GButton from '@/shared/components/GButton/GButton.vue';
import AgentCalls from './AgentCalls.vue';
import { periods, retention, activityCsv, filterCalls, type LogItem, type Filters, type Assistant } from './agentUsage';

const props = defineProps<{ initial: Filters; log: LogItem[]; apps: Assistant[]; now: number }>();
defineEmits<{ select: [entry: LogItem] }>();
const { t } = useTranslation();
const filters = ref<Filters>({ result: '', ...props.initial });
const pageSize = 20;
const page = ref(0);
const results = computed(() =>
  ['', 'success', 'blocked', 'error'].map(value => ({
    title: t(value ? 'agentWallet.result.' + value : 'agentWallet.allResults'),
    value,
  }))
);
const filtered = computed(() => filterCalls(props.log, props.now, filters.value));
const shown = computed(() => filtered.value.slice(page.value * pageSize, (page.value + 1) * pageSize));
watch(
  filters,
  () => {
    page.value = 0;
  },
  { deep: true }
);
watch(filtered, calls => {
  page.value = Math.min(page.value, Math.max(0, Math.ceil(calls.length / pageSize) - 1));
});

function exportLog() {
  const blob = new Blob([activityCsv(filtered.value)], { type: 'text/csv;charset=utf-8' });
  const anchor = document.createElement('a');
  anchor.href = URL.createObjectURL(blob);
  anchor.download = 'gero-mcp-activity.csv';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 1000);
}
</script>

<style scoped>
.filters {
  display: grid;
  grid-template-columns: 1.4fr 1fr 1fr 0.72fr;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-bottom: 1px solid var(--g-hairline-1);
}
.filters > * {
  min-width: 0;
}
@media (max-width: 980px) {
  .filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding: var(--g-s-2);
  }
}
</style>
