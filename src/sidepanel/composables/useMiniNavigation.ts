import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { useChainContext } from './useChainContext';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import { earnAvailable } from '@/modules/earn/earnAvailability';
import { useEarnActions } from '@/modules/earn/useEarnActions';
import { isMidnightSwapNetwork } from '@/chains/midnight/midnightSwapConfig';

export interface NavTab {
  name: string;
  icon: string;
  activeIcon: string;
  /** Tabs navigate. Omitted for action tabs, which open a sheet instead. */
  route?: string;
  /** Action tabs emit this id from BottomNav instead of routing. */
  action?: string;
  center?: boolean;
  /** Pages opened from this tab, on which it stays the current one. */
  within?: readonly string[];
  /** Things to claim or do there: a number on the tab, none at 0. */
  count?: number;
}

const CARDANO_TABS: NavTab[] = [
  { name: 'home', icon: 'mdi-home-outline', activeIcon: 'mdi-home', route: '/' },
  { name: 'earn', icon: 'mdi-sprout-outline', activeIcon: 'mdi-sprout', route: '/earn', within: ['/staking'] },
  // Swap owns the center slot (formerly the Gero Card tab). It is an action, not
  // a route: the panel's swap lives in SwapSheet, the same sheet Quick Actions
  // opens, so there is one swap surface rather than two.
  { name: 'swap', icon: 'mdi-swap-horizontal', activeIcon: 'mdi-swap-horizontal', action: 'swap', center: true },
  { name: 'market', icon: 'mdi-chart-line', activeIcon: 'mdi-chart-line', route: '/market' },
  { name: 'activity', icon: 'mdi-history', activeIcon: 'mdi-history', route: '/activity' },
  { name: 'feed', icon: 'mdi-bell-outline', activeIcon: 'mdi-bell', route: '/feed' },
];

// Midnight and Solana: only home + tx history are meaningful today (no staking/card/market).
const HOME_ACTIVITY_TABS: NavTab[] = [
  { name: 'home', icon: 'mdi-home-outline', activeIcon: 'mdi-home', route: '/' },
  { name: 'activity', icon: 'mdi-history', activeIcon: 'mdi-history', route: '/activity' },
];

// Midnight on a swap network (midnightSwapConfig.ts): the P2P swap takes the center slot, as a route.
const MIDNIGHT_SWAP_TABS: NavTab[] = [
  { name: 'home', icon: 'mdi-home-outline', activeIcon: 'mdi-home', route: '/' },
  { name: 'midnightSwap', icon: 'mdi-swap-horizontal', activeIcon: 'mdi-swap-horizontal', route: '/midnight-swap', center: true },
  { name: 'activity', icon: 'mdi-history', activeIcon: 'mdi-history', route: '/activity' },
];

export function useMiniNavigation() {
  const route = useRoute();
  const { isBitcoin, isMidnight, isSolana, networkInfo } = useChainContext();
  const { count: earnCount } = useEarnActions();

  const navTabs = computed<NavTab[]>(() => {
    const base = isMidnight.value && isMidnightSwapNetwork(walletStore.loggedWallet?.network)
      ? MIDNIGHT_SWAP_TABS
      : isMidnight.value || isSolana.value ? HOME_ACTIVITY_TABS : CARDANO_TABS;
    return base.filter((tab) => {
      // Gero Copilot feed tab gated by the master flag (ships dark)
      if (tab.name === 'feed') return featureFlagsStore.isCopilotEnabled();
      // Earn (staking, cashback and the yield products) wherever the dashboard shows it.
      if (tab.name === 'earn') return earnAvailable(walletStore.loggedWallet?.chain, walletStore.loggedWallet?.network, walletStore.loggedWallet?.baseAddress ?? null);
      // Same gate Quick Actions uses — a chain without swap support (e.g. BTC)
      // gets no swap button rather than a dead one. The isSwapEnabled
      // maintenance gate is handled inside SwapSheet.
      if (tab.name === 'swap') return !!networkInfo.value?.swapSupport;
      // The Market page lists Cardano tokens (router.ts keeps a Bitcoin wallet off it too).
      if (tab.name === 'market') return !isBitcoin.value;
      return true;
    }).map((tab) => (tab.name === 'earn' ? { ...tab, count: earnCount.value } : tab));
  });
  const activeTab = computed(() => route.path);

  return { navTabs, activeTab };
}
