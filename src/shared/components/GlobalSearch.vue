<template>
  <v-dialog
    v-model="isOpen"
    max-width="560"
    content-class="global-search-dialog"
    :transition="'fade-transition'"
    @click:outside="close"
    @keydown.esc="close"
  >
    <v-card class="global-search-card" style="border-radius: 12px; overflow: hidden;">
      <!-- Search Input -->
      <v-card-text class="pa-0">
        <v-text-field
          ref="searchInput"
          v-model="query"
          :placeholder="t('search.globalPlaceholder')"
          prepend-inner-icon="mdi-magnify"
          hide-details
          variant="solo"

          autofocus
          density="compact"
          class="global-search-input"
          @keydown.down.prevent="moveSelection(1)"
          @keydown.up.prevent="moveSelection(-1)"
          @keydown.enter.prevent="selectCurrent"
        />
      </v-card-text>

      <v-divider />

      <!-- Results -->
      <div class="global-search-results" v-if="query.length >= 2">
        <!-- Searching indicator -->
        <div v-if="searching && flatResults.length === 0" class="text-center py-4 grey--text text--lighten-1">
          <v-progress-circular indeterminate size="20" width="2" class="mr-2" />
          {{ t('search.searching') }}
        </div>

        <!-- No results -->
        <div v-else-if="flatResults.length === 0 && !searching" class="text-center py-6 grey--text text--lighten-1">
          {{ t('search.noResults') }}
        </div>

        <!-- Grouped results -->
        <template v-else>
          <template :key="group.type + '-header'" v-for="group in groupedResults">
            <div  v-if="group.items.length > 0">
              <div class="global-search-category-header">{{ groupLabel(group.type) }}</div>
              <v-list density="compact" class="transparent pa-0">
                <v-list-item
                  v-for="result in group.items"
                  :key="result.id"
                  :class="{ 'global-search-item-active': selectedIndex === result._flatIdx }"
                  class="global-search-item"
                  @click="navigateTo(result)"
                  @mouseenter="selectedIndex = result._flatIdx"
                >
                  <v-avatar size="28" class="mr-2">
                    <v-img v-if="result.icon && !result.icon.startsWith('mdi-')" :src="result.icon" />
                    <v-icon v-else size="small">{{ result.icon || 'mdi-circle' }}</v-icon>
                  </v-avatar>
                  <div class="g-list-content">
                    <v-list-item-title class="text-body-2" :class="{ 'monospace': result.type === 'transaction' }">
                      {{ result.title }}
                    </v-list-item-title>
                    <v-list-item-subtitle class="text-caption">{{ result.subtitle }}</v-list-item-subtitle>
                  </div>
                  <div class="ma-0 g-list-action">
                    <v-icon size="x-small" color="var(--g-icon-faint)">mdi-chevron-right</v-icon>
                  </div>
                </v-list-item>
              </v-list>
            </div>
          </template>

          <!-- Loading more from API -->
          <div v-if="searching" class="text-center py-2">
            <v-progress-circular indeterminate size="16" width="2" color="var(--g-icon-faint)" />
          </div>
        </template>
      </div>

      <!-- Footer -->
      <v-divider v-if="query.length >= 2" />
      <div class="global-search-footer d-flex align-center justify-center py-2">
        <span class="grey--text text--lighten-1 text-caption">{{ t('search.pressEsc') }}</span>
      </div>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch, nextTick, getCurrentInstance } from 'vue';
import { useGlobalSearch, settingsNavRequest, type SearchResult, type SearchResultType } from '@/shared/composables/useGlobalSearch';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';
import { useTranslation } from '@/shared/composables/useTranslation';
import WalletStore, { walletStore } from '@/stores/walletStore';
import type { SearchAction } from '@/shared/utils/walletSearchIndex';
import { markUsageSource } from '@/services/usageCounters/usageSource';

const { t } = useTranslation();
const { isOpen, query, results, searching, close } = useGlobalSearch();
// QuickActionsBox (always mounted in ContentLayout, like this dialog) hosts the
// Send/Receive/Buy/Perps dialogs; opening one here opens it there.
const { openDialog } = useQuickActionDialogs();

const vmProxy = getCurrentInstance()?.proxy;
// The Vuetify text field, narrowed to the one method this component calls.
const searchInput = ref<{ focus?: () => void } | null>(null);
const selectedIndex = ref(0);

// All category types for grouping labels. A type missing from this list is
// dropped from `groupedResults` entirely, so every new source must land here.
const allTypes: SearchResultType[] = ['action', 'page', 'setting', 'token', 'nft', 'transaction', 'pool', 'drep', 'govAction', 'retailer', 'contact'];

// Flat list sorted by relevance score, with indices for keyboard navigation
const flatResults = computed(() => {
  const sorted = [...results.value].sort((a, b) => (b._score || 0) - (a._score || 0));
  return sorted.map((r, idx) => ({ ...r, _flatIdx: idx }));
});

// Group results by type, ordered by highest-scoring item in each group
const groupedResults = computed(() => {
  const groups: { type: SearchResultType; topScore: number; items: (SearchResult & { _flatIdx: number })[] }[] = [];
  for (const type of allTypes) {
    const items = flatResults.value.filter(r => r.type === type);
    if (items.length > 0) {
      const topScore = Math.max(...items.map(r => r._score || 0));
      groups.push({ type, topScore, items });
    }
  }
  // Sort groups: highest-scoring group first
  groups.sort((a, b) => b.topScore - a.topScore);
  return groups;
});

function groupLabel(type: SearchResultType): string {
  const labels: Record<SearchResultType, string> = {
    token: t('search.tokens'),
    transaction: t('search.transactions'),
    nft: t('search.nftCollections'),
    pool: t('search.stakePools'),
    drep: t('search.dreps'),
    govAction: t('governance.actionsTitle'),
    page: t('search.pages'),
    action: t('search.actions'),
    retailer: t('search.cashbackStores'),
    contact: t('search.contacts'),
    setting: t('search.settings'),
  };
  return labels[type] || type;
}

function moveSelection(delta: number) {
  const total = flatResults.value.length;
  if (total === 0) return;
  selectedIndex.value = (selectedIndex.value + delta + total) % total;
}

function selectCurrent() {
  const result = flatResults.value[selectedIndex.value];
  if (result) {
    navigateTo(result);
  }
}

function navigateTo(result: SearchResult) {
  close();
  markUsageSource('search');

  const router = vmProxy?.$router;
  if (!router) return;

  switch (result.type) {
    case 'token': {
      // Held tokens open on Holdings, listed ones on Market (mainnet only); the
      // composable leaves `view` out where neither applies.
      const view = result.data?.view;
      router.push({ path: '/', query: { ...(view ? { view } : {}), token: result.id } }).catch(() => {});
      break;
    }
    case 'nft':
      // A single NFT's id is its asset unit; both kinds carry their collection's policy.
      router.push({ path: '/', query: { view: 'collectibles', nft: result.data?.policyId || result.id } }).catch(() => {});
      break;
    case 'action': {
      const action: SearchAction | undefined = result.data?.action;
      if (action?.kind === 'route') router.push(action.route).catch(() => {});
      else performAction(action);
      break;
    }
    case 'transaction':
      router.push({ path: '/transactions', query: { tx: result.id } }).catch(() => {});
      break;
    case 'pool':
      router.push({ path: '/staking', query: { pool: result.data?.ticker || result.data?.name || result.id } }).catch(() => {});
      break;
    case 'drep':
      // Straight to the DRep's own record. The old `/governance?drep=` deep link
      // only pre-filled the directory's search box, which made the user pick
      // their result a second time; it stays as the fallback for a row that
      // somehow carries no id.
      if (result.id) {
        router.push({ name: 'governanceDRep', params: { drepId: result.id } }).catch(() => {});
      } else {
        router.push({ path: '/governance/dreps', query: { drep: result.data?.name || result.title } }).catch(() => {});
      }
      break;
    case 'retailer':
      router.push({ path: '/cashback', query: { store: result.title } }).catch(() => {});
      break;
    case 'contact':
      settingsNavRequest.value = { tab: 'contacts', highlight: result.title };
      break;
    case 'setting':
      settingsNavRequest.value = { tab: result.data?.tab, highlight: result.data?.highlight };
      break;
    default:
      if (result.route) {
        router.push(result.route).catch(() => {});
      }
  }
}

/** The actions that act in place; a `route` action is a plain navigation above. */
function performAction(action: SearchAction | undefined) {
  if (action?.kind === 'dialog') {
    openDialog(action.dialog);
  } else if (action?.kind === 'toggleBalances') {
    WalletStore.setHideBalances(!walletStore.config?.hideBalances);
  }
}

// Reset selection when results change
watch(results, () => {
  selectedIndex.value = 0;
});

// Focus input when dialog opens
watch(isOpen, (val) => {
  if (val) {
    nextTick(() => {
      searchInput.value?.focus?.();
    });
  }
});
</script>

<style>
.global-search-dialog {
  align-self: flex-start;
  margin-top: 15vh !important;
}
</style>

<style scoped>
.global-search-card {
  background-color: var(--g-search-card) !important;
}

.global-search-input {
  background-color: transparent !important;
}

.global-search-input :deep(.v-field) {
  background-color: transparent !important;
  border-radius: var(--g-r-card) var(--g-r-card) 0 0;
  padding: 8px 16px !important;
}

.global-search-input :deep(input) {
  font-size: 15px !important;
  padding-inline: 0;
}

.global-search-results {
  max-height: 400px;
  overflow-y: auto;
}

.global-search-category-header {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--g-search-heading);
  padding: 10px 16px 4px;
}

.global-search-item {
  min-height: 44px !important;
  cursor: pointer;
  transition: background-color 0.1s;
}

.global-search-item:hover,
.global-search-item-active {
  background-color: var(--g-tint-06) !important;
}

.global-search-footer {
  background-color: var(--g-recess);
}

.monospace {
  font-family: 'Roboto Mono', monospace;
}
</style>
