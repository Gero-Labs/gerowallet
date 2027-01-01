<template>
  <div class="mini-page staking-page">
    <EarnBackButton class="mb-2" @back="router.push('/earn')" />
    <!-- Pool list or governance -->
    <div class="segment-toggle-wrapper">
      <GSegmented
        v-model="activeTab"
        block
        :ariaLabel="$t('staking.title')"
        :options="[
          { value: 0, label: $t('miniGero.stakepool'), icon: 'mdi-server-network' },
          { value: 1, label: $t('miniGero.governance'), icon: 'mdi-vote' },
        ]"
      />
    </div>

    <!-- Status Card (always visible) -->
    <StakingStatusCard
      :claim-loading="claimLoading"
      class="mb-3"
      @claim="handleClaim"
    />

    <!-- Active View -->
    <PoolListView v-if="activeTab === 0" />
    <GovernanceView v-else />

    <!-- Claim Rewards Bottom Sheet -->
    <BottomSheet
      v-model="showClaimSheet"
      :title="$t('miniGero.claimRewards')"
      height="35%"
    >
      <div class="claim-confirm">
        <div class="claim-info-card">
          <div class="d-flex justify-space-between mb-2">
            <span class="text-caption grey--text">{{ $t('miniGero.claimableRewards') }}</span>
            <span class="text-body-2 font-weight-bold" style="color: var(--g-accent);">{{ formattedRewards }}</span>
          </div>
          <div v-if="claimGatedByDRep" class="drep-warning">
            <v-icon size="small" color="warning" class="mr-1">mdi-alert-outline</v-icon>
            <span class="text-caption warning--text">{{ $t('miniGero.drepRequired') }}</span>
          </div>
        </div>

        <v-btn
          block
          class="mt-4 claim-btn"
          :loading="claimLoading"
          :disabled="claimGatedByDRep"
          @click="confirmClaim"
        >
          {{ claimGatedByDRep ? $t('miniGero.delegateDRepFirst') : $t('miniGero.confirmWithdrawal') }}
        </v-btn>

        <v-btn
          v-if="claimGatedByDRep"
          block
          variant="text"
          size="small"
          :color="primaryColor"
          class="mt-2 text-none"
          @click="goToGovernance"
        >
          {{ $t('miniGero.goToGovernance') }}
        </v-btn>
      </div>
    </BottomSheet>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, toRefs, watch, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { walletStore } from '@/stores/walletStore';
import stakingStoreActions from '@/stores/stakingStore';
import governanceStoreActions from '@/stores/governanceStore';
import filters from '@/shared/utils/filters';
import networks from '@/utils/networks';
import StakingStatusCard from '../components/staking/StakingStatusCard.vue';
import PoolListView from '../components/staking/PoolListView.vue';
import GovernanceView from '../components/staking/GovernanceView.vue';
import EarnBackButton from '@/modules/earn/EarnBackButton.vue';
import BottomSheet from '../components/BottomSheet.vue';
import GSegmented from '@/shared/components/GSegmented/GSegmented.vue';
import { useChainContext } from '../composables/useChainContext';

const router = useRouter();
const activeTab = ref(0);
const showClaimSheet = ref(false);
const claimLoading = ref(false);

const { themeColors } = useChainContext();
const primaryColor = computed(() => themeColors.value.primary);
const { loggedWallet, account } = toRefs(walletStore);

const currencySymbol = computed(() => {
  return networks.resolveCurrencySymbol(loggedWallet.value?.chain, loggedWallet.value?.network);
});

const formattedRewards = computed(() => {
  if (!account.value?.withdrawable_amount) return `${currencySymbol.value}0`;
  return filters.toCurrency(
    account.value.withdrawable_amount,
    false,
    6,
    currencySymbol.value
  );
});

const hasDRepDelegation = computed(() => {
  return !!account.value?.drep_id;
});

// DRep delegation is a Cardano Conway-era requirement for reward withdrawal.
const claimGatedByDRep = computed(() => !hasDRepDelegation.value);

const handleClaim = () => {
  showClaimSheet.value = true;
};

const confirmClaim = async () => {
  claimLoading.value = true;
  try {
    // Open full dashboard for withdrawal signing
    const optionsUrl = chrome.runtime.getURL('index.html#/staking');
    chrome.tabs.create({ url: optionsUrl });
    showClaimSheet.value = false;
  } catch (err) {
    console.error('Error initiating claim:', err);
  } finally {
    claimLoading.value = false;
  }
};

const goToGovernance = () => {
  showClaimSheet.value = false;
  activeTab.value = 1;
};

// Load current pool data on mount
onMounted(async () => {
  if (account.value?.pool_id && loggedWallet.value) {
    stakingStoreActions.clearCurrentPool();
    await stakingStoreActions.loadPoolById(loggedWallet.value, account.value.pool_id);
  }

  if (account.value?.drep_id && loggedWallet.value) {
    await governanceStoreActions.loadDRepById(loggedWallet.value, account.value.drep_id);
  }
});

// Reload pool data when account changes
watch(
  () => account.value?.pool_id,
  async (newPoolId) => {
    if (newPoolId && loggedWallet.value) {
      stakingStoreActions.clearCurrentPool();
      await stakingStoreActions.loadPoolById(loggedWallet.value, newPoolId);
    }
  }
);

watch(
  () => account.value?.drep_id,
  async (newDRepId) => {
    if (newDRepId && loggedWallet.value) {
      await governanceStoreActions.loadDRepById(loggedWallet.value, newDRepId);
    }
  }
);
</script>

<style scoped lang="scss">
.staking-page {
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  height: 100%;
}

.segment-toggle-wrapper {
  display: flex;
  justify-content: center;
  margin-bottom: 12px;
}

/* Claim confirmation */
.claim-info-card {
  @include g-glass-panel(false);
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 14px;
}

.drep-warning {
  display: flex;
  align-items: center;
  margin-top: 8px;
  padding: 8px;
  background: var(--g-warning-fill);
  border-radius: var(--g-r-control);
}

.claim-btn {
  background: linear-gradient(135deg, var(--g-grad-1), var(--g-grad-2)) !important;
  color: var(--g-on-grad) !important;
  font-weight: 600;
  text-transform: none;
  border-radius: var(--g-r-control);
  height: 44px !important;
}

.claim-btn.v-btn--disabled {
  background: var(--g-raised) !important;
  color: var(--g-text-3) !important;
}
</style>
