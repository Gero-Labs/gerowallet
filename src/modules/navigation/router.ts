import { createRouter, createWebHashHistory, type NavigationGuardNext, type RouteLocationNormalized, type RouteRecordNormalized, type RouteRecordRaw } from 'vue-router';
import { Blockchain } from '@/models/types';
import { isMidnightSwapNetwork } from '@/chains/midnight/midnightSwapConfig';
import { lazyPage } from './lazyPage';
import HelpLayout from '@/modules/help/HelpLayout.vue';
import { blogHelpRedirect } from './helpAccess';
import { countHelpVisits } from '@/modules/help/helpVisits';
import { installUsageSource } from '@/services/usageCounters/usageSource';
const HelpCenter = lazyPage(() => import('@/modules/help/HelpCenter.vue'));

// Critical layouts loaded immediately
import BlankLayout from '@/modules/navigation/layouts/BlankLayout.vue';
import ContentLayout from '@/modules/navigation/layouts/ContentLayout.vue';
import PopupLayout from "@/modules/navigation/layouts/PopupLayout.vue";

// Critical parts loaded immediately
import Welcome from '@/modules/welcome/views/Welcome.vue';
import PortfolioPage from '@/modules/portfolio/PortfolioPage.vue';

// Lazy loading for other components (saves ~5MB initial load)
const Staking = lazyPage(() => import("@/modules/staking/Staking.vue"));
const DappConnect = () => import("@/popup/modules/views/DappConnect.vue");
const DappSignData = () => import('@/popup/modules/views/DappSignData.vue');
const SignTx = () => import('@/popup/modules/views/SignTx.vue');
const SignTxs = () => import('@/popup/modules/views/SignTxs.vue');
const Cashback = lazyPage(() => import("@/modules/cashback/Cashback.vue"));
const MediaPlayer = lazyPage(() => import("@/modules/media-player/MediaPlayer.vue"));
const Swap = lazyPage(() => import('@/modules/swap/Swap.vue'));
// Market.vue no longer used as standalone route — unified into PortfolioPage
const DevTools = lazyPage(() => import('@/modules/devTools/DevTools.vue'));
const SigningCeremony = lazyPage(() => import('@/modules/signingCeremony/SigningCeremony.vue'));
const GovernanceActionList = lazyPage(() => import('@/modules/governance/views/ActionList.vue'));
const GovernanceActionDetail = lazyPage(() => import('@/modules/governance/views/ActionDetail.vue'));
const GovernanceDReps = lazyPage(() => import('@/modules/governance/views/DRepDirectory.vue'));
const GovernanceDRepProfile = lazyPage(() => import('@/modules/governance/views/DRepProfile.vue'));
const GovernanceMe = lazyPage(() => import('@/modules/governance/views/MyGovernance.vue'));
const GovernanceRegister = lazyPage(() => import('@/modules/governance/views/BecomeDRep.vue'));
const WarningPopUp = () => import('@/popup/modules/views/WarningPopUp.vue');
const Transactions = lazyPage(() => import('@/modules/transactions/Transactions.vue'));
const Blog = lazyPage(() => import('@/modules/blog/Blog.vue'));
const BlogPost = lazyPage(() => import('@/modules/blog/BlogPost.vue'));
const Card = lazyPage(() => import('@/modules/wallet/GeroCard.vue'));
const PassKeyAuth = () => import('@/modules/authentication/views/PassKeyAuth.vue');
const LedgerBleSign = () => import('@/modules/authentication/views/LedgerBleSign.vue');
const TxFlowWindow = () => import('@/modules/transactions/views/TxFlowWindow.vue');
const GoMining = lazyPage(() => import('@/modules/gomining/GoMining.vue'));
const Ordinals = lazyPage(() => import('@/modules/ordinals/Ordinals.vue'));
const ThorchainSwap = lazyPage(() => import('@/modules/thorchain/ThorchainSwap.vue'));
const LightningLnurl = lazyPage(() => import('@/modules/lightning/LightningLnurl.vue'));
const BitcoinMessage = lazyPage(() => import('@/modules/bitcoin-message/BitcoinMessage.vue'));
const BitcoinSignPsbt = () => import('@/popup/modules/views/BitcoinSignPsbt.vue');
const BitcoinSignMessage = () => import('@/popup/modules/views/BitcoinSignMessage.vue');
const WCSessionProposal = () => import('@/popup/modules/views/WCSessionProposal.vue');
const PoolOperator = lazyPage(() => import('@/modules/pool-operator/PoolOperator.vue'));
// The Earn page: RealFi and FluidTokens lending as tabs (`?tab=`). The route keeps its
// `/realfi` path and name so existing links and the usage counters stay valid.
const RealFi = lazyPage(() => import('@/modules/earn/Earn.vue'));
const NexusPage = lazyPage(() => import('@/modules/nexus/NexusPage.vue'));
const AgentWalletPage = lazyPage(() => import('@/modules/dashboard/agentAccess/AgentWalletPage.vue'));
const ProofServerPage = lazyPage(() => import('@/modules/midnight/ProofServerPage.vue'));
const MidnightSwapDeskPage = lazyPage(() => import('@/modules/midnight/swap/MidnightSwapDeskPage.vue'));
const GerovaultOverview = lazyPage(() => import('@/modules/gerovault/views/GerovaultOverview.vue'));
const GerovaultCreate = lazyPage(() => import('@/modules/gerovault/views/GerovaultCreatePage.vue'));
const GerovaultVault = lazyPage(() => import('@/modules/gerovault/views/GerovaultVault.vue'));
const GerovaultTabPanel = lazyPage(() => import('@/modules/gerovault/views/GerovaultTabPanel.vue'));
const GerovaultSpend = lazyPage(() => import('@/modules/gerovault/views/GerovaultSpend.vue'));
const GerovaultKeylessVault = lazyPage(() => import('@/modules/gerovault/views/GerovaultKeylessVault.vue'));
const GerovaultImportSignatures = lazyPage(() => import('@/modules/gerovault/views/GerovaultImportSignatures.vue'));

import WalletStore from '@/stores/walletStore';
import featureFlagsStore from '@/stores/featureFlagsStore';
import networks from '@/utils/networks';
import { earnAvailable, earnFlagsAllOff } from '@/modules/earn/earnAvailability';
import {
  GEROVAULT_CREATE_ROUTE,
  GEROVAULT_IMPORT_SIGNATURES_ROUTE,
  GEROVAULT_OVERVIEW_ROUTE,
  GEROVAULT_PROPOSAL_ROUTE,
  GEROVAULT_ROUTE_NAMES,
  GEROVAULT_SPEND_ROUTE,
  GEROVAULT_KEYLESS_ROUTE,
  GEROVAULT_TAB_ROUTES,
  GEROVAULT_TABS,
  GEROVAULT_VAULT_ROUTE,
  GEROVAULT_VOTE_ROUTE,
} from '@/modules/gerovault/gerovaultRoutes';

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'dashboard',
    component: PortfolioPage,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/welcome',
    name: 'welcome',
    component: Welcome,
    meta: {
      layout: BlankLayout,
    },
  },
  {
    path: '/market',
    // PortfolioPage's validViews has no 'all': the Market view is 'market'.
    redirect: '/?view=market',
  },
  {
    path: '/swap',
    name: 'swap',
    component: Swap,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/staking',
    name: 'staking',
    component: Staking,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/nexus',
    name: 'nexus',
    component: NexusPage,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/cashback',
    name: 'cashback',
    component: Cashback,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/governance',
    name: 'governance',
    redirect: (to: RouteLocationNormalized) => ({ name: to.query['drep'] ? 'governanceDReps' : 'governanceMe', query: to.query }),
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    // The governance landing page: what THIS wallet's stake is doing. The
    // `/governance` shell redirects here.
    path: '/governance/me',
    name: 'governanceMe',
    component: GovernanceMe,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    // DRep registration. Gated one notch tighter than the rest of governance —
    // see the `governanceRegister` maintenance case below.
    path: '/governance/register',
    name: 'governanceRegister',
    component: GovernanceRegister,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/governance/actions',
    name: 'governanceActions',
    component: GovernanceActionList,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    // The gov action id is `{txHash}#{index}`; a `#` cannot survive a URL, so
    // the two parts are separate segments here exactly as they are in the API.
    path: '/governance/actions/:txHash/:index',
    name: 'governanceAction',
    component: GovernanceActionDetail,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    // The DRep directory. The `?drep=` deep link from global search resolves
    // here (forwarded by Governance.vue) and pre-fills the search box.
    path: '/governance/dreps',
    name: 'governanceDReps',
    component: GovernanceDReps,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    // One DRep's record. `:drepId` accepts any of the three live id forms
    // (CIP-129, CIP-105, raw credential hex); the view canonicalises it.
    path: '/governance/dreps/:drepId',
    name: 'governanceDRep',
    component: GovernanceDRepProfile,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/pool-operator',
    name: 'poolOperator',
    component: PoolOperator,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/realfi',
    name: 'realfi',
    component: RealFi,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/agentic-wallet',
    name: 'agentWallet',
    component: AgentWalletPage,
    meta: { layout: ContentLayout, requiresAuth: true },
  },
  {
    path: '/proof-server',
    name: 'proofServer',
    component: ProofServerPage,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    // Midnight P2P swap, preprod only: the guard below sends any other wallet home.
    path: '/midnight-swap',
    name: 'midnightSwap',
    component: MidnightSwapDeskPage,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  // GeroVault (multisig vaults). Every route under /vaults is gated by the
  // isVaultsEnabled flag and a Cardano wallet (the guards below), so with the flag
  // off none is reachable. One parent without a component of its own, so the
  // drawer's Vaults item stays active on every vault screen.
  {
    path: '/vaults',
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
    children: [
      { path: '', name: GEROVAULT_OVERVIEW_ROUTE, component: GerovaultOverview },
      { path: 'create', name: GEROVAULT_CREATE_ROUTE, component: GerovaultCreate },
      // A vault followed or prepared for without a key (GV-153): before `:vaultId`, which it is not.
      { path: 'following/:vaultId', name: GEROVAULT_KEYLESS_ROUTE, component: GerovaultKeylessVault },
      {
        // The vault screen; its tabs are child routes rendered inside it.
        path: ':vaultId',
        component: GerovaultVault,
        children: [
          {
            path: '',
            name: GEROVAULT_VAULT_ROUTE,
            redirect: (to: RouteLocationNormalized) => ({ name: GEROVAULT_TAB_ROUTES.home, params: to.params }),
          },
          ...GEROVAULT_TABS.map(tab => ({ path: tab, name: GEROVAULT_TAB_ROUTES[tab], component: GerovaultTabPanel })),
          // One proposal: the Proposals tab with its dialog open (a deep link, a notification).
          { path: 'proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: GerovaultTabPanel },
        ],
      },
      // Spend and import-signatures are pages of their own, outside the vault's tabs.
      { path: ':vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: GerovaultSpend },
      // One governance action, voted on by the vault as its DRep: the action page with the vault's vote card.
      {
        path: ':vaultId/vote/:txHash/:index',
        name: GEROVAULT_VOTE_ROUTE,
        component: GovernanceActionDetail,
        props: (to: RouteLocationNormalized) => ({ vaultId: String(to.params['vaultId'] ?? '') }),
      },
      { path: ':vaultId/import-signatures', name: GEROVAULT_IMPORT_SIGNATURES_ROUTE, component: GerovaultImportSignatures },
    ],
  },
  {
    path: '/media-player',
    name: 'mediaPlayer',
    component: MediaPlayer,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  ...['/help', '/help/topics/:topic', '/help/articles/:slug', '/help/search', '/help/updates'].map((path, index) => ({
    path, name: `help-${index}`, component: HelpCenter, meta: { public: true, layout: HelpLayout },
  })),
  {
    path: '/blog',
    name: 'blog',
    component: Blog,
    meta: {
      layout: HelpLayout,
      public: true,
    },
    beforeEnter: (_to, _from, next) => {
      const target = blogHelpRedirect(featureFlagsStore.state.isInitialized, featureFlagsStore.isHelpCenterEnabled());
      if (target) next(target); else next();
    },
  },
  {
    path: '/blog/:slug',
    name: 'blog-post',
    component: BlogPost,
    props: true,
    meta: {
      layout: HelpLayout,
      public: true,
    },
  },
  {
    path: '/copilot-feed',
    name: 'copilotFeed',
    component: lazyPage(() => import('@/sidepanel/pages/FeedPage.vue')),
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/dev-tools',
    name: 'devTools',
    component: DevTools,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    // The root-key holders' signing page; deliberately not in the navigation.
    path: '/signing-ceremony',
    name: 'signingCeremony',
    component: SigningCeremony,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/dapp-connect',
    name: 'dapp-connect',
    component: DappConnect,
    meta: {
      layout: PopupLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/dapp-sign',
    name: 'dapp-sign',
    component: DappSignData,
    meta: {
      layout: PopupLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/sign-tx',
    name: 'sign-tx',
    component: SignTx,
    meta: {
      layout: PopupLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/sign-txs',
    name: 'sign-txs',
    component: SignTxs,
    meta: {
      layout: PopupLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/sign-bitcoin-psbt',
    name: 'sign-bitcoin-psbt',
    component: BitcoinSignPsbt,
    meta: {
      layout: PopupLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/sign-bitcoin-message',
    name: 'sign-bitcoin-message',
    component: BitcoinSignMessage,
    meta: {
      layout: PopupLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/wc-session-proposal',
    name: 'wc-session-proposal',
    component: WCSessionProposal,
    meta: {
      layout: PopupLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/warning',
    name: 'warning',
    component: WarningPopUp,
    meta: {
      layout: PopupLayout,
      requiresAuth: false,
      style: 'warning'
    }
  },
  {
    path: '/transactions',
    name: 'transactions',
    component: Transactions,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/card',
    name: 'card',
    component: Card,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/passkey-auth',
    name: 'passkey-auth',
    component: PassKeyAuth,
    meta: {
      layout: BlankLayout,
      requiresAuth: true,
    },
  },
  {
    // Popup window that runs the Web Bluetooth chooser for Ledger signing —
    // Chrome will not present that chooser inside a side panel. Opened by
    // DAppOverlay.signLedger; see LedgerBleSign.vue for the message protocol.
    path: '/ledger-ble-sign',
    name: 'ledger-ble-sign',
    component: LedgerBleSign,
    meta: {
      layout: BlankLayout,
      requiresAuth: true,
    },
  },
  {
    // Popup window with a transaction's flow diagram, opened from the side
    // panel's transaction sheet (too narrow for the diagram).
    path: '/tx-flow/:id',
    name: 'tx-flow',
    component: TxFlowWindow,
    meta: {
      layout: BlankLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/gomining',
    name: 'gomining',
    component: GoMining,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  // Babylon staking was removed (2026-12): a saved link lands on the dashboard.
  {
    path: '/babylon',
    redirect: '/',
  },
  {
    path: '/ordinals',
    name: 'ordinals',
    component: Ordinals,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/thorchain',
    name: 'thorchain',
    component: ThorchainSwap,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  // The Mempool Explorer page was removed (2026-12): a saved link lands on the dashboard.
  {
    path: '/mempool',
    redirect: '/',
  },
  {
    path: '/lightning',
    name: 'lightning',
    component: LightningLnurl,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/sign-message',
    name: 'bitcoinMessage',
    component: BitcoinMessage,
    meta: {
      layout: ContentLayout,
      requiresAuth: true,
    },
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'other',
    redirect: '/',
  },
];

const router = createRouter({
  history: createWebHashHistory(),
  // base: process.env['BASE_URL'],
  routes,
});

/**
 * Check if a route is under maintenance
 * This matches the underMaintenance logic from NavigationDrawer
 */
export function isRouteUnderMaintenance(routeName: string | null | undefined): boolean {
  if (!routeName) return false;

  // Route-specific maintenance checks
  switch (routeName) {
    case 'card':
      // Gero Card is under maintenance if feature flag is disabled
      return !featureFlagsStore.isGeroCardEnabled();

    case 'gomining':
      // GoMining is under maintenance if feature flag is disabled
      return !featureFlagsStore.isGoMiningEnabled();

    case 'poolOperator':
      // Pool Operator dashboard gated by feature flag
      return !featureFlagsStore.isPoolOperatorEnabled();

    case 'realfi':
      // Earn ships dark — every product on it moves value, so each is enabled
      // deliberately via gero-sync. Under maintenance only while all are off.
      return earnFlagsAllOff();

    case 'governance':
    case 'governanceMe':
    case 'governanceActions':
    case 'governanceAction':
    case 'governanceDReps':
    case 'governanceDRep':
      // Cardano governance ships dark — enabled deliberately via gero-sync.
      return !featureFlagsStore.isGovernanceEnabled();

    case 'governanceRegister':
      // Registration posts a deposit and a certificate on chain, so it rides the
      // voting sub-flag on top of the master governance gate rather than opening
      // with the read-only surfaces. Both must be on.
      return !featureFlagsStore.isGovernanceEnabled() || !featureFlagsStore.isGovernanceVotingEnabled();

    case 'copilotFeed':
      // Gero Copilot feed gated by the master feature flag (ships dark)
      return !featureFlagsStore.isCopilotEnabled();

    // GeroVault ships dark: every one of its routes follows the one flag.
    case GEROVAULT_OVERVIEW_ROUTE:
    case GEROVAULT_CREATE_ROUTE:
    case GEROVAULT_VAULT_ROUTE:
    case GEROVAULT_TAB_ROUTES.home:
    case GEROVAULT_TAB_ROUTES.assets:
    case GEROVAULT_TAB_ROUTES.proposals:
    case GEROVAULT_TAB_ROUTES.staking:
    case GEROVAULT_TAB_ROUTES.governance:
    case GEROVAULT_TAB_ROUTES.policy:
    case GEROVAULT_TAB_ROUTES.history:
    case GEROVAULT_TAB_ROUTES.settings:
    case GEROVAULT_SPEND_ROUTE:
    case GEROVAULT_IMPORT_SIGNATURES_ROUTE:
    case GEROVAULT_PROPOSAL_ROUTE:
    case GEROVAULT_KEYLESS_ROUTE:
      return !featureFlagsStore.isVaultsEnabled();

    // Add other routes that can be under maintenance here
    // case 'someOtherRoute':
    //   return !featureFlagsStore.isSomeOtherFeatureEnabled();

    default:
      return false;
  }
}

router.beforeEach(async (to: RouteLocationNormalized, from: RouteLocationNormalized, next: NavigationGuardNext) => {
  const isLoggedIn: boolean = !!WalletStore.state.loggedWallet;
  const isLocked: boolean = WalletStore.state.isLocked;
  const isSyncing: boolean = WalletStore.state.isSyncing;
  const needsAuth: boolean = to.matched.some((routeRecord: RouteRecordNormalized) => routeRecord.meta['requiresAuth']);
  const isWelcome: boolean = to.name === 'welcome';

  // Prevent redirect loops: if we're already being redirected to welcome, just allow it
  if (isWelcome && from.path === '/') {
    return next();
  }

  if (needsAuth && !isLoggedIn && to.name !== 'passkey-auth') {
    // not logged in → send to /welcome (with optional redirect).
    // EXCEPT the passkey-auth popup: in a pre-switch/first-login unlock it resolves
    // its target wallet from the `walletId` query param, so it can run before any
    // wallet is the active/logged-in one.
    return next({ path: '/welcome', query: to.path !== '/' ? { redirect: to.fullPath } : {} });
  }
  // ?addWallet=1 is the escape hatch for "Enter Setup" (WalletSelector.vue):
  // adding a wallet from an already-logged-in session used to force a global
  // logout first purely to get past this guard, which killed the caller's
  // active session (and every other open tab's) as collateral damage. This
  // lets the new tab reach /welcome without touching anyone else's state.
  if (isWelcome && isLoggedIn && !isLocked && !isSyncing && to.query['addWallet'] !== '1') {
    // already logged in, NOT locked, NOT syncing → don't show welcome again
    return next({ path: '/' });
  }
  if (needsAuth && isSyncing && to.name !== 'ledger-ble-sign') {
    // Syncing wallet — stay on welcome until done.
    // EXCEPT the ledger-ble-sign popup: its transaction is already built and
    // handed over by the opener, so a background sync is irrelevant to it, and
    // bouncing the route would leave the side panel waiting on a result that
    // can never arrive.
    return next({ path: '/welcome' });
  }
  if (needsAuth && isLocked && to.name !== 'passkey-auth' && to.name !== 'ledger-ble-sign') {
    // wallet is locked → send to /welcome to unlock.
    // EXCEPT the passkey-auth popup: it IS the unlock ceremony (runs WebAuthn in a
    // popup window because the side panel can't), so it must render while locked.
    // It still requires a logged-in wallet via the `needsAuth && !isLoggedIn` check above.
    // EXCEPT ledger-ble-sign for a different reason: the wallet can auto-lock in the
    // moment between the side panel opening that window and the window resolving its
    // route. Redirecting is an in-app next(), so the window stays open showing
    // /welcome — nothing closes it, so tabs.onRemoved never fires, and the side panel
    // waits out its whole timeout for a result that can never come.
    return next({ path: '/welcome', query: to.path !== '/' ? { redirect: to.fullPath } : {} });
  }

  // Check chain/network feature support for restricted routes
  // Note: Some routes (e.g. 'card') are also checked by isRouteUnderMaintenance below.
  // These are intentionally dual-gated: network support (here) vs. feature flag/maintenance (below).
  if (isLoggedIn) {
    const { chain, network } = WalletStore.state.loggedWallet;
    const routeNetworkGuards: Record<string, (c: string, n: string) => boolean> = {
      cashback: (c, n) => networks.resolveCashbackSupport(c, n),
      governance: (c, n) => networks.resolveGovernanceSupport(c, n),
      governanceMe: (c, n) => networks.resolveGovernanceSupport(c, n),
      governanceRegister: (c, n) => networks.resolveGovernanceSupport(c, n),
      governanceActions: (c, n) => networks.resolveGovernanceSupport(c, n),
      governanceAction: (c, n) => networks.resolveGovernanceSupport(c, n),
      governanceDReps: (c, n) => networks.resolveGovernanceSupport(c, n),
      governanceDRep: (c, n) => networks.resolveGovernanceSupport(c, n),
      staking: (c, n) => networks.resolveStakingSupport(c, n),
      // The swap page's route is named 'swap' (‘/market’ is only a redirect, no
      // named route). Keying this guard 'market' left #/swap ungated, so a
      // wallet without swapSupport could reach it by direct URL. Key it 'swap'.
      swap: (c, n) => networks.resolveSwapSupport(c, n),
      transactions: (c, n) => networks.resolveTransactionHistorySupport(c, n),
      card: (c, n) => networks.resolveGeroCardSupport(c, n),
      // Bitcoin-dependent routes — gated by both the chain's own support flag AND the
      // isBitcoinEnabled feature flag. The flag is the master gate for Bitcoin (it replaced
      // removing the networks.ts entries): with it OFF these must redirect to '/' even for an
      // existing BTC wallet created while it was ON, closing the direct-URL gap for
      // #/thorchain etc. (Same AND-the-flag pattern as poolOperator below.)
      gomining: (c, n) => networks.resolveGoMiningSupport(c, n) && featureFlagsStore.isBitcoinEnabled(),
      ordinals: (c, n) => networks.resolveOrdinalsSupport(c, n) && featureFlagsStore.isBitcoinEnabled(),
      thorchain: (c, n) => networks.resolveThorchainSupport(c, n) && featureFlagsStore.isBitcoinEnabled(),
      lightning: (c, n) => networks.resolveLightningSupport(c, n) && featureFlagsStore.isBitcoinEnabled(),
      // Sign and verify a message: any Bitcoin wallet (verifying needs no key; the page says when signing is not offered).
      bitcoinMessage: (c) => c === Blockchain.BITCOIN && featureFlagsStore.isBitcoinEnabled(),
      // Pool Operator — gated by staking support + the isPoolOperatorEnabled flag,
      // matching the NavigationDrawer item's own `enabled` condition. Returns the
      // live values (not a hard false) so gero-sync can turn it on without a release;
      // falsy => redirect to '/'. (Same pattern as copilotFeed below.)
      poolOperator: (c, n) => networks.resolveStakingSupport(c, n) && featureFlagsStore.isPoolOperatorEnabled(),
      // RealFi Earn — network support (Cardano preprod only today) AND the master
      // flag, same AND-the-flag shape as poolOperator above. Both are live reads so
      // gero-sync can turn it on without a release; falsy => redirect to '/', which
      // also closes the direct-URL gap for a mainnet wallet visiting #/realfi.
      // FluidTokens lending joins it (earnAvailability.ts): either product opens the page.
      realfi: (c, n) => earnAvailable(c, n),
      // Copilot feed — closes the cold-refresh window before flags init. Returns
      // the live flag (not a hard false) so the maintenance case can turn it ON
      // once gero-sync enables it. Falsy => redirect to '/'.
      copilotFeed: () => featureFlagsStore.isCopilotEnabled(),
      // Proof server settings only apply to Midnight wallets (shielded-proving
      // config). Direct-URL visits from a non-Midnight wallet redirect home.
      proofServer: (c) => c === Blockchain.MIDNIGHT,
      // Developer tools: a Cardano wallet AND the live flag (off until gero-sync says true), read
      // here too so a direct URL or a cold refresh before the flags load cannot open the page.
      devTools: (c) => c === Blockchain.CARDANO && featureFlagsStore.isDeveloperToolsEnabled() === true,
      // Management stays available on a chain the connector serves (the network registry says
      // which). Only the worker can offer a new pairing.
      agentWallet: (c) => networks.resolveAgentAccessChain(c) && featureFlagsStore.isAgentAccessEnabled() === true,
      // Midnight P2P swap: a Midnight wallet on a network of MIDNIGHT_SWAP_NETWORKS (build time).
      midnightSwap: (c, n) => c === Blockchain.MIDNIGHT && isMidnightSwapNetwork(n),
      // GeroVault: a Cardano wallet AND the live flag, read here too so a cold refresh
      // before the flags load cannot open a vault route. Matches the drawer item.
      ...Object.fromEntries(GEROVAULT_ROUTE_NAMES.map(name => [name, (c: string) => c === Blockchain.CARDANO && featureFlagsStore.isVaultsEnabled()])),
    };
    const guard = routeNetworkGuards[String(to.name)];
    if (guard && !guard(chain, network)) {
      return next({ path: '/' });
    }
  }

  // Check if the route is under maintenance
  // Only check maintenance if feature flags are initialized to avoid false redirects on page refresh
  if (featureFlagsStore.state.isInitialized && isRouteUnderMaintenance(typeof to.name === 'string' ? to.name : undefined)) {
    console.warn(`🚧 Route "${String(to.name)}" is under maintenance. Redirecting to dashboard.`);
    return next({ path: '/' });
  }

  next();
});

// Anonymous usage counters: how each screen was reached, then the Help Center's open, which carries it.
// Being sent to the unlock screen and back is not how a screen was reached, and not a new visit to Help.
const UNLOCK_SCREEN = ['/welcome'];
installUsageSource(router, { passThrough: UNLOCK_SCREEN });
countHelpVisits(router, { passThrough: UNLOCK_SCREEN });

// Handle navigation errors globally (suppresses redirect errors in console)
router.onError((error) => {
  const isNavigationFailure = error.message.includes('Redirected') || error.message.includes('navigation guard');
  if (!isNavigationFailure) {
    console.error('Router error:', error);
  }
});

export default router;
