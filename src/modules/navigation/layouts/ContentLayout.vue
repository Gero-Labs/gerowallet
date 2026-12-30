<template>
  <div>
    <v-app style="background: transparent !important">
      <v-main style="position: relative; z-index: 1; background: var(--g-canvas) !important">
        <v-container class="dashboard-container pa-0" style="position: relative">
          <!-- Background - Confined to dashboard working area -->
          <div
            :class="[dashboardBackground.className, { 'is-light': resolvedTheme === 'light' }]"
            :style="{ backgroundImage: `url(${dashboardBackground.image})` }"
          ></div>
          <!-- Seasonal: over the art, behind the content. -->
          <FestiveSnow class="dashboard-snow" />

          <v-layout>
            <NavigationDrawer v-model="drawer" />
            <v-main tag="div" class="dashboard-content">
              <v-sheet data-help-scroll ref="scrollContainer" style="height: 100vh; width: 100%; overflow-y: scroll; background-color: transparent" @scroll="onSheetScroll">
                <v-row no-gutters v-if="isBeta">
                  <v-col cols="12">
                    <v-alert color="warning" style="color: rgb(var(--v-theme-on-warning))" class="pa-2 px-3 text-center">
                      <!-- One message: the bold words and the link are its {beta} and {link} slots. -->
                      <i18n-t keypath="navigation.betaVersionNotice">
                        <template #beta><strong>{{ $t('navigation.betaVersionNoticeBold') }}</strong></template>
                        <template #link>
                          <a
                            style="color: rgb(var(--v-theme-on-warning)); font-weight: 700"
                            :href="CHROME_WEB_STORE_URL_SIDEBAR"
                            target="_blank"
                            >{{ $t('navigation.geroDashboard') }}</a
                          >
                        </template>
                      </i18n-t>
                    </v-alert>
                  </v-col>
                </v-row>
                <div class="d-flex flex-column justify-start no-gutters px-4 bg-transparent">
                  <v-toolbar ref="navBarRef" flat color="transparent" class="wallet-toolbar" :class="{ 'wallet-toolbar--actions': !emptyStateShowing }">
                    <v-app-bar-nav-icon v-if="$vuetify.display.mobile" @click.stop="drawer = !drawer" />

                    <!-- Global Search Field -->
                    <v-tooltip location="bottom" :disabled="!compactNav" content-class="custom-tooltip">
                      <template v-slot:activator="{ props: activatorProps }">
                        <div
                          :class="['nav-search-field', { 'nav-search-compact': compactNav }]"
                          @click="openGlobalSearch"
                          v-bind="activatorProps"

                        >
                          <v-icon size="16" color="var(--g-accent)" class="nav-search-icon">mdi-magnify</v-icon>
                          <template v-if="!compactNav">
                            <span class="nav-search-placeholder">{{ t('search.globalPlaceholder') }}</span>
                            <span class="nav-search-shortcut">Ctrl+K</span>
                          </template>
                        </div>
                      </template>
                      <span>{{ t('common.labelParens', { label: t('search.globalPlaceholder'), value: 'Ctrl+K' }) }}</span>
                    </v-tooltip>

                    <v-spacer />

                    <QuickActionsBox :compact="compactNav" :hide-buttons="emptyStateShowing" />

                    <v-spacer />

                    <v-tooltip
                      location="bottom"
                      :content-class="
                        isMidnightPaused
                          ? 'network-tooltip connecting'
                          : (isMidnight ? isMidnightConnected : connected)
                          ? 'network-tooltip'
                          : (isMidnight ? isMidnightConnecting : connecting)
                          ? 'network-tooltip connecting'
                          : 'network-tooltip offline'
                      "
                    >
                      <template v-slot:activator="{ props: activatorProps }">
                        <!-- Focusable, so keyboard and touch users can open the status tooltip. -->
                        <div
                          style="display: flex; align-items: center; gap: 4px"
                          :style="{ minWidth: (compactNav || isMidnight || isBitcoin || isSolana) ? '20px' : '60px' }"
                          v-bind="activatorProps"
                          tabindex="0"
                          role="button"
                          :aria-label="t('common.labelValue', { label: t('navigation.status'), value: networkStatusText })"
                        >
                          <!-- Midnight: a connected socket whose blocks are old is "Paused", never
                               "Online": a chip on the muted warning pair, with no streaming animation. -->
                          <span v-if="isMidnightPaused" class="network-paused-chip t-caption" data-test="network-chip-paused">
                            <v-icon size="small" color="warning">mdi-pause-circle-outline</v-icon>
                            {{ t('midnight.dataPaused.chip') }}
                          </span>
                          <span v-else class="network-icon-wrap">
                            <v-icon
                              size="small"
                              :color="(isMidnight ? isMidnightConnected : connected) ? primaryColor : (isMidnight ? isMidnightConnecting : connecting) ? 'warning' : 'error'"
                              :class="{ 'sync-animation': (isMidnight ? isMidnightConnected : isSyncing), 'connecting-animation': (isMidnight ? isMidnightConnecting : connecting) }"
                              data-test="network-chip-icon"
                            >
                              {{ (isMidnight ? isMidnightConnected : connected) ? 'mdi-lan-connect' : (isMidnight ? isMidnightConnecting : connecting) ? 'mdi-lan-pending' : 'mdi-lan-disconnect' }}
                            </v-icon>
                            <!-- Funds in the balance still being checked against the chain (issue 1515):
                                 a dot here, the words in the tooltip below, nothing on the page. -->
                            <ConfirmingFundsDot class="network-icon-wrap__dot" />
                          </span>

                          <!-- Small progress bar (hidden in compact mode).
                               Cardano: epoch-slot percentage as a definite value.
                               Midnight/Bitcoin: no epoch concept, so no bar at all —
                               the connection icon already carries the status. -->
                          <v-progress-linear
                            v-if="!compactNav && !isMidnight && !isBitcoin && !isSolana"
                            class="epoch-progress-liquid-glass"
                            :aria-label="t('dashboard.epoch')"
                            height="8"
                            :buffer-value="isMidnight ? 100 : epochSlotPercentage"
                            :model-value="isMidnight ? 100 : epochSlotPercentage"
                            :color="(isMidnight ? isMidnightConnected : connected) ? primaryColor : (isMidnight ? isMidnightConnecting : connecting) ? 'warning' : 'error'"
                            bg-color="transparent"
                            style="width: 50px"
                            striped
                            :stream="isMidnight ? isMidnightConnected : connected"
                            :indeterminate="isMidnight ? isMidnightConnecting : connecting"
                          ></v-progress-linear>
                        </div>
                      </template>

                      <div class="network-tooltip-content">
                        <div><strong>{{ t('common.labelColon', { label: t('navigation.network') }) }}</strong> {{ networkDisplay }}</div>
                        <!-- A local clock time looks fresh while the data is not: hidden while paused. -->
                        <div v-if="!isMidnightPaused"><strong>{{ t('common.labelColon', { label: t('navigation.lastSync') }) }}</strong> {{ lastSyncTimestamp }}</div>
                        <template v-if="isMidnight">
                          <div>
                            <strong>Block:</strong>
                            <span class="g-num">{{ midnightTip?.hash ? formatInt(midnightTip.height) : 'N/A' }}</span>
                            <template v-if="isMidnightPaused"> · {{ midnightFreshness.ageLabel.value }}</template>
                          </div>
                        </template>
                        <template v-else-if="isBitcoin">
                          <!-- Bitcoin has no epoch — show block height instead. -->
                          <div><strong>Block:</strong> {{ btcTipHeight ?? 'N/A' }}</div>
                        </template>
                        <template v-else-if="isSolana">
                          <!-- Solana: the confirmed slot Gero Sync last reported, not Cardano's epoch. -->
                          <div><strong>{{ t('common.labelColon', { label: t('poolOperator.slot') }) }}</strong> <span class="g-num">{{ solanaTipSlot != null ? formatInt(solanaTipSlot) : 'N/A' }}</span></div>
                        </template>
                        <template v-else>
                          <div><strong>{{ t('common.labelColon', { label: t('navigation.epoch') }) }}</strong> {{ tip && 'epoch' in tip ? tip.epoch : 'N/A' }}</div>
                          <div><strong>{{ t('common.labelColon', { label: t('navigation.progress') }) }}</strong> {{ epochSlotPercentage.toFixed(1) }}%</div>
                        </template>
                        <div>
                          <strong class="mr-1">{{ t('common.labelColon', { label: t('navigation.status') }) }}</strong>
                          <span
                            :style="
                              isMidnightPaused ? { color: 'var(--g-warning)' } : (isMidnight ? isMidnightConnected : connected) ? { color: 'inherit' } : (isMidnight ? isMidnightConnecting : connecting) ? { color: 'var(--g-warning)' } : { color: 'var(--g-error)' }
                            "
                            >{{ networkStatusText }}</span
                          >
                        </div>
                        <!-- Funds still being checked against the chain: in the balance and usable. -->
                        <template v-if="fundsConfirming">
                          <div data-test="network-confirming">
                            <strong class="mr-1">{{ t('common.labelColon', { label: t('navigation.funds') }) }}</strong>
                            <span :style="fundsOverdue ? { color: 'var(--g-warning)' } : { color: 'inherit' }">{{ fundsLabel }}</span>
                          </div>
                          <div class="network-tooltip-detail" data-test="network-confirming-detail">{{ fundsHint }}</div>
                        </template>
                        <!-- Last, after the facts it explains. -->
                        <div v-if="isMidnightPaused" class="network-tooltip-detail" data-test="network-paused-detail">
                          {{ t('midnight.dataPaused.detail', { block: midnightFreshness.heightLabel.value, age: midnightFreshness.ageLabel.value }) }}
                        </div>
                      </div>
                    </v-tooltip>

                    <!-- Notifications Menu -->
                    <v-menu
                      v-model="notificationsMenu"
                      location="bottom end"
                      :offset="[0, -75]"
                      :close-on-content-click="false"
                      transition="none"
                    >
                      <template v-slot:activator="{ props: activatorProps }">
                        <v-btn class="ml-4 toolbar-icon-btn" icon variant="text" v-bind="activatorProps" :aria-label="t('navigation.notifications')">
                          <v-badge :model-value="bellState.visible" :content="bellState.content" :dot="bellState.dot" :color="bellState.color" text-color="var(--g-on-accent)">
                            <v-icon size="20">mdi-bell-outline</v-icon>
                          </v-badge>
                        </v-btn>
                      </template>
                      <NotifyInbox
                        :open="notificationsMenu"
                        :kes-visible="kesWarningVisible"
                        :kes-remaining="kesRemainingGlobal"
                        :legacy-count="legacyCount"
                        :vault-deposit-count="vaultDepositCount"
                        :agent-requests="agentRequestCount"
                        :vault-backups="vaultBackupRows"
                        :earn-notices="earnNotices"
                        @kes="navigateToPoolOperator"
                        @legacy="openLegacyListings()"
                        @vault-deposit="openClosedVaultDeposit()"
                        @agent-requests="openAgentRequests()"
                        @vault-backup="openVaultBackup($event)"
                        @earn="openEarnClaim($event)"
                        @earn-read="markEarnRead()"
                        @settings="openNotifySettings"
                        @close="notificationsMenu = false"
                      />
                    </v-menu>

                    <v-tooltip location="bottom" content-class="custom-tooltip">
                      <template v-slot:activator="{ props: activatorProps }">
                        <v-btn icon variant="text" class="ml-3 toolbar-icon-btn" v-bind="activatorProps" @click="toggleHideBalances()" :aria-label="hideBalances ? t('dashboard.showBalances') : t('dashboard.hideBalances')">
                          <v-icon size="20">{{ hideBalances ? 'mdi-eye-off-outline' : 'mdi-eye-outline' }}</v-icon>
                        </v-btn>
                      </template>
                      <span>{{ hideBalances ? t('dashboard.showBalances') : t('dashboard.hideBalances') }}</span>
                    </v-tooltip>

                    <v-tooltip location="bottom" content-class="custom-tooltip">
                      <template v-slot:activator="{ props: activatorProps }">
                        <v-btn icon variant="text" class="ml-3 toolbar-icon-btn" v-bind="activatorProps" :aria-label="t('miniGero.miniMode')" @click="openMiniMode">
                          <!-- An MDI glyph, as the bell and eye beside it, so the stroke matches. -->
                          <v-icon size="20" aria-hidden="true">mdi-dock-right</v-icon>
                        </v-btn>
                      </template>
                      <span>{{ t('miniGero.miniMode') }}</span>
                    </v-tooltip>

                    <ThemeToggleButton class="ml-3 toolbar-icon-btn" />

                    <v-btn @click="currentDialog = dialogs.SETTINGS" class="ml-3 toolbar-icon-btn" icon variant="text">
                      <v-badge bordered color="error" dot floating v-if="shouldBackup || hasNewSettingsFeatures">
                        <v-avatar size="20">
                          <img :src="assets.settingsSvg" :alt="t('common.settings')" />
                        </v-avatar>
                      </v-badge>
                      <v-avatar size="20" v-else>
                        <img :src="assets.settingsSvg" :alt="t('common.settings')" />
                      </v-avatar>
                    </v-btn>
                  </v-toolbar>
                  <!-- A critical service notice from Gero: one banner at most, under the app bar. -->
                  <AnnouncementBanner />
                  <BitcoinMaintenanceNotice class="ma-2" />
                  <v-row no-gutters v-if="shouldBackup && !isWalletEmpty">
                    <v-col cols="12">
                      <v-alert
                        type="error"
                        prominent
                        closable
                        rounded
                        variant="outlined"
                        color="error"
                        class="py-2 px-4 ma-2"
                        style="overflow: hidden"
                      >
                        <v-list-item>
                          <div>
                            <v-list-item-title style="white-space: break-spaces">
                              {{ $t('settings.backupYourSeedPhrase') }}
                            </v-list-item-title>
                            <v-list-item-subtitle style="white-space: break-spaces">
                              <span>{{ $t('settings.backupSeedPhraseWarning') }}</span>
                            </v-list-item-subtitle>
                          </div>
                          <template #append>
                            <v-btn variant="flat" color="error" @click="backupWalletDialog = true">{{ $t('common.backup') }}</v-btn>
                          </template>
                        </v-list-item>
                      </v-alert>
                    </v-col>
                  </v-row>
                  <SettingsDialog :isOpen="currentDialog === dialogs.SETTINGS" :initial-tab="settingsInitialTab" @close="closeDialog(); settingsInitialTab = undefined" />
                  <v-sheet class="transparent pt-2">
                    <slot name="help-content">
                      <GovernanceNavigation v-if="isGovernanceRoute(currentPage.path)" :path="currentPage.path" />
                      <RouteContent @open-backup-dialog="handleOpenBackupDialog" />
                    </slot>
                  </v-sheet>
                </div>
                <Player
                  v-if="currentPage.name !== 'mediaPlayer' && musicPlaylist?.length > 0 && context.shown"
                  style="position: sticky; bottom: 0"
                />
              </v-sheet>
            </v-main>
          </v-layout>
        </v-container>
      </v-main>

      <WelcomeDialog :isOpen="!isWelcomeDone" @close="closeWelcomeDialog" />

      <ChangeLogDialog
        :isOpen="changeLog.enabled || vmProxy.$route.query['changeLog'] === 'true'"
        @close="closeChangeLogDialog"
        :persistent="false"
      />

      <BackupWalletDialog :isOpen="backupWalletDialog" @close="backupWalletDialog = false" />

      <!-- A broadcast announcement in full: opened from the bell, the banner, a snackbar or `?announcement=<id>`. -->
      <AnnouncementDialog />

      <!-- One-time "Restart your local proof server" notice for anyone who may have run the
           old verbose command (proofServerRestartNotice.ts): waits behind the other dialogs. -->
      <ProofServerRestartNotice
        :suppressed="!isWelcomeDone || !!currentDialog || backupWalletDialog || announcementOpen || changeLog.enabled || vmProxy.$route.query['changeLog'] === 'true'"
        @open-change="proofServerNoticeOpen = $event"
      />

      <!-- The offer to turn push notifications on for an eligible, unlinked wallet (notifyIntro.ts): waits its turn behind every other dialog,
           and off a page that holds a transaction review (offerHold.ts). -->
      <NotifyIntroPrompt
        :suppressed="!isWelcomeDone || !!currentDialog || backupWalletDialog || announcementOpen || changeLog.enabled || vmProxy.$route.query['changeLog'] === 'true' || holdsOffers(vmProxy.$route.name) || proofServerNoticeOpen"
        @turn-on="openNotifySettingsFromIntro"
        @open-change="notifyIntroOpen = $event"
      />

      <!-- "Enjoying Gero?" once the wallet has worked a few times (services/ratingPrompt): last in line. -->
      <RatingPrompt
        :suppressed="!isWelcomeDone || !!currentDialog || backupWalletDialog || announcementOpen || changeLog.enabled || vmProxy.$route.query['changeLog'] === 'true' || proofServerNoticeOpen || notifyIntroOpen || holdsOffers(vmProxy.$route.name)"
      />

      <GlobalSearch />

      <!-- Inside v-app, and beside v-main rather than inside it. Vuetify's dialog
           scroll lock walks up from the wheel target until it finds [data-app] and
           throws on `document` when it never does, and this layout's stacking
           rule on .v-application (see the scoped style below) would let a sibling
           dock paint above every modal scrim. v-main's own stacking context would
           trap it under the scrim for good. -->
      <AgentDock v-if="isAgentVisible" />

    </v-app>
  </div>
</template>

<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import RouteContent from '../RouteContent.vue';
import GovernanceNavigation from '../components/GovernanceNavigation.vue';
import { isGovernanceRoute } from '../components/governanceNav';
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, toRefs, watch } from 'vue';
import NavigationDrawer from '../components/NavigationDrawer.vue';
import SettingsDialog from '@/modules/dashboard/dialogs/SettingsDialog.vue';
import ThemeToggleButton from '@/shared/components/ThemeToggleButton.vue';
import ConfirmingFundsDot from '@/shared/components/ConfirmingFundsDot.vue';
import { useConfirmingFunds } from '@/shared/composables/useConfirmingFunds';
import FestiveSnow from '@/shared/festive/FestiveSnow.vue';
import Player from '@/modules/media-player/Player.vue';
import QuickActionsBox from '@/modules/navigation/components/QuickActionsBox.vue';
import WelcomeDialog from '@/shared/dialogs/WelcomeDialog.vue';
import ChangeLogDialog from '@/options/modules/navigation/dialogs/ChangeLogDialog.vue';
import BackupWalletDialog from '@/modules/navigation/dialogs/BackupWalletDialog.vue';
import { Blockchain } from '@/models/types';
import assets from '@/utils/assets';
import { accentFor } from '@/config/themes';
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import { CHROME_WEB_STORE_URL_SIDEBAR } from '@/config/storeLinks';
import { loadingState } from '@/stores/loading';
import changeLogPlugin from '@/plugins/changeLog';
import { walletStore, hasLockedLovelace } from '@/stores/walletStore';
import WalletStore from '@/stores/walletStore';
import { poolOperatorStore } from '@/stores/poolOperatorStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import NotifyInbox from '@/shared/components/NotifyInbox.vue';
import { useAgentRequests } from '@/shared/composables/useAgentRequests';
import NotifyIntroPrompt from '@/shared/components/NotifyIntroPrompt.vue';
import { holdsOffers } from './offerHold';
import RatingPrompt from '@/shared/components/RatingPrompt.vue';
import ProofServerRestartNotice from '@/modules/midnight/ProofServerRestartNotice.vue';
import { notifyInboxStore } from '@/stores/notifyInboxStore';
import { announcementsStore } from '@/stores/announcementsStore';
import BitcoinMaintenanceNotice from '@/shared/components/BitcoinMaintenanceNotice.vue';
import AnnouncementBanner from '@/shared/components/announcements/AnnouncementBanner.vue';
import AnnouncementDialog from '@/shared/components/announcements/AnnouncementDialog.vue';
import { useLegacyListings } from '@/shared/composables/useLegacyListings';
import { useClosedVaultDeposits } from '@/modules/gerovault/closeout/useClosedVaultDeposits';
import { useBackupReminders } from '@/modules/gerovault/backup/useBackupReminders';
import { GEROVAULT_TAB_ROUTES } from '@/modules/gerovault/gerovaultRoutes';
import { bellBadge } from './bellBadge';
import { useEarnNotices, type EarnNotice } from '@/modules/earn/useEarnNotices';
import { OPEN_SETTINGS_ON_LOAD_KEY } from '@/services/notify/notifyStorage';
import { notifySettingsStore } from '@/stores/notifySettingsStore';
import { networkStore, isBitcoinTip } from '@/stores/networkStore';
import { midnightStore } from '@/stores/midnightStore';
import { useMidnightDataFreshness } from '@/shared/composables/useMidnightDataFreshness';
import { midnightNetworkChipState } from '@/chains/midnight/midnightDataFreshness';
import { formatInt } from '@/shared/utils/format';
import { isSolanaWalletEmpty } from '@/shared/utils/solanaWalletEmpty';
import { isMidnightWalletEmpty } from '@/shared/utils/midnightWalletEmpty';
import { setConfiguration } from '@/db/gero-db';
import { geroStore } from '@/stores/geroStore';
import { musicStore } from '@/stores/musicStore';
import { hasNewFeaturesInPath } from '@/shared/composables/useFeatureNotifications';
import GlobalSearch from '@/shared/components/GlobalSearch.vue';
import { useGlobalSearch, settingsNavRequest } from '@/shared/composables/useGlobalSearch';
import AgentDock from '@/sidepanel/components/AgentDock.vue';
import { helpSupportIntent } from '@/modules/help/supportIntent';
import { agentDockPrefsStore } from '@/stores/agentDockPrefsStore';

const { t } = useTranslation();
const isBeta = ref<boolean>(import.meta.env['VITE_IS_BETA'] === 'true');
const vmProxy = getCurrentInstance()!.proxy;
const currentPage = computed(() => vmProxy.$route);
// The sheet survives route changes. A link from deep in a list must reveal the
// governance navigation again, while query-only changes keep the list position.
const scrollContainer = ref<{ $el: HTMLElement } | null>(null);
watch(() => currentPage.value.path, path => {
  if (isGovernanceRoute(path) && scrollContainer.value) scrollContainer.value.$el.scrollTop = 0;
}, { flush: 'post' });

const { isSyncing, connected, connecting } = toRefs(loadingState);
const { loggedWallet, account, config, bitcoinBalance } = toRefs(walletStore);
const { config: geroConfig } = toRefs(geroStore);
const { tip } = toRefs(networkStore);
// Midnight uses its own store — `networkStore.tip` is Cardano-shaped (epoch/slot)
// and stays empty for Midnight wallets.
const { tip: midnightTip, lastSync: midnightLastSync, networkStatus: midnightNetworkStatus } = toRefs(midnightStore);
const { musicPlaylist, context } = toRefs(musicStore);

const isMidnight = computed(() => loggedWallet.value?.chain === Blockchain.MIDNIGHT);
const isBitcoin = computed(() => loggedWallet.value?.chain === Blockchain.BITCOIN);
const isSolana = computed(() => loggedWallet.value?.chain === Blockchain.SOLANA);
/** Solana keeps its own sync state (walletStore.solana): networkStore.tip is Cardano-shaped. */
const solanaTipSlot = computed(() => walletStore.solana?.tipSlot ?? null);
// Bitcoin testnet is specifically testnet4 (backend electrs-testnet4) — show the
// variant so it matches the onboarding pill / balance card, not a bare "Testnet".
const networkDisplay = computed(() => {
  const n = loggedWallet.value?.network;
  return isBitcoin.value && n === 'Testnet' ? 'Testnet4' : n;
});
// Height off the height-only BTC tip (no epoch/slot). undefined until the first
// tip arrives from gero-sync.
const btcTipHeight = computed(() => {
  const t = tip.value;
  return t && isBitcoinTip(t) ? t.height : undefined;
});

// Empty-state home (zero or not-yet-synced balance, any chain): hide the header
// quick-action buttons — Send/Swap/Perps are dead ends without funds and
// Buy/Receive live on the home itself (the FundingCard; the Solana home's own
// Receive). Mirrors PortfolioPage's isWalletEmpty semantics.
const emptyStateShowing = computed(() => {
  if (currentPage.value?.path !== '/') {
    return false;
  }
  // Midnight's balances are its own store's, not a Cardano account.
  if (isMidnight.value) return isMidnightWalletEmpty(midnightStore.balances, midnightStore.utxos);
  // Solana's balance is Gero Sync's snapshot (walletStore.solana), not a Cardano account.
  if (isSolana.value) return isSolanaWalletEmpty(walletStore.solana);
  // BTC balance lives in bitcoinBalance (UTxO-derived), not account.controlled_amount.
  if (loggedWallet.value?.chain === Blockchain.BITCOIN) {
    return !(bitcoinBalance.value && BigInt(bitcoinBalance.value.total ?? 0) > 0n);
  }
  // Mirrors PortfolioPage: controlled_amount is spendable-only, so CIP-113 locked ADA and the
  // deposits of the wallet's own Gero listings have to be counted separately or a fully-locked
  // wallet reads as empty.
  if (hasLockedLovelace()) return false;
  return !account.value || account.value?.controlled_amount === '0';
});

// Global search
const { open: openGlobalSearch, handleKeydown: handleSearchKeydown } = useGlobalSearch();

const drawer = ref<boolean>(false);
const currentDialog = ref<string | null>(null);
/** The proof server restart notice is up: the push-notification offer waits behind it. */
const proofServerNoticeOpen = ref(false);
const notifyIntroOpen = ref(false);

// Compact nav mode — collapse labels to icons when toolbar is narrow
const compactNav = ref(false);
const navBarRef = ref(null);
let navBarObserver: ResizeObserver | null = null;
const dialogs = { SETTINGS: 'SETTINGS' };
const backupWalletDialog = ref(false);
const settingsInitialTab = ref<string | undefined>(undefined);

// Watch for settings navigation requests from Global Search
watch(settingsNavRequest, (req) => {
  if (req) {
    settingsInitialTab.value = req.tab;
    currentDialog.value = dialogs.SETTINGS;
    settingsNavRequest.value = null;
  }
});


// Background image loading state for performance optimization
const backgroundImageLoaded = ref(false);

// Chain-correct for every chain, Midnight included (the old branching had no
// Midnight case and fell through to Cardano cyan).
const primaryColor = computed(() => accentFor(loggedWallet.value?.chain, resolvedTheme.value).accent);

const changeLog = changeLogPlugin;
const shouldBackup = computed(() => {
  // Use reactive config from store for proper sync between empty and populated states
  return config.value && 'backup' in config.value && !config.value.backup;
});

// Check if there are new features in the settings section
const hasNewSettingsFeatures = computed(() => hasNewFeaturesInPath(['settings']));

// Check if wallet is empty (no native tokens)
const isWalletEmpty = computed(() => {
  if (hasLockedLovelace()) return false;
  return !account.value || account.value.controlled_amount === '0';
});
// Notifications menu
const notificationsMenu = ref(false);

// Hide/show balances toggle
const hideBalances = computed(() => walletStore.config?.hideBalances || false);
const toggleHideBalances = () => {
  WalletStore.setHideBalances(!hideBalances.value);
};

// KES rotation warning — shows globally when BP node reports low KES remaining
const kesRemainingGlobal = computed(() => {
  const bp = poolOperatorStore.nodes.find(n => n.type === 'bp' && n.connected && n.data);
  return bp?.data?.kesRemaining ?? null;
});

const kesWarningVisible = computed(() => {
  // Pool Operator hard-gated off for 2.7 — suppress the KES bell entirely.
  if (!featureFlagsStore.isPoolOperatorEnabled()) return false;
  return kesRemainingGlobal.value !== null && kesRemainingGlobal.value < 50;
});

// Gero Companion (support chat + assistant). It mounts on EITHER flag:
// isCopilotEnabled alone (legacy copilot-only dock) or isLiveChatEnabled alone
// (support-only dock, Assistant tab visible but disabled) — see
// featureFlagsStore's doc blocks for both. Living in this layout is what keeps
// it off the dApp popup windows and the standalone BlankLayout screens, where a
// floating FAB only obstructs signing content.
const isAgentVisible = computed(() =>
  (featureFlagsStore.isCopilotEnabled() || featureFlagsStore.isLiveChatEnabled())
  && !!loggedWallet.value && !walletStore.isLocked
  // Wait for the persisted preference before the first render, otherwise a
  // user who hid the dock sees it flash on every dashboard load.
  && agentDockPrefsStore.hydrated && (!agentDockPrefsStore.hidden || helpSupportIntent.active)
);

const epochSlotPercentage = computed(() => {
  // Midnight and Solana have no Cardano epoch — show 0 (the progress bar will render flat).
  if (isMidnight.value || isSolana.value) return 0;
  // epoch_slot is Cardano-only; a height-only BTC tip has no epoch progress bar.
  const t = tip.value;
  return t && !isBitcoinTip(t) ? (t.epoch_slot / 432000) * 100 : 0;
});

// Format last sync as timestamp (e.g., "2:45:32 PM")
const lastSyncTimestamp = computed(() => {
  // Midnight records successful wallet sync separately from the chain block timestamp.
  const t = isMidnight.value ? midnightLastSync.value
    : isSolana.value ? walletStore.solana?.lastSyncAt
      : tip.value?.time;
  if (!t) {
    return 'N/A';
  }

  const date = new Date(t);
  return date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
});

// Midnight WS connection state mirrors midnightStore.networkStatus rather than
// the global Cardano `loadingState.connected/connecting`. A connected socket
// whose tip is more than ten minutes old is "paused", not online
// (midnightDataFreshness.ts): the data behind balances is not advancing.
const midnightFreshness = useMidnightDataFreshness();
const midnightChipState = computed(() =>
  midnightNetworkChipState(midnightNetworkStatus.value, midnightFreshness.paused.value));
const isMidnightConnected = computed(() => midnightChipState.value === 'online');
const isMidnightPaused = computed(() => isMidnight.value && midnightChipState.value === 'paused');
const isMidnightConnecting = computed(() => midnightChipState.value === 'connecting');
/** The status in words, for the tooltip and the chip's accessible name ("Status: Paused"). */
const networkStatusText = computed(() => (isMidnightPaused.value
  ? t('midnight.dataPaused.chip')
  : (isMidnight.value ? isMidnightConnected.value : connected.value) ? t('navigation.online')
    : (isMidnight.value ? isMidnightConnecting.value : connecting.value) ? t('navigation.connecting')
      : t('navigation.offline')));
// Funds being checked against the chain are a status, said in the same tooltip (issue 1515).
const { active: fundsConfirming, overdue: fundsOverdue, label: fundsLabel, hint: fundsHint } = useConfirmingFunds();

const isWelcomeDone = computed({
  get() {
    return !!geroConfig.value?.welcomeDone;
  },
  set(val) {
    setConfiguration('welcomeDone', val);
  },
});

function closeWelcomeDialog() {
  // Update reactive config directly for immediate dialog close
  if (geroConfig.value) {
    geroConfig.value.welcomeDone = true;
  }
  // Persist to database
  setConfiguration('welcomeDone', true);
}

function closeChangeLogDialog() {
  changeLog.enabled = false;
  if (Object.keys(vmProxy.$route.query)?.length > 0) {
    vmProxy.$router.replace({ query: {} });
  }
}
function closeDialog() {
  currentDialog.value = null;
}

function handleOpenBackupDialog() {
  console.log('Received backup dialog event from dashboard');
  backupWalletDialog.value = true;
}

function onSheetScroll() {
  if (notificationsMenu.value) notificationsMenu.value = false;
}

// Mirror the worker's notifyInbox from the start: the badge counts unread before the menu ever opens.
notifyInboxStore.init();
// Announcements from Gero count with it: the bell is one place, whatever put a row there.
announcementsStore.init();
// So do the claims waiting on Earn. Reading one here takes it off the Earn menu item's count.
const { notices: earnNotices, unread: earnUnread, pathOf: earnPathOf, markRead: markEarnRead } = useEarnNotices();
const inboxUnread = computed(() => notifyInboxStore.unread() + announcementsStore.unread() + earnUnread.value);
function openEarnClaim(id: EarnNotice['id']) {
  notificationsMenu.value = false;
  markEarnRead(id);
  vmProxy.$router.push(earnPathOf(id));
}
const announcementOpen = computed(() => announcementsStore.state.openId !== null);
function openNotifySettings() {
  notificationsMenu.value = false;
  settingsInitialTab.value = 'notifications';
  currentDialog.value = dialogs.SETTINGS;
}
/** "Turn on" on the offer (notifyIntro.ts): the same landing as its system notification's click. */
function openNotifySettingsFromIntro() {
  notifySettingsStore.requestEnable();
  openNotifySettings();
}

function navigateToPoolOperator() {
  notificationsMenu.value = false;
  vmProxy.$router.push('/pool-operator');
}

// Items stuck on a closed marketplace (NFT rescue): the count is the inbox's "Needs you" row, and
// the row leads to the Collectibles view of Portfolio, where the card gets them back. Calling the
// composable here starts its lookup with the layout, so the row is real before Portfolio was ever
// visited; opening the menu asks again, which also retries a lookup that failed. The lookup is
// off (count 0) unless the isNftMarketEnabled flag is on and the wallet is Cardano mainnet.
const { count: legacyCount, refresh: refreshLegacyListings } = useLegacyListings();
watch(notificationsMenu, (isOpen) => { if (isOpen) void refreshLegacyListings(); });
// Funds that arrived at a closed-out vault (GV-91): read when the layout starts, on a wallet switch
// and when the menu opens; never polled.
const { deposits: vaultDeposits, count: vaultDepositCount, refresh: refreshVaultDeposits } = useClosedVaultDeposits();
watch(() => walletStore.loggedWallet?.id, () => { void refreshVaultDeposits(); }, { immediate: true });
watch(notificationsMenu, (isOpen) => { if (isOpen) void refreshVaultDeposits(); });
// Payment requests of paired AI apps that wait for an answer: the bell says so on every page, and
// the row leads to the Payments tab of the Agentic Wallet page, where they are answered.
const { waiting: agentRequestsWaiting } = useAgentRequests();
const agentRequestCount = computed(() => agentRequestsWaiting.value.length);
function openAgentRequests() {
  notificationsMenu.value = false;
  const first = agentRequestsWaiting.value[0];
  vmProxy.$router.push({ path: '/agentic-wallet', query: first ? { proposal: first.id } : {} });
}
function openClosedVaultDeposit() {
  notificationsMenu.value = false;
  const first = vaultDeposits.value[0];
  if (first) vmProxy.$router.push({ name: GEROVAULT_TAB_ROUTES.settings, params: { vaultId: first.vaultId }, query: { closeOut: '1' } });
}
// A vault's dated backup path near or open (GV-70): worked out from the stored vaults on start, on a
// wallet switch and when the menu opens; no push needed.
const { reminders: vaultBackups, count: vaultBackupCount, refresh: refreshVaultBackups } = useBackupReminders();
watch(() => walletStore.loggedWallet?.id, () => { void refreshVaultBackups(); }, { immediate: true });
watch(notificationsMenu, (isOpen) => { if (isOpen) void refreshVaultBackups(); });
const vaultBackupRows = computed(() => vaultBackups.value.map(b => ({
  vaultId: b.vaultId, ...(b.name ? { name: b.name } : {}), daysLeft: b.countdown.daysLeft, opensAtMs: b.countdown.opensAtMs, passed: b.countdown.phase === 'passed',
})));
function openVaultBackup(vaultId: string) {
  notificationsMenu.value = false;
  vmProxy.$router.push({ name: GEROVAULT_TAB_ROUTES.policy, params: { vaultId } });
}
// Every "Needs you" source lights the bell, the stuck items included (a dot in the accent colour).
const bellState = computed(() => bellBadge({ kesVisible: kesWarningVisible.value, unread: inboxUnread.value, legacyCount: legacyCount.value + vaultDepositCount.value + vaultBackupCount.value + agentRequestCount.value }));
function openLegacyListings() {
  notificationsMenu.value = false;
  vmProxy.$router.push({ path: '/', query: { view: 'collectibles' } });
}


async function openMiniMode() {
  try {
    // No Side Panel API (Opera) — open the mini-gero SPA in a popup window
    // instead: focus it when one is already open, else create it.
    if (!chrome.sidePanel) {
      const url = chrome.runtime.getURL('sidepanel/index.html');
      const wins = await chrome.windows.getAll({ populate: true });
      // startsWith, not ===: the SPA's hash router rewrites the tab URL to
      // `.../sidepanel/index.html#/...` once mounted.
      const existing = wins.find((w) => w.type === 'popup' && w.tabs?.some((t) => t.url?.startsWith(url)));
      if (existing?.id !== undefined) {
        await chrome.windows.update(existing.id, { focused: true });
      } else {
        await chrome.windows.create({ url, type: 'popup', focused: true, width: 470, height: 852 });
      }
      return;
    }

    // Must call sidePanel.open() directly from user gesture context
    // (messaging to background loses user gesture propagation)
    const win = await chrome.windows.getCurrent();

    // Toggle: if the panel is already open (a SIDE_PANEL context exists),
    // close it instead. There is no sidePanel.close() — disabling the panel
    // closes it; re-enable right away so it can be opened again later.
    const runtimeWithContexts = chrome.runtime as unknown as {
      getContexts?: (filter: { contextTypes: string[] }) => Promise<unknown[]>;
    };
    const contexts = runtimeWithContexts.getContexts
      ? await runtimeWithContexts.getContexts({ contextTypes: ['SIDE_PANEL'] })
      : [];
    if (contexts.length > 0) {
      await chrome.sidePanel.setOptions({ enabled: false });
      await chrome.sidePanel.setOptions({ path: 'sidepanel/index.html', enabled: true });
      return;
    }

    await chrome.sidePanel.setOptions({ path: 'sidepanel/index.html', enabled: true });
    await (chrome.sidePanel as unknown as { open: (opts: { windowId?: number }) => Promise<void> }).open({ windowId: win.id });
  } catch (e) {
    console.warn('Failed to toggle side panel:', e);
  }
}

// Theme management lives in useChainAccent (bootstrapped in options/App.vue).
// It owns both the CSS accent slots and the Vuetify theme, so the local
// --*-color writer and its watcher that used to sit here are gone.

/** The dashboard backdrop for the logged wallet's chain: its image and framing class. */
const dashboardBackground = computed(() => {
  switch (loggedWallet.value?.chain) {
    case Blockchain.BITCOIN:
      return { image: assets.bitcoinBg, className: 'bitcoin-background-dashboard' };
    case Blockchain.SOLANA:
      return { image: assets.solanaBg, className: 'solana-background-dashboard' };
    case Blockchain.MIDNIGHT:
      return { image: assets.midnightBg, className: 'midnight-background-dashboard' };
    default:
      return { image: assets.cardanoBg, className: 'cardano-background-dashboard' };
  }
});

// Preload background image for better LCP performance
const preloadBackgroundImage = () => {
  const imageUrl = dashboardBackground.value.image;
  const img = new Image();
  img.onload = () => {
    backgroundImageLoaded.value = true;
  };
  img.onerror = () => {
    // Fallback: show background anyway after a timeout
    setTimeout(() => {
      backgroundImageLoaded.value = true;
    }, 100);
  };
  img.src = imageUrl;
};

// Open settings dialog if launched from Mini Gero settings button.
// We listen for flag changes (handles the case where the dashboard tab is
// already open and just gets focused) instead of reading on mount, which
// would leave a stale flag in storage when no fresh ContentLayout mount occurs.
// The flag is `true` (Mini Gero) or `{ tab }` (a push notification click, B4:
// `pairedDevices` opens the Security tab).
const openSettingsFromFlag = (flag: unknown) => {
  const tab = flag && typeof flag === 'object' && typeof (flag as { tab?: unknown }).tab === 'string' ? (flag as { tab: string }).tab : undefined;
  if (tab) settingsInitialTab.value = tab;
  // The offer's system notification (notifyIntro.ts): the Notifications tab starts the enable step itself.
  if (flag && typeof flag === 'object' && (flag as { enable?: unknown }).enable === 'notify') notifySettingsStore.requestEnable();
  currentDialog.value = dialogs.SETTINGS;
  void chrome.storage.session.remove(OPEN_SETTINGS_ON_LOAD_KEY);
};
// Session storage (requestSettingsTabOnLoad): only the extension's own pages can write it.
const handleStorageChange = (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
  if (area === 'session' && changes[OPEN_SETTINGS_ON_LOAD_KEY]?.newValue) {
    openSettingsFromFlag(changes[OPEN_SETTINGS_ON_LOAD_KEY].newValue);
  }
};
chrome.storage.onChanged.addListener(handleStorageChange);
onBeforeUnmount(() => {
  chrome.storage.onChanged.removeListener(handleStorageChange);
  // Clear any leftover flag so the dialog doesn't auto-open next time
  void chrome.storage.session.remove(OPEN_SETTINGS_ON_LOAD_KEY);
});

// Lifecycle
onMounted(async () => {
  // Catch the new-tab path: storage.onChanged fired before this listener was
  // registered, so check the flag once on mount. The already-open-tab path
  // is handled by handleStorageChange, which removes the flag before mount.
  void chrome.storage.session.get(OPEN_SETTINGS_ON_LOAD_KEY).then((result) => {
    if (result?.[OPEN_SETTINGS_ON_LOAD_KEY]) openSettingsFromFlag(result[OPEN_SETTINGS_ON_LOAD_KEY]);
  }, () => undefined);

  // Chain colors are applied by useChainAccent (bootstrapped in options/App.vue
  // with immediate: true), so there is nothing to do here on mount.

  // Load SPO node config and start polling for KES notifications.
  // Pool Operator is hard-gated off for 2.7 — skip polling entirely.
  const walletId = walletStore.loggedWallet?.id;
  if (featureFlagsStore.isPoolOperatorEnabled() && walletId && poolOperatorStore.nodes.length === 0) {
    try {
      const { loadPoolOperatorConfig } = await import('@/stores/poolOperatorStore');
      await loadPoolOperatorConfig(walletId);
      // Poll connected BP nodes for status (KES data)
      if (poolOperatorStore.nodes.length > 0) {
        const { nodeFetch } = await import('@/modules/pool-operator/utils/nodeFetch');
        for (const node of poolOperatorStore.nodes) {
          try {
            node.data = await nodeFetch(node.url + '/status', 8000);
            node.connected = true;
          } catch { node.connected = false; }
        }
      }
    } catch { /* SPO not configured, skip */ }
  }

  // Preload background image after critical content
  requestIdleCallback(
    () => {
      preloadBackgroundImage();
    },
    { timeout: 2000 }
  );

  // Global search keyboard shortcut (Ctrl+K / Cmd+K)
  document.addEventListener('keydown', handleSearchKeydown);

  // Detect when the absolutely-centered QuickActionsBox clashes with
  // the search field or right-side icons. Uses overlap detection with
  // estimated expanded sizes to avoid oscillation.
  const barEl = navBarRef.value?.$el as HTMLElement | undefined;
  if (barEl) {
    // Known expanded element widths (measured from DOM):
    // - Search field: ~180px, Buttons with labels: ~560px, Right icons: ~170px, Gaps: ~40px
    const EXPANDED_CONTENT_WIDTH = 1020;
    navBarObserver = new ResizeObserver(([entry]) => {
      compactNav.value = entry.contentRect.width < EXPANDED_CONTENT_WIDTH;
    });
    navBarObserver.observe(barEl);
  }
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleSearchKeydown);
  navBarObserver?.disconnect();
});
</script>

<style scoped lang="scss">
/* Preserve the Vue 2 dashboard frame. The nested layout keeps the drawer and
   its content offset inside this cap instead of reserving viewport space. */
.dashboard-container {
  max-width: 1785px;
}
.dashboard-content {
  min-width: 0;
}

/* Cardano Background - Confined to dashboard working area */
.cardano-background-dashboard {
  position: absolute;
  top: 0;
  left: 50%;
  width: 100vw; /* v-container is max-width capped; span the viewport */
  height: auto;
  aspect-ratio: 5824 / 3264; /* cardanoBg.png native ratio: show the whole image, never crop */
  z-index: -1; /* Behind dashboard content */
  background-size: 100% 100%;
  background-position: center top;
  background-repeat: no-repeat;
  pointer-events: none; /* Allow clicks through */
  opacity: 0;
  transition: opacity var(--g-dur-slow) ease-in-out;
  transform: translate(-50%, -25%); /* centre on the viewport, lift by a quarter of its own height; the mask below still fades at the bottom */
  filter: brightness(0.6);
  /* Asset is pre-flipped (both axes); fade into the canvas */
  mask-image: linear-gradient(to bottom, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 1) 50%, rgba(0, 0, 0, 0) 100%); /* theme-invariant: mask alpha, not a color */
  -webkit-mask-image: linear-gradient(to bottom, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 1) 50%, rgba(0, 0, 0, 0) 100%); /* theme-invariant: mask alpha, not a color */

  /* Half the previous 0.85: the backdrop sits behind the portfolio, it shouldn't compete with it. */
  &[style*='url('] {
    opacity: 0.425;
  }
}

/* Solana: Cardano's framing and lighting (whole image, lifted a quarter, brightness 0.6,
   opacity 0.425, faded at the bottom). Its asset has the waves below a black sky, the
   opposite of the pre-flipped Cardano one, so it is turned 180deg here and the mask runs
   the other way in the element's own (turned) coordinates: opaque at the visual top. */
.solana-background-dashboard {
  @extend .cardano-background-dashboard;
  aspect-ratio: 3840 / 2153; /* solanaBg.webp native ratio */
  transform: translate(-50%, -25%) rotate(180deg);
  mask-image: linear-gradient(to top, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 1) 50%, rgba(0, 0, 0, 0) 100%); /* theme-invariant: mask alpha, not a color */
  -webkit-mask-image: linear-gradient(to top, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 1) 50%, rgba(0, 0, 0, 0) 100%); /* theme-invariant: mask alpha, not a color */
}

/* Midnight background — wide cinematic shot with a fade-to-black mask so the
   portfolio surface below sits cleanly on transparent black. Mirrors the
   prototype's treatment from `new-midnight-backup`. */
.midnight-background-dashboard {
  position: absolute;
  top: -70%;
  left: 50%;
  width: 100vw;
  height: 120vh;
  z-index: -1;
  background-size: cover;
  background-position: center top;
  background-repeat: no-repeat;
  transform: translateX(-50%);
  pointer-events: none;
  filter: brightness(0.7);
  opacity: 0;
  transition: opacity var(--g-dur-slow) ease-in-out;

  /* Fade to black at the bottom so the holdings table doesn't fight the bg. */
  mask-image: linear-gradient(
    to bottom,
    rgba(0, 0, 0, 1) 0%, /* theme-invariant: mask alpha */
    rgba(0, 0, 0, 1) 50%, /* theme-invariant: mask alpha */
    rgba(0, 0, 0, 0.8) 70%, /* theme-invariant: mask alpha */
    rgba(0, 0, 0, 0.4) 85%, /* theme-invariant: mask alpha */
    rgba(0, 0, 0, 0) 100% /* theme-invariant: mask alpha */
  );
  -webkit-mask-image: linear-gradient(
    to bottom,
    rgba(0, 0, 0, 1) 0%, /* theme-invariant: mask alpha */
    rgba(0, 0, 0, 1) 50%, /* theme-invariant: mask alpha */
    rgba(0, 0, 0, 0.8) 70%, /* theme-invariant: mask alpha */
    rgba(0, 0, 0, 0.4) 85%, /* theme-invariant: mask alpha */
    rgba(0, 0, 0, 0) 100% /* theme-invariant: mask alpha */
  );

  &[style*='url('] {
    opacity: 0.6;
  }
}

/* Bitcoin background — slightly warmer tint to complement the orange theme. Solana's
   waves share the same composition (black sky, waves below), so it uses this too. */
.bitcoin-background-dashboard {
  position: absolute;
  top: calc(-50% + 160px); /* sits lower, like the Cardano waves: clear of the header actions */
  left: 50%;
  width: 100vw;
  height: 100vh;
  z-index: -1;
  background-size: cover;
  background-position: center;
  background-repeat: no-repeat;
  transform: translateX(-50%) scaleY(-0.7) scaleX(-1.2);
  pointer-events: none;
  filter: brightness(0.7);
  opacity: 0;
  transition: opacity var(--g-dur-slow) ease-in-out;

  &[style*='url('] {
    opacity: 1;
  }
}

/* Light (Frost): the same artwork, inverted with the hues turned back, so the black
   sky becomes white and the chain colours stay. Replaces each dark brightness filter;
   `is-light` is bound only in the light theme, so dark is untouched. */
.cardano-background-dashboard.is-light,
.solana-background-dashboard.is-light,
.midnight-background-dashboard.is-light,
.bitcoin-background-dashboard.is-light {
  filter: invert(1) hue-rotate(180deg) saturate(0.55);
}

/* Inverted, the artwork's light strokes turn into strong colour on white and
   compete with the cards (and show through the glass drawer), so light keeps it
   a faint wash. */
.cardano-background-dashboard.is-light[style*='url('],
.solana-background-dashboard.is-light[style*='url('] {
  opacity: 0.2;
}
.midnight-background-dashboard.is-light[style*='url('] {
  opacity: 0.28;
}
.bitcoin-background-dashboard.is-light[style*='url('] {
  opacity: 0.45;
}

/* The art's own layer; later in the page, so over it. */
.dashboard-snow {
  z-index: -1;
}

/* Force progress bar colors to use CSS variables with higher specificity */
.v-progress-linear .v-progress-linear__determinate,
.v-progress-linear__determinate {
  background: var(--g-progress-fill, var(--g-grad-ui)) !important;
  border-color: var(--g-grad-ui-1) !important;
}

.epoch-progress-liquid-glass .v-progress-linear__determinate {
  background: var(--g-grad-ui-1) !important;
}

/* Ensure v-app has pure black background outside working area */
.v-application {
  background: var(--g-canvas) !important;
  position: relative;
  z-index: 1;
}

/* Override any Vuetify theme variables */
body {
  background: var(--g-canvas) !important;
}

html {
  background: var(--g-canvas) !important;
}

/* Make content areas transparent to show background */
.v-container {
  background-color: transparent !important;
}

.v-sheet.transparent {
  background-color: transparent !important;
}

.wallet-toolbar {
  max-height: 55px;
}

/* In a narrow wallet window even icon-only actions overlap the status
   controls. Keep the action dialogs mounted and give the buttons a row. */
@media (max-width: 720px) {
  .wallet-toolbar--actions {
    max-height: none;
    padding-bottom: 48px;
  }

  .wallet-toolbar--actions :deep(.v-toolbar__content) {
    overflow: visible;
  }

  .wallet-toolbar--actions :deep(.quick-actions-container) {
    top: calc(100% + 22px);
  }
}

div.v-toolbar__content {
  padding-right: 8px !important;
  padding-left: 8px !important;
}

.sync-animation {
  animation: sync-pulse 2s ease-in-out infinite;
}

.connecting-animation {
  animation: connecting-pulse 1.5s ease-in-out infinite;
}

@keyframes sync-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.6;
    transform: scale(1.1);
  }
}

@keyframes connecting-pulse {
  0%,
  100% {
    opacity: 0.5;
    transform: scale(1);
  }
  50% {
    opacity: 1;
    transform: scale(1.15);
  }
}

.epoch-progress-liquid-glass {
  border-radius: 8px;
  margin: 2px 0;
  background: var(--g-tint-10) !important;
  backdrop-filter: blur(20px) saturate(180%);
  border: 1px solid var(--g-tint-20);
  overflow: hidden;
}

.epoch-progress-liquid-glass .v-progress-linear__background {
  background: transparent !important;
}

.epoch-progress-liquid-glass .v-progress-linear__determinate {
  background: linear-gradient(
    90deg,
    rgba(0, 199, 243, 0.8) 0%,
    rgba(0, 199, 243, 1) 50%,
    rgba(0, 199, 243, 0.8) 100%
  ) !important;
  backdrop-filter: blur(10px);
  box-shadow: 0 0 20px rgba(0, 199, 243, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.3); /* theme-invariant: sheen on the cyan progress fill */
}

/* The dot that says funds are still being confirmed: at the icon's corner, outside its pulse. */
.network-icon-wrap {
  position: relative;
  display: inline-flex;
}

.network-icon-wrap__dot {
  position: absolute;
  top: -2px;
  right: -4px;
}

.network-tooltip {
  background-color: var(--g-overlay) !important;
  border: 1px solid var(--g-hairline-3) !important;
  border-radius: var(--g-r-card) !important;
  box-shadow: var(--g-shadow-menu) !important;
  isolation: isolate !important;
  padding: 12px 16px !important;

  &.connecting {
    border: 1px solid var(--g-warning-line) !important;
    box-shadow: var(--g-shadow-menu) !important;
  }

  &.offline {
    border: 1px solid var(--g-error-line) !important;
    box-shadow: var(--g-shadow-menu) !important;
  }
}

.network-tooltip-content {
  line-height: 1.3;
  color: var(--g-text-1) !important;
}

.network-tooltip-content div {
  margin-bottom: 2px;
}

.network-tooltip-content div:last-child {
  margin-bottom: 0;
}

.network-tooltip-content strong {
  color: var(--g-accent) !important;
}

/* The "Data paused" sentence: last, wraps instead of widening the tooltip. */
.network-tooltip-detail {
  max-width: 300px;
  margin-top: var(--g-s-2);
  white-space: normal;
  color: var(--g-text-1);
}

/* The "Paused" chip: the muted warning pair, a pill, the label in g-warning. */
.network-paused-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  padding: 0 var(--g-s-2);
  background: var(--g-warning-fill);
  border: 1px solid var(--g-warning-line);
  border-radius: var(--g-r-pill);
  color: var(--g-warning);
  white-space: nowrap;
}

/* Search field in top nav bar */
.nav-search-field {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px;
  border-radius: var(--g-r-control);
  background: color-mix(in srgb, var(--g-accent) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--g-accent) 25%, transparent);
  cursor: pointer;
  min-width: 180px;
  transition: border-color var(--g-dur-base), background var(--g-dur-base), box-shadow var(--g-dur-base);
}
.nav-search-field:hover {
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
  border-color: color-mix(in srgb, var(--g-accent) 45%, transparent);
}
.nav-search-placeholder {
  font-size: 13px;
  color: var(--g-text-3);
  flex: 1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.nav-search-shortcut {
  font-size: 11px;
  color: var(--g-text-3);
  background: var(--g-hairline-1);
  border: 1px solid var(--g-hairline-2);
  border-radius: 4px;
  padding: 1px 5px;
  font-family: var(--g-font-mono);
  letter-spacing: 0.3px;
}
.nav-search-compact {
  min-width: unset !important;
  padding: 5px 8px !important;
  border-radius: var(--g-r-control) !important;
}

.toolbar-icon-btn {
  width: 28px !important;
  height: 28px !important;
  border-radius: var(--g-r-control) !important;
}

.toolbar-icon-btn .v-icon {
  color: var(--g-text-1) !important;
}

/* Badges extend beyond the compact button, as they did before VBtn started
   clipping its content. Keep the bell's original icon box around its 20px glyph. */
.toolbar-icon-btn:has(.v-badge) {
  overflow: visible;
}
.toolbar-icon-btn .v-badge .v-icon {
  min-width: var(--g-s-5);
  min-height: var(--g-s-5);
}

.notifications-card {
  @include g-glass-overlay(true);
  border: 1px solid var(--g-hairline-3) !important;
  border-radius: var(--g-r-card) !important;
  box-shadow: var(--g-shadow-menu) !important;
  isolation: isolate !important;
}


</style>
