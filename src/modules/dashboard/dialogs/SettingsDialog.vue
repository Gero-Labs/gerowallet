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
          :value="tab.value"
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

      <v-window v-model="tab" class="transparent settings-tabs" style="overflow: visible">
        <!-- A page is matched to its tab by value, so a tab hidden for a chain shifts no other. -->
        <ProfileTab value="profile" @close="$emit('close')" />
<!--        <PasswordTab />-->
        <CollateralTab v-if="collateralShown" value="collateral" />
        <ContactsTab value="contacts" />
        <ConnectedDappsTab value="connectedDapps" @close="$emit('close')" />
        <SecurityTab value="security" :active="isOpen && tab === 'security'" />
        <NotificationsTab value="notifications" :active="isOpen && tab === 'notifications'" />
        <AdvancedSettingsTab value="advanced" @loading="loadingChange" />
      </v-window>
    </v-card-text>
  </BaseDialog>
</template>
<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { ref, computed, watch } from 'vue'
import BaseDialog             from '@/shared/dialogs/BaseDialog.vue'
import ContactsTab            from '@/modules/dashboard/components/ContactsTab.vue'
import CollateralTab          from '@/modules/dashboard/components/CollateralTab.vue'
import ProfileTab             from '@/modules/dashboard/components/ProfileTab.vue'
import ConnectedDappsTab      from '@/modules/dashboard/components/ConnectedDappsTab.vue'
import AdvancedSettingsTab    from '@/modules/dashboard/components/AdvancedSettingsTab.vue'
import walletStoreDefault, { walletStore } from '@/stores/walletStore';
import { Blockchain } from '@/models/types';
import SecurityTab from '@/modules/dashboard/components/SecurityTab.vue';
import NotificationsTab from '@/modules/dashboard/components/NotificationsTab.vue';
import { hasNewFeaturesInPath, markFeatureAsSeen } from '@/shared/composables/useFeatureNotifications';

const { t } = useTranslation();

// Props & Emitting
const props = defineProps<{ isOpen: boolean; initialTab?: string }>()
defineEmits<{ (e: 'close'): void }>()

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
const tab     = ref<string | null>(null)
const loading = ref(false)
const visitedAdvancedTab = ref(false)

// Collateral is ADA set aside for Cardano smart contracts: no other chain has it.
const collateralShown = computed(() => walletStore.loggedWallet?.chain === Blockchain.CARDANO)

// Build your tab array, injecting the dynamic badge
const tabs = computed(() => [
  { label: t('settings.profile'), value: 'profile', badge: hasNewProfileFeatures.value },
  // { label: 'Password', value: 'password' },
  ...(collateralShown.value
    ? [{ label: t('settings.collateral'), value: 'collateral', disabled: false, badge: hasNewCollateralFeatures.value }]
    : []),
  { label: t('settings.contacts'), value: 'contacts', disabled: false },
  { label: t('settings.connections'), value: 'connectedDapps', disabled: false },
  { label: t('settings.security'), value: 'security', disabled: false, badge: shouldBackup.value || hasNewSecurityFeatures.value },
  { label: t('settings.notifications'), value: 'notifications', disabled: false },
  { label: t('settings.advanced'), value: 'advanced', disabled: false, badge: hasNewAdvancedFeatures.value },
])

// The open tab can go away with the wallet (Collateral, on a switch to another chain).
watch(tabs, (list) => {
  if (tab.value && !list.some(item => item.value === tab.value)) tab.value = 'profile';
});

// Track when user visits the Advanced tab
watch(tab, (val) => {
  if (val === 'advanced') {
    visitedAdvancedTab.value = true;
  }
});

// Jump to a specific tab when initialTab prop changes or dialog opens
// Mark seen advanced features when dialog closes
watch(
  () => props.isOpen,
  (open) => {
    if (open && props.initialTab) {
      // Set only to a tab this wallet has; otherwise the dialog stays where it was.
      if (tabs.value.some(item => item.value === props.initialTab)) tab.value = props.initialTab;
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
