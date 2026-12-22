<template>
  <v-navigation-drawer
    v-model="drawer"
    :temporary="mobile"
    :width="drawerWidth(width)"
    class="liquid-glass-nav-drawer wallet-drawer"
    :absolute="mobile"
  >
    <template #prepend>
      <div class="drawer-brand">
        <img :src="navLogo" width="30" height="30" alt="logo" />
        <span class="brand-name">Gero<span>Wallet</span></span>
        <v-btn class="version-button" color="warning" variant="text" size="small" @click="changeLogRef.setEnabled(true)">
          {{ `v${version}` }}<span class="ml-1" v-if="isBeta">(Beta)</span>
          <v-icon size="small" class="ml-1">mdi-lightning-bolt</v-icon>
        </v-btn>
      </div>
    </template>

    <div ref="navigation" class="drawer-links">
      <template v-for="section in sections" :key="section.id">
        <button
          v-if="section.tools"
          type="button"
          class="tools-toggle"
          :class="{ 'tools-current': activeTool && !toolsOpen }"
          :aria-expanded="toolsOpen"
          :aria-controls="section.id"
          @click="toggleTools"
          @keydown.esc="closeTools"
        >
          <v-icon size="18" color="var(--g-accent)">mdi-view-grid-outline</v-icon>
          <span>{{ t('navigation.toolsSupport') }}</span>
          <v-icon class="tools-chevron" size="17">mdi-chevron-down</v-icon>
        </button>
        <v-list
          v-show="!section.tools || toolsOpen"
          :id="section.id"
          nav
          density="compact"
          tabindex="-1"
          class="drawer-list"
          :class="{ 'tools-list': section.tools }"
          @keydown.esc="section.tools && closeTools()"
        >
          <template v-for="item in section.items" :key="item.link || item.header || item.href">
            <v-list-subheader role="listitem" v-if="item.header && item.enabled">
              {{ item.header }}
            </v-list-subheader>

            <v-list-item
              v-else-if="item.link"
              :to="item.link"
              v-show="item.enabled || item.soon"
              :disabled="item.soon || item.loading || item.underMaintenance"
              :active-class="themeDark ? 'activePageDark' : 'activePage'"
              link
              :class="['menuItem', { 'nexus-item': item.special }]"
              prepend-gap="11"
              :tabindex="item.soon || item.loading || item.underMaintenance ? -1 : 0"
              :aria-current="(section.tools ? activeTool : path) === item.link ? 'page' : undefined"
              :active="section.tools ? activeTool === item.link : undefined"
              @mouseenter="prefetchItem(item)"
              @focusin="prefetchItem(item)"
              @pointerdown="prefetchItem(item)"
            >
              <template #prepend>
                <v-avatar rounded="0" size="18" :style="item.soon || item.loading || item.underMaintenance ? { filter: 'opacity(0.5)' } : {}">
                  <v-badge :model-value="!!item.notificationDot" dot color="error" overlap bordered>
                    <v-icon v-if="item.icon?.startsWith('mdi-')" size="18" color="var(--g-accent)">{{ item.icon }}</v-icon>
                    <!-- Non-special SVG marks tint to the chain accent via a mask (a
                         color filter can't resolve an arbitrary themeable hex). -->
                    <span
                      v-else-if="!item.special"
                      class="nav-svg-icon"
                      aria-hidden="true"
                      :style="{ maskImage: cssUrl(item.icon), WebkitMaskImage: cssUrl(item.icon) }"
                    />
                    <v-img
                      v-else
                      width="18"
                      height="18"
                      :src="item.icon"
                      alt=""
                    />
                  </v-badge>
                </v-avatar>
              </template>

              <div class="g-list-content">
                <v-list-item-title>
                  {{ item.title }}
                </v-list-item-title>
              </div>
              <template #append v-if="(item.link === '/media-player' && musicPlaylist?.length > 0) || item.loading || item.underMaintenance || item.new">
                <!-- Mini Player Button for Media Player item -->
                <v-tooltip v-if="item.link === '/media-player' && musicPlaylist?.length > 0" location="end" >
                  <template v-slot:activator="{ props: activatorProps }">
                    <v-btn
                      icon variant="text"
                      size="x-small"
                      v-bind="activatorProps"
                      :aria-label="$t('navigation.miniPlayer')"
                      @click.stop.prevent="toggleMiniPlayer"
                      :color="context.shown ? 'primary' : ''"
                    >
                      <v-icon size="16">mdi-play-box-multiple</v-icon>
                    </v-btn>
                  </template>
                  <span>{{ $t('navigation.miniPlayer') }}</span>
                </v-tooltip>
                <v-progress-circular v-else-if="item.loading" size="16" width="2" indeterminate></v-progress-circular>
                <v-chip
                  v-else-if="item.underMaintenance"
                  variant="outlined"
                  class="px-1"
                  size="x-small"
                  color="warning"
                  style="margin-left: 1px; margin-bottom: 1px; scale: 0.9"
                ><v-icon color="warning" size="x-small" class="mr-1">mdi-hammer-screwdriver</v-icon> {{ $t('common.maintenance') }}</v-chip>
                <v-chip
                  v-else-if="item.new"
                  class="my-2 px-2"
                  color="primary"
                  size="x-small"
                >
                  {{ $t('common.new') }}
                </v-chip>
              </template>
            </v-list-item>

            <v-list-item
              v-else-if="item.href"
              :disabled="item.soon"

              :active-class="themeDark ? 'activePageDark' : 'activePage'"
              link
              @click="openExternalLink(item.href)"
            >
              <template #prepend>
                <v-avatar>
                  <v-img :src="item.icon" :alt="item.title"></v-img>
                </v-avatar>
              </template>

              <div class="g-list-content">
                <v-list-item-title style="font-weight: 500">
                  {{ item.title }}
                  <v-chip
                    v-if="item.soon"
                    class="ma-2"
                    color="primary"
                    size="x-small"
                    variant="outlined">
                    {{ $t('common.comingSoon') }}
                  </v-chip>
                </v-list-item-title>
              </div>

              <template #append>
                <v-icon size="small">mdi-open-in-new</v-icon>
              </template>
            </v-list-item>
          </template>
        </v-list>
      </template>
    </div>

    <!-- Append slot -->
    <template #append>
      <v-divider></v-divider>
      <v-list-item lines="two" class="account-header px-0" prepend-gap="10">
        <template #prepend>
          <span class="account-avatar">
            <v-avatar size="34">
              <v-img v-if="account" :src="avatar" alt="" />
            </v-avatar>
            <v-avatar v-if="account && chainIcon" class="account-chain" size="16" role="img"
              :aria-label="account.chain" :title="account.chain">
              <v-img :src="chainIcon" alt="" />
            </v-avatar>
          </span>
        </template>

        <div class="py-0 g-list-content" style="align-self: initial">
          <v-list-item-title class="mb-0" style="font-size: 14px" v-if="account && !editingName">
            <button
              type="button"
              class="editable-name"
              @click="startEditingName"
              :title="accountTitle"
              :aria-label="t('settings.editWalletName') + ' ' + accountTitle"
            >
              <span>{{ accountTitle }}</span>
              <v-icon size="x-small" class="ml-1 edit-icon">mdi-pencil</v-icon>
            </button>
          </v-list-item-title>
          <v-list-item-title class="mb-0" style="font-size: 14px; display: flex; align-items: center;" v-if="account && editingName">
            <input
              ref="nameInput"
              v-model="editNameValue"
              class="name-edit-input"
              maxlength="40"
              @keydown.enter="saveWalletName"
              @keydown.esc="cancelEditingName"
              @blur="onNameInputBlur"
            />
            <v-btn icon variant="text" size="x-small" @mousedown.prevent="saveWalletName" :disabled="!isNameValid" color="success" class="ml-1" style="width: 16px; height: 16px;">
              <v-icon style="font-size: 12px;">mdi-check</v-icon>
            </v-btn>
          </v-list-item-title>
          <v-list-item-subtitle style="font-size: 11px" v-if="account">
            {{ accountNetworkLabel }}
          </v-list-item-subtitle>
          <v-menu v-if="account && accountSwitchable" location="top">
            <template #activator="{ props: activatorProps }">
              <button type="button" class="account-switch" v-bind="activatorProps" :disabled="switchingAccount"
                :aria-label="t('accounts.switchAccount')">
                {{ t('accounts.label', { index: loggedRecord?.accountIndex ?? 0 }) }}<v-icon size="14">mdi-chevron-down</v-icon>
              </button>
            </template>
            <v-list density="compact" class="glass-popover">
              <v-list-subheader>{{ t('accounts.switchAccount') }}</v-list-subheader>
              <v-list-item v-for="member in accountGroupMembers" :key="member.id" :active="member.id === account.id"
                @click="switchAccount(member.id)">
                <v-list-item-title>{{ member.name }}</v-list-item-title>
                <v-list-item-subtitle>{{ t('accounts.label', { index: member.accountIndex ?? 0 }) }}</v-list-item-subtitle>
              </v-list-item>
              <template v-if="canAddMoreAccounts">
                <v-divider />
                <v-list-item prepend-icon="mdi-plus" @click="addAccount()">
                  <v-list-item-title>{{ t('accounts.addAccount') }}</v-list-item-title>
                </v-list-item>
              </template>
            </v-list>
          </v-menu>
        </div>

        <template #append>
          <div class="d-flex flex-row">
            <v-tooltip location="top" v-if="hasUnlockMethod"  content-class="custom-tooltip">
              <template v-slot:activator="{ props: activatorProps }">
                <v-btn icon size="small" variant="text" :aria-label="t('security.lock')" @click="submitLock" v-bind="activatorProps" >
                  <v-icon size="18">mdi-lock</v-icon>
                </v-btn>
              </template>
              <span>{{ $t('security.lock') }}</span>
            </v-tooltip>

            <v-tooltip location="top"  content-class="custom-tooltip">
              <template v-slot:activator="{ props: activatorProps }">
                <v-btn icon size="small" variant="text" :aria-label="t('wallet.logout')" @click="submitLogout" v-bind="activatorProps" >
                  <v-avatar rounded="0" size="18" class="g-ink-in-light">
                    <v-img :src="assts.logout" alt="logout"></v-img>
                  </v-avatar>
                </v-btn>
              </template>
              <span>{{ $t('wallet.logout') }}</span>
            </v-tooltip>
          </div>
        </template>
      </v-list-item>
    </template>
  </v-navigation-drawer>
</template>

<script setup lang="ts">
import { isMidnightSwapNetwork } from '@/chains/midnight/midnightSwapConfig';
import { isPublicRoute } from '@/modules/navigation/helpAccess';
import { useTranslation } from '@/shared/composables/useTranslation';
import { ref, computed, watch, onMounted, nextTick, getCurrentInstance, toRefs, useId } from 'vue'
import { useLocalStorage } from '@vueuse/core';
import { drawerWidth } from '@/modules/navigation/drawerSize';
import { useDisplay, useTheme } from 'vuetify';
import networks from '@/utils/networks'
import { musicStore } from '@/stores/musicStore'
import MusicStoreModule from '@/stores/musicStore'
import { midnightStore } from '@/stores/midnightStore'
import assts from '@/utils/assets'
import changeLog from '@/plugins/changeLog'
import { Cardano } from '@cardano-sdk/core'
import { walletStore } from '@/stores/walletStore';
import governanceAlertsStore from '@/stores/governanceAlertsStore';
import { geroStore } from '@/stores/geroStore';
import geroStoreDefault from '@/stores/geroStore';
import snackbar from '@/plugins/snackbar';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import cardStore from '@/stores/modules/card';
import LoadingState from '@/stores/loading';
import { Blockchain } from '@/models/types';
import assets from '@/utils/assets';
import { updateVuetifyTheme } from '@/plugins/vuetify';
import { cssUrl } from '@/shared/utils/cssUrl';
import { debugLog } from '@/utils/debug';
import { hasNewFeaturesInPath } from '@/shared/composables/useFeatureNotifications';
import { GOVERNANCE_ITEMS, governanceTitleKey } from '@/modules/navigation/components/governanceNav';
import { useOwnDRep } from '@/modules/governance/composables/useOwnDRep';
import { prefetchPage } from '@/modules/navigation/lazyPage';
import { accountGroup, canAddAccounts, conflictingWalletNames, secretsWalletId, walletDisplayName } from '@/shared/utils/walletAccount';
import { supportedWallets } from '@/shared/utils/supportedWallet';

interface NavigationItem {
  title?: string;
  icon?: string;
  link?: string;
  href?: string;
  header?: string;
  enabled?: boolean;
  soon?: boolean;
  new?: boolean;
  notificationDot?: boolean;
  underMaintenance?: boolean;
  loading?: boolean;
  /** Brand spotlight item (Nexus): colored icon, animated gradient border. */
  special?: boolean;
  /** Amber delegation-health dot. Rides My governance. */
  alertDot?: boolean;
}

type NavigationLinkItem = NavigationItem & { link: string };
type NavigationHrefItem = NavigationItem & { href: string };
type NavigationHeaderItem = NavigationItem & { header: string };
type NavigationItemUnion = NavigationLinkItem | NavigationHrefItem | NavigationHeaderItem;

const { t } = useTranslation();
const changeLogRef = ref(changeLog)
const isBeta = ref<boolean>(import.meta.env['VITE_IS_BETA'] === 'true')
// Define props and emit
const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits(['update:modelValue'])

// Composition injections are available in setup; $vuetify is installed later
// by the options mixin, after this component's setup has finished.
const { mobile, width } = useDisplay();
const theme = useTheme();
const themeDark = computed(() => theme.current.value.dark);
const vmProxy = getCurrentInstance()!.proxy
const router = vmProxy.$router

function prefetchItem(item: NavigationItemUnion) {
  if ('link' in item && item.enabled && !item.soon && !item.loading && !item.underMaintenance) {
    void prefetchPage(router, item.link);
  }
}

// Reactive state
const version = ref('')
const hasUnlockMethod = ref(false)

const { musicPlaylist, context } = toRefs(musicStore);
const { loggedWallet, transactions, solanaTransactions } = toRefs(walletStore);
const { transactions: midnightTransactions } = toRefs(midnightStore);

const account = computed(() => {
  return loggedWallet.value
})

// BTC testnet is testnet4 (backend electrs-testnet4) — show the variant in the
// wallet card, matching the onboarding pill / balance card / status tooltip.
const accountNetworkLabel = computed(() => {
  const n = account.value?.network;
  return account.value?.chain === Blockchain.BITCOIN && n === 'Testnet' ? 'Testnet4' : n;
})

// The chain is a badge on the avatar, as in the wallet library; the line under
// the name is the network.
const chainIcon = computed(() => account.value ? networks.resolveNetwork(account.value.chain, account.value.network)?.icon || '' : '')

const avatar = computed(() => {
  if (!account.value) return ''
  return account.value.icon.includes('http')
    ? account.value.icon
    : resolveIcon(account.value.icon)
})

function resolveIcon(icon: string) {
  return assts.resolveIcon(icon)
}

function openExternalLink(href?: string) {
  if (href) {
    window.open(href, '_blank')
  }
}

const isMidnight = computed(() => {
  return loggedWallet.value?.chain === Blockchain.MIDNIGHT;
});

/** The logged wallet's history size, from the store its chain keeps it in. */
const historyCount = computed(() => {
  switch (loggedWallet.value?.chain) {
    case Blockchain.MIDNIGHT: return midnightTransactions.value.length;
    case Blockchain.SOLANA: return solanaTransactions.value?.length ?? 0;
    default: return transactions.value.length;
  }
});

// Nav-bar Gero mark, tinted per chain. Midnight and Bitcoin use their own
// variants so the logo matches the chain's accent.
const navLogo = computed(() => {
  switch (loggedWallet.value?.chain) {
    case Blockchain.MIDNIGHT:
      return assets.geroNoTextMidnight;
    case Blockchain.BITCOIN:
      return assets.geroNoTextBitcoin;
    case Blockchain.SOLANA:
      return assets.geroNoTextSolana;
    default:
      return assets.geroNoText;
  }
});

/**
 * Delegation-health alerts waiting on the user. Drives the amber dot on My
 * governance and its mirror on the Governance parent row.
 */
const governanceAlertCount = computed(() => governanceAlertsStore.alertCount());
/** This wallet's own DRep, for the label of the registration row. */
const ownDRep = useOwnDRep();

/**
 * The Governance section's gate. Textually identical to the router's own
 * `governance` guard: network support AND the master feature flag. Every row in
 * the section reads this, so the drawer and the router cannot disagree about
 * whether governance exists for this wallet.
 */
const governanceEnabled = computed(
  () =>
    networks.resolveGovernanceSupport(loggedWallet.value?.chain, loggedWallet.value?.network) &&
    featureFlagsStore.isGovernanceEnabled(),
);

const items = computed((): NavigationItemUnion[] => {
  let isStakingEnabled = false;
  // Only parse the address on Cardano
  if (loggedWallet.value?.baseAddress && loggedWallet.value?.chain === Blockchain.CARDANO) {
    isStakingEnabled = Cardano.Address.fromBech32(loggedWallet.value.baseAddress).getType() !==
      Cardano.AddressType.EnterpriseScript
  }
  // Chains without delegated staking never show the page.
  isStakingEnabled = isStakingEnabled &&
    networks.resolveStakingSupport(loggedWallet.value?.chain, loggedWallet.value?.network);

  const isClaimRewardsEnabled = false;
  const isCashbackEnabled = networks.resolveCashbackSupport(loggedWallet.value?.chain, loggedWallet.value?.network);
  const isReferralEnabled = false;

  return [
    { title: t('navigation.dashboard'), icon: assts.barChart, link: '/', enabled: true },
    { title: t('navigation.copilotFeed'), icon: 'mdi-bell-outline', link: '/copilot-feed', enabled: featureFlagsStore.isCopilotEnabled() },
    { header: t('navigation.financialHub'), enabled: true },
    // Midnight and Solana histories live in their own stores (walletStore.transactions is Cardano/Bitcoin).
    { title: t('navigation.transactions'), icon: 'mdi-swap-horizontal', link: '/transactions', enabled: networks.resolveTransactionHistorySupport(loggedWallet.value?.chain, loggedWallet.value?.network) && historyCount.value > 0, notificationDot: hasNewFeaturesInPath(['transactions']) },
    // Midnight P2P swap: a Midnight wallet on a swap network only (midnightSwapConfig.ts), as the route guard.
    { title: t('midnight.swap.title'), icon: 'mdi-swap-horizontal', link: '/midnight-swap', enabled: isMidnight.value && isMidnightSwapNetwork(loggedWallet.value?.network) },
    { title: t('navigation.midnightProofServer'), icon: 'mdi-server-security', link: '/proof-server', enabled: isMidnight.value },
    { title: t('navigation.staking'), icon: assts.coinsStacked, link: '/staking', enabled: isStakingEnabled },
    // Earn (RealFi, FluidTokens lending) — yield products, so it sits beside Staking.
    // Mirrors the router's `realfi` guard exactly (`earnAvailable`). Keep the two in
    // step: an item visible here that the guard redirects away from is worse than none.
    { title: t('navigation.realfi'), icon: 'mdi-sprout-outline', link: '/realfi', enabled: earnAvailable(loggedWallet.value?.chain, loggedWallet.value?.network) },
    // GeroVault (multisig vaults). Mirrors the router's GeroVault guard exactly: a
    // Cardano wallet AND the isVaultsEnabled flag (a kill switch, on unless set to false).
    // A row's `new: true` is a NEW chip that never expires on its own: it goes on the rows
    // that are new in the release being prepared and comes off in the release after
    // (Multisig carried it in 2.8.2). No row carries it in 2.8.3.
    { title: t('gerovault.title'), icon: 'mdi-shield-lock-outline', link: '/vaults', enabled: loggedWallet.value?.chain === Blockchain.CARDANO && featureFlagsStore.isVaultsEnabled() },
    { title: t('agentWallet.title'), icon: 'mdi-robot-outline', link: '/agentic-wallet', enabled: loggedWallet.value?.chain === Blockchain.CARDANO && featureFlagsStore.isAgentAccessEnabled() === true },
    {
      title: t('navigation.geroCard'),
      icon: assts.cardIcon,
      link: '/card',
      enabled: networks.resolveGeroCardSupport(loggedWallet.value?.chain, loggedWallet.value?.network),
      underMaintenance: !isGeroCardEnabledByFeatureFlag.value,
      loading: loadingFFs.value
    },
    {
      title: t('navigation.goMining'),
      icon: assts.gominingIcon,
      link: '/gomining',
      enabled: networks.resolveGoMiningSupport(loggedWallet.value?.chain, loggedWallet.value?.network) && featureFlagsStore.isBitcoinEnabled(),
      underMaintenance: !isGoMiningEnabledByFeatureFlag.value,
      loading: loadingFFs.value
    },
    {
      title: t('navigation.ordinals'),
      icon: 'mdi-image-multiple-outline',
      link: '/ordinals',
      enabled: networks.resolveOrdinalsSupport(loggedWallet.value?.chain, loggedWallet.value?.network) && featureFlagsStore.isBitcoinEnabled(),
    },
    {
      title: t('navigation.thorchain'),
      icon: 'mdi-swap-horizontal',
      link: '/thorchain',
      enabled: networks.resolveThorchainSupport(loggedWallet.value?.chain, loggedWallet.value?.network) && featureFlagsStore.isBitcoinEnabled(),
    },
    {
      title: t('navigation.lightning'),
      icon: 'mdi-lightning-bolt',
      link: '/lightning',
      enabled: networks.resolveLightningSupport(loggedWallet.value?.chain, loggedWallet.value?.network) && featureFlagsStore.isBitcoinEnabled(),
    },
    {
      title: t('navigation.bitcoinMessage'),
      icon: 'mdi-draw-pen',
      link: '/sign-message',
      enabled: loggedWallet.value?.chain === Blockchain.BITCOIN && featureFlagsStore.isBitcoinEnabled(),
    },
    { title: t('navigation.claimRewards'), icon: assts.infinity, link: '/claim-rewards', enabled: isClaimRewardsEnabled },
    { title: t('navigation.cashback'), icon: assts.cashback, link: '/cashback', enabled: isCashbackEnabled },
    { title: t('navigation.referral'), icon: assts.usersPlus, link: '/referral', enabled: isReferralEnabled },
    // ── Governance ───────────────────────────────────────────────────────
    // A section of its own rather than one expandable row. `governanceEnabled`
    // mirrors the router's `governance` guard exactly (network support AND the
    // master feature flag) — keep the two textually identical. Every row
    // inherits that gate; only registration adds a narrower one, because it
    // posts a deposit and a certificate on chain and the router gates that
    // route the same way. A row the router would redirect away from is worse
    // than no row at all.
    { header: t('navigation.governance'), enabled: governanceEnabled.value },
    ...GOVERNANCE_ITEMS.filter(
      item => item.flag !== 'voting' || featureFlagsStore.isGovernanceVotingEnabled(),
    ).map(item => ({
      // "My DRep" for a registered wallet. Read from the wallet's own history and what the
      // governance pages last learned: this row never asks the directory itself.
      title: t(governanceTitleKey(item, ownDRep.registeredHint.value === true)),
      icon: item.icon,
      link: item.link,
      enabled: governanceEnabled.value,
      // The delegation-health dot rides My governance, the page that explains it.
      alertDot: item.link === '/governance/me' && governanceAlertCount.value > 0,
      notificationDot:
        item.link === '/governance/me' && hasNewFeaturesInPath(['navigation', 'governance']),
    })),
  ].filter(i => i).map((item, i, all) => {
    // Auto-hide section headers with no enabled children: a header stays
    // enabled only if at least one non-header item before the next header is
    // enabled. Keeps chains with sparse feature sets (e.g. Midnight) from
    // rendering an orphaned "Financial hub" heading.
    if (!('header' in item) || !item.header || !item.enabled) return item;
    for (let j = i + 1; j < all.length && !('header' in all[j]); j++) {
      if (all[j].enabled) return item;
    }
    return { ...item, enabled: false };
  })
})

const toolItems = computed((): NavigationLinkItem[] => {
  const helpEnabled = featureFlagsStore.isHelpCenterEnabled();
  return [
    { title: t('navigation.mediaPlayer'), icon: assts.mediaPlayer, link: '/media-player', enabled: loggedWallet.value?.chain !== Blockchain.BITCOIN && (musicPlaylist.value?.length ?? 0) > 0 },
    { title: t('navigation.poolOperator'), icon: 'mdi-server-network', link: '/pool-operator', enabled: networks.resolveStakingSupport(loggedWallet.value?.chain, loggedWallet.value?.network) && featureFlagsStore.isPoolOperatorEnabled() },
    { title: t('navigation.nexus'), icon: assts.nexusLogo, link: '/nexus', enabled: true, special: true },
    {
      title: t(helpEnabled ? 'help.title' : 'navigation.blog'),
      icon: assts.blog,
      link: helpEnabled ? '/help' : '/blog',
      enabled: true,
      underMaintenance: !helpEnabled && !isBlogEnabledByFeatureFlag.value,
    },
  ];
});

const drawerId = useId();
const sections = computed(() => [
  { id: drawerId + '-pages', tools: false, items: items.value },
  { id: drawerId + '-tools', tools: true, items: toolItems.value },
]);
const navigation = ref<HTMLElement | null>(null);
const path = computed(() => router.currentRoute.value.path);
const activeTool = computed(() => toolItems.value.find(item =>
  item.enabled && (path.value === item.link || path.value.startsWith(item.link + '/')),
)?.link);

// A deep link opens the group for that visit without overwriting the user's preference.
const toolsPreference = useLocalStorage('gero.navigation.toolsOpen', false, { writeDefaults: false });
const closedOnPage = ref(false);
const toolsOpen = computed(() => toolsPreference.value || (!!activeTool.value && !closedOnPage.value));
watch(path, () => { closedOnPage.value = false; });

function toggleTools() {
  const open = !toolsOpen.value;
  closedOnPage.value = !open;
  toolsPreference.value = open;
  if (open) {
    nextTick(() => navigation.value?.querySelector('.tools-list')?.scrollIntoView?.({ block: 'nearest' }));
  }
}

function closeTools() {
  if (!toolsOpen.value) return;
  toggleTools();
  navigation.value?.querySelector<HTMLButtonElement>('.tools-toggle')?.focus();
}

// Loading state for swap feature flag
const loadingFFs = computed(() => {
  return featureFlagsStore.state.isLoading || !featureFlagsStore.state.isInitialized;
});

// Check if Gero Card is enabled by feature flag
const isGeroCardEnabledByFeatureFlag = computed(() => {
  return featureFlagsStore.isGeroCardEnabled();
});

const isGoMiningEnabledByFeatureFlag = computed(() => {
  return featureFlagsStore.isGoMiningEnabled();
});

const isBlogEnabledByFeatureFlag = computed(() => {
  return featureFlagsStore.isBlogEnabled();
})

// Drawer getter/setter
const drawer = computed({
  get() {
    return mobile.value ? props.modelValue : true
  },
  set(val: boolean) {
    emit('update:modelValue', val)
  }
})

// Reveal the selected page after route changes and on reopening a short drawer.
watch([path, activeTool, drawer, navigation], () => {
  if (drawer.value) {
    navigation.value?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' });
  }
}, { flush: 'post' });

// Watch mobile breakpoint to auto-close drawer
watch(mobile,
  (newVal, oldVal) => {
    if (oldVal === false && newVal === true) {
      drawer.value = false
    }
  }
)

// Wallet name editing
const { wallets } = toRefs(geroStore);
const editingName = ref(false)
const editNameValue = ref('')
const nameInput = ref<HTMLInputElement | null>(null)

const isNameValid = computed(() => {
  const v = editNameValue.value.trim()
  if (!v || v.length < 3 || v.length > 40) return false
  if (v === account.value?.name) return false
  // An added account is named within its wallet; any other wallet among the top-level ones.
  return !!loggedRecord.value && !conflictingWalletNames(loggedRecord.value, supportedWallets(wallets.value)).includes(v)
})

// Accounts of the logged wallet's device (multi-account). The record from the wallet
// list, not loggedWallet, so a rename shows here at once.
const loggedRecord = computed(() => (account.value ? wallets.value[account.value.id] ?? account.value : null))
const accountTitle = computed(() => (loggedRecord.value ? walletDisplayName(loggedRecord.value, wallets.value) : ''))
const accountGroupMembers = computed(() => (loggedRecord.value ? accountGroup(loggedRecord.value, wallets.value) : []))
const canAddMoreAccounts = computed(() => !!loggedRecord.value && featureFlagsStore.isMultiAccountEnabled() && canAddAccounts(loggedRecord.value))
const accountSwitchable = computed(() => accountGroupMembers.value.length > 1 || canAddMoreAccounts.value)
const switchingAccount = ref(false)

async function switchAccount(id: number) {
  const wallet = wallets.value[id]
  if (!wallet || switchingAccount.value || id === account.value?.id) return
  switchingAccount.value = true
  try {
    await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.LOGIN, data: { wallet } })
  } finally {
    switchingAccount.value = false
  }
}

function addAccount() {
  const head = accountGroupMembers.value[0]
  if (head) router.push({ path: '/welcome', query: { addWallet: '1', addAccount: String(head.id) } }).catch(() => {})
}

function startEditingName() {
  editNameValue.value = account.value?.name || ''
  editingName.value = true
  nextTick(() => {
    nameInput.value?.focus()
  })
}

function cancelEditingName() {
  editingName.value = false
}

function onNameInputBlur() {
  // Small delay so mousedown on check button fires first
  setTimeout(() => { editingName.value = false }, 150)
}

function saveWalletName() {
  if (!isNameValid.value) return
  const newName = editNameValue.value.trim()
  geroStoreDefault.setWalletName(loggedWallet.value.id, newName)
  loggedWallet.value.name = newName
  snackbar.fireSuccess(t('settings.walletNameUpdated'))
  editingName.value = false
}

// Methods
function toggleMiniPlayer() {
  console.log('Toggling mini player, current shown:', context.value.shown)
  MusicStoreModule.setMediaPlayerShown(!context.value.shown)
}

async function submitLock() {
  try {
    debugLog('🔒 Manually locking wallet from navigation drawer');

    // Send lock message to background
    await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.LOCK,
      data: {},
    });

    debugLog('🔒 Wallet locked successfully');

    // Navigate to login screen
    !isPublicRoute(router.currentRoute.value) && router.replace('/welcome').catch(err => {
      debugLog('Navigation after lock handled:', err.message || err);
    });
  } catch (error) {
    console.error('❌ Error locking wallet:', error);
  }
}

async function submitLogout() {
  try {
    LoadingState.setText('Logging out ...')
    LoadingState.setLoading(true);
    await cardStore.logout();
    // Send logout message to background
    await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.LOGOUT,
      data: { },
    });
    updateVuetifyTheme('Cardano'); // logout resets to the default chain accent
    // Explicit logout returns to the wallet list, including from public Help.
    // Use replace to avoid adding to history, and catch navigation guard redirects
    router.replace('/welcome').catch(err => {
      debugLog('Navigation after logout handled (expected during logout):', err.message || err);
    });
  } catch (error) {
    console.error('Error during logout:', error);
    // Force navigation even on error
    router.replace('/welcome').catch(err => {
      debugLog('Navigation after logout error handled (expected during logout):', err.message || err);
      window.location.hash = '#/welcome';
    });
  } finally {
    LoadingState.setLoading(false);
    LoadingState.setText('');
  }
}

// Check if wallet has unlock method configured
async function checkUnlockMethod() {
  try {
    if (!loggedWallet.value?.id) {
      hasUnlockMethod.value = false
      return
    }

    // An added account's lock settings are its account #0's.
    const { getDb } = await import('@/db/wallet-db')
    const db = await getDb(secretsWalletId(loggedWallet.value))
    const configTable = db.table('config')

    const unlockMethodConfig = await configTable.where({ key: 'unlockMethod' }).first()

    // Has unlock method if config exists and has a value (not null/undefined)
    hasUnlockMethod.value = !!(unlockMethodConfig?.value)
  } catch (error) {
    console.error('Error checking unlock method:', error)
    hasUnlockMethod.value = false
  }
}

// Watch for wallet changes to update unlock method state
watch(() => loggedWallet.value?.id, async (newId) => {
  if (newId) {
    await checkUnlockMethod()
  } else {
    hasUnlockMethod.value = false
  }
}, { immediate: true })

// Re-check unlock method when window regains focus (catches settings changes)
function handleVisibilityChange() {
  if (!document.hidden && loggedWallet.value?.id) {
    checkUnlockMethod()
  }
}

// Re-check unlock method when security settings are updated
function handleSecuritySettingsUpdate() {
  if (loggedWallet.value?.id) {
    checkUnlockMethod()
  }
}

// Lifecycle
onMounted(() => {
  // @ts-ignore
  version.value = APP_VERSION

  // Listen for visibility changes to refresh unlock method state
  document.addEventListener('visibilitychange', handleVisibilityChange)

  // Listen for security settings updates (from SecurityTab/LockSettingsDialog)
  window.addEventListener('security-settings-updated', handleSecuritySettingsUpdate)
})

// Cleanup on unmount
import { onUnmounted } from 'vue'
import featureFlagsStore from '@/stores/featureFlagsStore';
import { earnAvailable } from '@/modules/earn/earnAvailability';
onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  window.removeEventListener('security-settings-updated', handleSecuritySettingsUpdate)
})
</script>
<style>
/* Typed registration so the Nexus ring's conic angle interpolates smoothly
   (an unregistered custom property can't animate — the ring would jump). */
@property --nx-angle {
  syntax: '<angle>';
  initial-value: 0deg;
  inherits: false;
}
</style>
<style lang="scss" scoped>
.wallet-drawer {
  --nav-row: 40px;
  --nav-heading: 32px;
  --nav-inset: 14px;
  --nav-brand: 60px;

  @media (max-width: 1439px) {
    --nav-inset: 10px;
  }

  @media (max-height: 799px) {
    --nav-row: 38px;
    --nav-heading: 28px;
    --nav-brand: 52px;
  }

  @media (max-height: 735px) {
    --nav-row: 34px;
    --nav-heading: 26px;
  }

  @media (max-height: 679px) {
    --nav-row: 32px;
    --nav-heading: 24px;
    --nav-brand: 48px;
  }

  :deep(.v-navigation-drawer__content) {
    overscroll-behavior: contain;
    scroll-padding-block: 8px;
    scrollbar-width: thin;
  }
}

.drawer-brand {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: var(--nav-brand);
  margin-inline: var(--nav-inset);
  border-bottom: 1px solid var(--g-hairline-2);

  img { object-fit: contain; }
  .brand-name {
    font-size: 16px;
    font-weight: 700;
    letter-spacing: -0.04em;
    span { color: var(--g-accent); font-weight: 500; }
  }
  .version-button {
    min-width: 0;
    margin-inline-start: auto;
    padding-inline: 4px;
    font-size: 12px;
    text-transform: none;
    letter-spacing: normal;
  }
}

.drawer-links {
  padding: 6px var(--nav-inset);
}

.drawer-list {
  padding: 0;
  overflow: visible;
}

.drawer-list:first-child::after {
  content: '';
  display: block;
  margin: 7px 10px;
  border-top: 1px solid var(--g-hairline-2);
}

.tools-toggle,
.drawer-list .menuItem {
  border: 1px solid transparent;
  border-radius: var(--g-r-control);
  min-height: var(--nav-row);
  padding: 0 9px;
  margin: 0;

  &:focus-visible {
    outline: 2px solid var(--g-accent);
    outline-offset: -2px;
  }
}

.tools-toggle,
.drawer-list .v-list-item-title {
  font-size: 14px;
  font-weight: 500;
  line-height: 18px;
  white-space: normal;
  overflow-wrap: anywhere;
}

.drawer-list .menuItem .g-list-content { padding: 4px 0; }
.tools-toggle {
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  padding-block: 4px;
  text-align: start;
  color: var(--g-text-1);
  &:hover { background: var(--g-hairline-1); }
  .tools-chevron {
    margin-inline-start: auto;
    color: var(--g-text-2);
    transition: transform var(--g-dur-fast) var(--g-ease);
  }
  &[aria-expanded="true"] .tools-chevron { transform: rotate(180deg); }
}

.tools-list {
  margin: 2px 0 2px 18px;
  padding-inline-start: 4px;
  border-inline-start: 1px solid var(--g-hairline-2);
  .menuItem { min-height: min(var(--nav-row), 36px); }
  .v-list-item-title { font-size: 13px; }
}

@media (pointer: coarse) {
  .wallet-drawer .tools-toggle,
  .wallet-drawer .drawer-list .menuItem { min-height: 44px; }
}

.account-header {
  margin-inline: var(--nav-inset);
  min-height: 60px;
  padding-block: 6px;
}

.wallet-drawer .account-header :deep(.v-list-item__append .v-list-item__spacer) {
  width: 2px;
}

.menuItem :deep(.v-list-item__avatar) {
  overflow: visible !important;
}

.menuItem :deep(.v-avatar) {
  overflow: visible !important;
}

.menuItem :deep(.v-badge) {
  overflow: visible !important;
}

/* Delegation-health dot. Amber, quiet, and never animated. */
.nav-dot {
  display: inline-block;
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: var(--g-r-pill);
  background: var(--g-warning);
}

/* ── Nexus spotlight item ─────────────────────────────────────────────
   A thin conic-gradient ring in the four Nexus logo gradient families
   (sky / violet / teal / indigo) sweeps around the row — the "AI button"
   treatment. User-requested brand moment; the ring is masked to 1px so it
   reads as live energy, not a glow. Reduced motion gets a static ring. */
.nexus-item {
  position: relative;
}

.nexus-item::before {
  content: '';
  position: absolute;
  inset: -1px;
  border-radius: var(--g-r-control);
  padding: 1px;
  background: conic-gradient(
    from var(--nx-angle, 0deg),
    #4A9ADA, #7B6CDC, #44A8B4, #5F78D0, #4A9ADA
  );
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); /* theme-invariant: mask alpha, not a color */
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0); /* theme-invariant: mask alpha, not a color */
  mask-composite: exclude;
  animation: nexus-border-wave 4s linear infinite;
  pointer-events: none;
}

/* The colored logo must never be recolored by the active-page icon filter. */
.nexus-item :deep(.v-image) {
  filter: none !important;
}

@keyframes nexus-border-wave {
  to { --nx-angle: 360deg; }
}

@media (prefers-reduced-motion: reduce) {
  .nexus-item::before {
    animation: none;
  }
}


/* Non-special nav SVG marks — tinted to the chain accent via a mask so they
   match the accent-colored mdi icons (replaces a hardcoded white filter, and
   the accent tracks the chain: violet on Midnight, cyan on Cardano, etc.). */
.nav-svg-icon {
  display: inline-block;
  width: 18px;
  height: 18px;
  background-color: var(--g-accent);
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
}

/* Active nav item — clean tinted highlight (modern, no gradient) */
.tools-toggle.tools-current,
.drawer-list .activePage,
.drawer-list .activePageDark {
  color: var(--g-accent);
  background: color-mix(in srgb, var(--g-accent) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--g-accent) 28%, transparent);
  border-radius: var(--g-r-control);
  box-shadow: inset 3px 0 var(--g-accent);

  .v-image {
    filter: brightness(0) saturate(100%) invert(62%) sepia(93%) saturate(1287%) hue-rotate(136deg) brightness(102%) contrast(101%) !important;
  }

  .v-icon {
    color: var(--g-accent) !important;
  }
}

/* Per-chain active-item colors are handled entirely by the base rule above via
   --g-accent (set per chain by useChainAccent). No hardcoded per-chain overrides. */

.theme--dark.v-list-item {
  &:not(.v-list-item--active):not(.v-list-item--disabled) {
    color: var(--g-text-1) !important;
  }

  &:focus::before {
    opacity: 0 !important;
  }

  &--active {
    &:focus::before,
    &:hover::before,
    &::before {
      opacity: 0 !important;
    }
  }
}

.menuItem.v-list-item--link {
  &:before {
    background: transparent;
    border-radius: var(--g-r-control);
  }

  &:not(.activePage):not(.activePageDark):hover {
    background: var(--g-hairline-1);
  }
}

.drawer-list .v-list-subheader {
  min-height: var(--nav-heading);
  padding: 5px 10px 0;
  font-weight: 600;
  font-size: 11px;
  text-align: left;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--g-text-2);
  line-height: 12px;
  width: 100%;
  position: relative;
  z-index: 1;
}

.editable-name {
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  vertical-align: middle;
  border-radius: 4px;
  transition: background 0.15s;

  > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .edit-icon {
    flex: none;
    opacity: 0;
    transition: opacity 0.15s;
  }

  &:hover, &:focus-visible {
    background: var(--g-hairline-1);

    .edit-icon {
      opacity: 0.6;
    }
  }
}

.account-avatar {
  position: relative;
  display: inline-flex;
}

// The wallet library's chain badge: a control-sized solid on the avatar's corner.
.account-chain {
  position: absolute;
  right: -4px;
  bottom: -4px;
  background: var(--g-overlay);
  border: 1px solid var(--g-hairline-3);
}

// The account line reads like the network line above it (11px, subtitle
// tone), so it no longer outweighs it; text-1 on hover marks it as a control.
.account-switch {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  font-size: 11px;
  line-height: 1.2;
  color: var(--g-text-2);
  border-radius: var(--g-r-chip);
  transition: color var(--g-dur-fast) var(--g-ease);

  &:hover:not(:disabled) {
    color: var(--g-text-1);
  }
}

.name-edit-input {
  min-width: 0;
  font-size: 14px;
  line-height: 20px;
  height: 20px;
  color: inherit;
  background: var(--g-hairline-1);
  border: none;
  border-bottom: 1px solid var(--g-hairline-3);
  border-radius: 4px;
  outline: none;
  padding: 0 4px;
  width: 100%;
  font-family: inherit;

  &:focus {
    border-bottom-color: var(--g-accent);
  }
}
</style>
