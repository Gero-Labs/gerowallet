<template>
  <v-app>
    <notifications></notifications>
    <!-- Pushes that arrive while this page is focused (B8): top right, its own host. -->
    <NotifySnackbar />
    <!-- The lens filters the `glass-lens` material bends through. -->
    <GlassLensDefs />

    <!-- Pre-switch unlock: authenticate the target MPC wallet before switching to
         it, without logging out the current wallet. -->
    <LockScreen
      v-if="pendingSwitchWallet"
      :key="'preswitch-' + pendingSwitchWallet.id"
      :target-wallet="pendingSwitchWallet"
      @switch-unlocked="onSwitchUnlocked"
      @cancel="pendingSwitchWallet = null"
    />

    <!-- No wallet exists -->
    <template v-else-if="!hasWallets">
      <PendingRequestBanner />
      <NoWalletScreen />
    </template>

    <!-- Wallet selection needed -->
    <template v-else-if="!hasActiveWallet">
      <PendingRequestBanner />
      <AgentUnlockBanner />
      <WalletSelector
        :loading-wallet-id="loggingInWalletId"
        :error-message="loginError"
        @select="onWalletSelect"
      />
    </template>

    <!-- Wallet locked -->
    <template v-else-if="isLocked">
      <PendingRequestBanner />
      <AgentUnlockBanner />
      <LockScreen />
    </template>

    <!-- Logged in — show main UI -->
    <template v-else>
      <MiniLayout
        @wallet-switch="showWalletSwitcher = true"
        @notifications="showNotifications = true"
        @settings="openDashboardSettings()"
      />
    </template>

    <!-- Approval overlay: rendered whenever a signable session exists -->
    <DAppOverlay v-if="hasActiveWallet && !isLocked" />

    <!-- A paired AI app's payment request: brought up here to be reviewed and approved. -->
    <AgentPaymentSheet v-if="hasActiveWallet && !isLocked" ref="agentPaymentSheet" @count="agentRequestCount = $event" />

    <!-- Wallet switcher bottom sheet (available from header) -->
    <BottomSheet v-model="showWalletSwitcher" :title="t('miniGero.selectWallet')" height="85%">
      <WalletSelector
        compact
        :loading-wallet-id="loggingInWalletId"
        :error-message="loginError"
        @select="onWalletSwitch"
      />
    </BottomSheet>

    <!-- The bell's inbox (B-M3): the dashboard's notification centre in a sheet. Rows route on
         the panel's router where a page exists and hand over to the full dashboard otherwise. -->
    <BottomSheet v-model="showNotifications" height="85%">
      <NotifyInbox
        surface="sidepanel"
        :open="showNotifications"
        :legacy-count="legacyCount"
        :agent-requests="agentRequestCount"
        :earn-notices="earnNotices"
        @close="showNotifications = false"
        @agent-requests="openAgentRequests()"
        @legacy="openDashboardCollectibles()"
        @earn="openEarnClaim($event)"
        @earn-read="markEarnRead()"
        @settings="openDashboardSettings('notifications')"
      />
    </BottomSheet>

    <!-- A broadcast announcement in full: opened from the inbox, a snackbar or `?announcement=<id>`. -->
    <AnnouncementSheet v-if="hasActiveWallet && !isLocked" />

    <!-- Global, so every hardware-wallet signing path gets the "continue on
         your device" prompt without each sheet re-declaring it. -->
    <HardwareSignPrompt />
    <!-- One-time "Restart your local proof server" notice (proofServerRestartNotice.ts),
         here too for people who only use the side panel; waits behind the open sheets. -->
    <ProofServerRestartNotice
      v-if="hasActiveWallet && !isLocked"
      :suppressed="showWalletSwitcher || showNotifications || dappRequestPending || announcementOpen"
      @open-change="proofServerNoticeOpen = $event"
    />
    <!-- "Enjoying Gero?" (services/ratingPrompt): home page only, behind every sheet and request. -->
    <RatingPrompt
      v-if="hasActiveWallet && !isLocked"
      :suppressed="route.name !== 'home' || showWalletSwitcher || showNotifications || dappRequestPending || announcementOpen || proofServerNoticeOpen"
    />
    <!-- In-app toast for a push that arrives while the panel is focused (B8). -->

  </v-app>
</template>
<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue';
import i18n, { updateI18nLocale } from '@/plugins/i18n';
import { geroStore } from '@/stores/geroStore';
import { walletStore } from '@/stores/walletStore';
import { loginFromPanel } from './services/panelLogin';
import ProofServerRestartNotice from '@/modules/midnight/ProofServerRestartNotice.vue';
import RatingPrompt from '@/shared/components/RatingPrompt.vue';
import { useRoute, useRouter } from 'vue-router';
import MiniLayout from './layouts/MiniLayout.vue';
import NoWalletScreen from './components/NoWalletScreen.vue';
import WalletSelector from './components/WalletSelector.vue';
import LockScreen from './components/LockScreen.vue';
import DAppOverlay from './components/DAppOverlay.vue';
import PendingRequestBanner from './components/PendingRequestBanner.vue';
import AgentPaymentSheet from './components/AgentPaymentSheet.vue';
import AgentUnlockBanner from './components/AgentUnlockBanner.vue';
import BottomSheet from './components/BottomSheet.vue';
import AnnouncementSheet from './components/AnnouncementSheet.vue';
import { announcementsStore } from '@/stores/announcementsStore';
import { hub, initDappRequestHub } from './services/dappRequestHub';
import HardwareSignPrompt from '@/shared/components/HardwareSignPrompt.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import NotifySnackbar from '@/shared/components/NotifySnackbar.vue';
import GlassLensDefs from '@/shared/components/glass/GlassLensDefs.vue';
import NotifyInbox from '@/shared/components/NotifyInbox.vue';
import { EARN_HOME } from '@/modules/earn/earnNav';
import { useEarnNotices, type EarnNotice } from '@/modules/earn/useEarnNotices';
import { useLegacyListings } from '@/shared/composables/useLegacyListings';
import { useAvailableWallets } from '@/shared/composables/useAvailableWallets';
import { openFullDashboard } from '@/shared/utils/openFullDashboard';
import { useNotifyPresent } from '@/shared/composables/useNotifyPresent';
import { Wallet } from '@/models/types';
import { secretsWallet, secretsWalletId } from '@/shared/utils/walletAccount';
import { useChainContext } from './composables/useChainContext';
import { startAppearanceSync } from '@/shared/appearance/useAppearance';
import { useMidnightTokenCatalog } from '@/shared/composables/useMidnightTokenCatalog';
import { requestSettingsTabOnLoad } from '@/services/notify/notifyStorage';
import { setUsageSurface, trackUsage } from '@/services/usageCounters/trackUsage';
import { reportPageOpened } from '@/services/usageCounters/reportPageOpened';

const { t } = useTranslation();
// Answer the worker's NOTIFY_PRESENT when the panel is the focused page (B8).
useNotifyPresent('sidepanel');

// Initialize chain context — applies CSS variables for the active wallet's theme.
// Other components that call useChainContext() reuse the singleton CSS-variable watcher.
useChainContext();
// Keeps data-theme in step with the stored appearance and the system scheme.
startAppearanceSync();
// Token names on Midnight screens come from Nexus's catalog (midnightTokenCatalog.ts).
useMidnightTokenCatalog();

// Anonymous usage counters: this page is the side panel, and opening it is activity.
setUsageSurface('sidepanel');
onMounted(() => {
  reportPageOpened();
  trackUsage({ type: 'feature_open', subject: 'sidepanel_open' });
});

// Panel-lifetime dApp port: must outlive lock/logout so requests park instead
// of being rejected when the overlay unmounts.
initDappRequestHub();

const showWalletSwitcher = ref(false);
const showNotifications = ref(false);
// A paired AI app's payment requests that wait: the bell lists them, and its row brings the sheet back.
const agentPaymentSheet = ref<{ open: () => void } | null>(null);
const agentRequestCount = ref(0);
function openAgentRequests() {
  showNotifications.value = false;
  agentPaymentSheet.value?.open();
}
// Items stuck on a closed marketplace (NFT rescue): the inbox's "Needs you" row. Calling the
// composable here starts its lookup with the panel; opening the sheet asks again (it also retries
// a failed lookup). The lookup is off (count 0) unless the isNftMarketEnabled flag is on and the
// logged wallet is Cardano mainnet.
const { count: legacyCount, refresh: refreshLegacyListings } = useLegacyListings();
watch(showNotifications, (isOpen) => { if (isOpen) void refreshLegacyListings(); });
// Claims waiting on Earn, in the bell. Staking has a page in the panel; the rest opens in the dashboard.
const { notices: earnNotices, pathOf: earnPathOf, markRead: markEarnRead } = useEarnNotices();
function openEarnClaim(id: EarnNotice['id']) {
  showNotifications.value = false;
  markEarnRead(id);
  const path = earnPathOf(id);
  if (path === '/staking') void router.push(path);
  else if (path === EARN_HOME) void router.push('/earn');
  else void openFullDashboard(`#${path}`, true);
}
// When set, a full-screen pre-switch unlock overlay is shown for this target MPC
// wallet — we authenticate it (Google + passkey/password) BEFORE switching, so the
// current wallet stays active until the switch actually completes.
const pendingSwitchWallet = ref<Wallet | null>(null);

// The same rule as the wallet list this screen then shows (WalletSelector): a
// stored wallet the list hides must not count as "a wallet exists".
const { hasWallets } = useAvailableWallets();
const hasActiveWallet = computed(() => !!walletStore.loggedWallet);
/** A DApp request is waiting for approval: the restart notice never opens over it. */
const dappRequestPending = computed(() => !!hub.currentRequest.value || hub.requestQueue.value.length > 0);
// An announcement opened in full (AnnouncementSheet): the notice waits behind it too.
const announcementOpen = computed(() => announcementsStore.state.openId !== null);
const proofServerNoticeOpen = ref(false);
const route = useRoute();
const router = useRouter();
const isLocked = computed(() => walletStore.isLocked);

// A window the worker opened for an AI assistant's unlock request (agentBridge/service.ts
// `openUnlock`) has done its job once the wallet is open: it closes itself. Only on the change
// from shut to open, and only for the exact shape of that window's parameter.
const openedForAgentUnlock = /^[0-9a-f]{8}$/.test(new URLSearchParams(window.location.search).get('agentUnlock') ?? '');
if (openedForAgentUnlock) {
  watch(() => hasActiveWallet.value && !isLocked.value, (open, wasOpen) => {
    if (open && wasOpen === false) window.close();
  });
}
// No Gero Companion dock here by design: the mini panel is ~360px of
// single-purpose surface, and a fixed FAB parked over it covered the very
// balances, addresses and signing details the user opened the panel to read.
// Support lives on the full dashboard only (see options/App.vue).

// Watch locale changes from geroStore
watch(() => geroStore.config?.locale, async (newLocale, oldLocale) => {
  if (!newLocale || i18n.locale === newLocale) return;
  if (!oldLocale && newLocale === 'us' && i18n.locale !== 'us') return;
  await updateI18nLocale(newLocale);
}, { immediate: true });
// Login was the single most-repeated moment in the panel with zero feedback
// — tapping a wallet did nothing visible until the whole screen swapped out
// from under the logged-in branch (or never did, on failure, with only a
// console.error). Per-row spinner + a real error message close that gap.
const loggingInWalletId = ref<number | null>(null);
const loginError = ref('');

// Core network login: performs the LOGIN round-trip and surfaces spinner/error
// feedback. Both the direct-select and switcher paths funnel through here.
async function doLogin(wallet: Wallet): Promise<boolean> {
  loggingInWalletId.value = wallet.id;
  loginError.value = '';
  try {
    const success = await loginFromPanel(wallet);
    if (!success) loginError.value = t('miniGero.loginFailed');
    return success;
  } catch (e) {
    console.error('Login error:', e);
    loginError.value = t('miniGero.loginFailed');
    return false;
  } finally {
    loggingInWalletId.value = null;
  }
}

/**
 * An account of the unlocked wallet: the accounts of one Google wallet share its
 * session, so switching between them needs no new sign-in.
 */
function inUnlockedGroup(wallet: Wallet): boolean {
  const logged = walletStore.loggedWallet;
  return !!logged && !walletStore.isLocked && secretsWallet(wallet, geroStore.wallets).id === secretsWalletId(logged);
}

async function onWalletSelect(wallet: Wallet) {
  // Already the active, unlocked wallet → nothing to do.
  if (wallet.id === walletStore.loggedWallet?.id && !walletStore.isLocked) {
    showWalletSwitcher.value = false;
    return;
  }
  // MPC "Sign in with Google" wallets are authenticated BEFORE the switch: show the
  // pre-switch unlock overlay (Google + passkey/password) which reconstructs the
  // target's key WITHOUT logging out the current wallet. onSwitchUnlocked then does
  // the real LOGIN; cancel keeps the current wallet. Non-MPC wallets log in directly.
  if (wallet.encryptionMethod === 'mpc' && !inUnlockedGroup(wallet)) {
    showWalletSwitcher.value = false;
    pendingSwitchWallet.value = wallet;
    return;
  }
  await doLogin(wallet);
}

// From the wallet-switcher sheet. MPC and already-active wallets manage the sheet
// themselves inside onWalletSelect (the MPC path opens the pre-switch overlay). For
// a normal login we must await it and only close the sheet on success — closing it
// synchronously tore down this WalletSelector instance, and with it the spinner/error
// banner, before either could ever be seen from the switcher path.
async function onWalletSwitch(wallet: Wallet) {
  if (
    (wallet.encryptionMethod === 'mpc' && !inUnlockedGroup(wallet)) ||
    (wallet.id === walletStore.loggedWallet?.id && !walletStore.isLocked)
  ) {
    await onWalletSelect(wallet);
    return;
  }
  const success = await doLogin(wallet);
  if (success) showWalletSwitcher.value = false;
}

async function onSwitchUnlocked(wallet: Wallet) {
  pendingSwitchWallet.value = null;
  await doLogin(wallet);
}

/**
 * The inbox row for stuck items: the card that gets them back lives on the full dashboard, at
 * Portfolio -> Collectibles. An open dashboard tab is sent there too (forceNavigate), since the
 * whole point of the click is to land on that view.
 */
function openDashboardCollectibles() {
  showNotifications.value = false;
  void openFullDashboard('#/?view=collectibles', true);
}

/** Open the full dashboard's settings dialog, on a given tab when asked (the bell's Settings link). */
function openDashboardSettings(tab?: string) {
  void requestSettingsTabOnLoad(tab ? { tab } : true);
  const dashboardUrl = chrome.runtime.getURL('index.html');
  try {
    chrome.tabs.query({ url: `${dashboardUrl}*` }, (tabs) => {
      if (tabs.length > 0 && tabs[0].id !== undefined) {
        chrome.tabs.update(tabs[0].id, { active: true });
        if (tabs[0].windowId !== undefined) {
          chrome.windows.update(tabs[0].windowId, { focused: true });
        }
      } else {
        chrome.tabs.create({ url: dashboardUrl });
      }
    });
  } catch (e) {
    console.warn('Failed to query dashboard tabs, opening new tab:', e);
    chrome.tabs.create({ url: dashboardUrl });
  }
}

</script>
<style>
.custom-tooltip {
  background-color: var(--g-overlay) !important;
  border: 1px solid var(--g-hairline-3) !important;
  border-radius: var(--g-r-card) !important;
  box-shadow: var(--g-shadow-menu) !important;
  isolation: isolate !important;
  padding: 12px 16px !important;
  max-width: 300px !important;
}
</style>
