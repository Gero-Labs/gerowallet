<template>
  <BaseDialog :width="850"
    icon="mdi-cog"
    :isOpen="isOpen"
    @close="$emit('close')"
    :title="t('settings.settings')"
    :subtitle="t('settings.modifyWalletAndExtension')"
    :loading="loading"
    :min-height="0"
    scrollable
    :persistent="false"
  >
    <v-card-title class="px-2 py-0">
      <v-tabs
        align-tabs="center"
        v-model="tab"
        color="var(--g-text-0)"
        class="v-tabs-border-bottom mb-0"
        bg-color="transparent"
        show-arrows
      >
        <v-tab
          v-for="tab in tabs"
          :key="tab.value"
          :disabled="tab.disabled"
          style="word-break: keep-all;"
        >
          {{ tab.label }}
          <v-icon color="error" size="x-small" class="ml-1" v-if="tab.badge">
            mdi-circle
          </v-icon>
        </v-tab>
      </v-tabs>
    </v-card-title>
    <v-card-text class="px-3 justify-center text-center pb-0" style="z-index: 1; height: 548px">
<!--      <v-text-field-->
<!--        v-model="search"-->
<!--        placeholder="Search"-->
<!--        prepend-inner-icon="mdi-magnify"-->
<!--        outlined-->
<!--        dense-->
<!--        hide-details-->
<!--        class="mb-4"-->
<!--        :disabled="true"-->
<!--      />-->

      <div v-if="(tab === 0 || tab == null) && walletStore.loggedWallet" class="wallet-settings-actions">
        <GButton tier="secondary" class="import-wallets" :disabled="walletStore.isLocked" @click="openImports">
          <v-icon start>mdi-file-import-outline</v-icon>{{ t('walletImport.title') }}
        </GButton>
        <GButton tier="secondary" class="back-up-wallets" :disabled="walletStore.isLocked" @click="openBackup">
          <v-icon start>mdi-shield-lock-outline</v-icon>{{ t('walletBackup.title') }}
        </GButton>
      </div>
      <v-window v-model="tab" class="transparent settings-tabs" style="overflow: visible">
        <ProfileTab @close="$emit('close')" />
<!--        <PasswordTab />-->
        <CollateralTab />
        <ContactsTab />
        <ConnectedDappsTab />
        <SecurityTab ref="security" :active="isOpen && tab === securityTabIndex" @import-wallets="openImports" />
        <NotificationsTab :active="isOpen && tab === notificationsTabIndex" />
        <AdvancedSettingsTab @loading="loadingChange" @manage-agent="manageAgent" />
      </v-window>
    </v-card-text>
  </BaseDialog>
</template>
<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { ref, computed, watch, nextTick } from 'vue'
import { useRouter } from 'vue-router';
import GButton from '@/shared/components/GButton/GButton.vue';
import BaseDialog             from '@/shared/dialogs/BaseDialog.vue'
import ContactsTab            from '@/modules/dashboard/components/ContactsTab.vue'
import CollateralTab          from '@/modules/dashboard/components/CollateralTab.vue'
import ProfileTab             from '@/modules/dashboard/components/ProfileTab.vue'
import ConnectedDappsTab      from '@/modules/dashboard/components/ConnectedDappsTab.vue'
import AdvancedSettingsTab    from '@/modules/dashboard/components/AdvancedSettingsTab.vue'
import walletStoreDefault, { walletStore } from '@/stores/walletStore';
import SecurityTab from '@/modules/dashboard/components/SecurityTab.vue';
import NotificationsTab from '@/modules/dashboard/components/NotificationsTab.vue';
import { hasNewFeaturesInPath, IMPORT_WALLETS_FEATURE, markFeatureAsSeen } from '@/shared/composables/useFeatureNotifications';

const { t } = useTranslation();

// Props & Emitting
const props = defineProps<{ isOpen: boolean; initialTab?: string }>()
const emit = defineEmits<{ (e: 'close'): void }>()
const router = useRouter();
const security = ref<{ openBackup: () => Promise<void> } | null>(null);

async function openBackup() {
  if (!props.isOpen || walletStore.isLocked || !walletStore.loggedWallet) return;
  tab.value = securityTabIndex.value;
  await nextTick();
  await security.value?.openBackup();
}

async function manageAgent() {
  if (!props.isOpen || walletStore.isLocked || !walletStore.loggedWallet) return;
  emit('close');
  await router.push('/agentic-wallet');
}

async function openImports() {
  if (!props.isOpen || walletStore.isLocked || !walletStore.loggedWallet) return;
  markFeatureAsSeen(IMPORT_WALLETS_FEATURE);
  // Reuse the signed-in Add Wallet route. No wallet data is passed in the URL.
  const failure = await router.push({ path: '/welcome', query: { addWallet: '1', importWallets: '1' } });
  if (!failure) emit('close');
}

// Derive whether we've ever loaded a backup setting
const hasBackup = computed(() => walletStoreDefault.hasBackup())

// Read the actual backup‐enabled flag (defaults to true)
const getBackup = computed(() => walletStoreDefault.getBackup())

// Show a badge if the user *should* back up
const shouldBackup = computed(() => hasBackup.value && !getBackup.value)

// Check if there are new features in the security section
const hasNewSecurityFeatures = computed(() => hasNewFeaturesInPath(['settings', 'security']))

// Check if there are new features in the profile section (e.g., German language)
const hasNewProfileFeatures = computed(() => hasNewFeaturesInPath(['settings', 'profile']))

// Check if there are new features in the advanced section (e.g., default extension mode)
const hasNewAdvancedFeatures = computed(() => hasNewFeaturesInPath(['settings', 'advanced']))

// Check if there are new features in the collateral section (e.g., auto-detect banner)
const hasNewCollateralFeatures = computed(() => hasNewFeaturesInPath(['settings', 'collateral']))

// Local reactive state
const tab     = ref<number | null>(null)
const loading = ref(false)
const visitedAdvancedTab = ref(false)

// Build your tab array, injecting the dynamic badge
const tabs = computed(() => [
  { label: t('settings.profile'), value: 'profile', badge: hasNewProfileFeatures.value },
  // { label: 'Password', value: 'password' },
  { label: t('settings.collateral'), value: 'collateral', disabled: false, badge: hasNewCollateralFeatures.value },
  { label: t('settings.contacts'), value: 'contacts', disabled: false },
  { label: t('settings.dapps'), value: 'connectedDapps', disabled: false },
  { label: t('settings.security'), value: 'security', disabled: false, badge: shouldBackup.value || hasNewSecurityFeatures.value },
  { label: t('settings.notifications'), value: 'notifications', disabled: false },
  { label: t('settings.advanced'), value: 'advanced', disabled: false, badge: hasNewAdvancedFeatures.value },
])

const securityTabIndex = computed(() => tabs.value.findIndex(t => t.value === 'security'));
const notificationsTabIndex = computed(() => tabs.value.findIndex(t => t.value === 'notifications'));

// Track when user visits the Advanced tab
const advancedTabIndex = computed(() => tabs.value.findIndex(t => t.value === 'advanced'));
watch(tab, (val) => {
  if (val === advancedTabIndex.value) {
    visitedAdvancedTab.value = true;
  }
});

// Jump to a specific tab when initialTab prop changes or dialog opens
// Mark seen advanced features when dialog closes
watch(
  () => props.isOpen,
  (open) => {
    if (open && props.initialTab) {
      const idx = tabs.value.findIndex(t => t.value === props.initialTab);
      if (idx >= 0) tab.value = idx;
    }
    if (!open && visitedAdvancedTab.value) {
      markFeatureAsSeen('settings.advanced.defaultExtensionMode');
      markFeatureAsSeen('settings.advanced.autoWithdrawRewards');
      markFeatureAsSeen('settings.advanced.submitApi');
      visitedAdvancedTab.value = false;
    }
  }
);

// Handle loading events from AdvancedSettingsTab
function loadingChange(val: boolean) {
  loading.value = val
}
</script>
<style scoped>
.wallet-settings-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-3);
  margin: var(--g-s-2) 0 var(--g-s-4);
}
.wallet-settings-actions > * { flex: 1 1 auto; }
</style>
<style>
.v-tabs-border-bottom {
  border-bottom: 2px var(--g-line-333) solid;
  margin-bottom: 1rem;
}

.v-tab {
  font-size: 0.75rem !important;
}
.no-shadow{
  box-shadow: none !important;
}
</style>
