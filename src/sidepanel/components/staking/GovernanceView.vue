<template>
  <div class="governance-view">
    <!-- Current Delegation Info -->
    <div class="governance-info-card mb-3">
      <div class="info-header">
        <span class="text-caption grey--text text--lighten-1">Your DRep ID</span>
      </div>
      <div class="drep-id-row" v-if="drepId">
        <span class="text-caption white--text">{{ truncate(drepId) }}</span>
        <v-btn icon variant="text" size="x-small" class="ml-1" @click="copyToClipboard(drepId)">
          <v-icon size="x-small" color="var(--g-icon-faint)">mdi-content-copy</v-icon>
        </v-btn>
        <ExplorerLink type="drep" :id="drepId" x-small />
      </div>
      <div v-else class="text-caption grey--text">No DRep ID available</div>

      <div class="info-links mt-2">
        <a href="https://gov.tools/" target="_blank" class="gov-link">
          <v-icon size="x-small" :color="primaryColor" class="mr-1">mdi-open-in-new</v-icon>
          <span class="text-caption">Governance Tools</span>
        </a>
        <a href="https://www.1694.io/en" target="_blank" class="gov-link">
          <v-icon size="x-small" :color="primaryColor" class="mr-1">mdi-open-in-new</v-icon>
          <span class="text-caption">CIP-1694</span>
        </a>
      </div>
    </div>

    <!-- Gero's own DRep, as a suggestion (utils/recommendedDRep.ts): labelled as Gero's, never
         selected for the user, and hidden for good on request. Its Delegate opens the same
         confirm sheet as any row of the list below. -->
    <RecommendedDRepCard
      v-if="recommended"
      stacked
      dismissible
      class="mb-3"
      :record="recommended"
      @delegate="selectRecommended"
      @open="openRecommendedRecord"
      @hide="hideRecommended()"
    />

    <!-- Quick Delegation -->
    <div class="quick-delegate mb-3">
      <v-select item-title="text"
        v-model="delegationModel"
        :items="delegationOptions"
        variant="outlined"
        density="compact"
        hide-details
        placeholder="Quick delegate..."
        class="delegation-select"
        attach
      />
      <v-btn
        size="small"
        class="delegate-action-btn ml-2"
        :disabled="!delegationModel || delegateLoading"
        :loading="delegateLoading"
        @click="quickDelegate"
      >
        Delegate
      </v-btn>
    </div>

    <!-- Search DReps -->
    <v-text-field
      v-model="search"
      density="compact"
      variant="outlined"
      hide-details
      placeholder="Search DReps..."
      prepend-inner-icon="mdi-magnify"
      clearable
      class="drep-search mb-3"
    />

    <!-- Loading -->
    <div v-if="loading" class="text-center py-6">
      <v-progress-circular indeterminate :color="primaryColor" size="32" width="3" />
      <div class="grey--text text-caption mt-2">Loading DReps...</div>
    </div>

    <!-- Error -->
    <div v-else-if="error" class="text-center py-6">
      <v-icon color="error" class="mb-2">mdi-alert-circle-outline</v-icon>
      <div class="grey--text text-caption">{{ error }}</div>
      <v-btn size="x-small" variant="text" :color="primaryColor" class="mt-2" @click="loadDReps(1)">Retry</v-btn>
    </div>

    <!-- DRep List -->
    <div v-else class="drep-list">
      <div v-if="drepsList.length === 0" class="text-center py-6">
        <v-icon color="var(--g-icon-faint)" class="mb-2">mdi-account-group-outline</v-icon>
        <div class="grey--text text-caption">No DReps found</div>
      </div>

      <div
        v-for="drep in drepsList"
        :key="drep.id"
        class="drep-item"
        @click="selectDRep(drep)"
      >
        <div class="drep-item-left">
          <v-avatar size="28" rounded class="mr-2" v-if="toInAppImageUrl(drep.image)">
            <v-img :src="toInAppImageUrl(drep.image) ?? undefined"  />
          </v-avatar>
          <v-avatar size="28" rounded class="mr-2 drep-avatar-placeholder" v-else>
            <v-icon size="small" color="var(--g-icon-faint)">mdi-account</v-icon>
          </v-avatar>
          <div class="drep-info">
            <div class="drep-name">{{ drep.name }}</div>
            <div class="text-caption grey--text">{{ truncate(drep.id) }}</div>
          </div>
        </div>
        <div class="drep-item-right">
          <div class="drep-voting-power">{{ formatVotingPower(drep.voting_power) }}</div>
          <div class="text-caption grey--text">{{ drep.delegators }} del.</div>
        </div>
      </div>

      <!-- Pagination -->
      <div v-if="totalPages > 1" class="pagination-row">
        <v-btn
          icon variant="text"
          size="x-small"
          :disabled="currentPage <= 1 || loading"
          @click="loadDReps(currentPage - 1)"
        >
          <v-icon size="small">mdi-chevron-left</v-icon>
        </v-btn>
        <span class="text-caption grey--text">{{ currentPage }} / {{ totalPages }}</span>
        <v-btn
          icon variant="text"
          size="x-small"
          :disabled="currentPage >= totalPages || loading"
          @click="loadDReps(currentPage + 1)"
        >
          <v-icon size="small">mdi-chevron-right</v-icon>
        </v-btn>
      </div>
    </div>

    <!-- DRep Delegate Bottom Sheet -->
    <BottomSheet
      v-model="showDRepSheet"
      title="Delegate to DRep"
      height="40%"
    >
      <div v-if="selectedDRep" class="delegate-confirm">
        <div class="confirm-drep-info">
          <div class="d-flex align-center mb-2">
            <v-avatar size="32" rounded class="mr-2" v-if="toInAppImageUrl(selectedDRep.image)">
              <v-img :src="toInAppImageUrl(selectedDRep.image) ?? undefined"  />
            </v-avatar>
            <div>
              <div class="text-subtitle-2 white--text font-weight-bold">{{ selectedDRep.name }}</div>
              <div class="text-caption grey--text">{{ truncate(selectedDRep.id) }}</div>
            </div>
          </div>
          <div class="d-flex justify-space-between mb-1">
            <span class="text-caption grey--text">Voting Power</span>
            <span class="text-caption white--text">{{ formatVotingPower(selectedDRep.voting_power) }}</span>
          </div>
          <div class="d-flex justify-space-between mb-1">
            <span class="text-caption grey--text">Delegators</span>
            <span class="text-caption white--text">{{ selectedDRep.delegators }}</span>
          </div>
        </div>

        <v-btn
          block
          class="mt-4 delegate-btn"
          :loading="drepDelegating"
          @click="confirmDRepDelegate"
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
import governanceStoreActions, { governanceStore as governanceStoreState } from '@/stores/governanceStore';
import { drepImageSource, toInAppImageUrl } from '@/modules/governance/utils/govAnchor';
import filtersUtil from '@/shared/utils/filters';
import networks from '@/utils/networks';
import snackbar from '@/plugins/snackbar';
import BottomSheet from '../../components/BottomSheet.vue';
import ExplorerLink from '@/shared/components/ExplorerLink.vue';
import { useChainContext } from '../../composables/useChainContext';
import { useTranslation } from '@/shared/composables/useTranslation';
import { openFullDashboard } from '@/shared/utils/openFullDashboard';
import { setPendingDRepDelegation, PendingDRep, PendingDRepDelegation } from '@/shared/utils/pendingDelegation';
import RecommendedDRepCard from '@/modules/governance/components/dreps/RecommendedDRepCard.vue';
import { delegateTargetOf, useRecommendedDRep } from '@/modules/governance/composables/useRecommendedDRep';
import type { DRepRecord } from '@/shared/utils/drepStats';
import debounce from 'lodash/debounce';

const { t } = useTranslation();
const { themeColors } = useChainContext();
const primaryColor = computed(() => themeColors.value.primary);

const { truncate, toCurrency } = filtersUtil;

const { loggedWallet, account, keys } = toRefs(walletStore);

const {
  dreps: governanceDReps,
  loading,
  error,
  paginationMeta,
} = toRefs(governanceStoreState);

const search = ref('');
const currentPage = ref(1);
const showDRepSheet = ref(false);
const selectedDRep = ref<PendingDRep | null>(null);
const drepDelegating = ref(false);
const delegateLoading = ref(false);
// The value, not the label, crosses to the dashboard — so the handoff survives a
// locale change between the two contexts.
const delegationModel = ref<'abstain' | 'noConfidence' | undefined>(undefined);

const delegationOptions = computed(() => [
  { text: t('governance.abstain'), value: 'abstain' },
  { text: t('governance.noConfidence'), value: 'noConfidence' },
]);

const drepId = computed(() => keys.value?.drep129?.[0]?.address);

const currencySymbol = computed(() => {
  return networks.resolveCurrencySymbol(loggedWallet.value?.chain, loggedWallet.value?.network);
});

const totalPages = computed(() => {
  return paginationMeta.value?.total_pages || 1;
});

const formatVotingPower = (amount: number | string | bigint) => {
  if (!amount) return `${currencySymbol.value}0`;
  return toCurrency(String(amount), false, 2, currencySymbol.value, '', true);
};

const drepsList = computed(() => {
  if (!governanceDReps.value?.length) return [];

  return governanceDReps.value.map(drep => {
    let name = 'N/A';
    const meta = drep.metadata?.meta_json?.body?.['givenName'];
    if (typeof meta === 'string') name = meta;
    else if (meta && typeof meta === 'object' && '@value' in meta && typeof meta['@value'] === 'string') name = meta['@value'];
    const image = drepImageSource(drep);
    return {
      id: drep.drep_id,
      name,
      image,
      delegators: drep.delegators?.length || 0,
      votes: drep.votes?.length || 0,
      voting_power: Number(drep.amount || 0),
      hex: drep.hex,
      has_script: drep.has_script,
    };
  });
});

const loadDReps = async (page: number = 1) => {
  if (!loggedWallet.value) return;
  currentPage.value = page;

  await governanceStoreActions.loadDRepsPaginated(loggedWallet.value, {
    page,
    per_page: 15,
    search: search.value,
    sort_by: 'voting_power',
    sort_direction: 'desc',
  });
};

const debouncedSearch = debounce(() => {
  currentPage.value = 1;
  loadDReps(1);
}, 500);

watch(search, () => {
  debouncedSearch();
});

const selectDRep = (drep: PendingDRep) => {
  selectedDRep.value = drep;
  showDRepSheet.value = true;
};

const { suggestion: recommended, hide: hideRecommended } = useRecommendedDRep();

/** The suggested DRep takes the list's own path: the confirm sheet, then the hand-off. */
const selectRecommended = (record: DRepRecord) => {
  const { id, name, image, hex, has_script, delegators, votes, voting_power } = delegateTargetOf(record);
  selectDRep({ id, name, image, hex, has_script, delegators, votes, voting_power });
};

/** Its record is a dashboard page: the place to check it before delegating. */
const openRecommendedRecord = (drepId: string) => {
  if (!drepId) return;
  void openFullDashboard(`#/governance/dreps/${drepId}`, true);
};

// The panel can't sign a certificate transaction (hardware, PassKey and Keystone
// all live in the dashboard's DRepDelegateDialog), so both delegate paths park
// the choice and hand off. Parking MUST complete before the tab is opened: a
// freshly created dashboard tab reads the handoff on mount.
const handOffDelegation = async (pending: Omit<PendingDRepDelegation, 'createdAt'>) => {
  await setPendingDRepDelegation(pending);
  // The DRep directory is the consumer, so hand off straight to it. `#/governance`
  // now redirects to `governanceMe`, which does not read the handoff -- sending
  // the user there parked a delegation nobody would ever claim.
  await openFullDashboard('#/governance/dreps', true);
  snackbar.fireSuccess(t('miniGero.continueInDashboard'));
};

const confirmDRepDelegate = async () => {
  if (!selectedDRep.value) return;
  drepDelegating.value = true;

  try {
    const drep = selectedDRep.value;
    await handOffDelegation({
      kind: 'drep',
      drep: {
        id: drep.id,
        name: drep.name,
        image: drep.image,
        hex: drep.hex,
        has_script: drep.has_script,
        delegators: drep.delegators,
        votes: drep.votes,
        // chrome.storage.session drops a bigint without a word; the directory reads the string.
        voting_power: drep.voting_power?.toString(),
      },
    });
    showDRepSheet.value = false;
  } catch (err: unknown) {
    console.error('Error delegating to DRep:', err);
    snackbar.setError(t('governance.failedToInitiateDelegation'));
  } finally {
    drepDelegating.value = false;
  }
};

const quickDelegate = async () => {
  const kind = delegationModel.value;
  if (!kind) return;
  delegateLoading.value = true;

  try {
    await handOffDelegation({ kind });
  } catch (err: unknown) {
    console.error('Error with quick delegation:', err);
    snackbar.setError(t('governance.failedToInitiateDelegation'));
  } finally {
    delegateLoading.value = false;
  }
};

const copyToClipboard = (text: string) => {
  navigator.clipboard.writeText(text).catch(() => {});
};

onMounted(async () => {
  await loadDReps(1);

  // Load current DRep info
  if (account.value?.drep_id) {
    await governanceStoreActions.loadDRepById(loggedWallet.value, account.value.drep_id);
  }
});
</script>

<style scoped lang="scss">
.governance-info-card {
  @include g-glass-panel(false);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 12px 14px;
}

.info-header {
  margin-bottom: 4px;
}

.drep-id-row {
  display: flex;
  align-items: center;
}

.info-links {
  display: flex;
  gap: 16px;
}

.gov-link {
  display: flex;
  align-items: center;
  color: var(--g-accent);
  text-decoration: none;
  font-size: 12px;
}

.gov-link:hover {
  text-decoration: underline;
}

.quick-delegate {
  display: flex;
  align-items: center;
}

.delegation-select {
  flex: 1;
}

.delegation-select :deep(.v-field) {
  --v-input-control-height: 36px;
  --v-field-input-padding-top: 0px;
  --v-field-input-padding-bottom: 0px;
  background: var(--g-surface) !important;
  min-height: 36px !important;
}

.delegation-select :deep(.v-field:not(.v-field--focused):not(.v-field--error) .v-field__outline) {
  --v-field-border-opacity: 1;
  color: var(--g-hairline-1);
}

.delegate-action-btn {
  background: transparent !important;
  color: var(--g-text-1) !important;
  font-weight: 600;
  text-transform: none;
  height: 36px !important;
  border-radius: var(--g-r-control);
}

.delegate-action-btn.v-btn--disabled {
  color: var(--g-text-1) !important;
}

.drep-search :deep(.v-field) {
  --v-input-control-height: 36px;
  --v-field-input-padding-top: 0px;
  --v-field-input-padding-bottom: 0px;
  background: var(--g-surface) !important;
  min-height: 36px !important;
}

.drep-search :deep(.v-field:not(.v-field--focused):not(.v-field--error) .v-field__outline) {
  --v-field-border-opacity: 1;
  color: var(--g-hairline-1);
}

.drep-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: calc(100vh - 420px);
  overflow-y: auto;
}

.drep-item {
  @include g-glass-tier(false);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 10px 12px;
  cursor: pointer;
  display: flex;
  justify-content: space-between;
  align-items: center;
  transition: background 0.15s ease;
}

.drep-item:hover {
  @include g-glass-tier-hover(false);
}

.drep-item-left {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
}

.drep-avatar-placeholder {
  background: var(--g-raised);
}

.drep-info {
  min-width: 0;
  overflow: hidden;
}

.drep-name {
  color: var(--g-text-1);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.drep-item-right {
  text-align: right;
  flex-shrink: 0;
  margin-left: 8px;
}

.drep-voting-power {
  color: var(--g-accent);
  font-size: 12px;
  font-weight: 600;
}

.pagination-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 8px 0 4px;
}

/* Delegate confirmation */
.confirm-drep-info {
  @include g-glass-tier(false);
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
