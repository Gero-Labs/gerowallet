import { watch } from 'vue';
import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import networks from '@/utils/networks';
import { Blockchain } from '@/models/types';
import { isMidnightSwapNetwork } from '@/chains/midnight/midnightSwapConfig';
import { earnAvailable } from '@/modules/earn/earnAvailability';
import { installUsageSource } from '@/services/usageCounters/usageSource';

const routes: RouteRecordRaw[] = [
  { path: '/', name: 'home', component: () => import('./pages/HomePage.vue') },
  { path: '/earn', name: 'earn', component: () => import('./pages/EarnPage.vue') },
  { path: '/staking', name: 'staking', component: () => import('./pages/StakingPage.vue') },
  { path: '/market', name: 'market', component: () => import('./pages/MarketPage.vue') },
  { path: '/perps', name: 'perps', component: () => import('./pages/PerpetualsPage.vue') },
  { path: '/vaults', name: 'vaults', component: () => import('./pages/VaultsPage.vue') },
  { path: '/activity', name: 'activity', component: () => import('./pages/ActivityPage.vue') },
  { path: '/feed', name: 'feed', component: () => import('./pages/FeedPage.vue') },
  // Midnight P2P swap: preprod only (midnightSwapConfig.ts); the guard below sends any other wallet home.
  { path: '/midnight-swap', name: 'midnightSwap', component: () => import('./pages/MidnightSwapPage.vue') },
  { path: '/:pathMatch(.*)*', redirect: '/' },
];

const router = createRouter({ history: createWebHashHistory(), routes });

router.beforeEach((to, _from, next) => {
  const chain = walletStore.loggedWallet?.chain;

  // Earn wherever one of its products is, as the dashboard's guard.
  if (to.name === 'earn' && !earnAvailable(chain, walletStore.loggedWallet?.network)) {
    next({ name: 'home' });
    return;
  }
  // Staking page only on chains that support delegated staking.
  if (to.name === 'staking' &&
      !networks.resolveStakingSupport(chain ?? '', walletStore.loggedWallet?.network ?? '')) {
    next({ name: 'home' });
    return;
  }
  // The Market page lists Cardano tokens: nothing in it for a Bitcoin wallet.
  if (to.name === 'market' && chain === Blockchain.BITCOIN) {
    next({ name: 'home' });
    return;
  }
  // Gero Copilot feed gated by the master feature flag (ships dark). While flags
  // load, isCopilotEnabled() is false via the getFlag fallback, so /feed redirects
  // home until gero-sync turns it on.
  if (to.name === 'feed' && !featureFlagsStore.isCopilotEnabled()) {
    next({ name: 'home' });
    return;
  }
  if (to.name === 'midnightSwap' && !(chain === Blockchain.MIDNIGHT && isMidnightSwapNetwork(walletStore.loggedWallet?.network))) {
    next({ name: 'home' });
    return;
  }
  next();
});

// Switching wallets keeps the page open and runs no guard.
watch(() => walletStore.loggedWallet?.chain, (chain) => {
  if (chain === Blockchain.BITCOIN && router.currentRoute.value.name === 'market') void router.replace({ name: 'home' });
});

// Anonymous usage counters: how each side panel screen was reached.
installUsageSource(router);

export default router;
