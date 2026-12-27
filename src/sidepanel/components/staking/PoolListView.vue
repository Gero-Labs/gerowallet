<template>
  <div class="pool-list-view">
    <!-- Search -->
    <v-text-field
      v-model="search"
      density="compact"
      variant="outlined"
      hide-details
      placeholder="Search pools..."
      prepend-inner-icon="mdi-magnify"
      clearable
      class="pool-search mb-3"
    />

    <!-- Filter toggles -->
    <div class="d-flex mb-2" style="gap: 12px;">
      <v-switch
        v-model="hideSaturated"
        density="compact"
        hide-details
        class="mt-0 pt-0 filter-switch"
      >
        <template v-slot:label>
          <span class="text-caption grey--text text--lighten-1">Hide saturated</span>
        </template>
      </v-switch>
    </div>

    <!-- Loading -->
    <div v-if="loading" class="text-center py-6">
      <v-progress-circular indeterminate :color="primaryColor" size="32" width="3" />
      <div class="grey--text text-caption mt-2">Loading pools...</div>
    </div>

    <!-- Error -->
    <div v-else-if="error" class="text-center py-6">
      <v-icon color="error" class="mb-2">mdi-alert-circle-outline</v-icon>
      <div class="grey--text text-caption">{{ error }}</div>
      <v-btn size="x-small" variant="text" :color="primaryColor" class="mt-2" @click="loadPools(1)">Retry</v-btn>
    </div>

    <!-- Pool List -->
    <div v-else class="pool-list table-frost">
      <!-- Inside the list's own scroll, so opening it never adds a second scrollbar. -->
      <RecommendedPoolNudge handoff class="pool-nudge" />
      <div v-if="pools.length === 0" class="text-center py-6">
        <v-icon color="var(--g-icon-faint)" class="mb-2">mdi-database-off-outline</v-icon>
        <div class="grey--text text-caption">No pools found</div>
      </div>

      <div
        v-for="pool in pools"
        :key="pool.pool_id_bech32 || pool.pool_id"
        class="pool-item"
        @click="selectPool(pool)"
      >
        <div class="pool-item-header">
          <div class="pool-name-section">
            <span class="pool-ticker">[{{ pool.ticker }}]</span>
            <span class="pool-name ml-1">{{ pool.name || '' }}</span>
          </div>
          <div class="pool-ros">
            <span class="ros-value">{{ pool.ros ? pool.ros.toFixed(2) : '0.00' }}%</span>
            <span class="ros-label">ROA</span>
          </div>
        </div>

        <div class="pool-item-details">
          <div class="saturation-section">
            <v-progress-linear
              rounded
              :color="getColor(pool.live_saturation)"
              height="6"
              :model-value="pool.live_saturation"
              class="saturation-bar"
            />
            <span class="text-caption grey--text">{{ Math.ceil(pool.live_saturation || 0) }}%</span>
          </div>
          <div class="pool-meta">
            <span class="text-caption grey--text">
              {{ pool.live_delegators ? pool.live_delegators.toLocaleString('en-US') : '0' }} delegators
            </span>
          </div>
        </div>
      </div>

      <!-- Pagination -->
      <div v-if="totalPages > 1" class="pagination-row">
        <v-btn
          icon variant="text"
          size="x-small"
          :disabled="page <= 1 || loading"
          @click="loadPools(page - 1)"
        >
          <v-icon size="small">mdi-chevron-left</v-icon>
        </v-btn>
        <span class="text-caption grey--text">{{ page }} / {{ totalPages }}</span>
        <v-btn
          icon variant="text"
          size="x-small"
          :disabled="page >= totalPages || loading"
          @click="loadPools(page + 1)"
        >
          <v-icon size="small">mdi-chevron-right</v-icon>
        </v-btn>
      </div>
    </div>

    <!-- Delegate Confirmation Bottom Sheet -->
    <BottomSheet
      v-model="showDelegateSheet"
      title="Delegate to Pool"
      height="45%"
    >
      <div v-if="selectedPool" class="delegate-confirm">
        <div class="confirm-pool-info">
          <div class="text-subtitle-1 white--text font-weight-bold mb-1">
            [{{ selectedPool.ticker }}] {{ selectedPool.name }}
          </div>
          <div class="d-flex justify-space-between mb-1">
            <span class="text-caption grey--text">ROA</span>
            <span class="text-caption white--text">{{ selectedPool.ros ? selectedPool.ros.toFixed(2) : '0.00' }}%</span>
          </div>
          <div class="d-flex justify-space-between mb-1">
            <span class="text-caption grey--text">Saturation</span>
            <span class="text-caption white--text">{{ Math.ceil(selectedPool.live_saturation || 0) }}%</span>
          </div>
          <div class="d-flex justify-space-between mb-1">
            <span class="text-caption grey--text">Fees</span>
            <span class="text-caption white--text">{{ poolMarginPercent(selectedPool.margin) }}% / {{ formatFee(selectedPool) }}</span>
          </div>
        </div>

        <v-btn
          block
          class="mt-4 delegate-btn"
          :loading="delegating"
          @click="confirmDelegate"
        >
          Confirm Delegation
        </v-btn>
      </div>
    </BottomSheet>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, toRefs, watch, onMounted } from 'vue';
import { walletStore } from '@/stores/walletStore';
import stakingStoreActions, { stakingStore as stakingStoreState, StakingStore } from '@/stores/stakingStore';
import filters from '@/shared/utils/filters';
import { poolMarginPercent } from '@/shared/utils/poolMargin';
import networks from '@/utils/networks';
import RecommendedPoolNudge from '@/modules/staking/components/RecommendedPoolNudge.vue';
import BottomSheet from '../../components/BottomSheet.vue';
import { useChainContext } from '../../composables/useChainContext';
import debounce from 'lodash/debounce';

// Element type of the store's paginated pool list, so this view tracks the backend pool shape.
type Pool = StakingStore['pools'][number];

const { themeColors } = useChainContext();
const primaryColor = computed(() => themeColors.value.primary);

const { loggedWallet } = toRefs(walletStore);

const {
  pools,
  paginationMeta,
  loading,
  error,
} = toRefs(stakingStoreState);


const search = ref('');
const hideSaturated = ref(true);
const page = ref(1);
const showDelegateSheet = ref(false);
const selectedPool = ref<Pool | null>(null);
const delegating = ref(false);

const totalPages = computed(() => {
  return paginationMeta.value?.total_pages || 1;
});

const getColor = (value: number) => {
  return filters.getColor(value);
};

const currencySymbol = computed(() => {
  return networks.resolveCurrencySymbol(loggedWallet.value?.chain, loggedWallet.value?.network);
});

const formatFee = (pool: Pool | null | undefined) => {
  if (!pool?.fixed_cost) return '0';
  return filters.toCurrency(pool.fixed_cost, false, 0, currencySymbol.value);
};

const loadPools = async (pageNum: number = 1) => {
  if (!loggedWallet.value) return;
  page.value = pageNum;

  await stakingStoreActions.loadPoolsPaginated(loggedWallet.value, {
    page: pageNum,
    per_page: 10,
    search: search.value,
    hide_saturated: hideSaturated.value,
    sort_by: 'ros',
    sort_direction: 'desc',
  });
};

const debouncedSearch = debounce(() => {
  page.value = 1;
  loadPools(1);
}, 500);

watch(search, () => {
  debouncedSearch();
});

watch(hideSaturated, () => {
  page.value = 1;
  loadPools(1);
});

const selectPool = (pool: Pool) => {
  selectedPool.value = pool;
  showDelegateSheet.value = true;
};

const confirmDelegate = async () => {
  if (!selectedPool.value) return;
  delegating.value = true;

  try {
    // The side panel has no signing surface for certificate transactions
    // (hardware, PassKey/PRF and Keystone all sign through the dashboard's
    // DelegateDialog). Building the delegation tx here would leave it with
    // nowhere to be signed — the button appeared to do nothing. Hand off to the
    // full dashboard staking page to complete + sign, mirroring the reward-claim
    // handoff in StakingPage.vue (confirmClaim).
    const dashboardUrl = chrome.runtime.getURL('index.html#/staking');
    chrome.tabs.create({ url: dashboardUrl });
    showDelegateSheet.value = false;
  } catch (e) {
    console.error('Delegation handoff error:', e);
  } finally {
    delegating.value = false;
  }
};

onMounted(() => {
  loadPools(1);
});
</script>

<style scoped>
.pool-search {
  border-radius: var(--g-r-control);
}

.pool-search :deep(.v-field) {
  --v-input-control-height: 36px;
  --v-field-input-padding-top: 0px;
  --v-field-input-padding-bottom: 0px;
  background: var(--g-raised) !important;
  min-height: 36px !important;
}

.pool-search :deep(.v-field:not(.v-field--focused):not(.v-field--error) .v-field__outline) {
  --v-field-border-opacity: 1;
  color: var(--g-hairline-1);
}

.filter-switch :deep(.v-switch__track) {
  opacity: 0.4;
}

.pool-list {
  border-radius: var(--g-r-card);
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: calc(100vh - 320px);
  overflow-y: auto;
}

/* Room for the light on its border, which the scroll box would clip. */
.pool-nudge {
  flex: none;
  margin: 1px;
}

.pool-item {
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 10px 12px;
  cursor: pointer;
  transition: background 0.15s ease;
}

.pool-item:hover {
  background: var(--g-overlay);
}

.pool-item-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 6px;
}

.pool-name-section {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pool-ticker {
  color: var(--g-accent);
  font-size: 13px;
  font-weight: 600;
}

.pool-name {
  color: var(--g-text-2);
  font-size: 13px;
}

.pool-ros {
  text-align: right;
  flex-shrink: 0;
  margin-left: 8px;
}

.ros-value {
  color: var(--g-success);
  font-size: 14px;
  font-weight: 600;
}

.ros-label {
  color: var(--g-text-3);
  font-size: 11px;
  margin-left: 2px;
}

.pool-item-details {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.saturation-section {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  max-width: 180px;
}

.saturation-bar {
  flex: 1;
}

.pool-meta {
  flex-shrink: 0;
}

.pagination-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 8px 0 4px;
}

/* Delegate confirmation */
.confirm-pool-info {
  background: var(--g-raised);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 14px;
}

.delegate-btn {
  background: linear-gradient(135deg, var(--g-grad-1), var(--g-grad-2)) !important;
  color: var(--g-on-grad) !important;
  font-weight: 600;
  text-transform: none;
  border-radius: var(--g-r-control);
  height: 44px !important;
}
</style>
