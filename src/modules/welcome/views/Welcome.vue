<template>
  <div class="welcome-root">
    <!-- Full-width crisp background image -->
    <div class="welcome-background" :class="{ 'is-light': resolvedTheme === 'light' }">
      <!-- Two separate images for cross-fade transition -->
      <img
        :src="assets.cardanoBg"
        class="welcome-background-image welcome-background-image--cardano"
        :class="{ 'background-active': selectedNetwork?.blockchain?.includes('Cardano') }"
      />
      <img
        :src="assets.bitcoinWavesBg"
        class="welcome-background-image"
        :class="{ 'background-active': selectedNetwork?.blockchain?.includes('Bitcoin') }"
      />
      <img
        :src="assets.solanaBg"
        class="welcome-background-image"
        :class="{ 'background-active': selectedNetwork?.blockchain?.includes('Solana') }"
      />
      <img
        :src="assets.midnightLoginBg"
        class="welcome-background-image"
        :class="{ 'background-active': selectedNetwork?.blockchain?.includes('Midnight') }"
      />
      <!-- Seasonal: over the art, behind the content. -->
      <FestiveSnow />
    </div>

    <!-- Language Selector - Floating top-right -->
    <div class="language-selector-container">
      <GButton
        ref="helpButton"
        class="welcome-help-button"
        :class="{ 'welcome-help-button--open': helpOpen }"
        compact
        tier="tertiary"
        aria-controls="whelp-panel"
        :aria-expanded="helpOpen ? 'true' : 'false'"
        data-test="help-button"
        @click="toggleHelp()"
      >
        <v-icon start size="18">mdi-help-circle-outline</v-icon>{{ $t('help.welcome.title') }}
      </GButton>
      <AppearanceSwitch />
      <LanguageSelector />
    </div>

    <!-- Help for someone outside their wallet. Floats over the welcome screen without taking it over,
         so a setup in progress keeps going underneath. -->
    <WelcomeHelpPanel
      v-if="helpOpen"
      :started="started"
      :has-wallets="hasWallets"
      :opener="helpButtonEl"
      @close="helpOpen = false"
    />

    <!-- Main container -->
    <div class="welcome-container">
      <!-- Left column - logo + existing wallet list. With zero wallets there
           is nothing to sign in to, so the whole panel yields to the
           centered onboarding hero. -->
      <div v-if="hasWallets" class="welcome-left-column" :class="{ 'welcome-left-column--setup': started && !addAccountTo }">
        <WalletCreation
          :selectedNetwork="selectedNetwork"
          @network-change="onWalletListNetwork"
        />
      </div>

      <!-- Right column - intro hero → onboarding (revealed on Get Started) -->
      <div class="welcome-right-column" :class="{ 'welcome-right-column--full': !hasWallets }">
        <div class="right-content">
          <transition name="onboarding-reveal" mode="out-in">
            <!-- Intro: the same showcase hero in both states. First-run leads
                 with logo + Welcome! + create CTA; the storefront variant
                 (wallets exist, signed out) leads with the product pitch,
                 since the left sign-in panel already carries the branding. -->
            <div v-if="!started" key="intro" class="right-panel right-panel--intro">
              <OnboardingHero
                :variant="hasWallets ? 'storefront' : 'first-run'"
                @get-started="started = true"
              />
            </div>

            <!-- Onboarding flow -->
            <div v-else key="onboarding" class="right-panel">
              <WalletOnboarding :key="addAccountTo?.id ?? (importOnly ? 'import' : 'new')" :network="selectedNetwork" :add-account-to="addAccountTo"
                :import-only="importOnly" :can-cancel="hasWallets" @exit-import="started = false; $router.replace(walletStore.loggedWallet && !walletStore.isLocked ? '/' : '/welcome')"
                :allow-eternl-preview="showEternlPreview" :start-eternl-preview="directImport" @exit-eternl-preview="exitEternl"
                @network-change="onOnboardingNetwork" />
            </div>
          </transition>

          <!-- Footer -->
          <LegalFooter />
        </div>
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { Blockchain, Network, type Wallet } from '@/models/types';
import { geroStore } from '@/stores/geroStore';
import { walletStore } from '@/stores/walletStore';
import { canAddAccounts, parentWallet } from '@/shared/utils/walletAccount';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import networks, { NetworkInfo } from '@/utils/networks';
import FestiveSnow from '@/shared/festive/FestiveSnow.vue';
import assets from '@/utils/assets';
import WalletOnboarding from '@/modules/welcome/components/WalletOnboarding/WalletOnboarding.vue';
import WalletCreation from '@/modules/welcome/components/WalletCreation/WalletCreation.vue';
import LegalFooter from '@/modules/welcome/components/LegalFooter/LegalFooter.vue';
import LanguageSelector from '@/modules/navigation/components/LanguageSelector.vue';
import AppearanceSwitch from '@/shared/components/AppearanceSwitch.vue';
import OnboardingHero from '@/modules/welcome/components/onboarding/OnboardingHero.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import WelcomeHelpPanel from '@/modules/welcome/components/WelcomeHelp/WelcomeHelpPanel.vue';
import { useAvailableWallets } from '@/shared/composables/useAvailableWallets';
import { applyChainAccent } from '@/shared/composables/useChainAccent';
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import { updateVuetifyTheme } from '@/plugins/vuetify';
import { isTestnet, mainnetOrDefault } from '@/modules/welcome/networkChoice';
import { trackFunnel } from '@/services/usageCounters/trackFunnel';
import { trackUsage } from '@/services/usageCounters/trackUsage';

// Help panel: one toggle button in the corner. The panel itself owns focus, Escape and its fallbacks.
const helpOpen = ref(false);
const helpButton = ref<InstanceType<typeof GButton> | null>(null);
const helpButtonEl = computed<HTMLElement | null>(() => (helpButton.value?.$el as HTMLElement | undefined) ?? null);
const toggleHelp = (): void => {
  helpOpen.value = !helpOpen.value;
};

// Onboarding is gated behind the Get Started CTA so the welcome screen opens on
// the showcase hero rather than the full blockchain/method form.
const started = ref<boolean>(false);
const selectedNetwork = ref<NetworkInfo>(networks.networks[0]);

// Shared eligibility rule: zero wallets flips the layout from the split
// sign-in view to the full-width onboarding hero.
const { hasWallets } = useAvailableWallets();
// The funnel starts on a welcome screen with no wallet (the wallet list is hydrated before mount).
onMounted(() => { if (!hasWallets.value) trackFunnel({ type: 'onboarding_start' }); });

// Pre-login, useChainAccent is dormant (it keys on loggedWallet, and none is
// signed in yet), so the chain accent slots stay at the Cardano default while
// the welcome background already follows the previewed network. Drive the same
// --g-* slots here from selectedNetwork so the Get Started CTA gradient and any
// accent-tinted chrome match the chosen chain.
// A theme flip re-runs useChainAccent's watcher, which writes the signed-in
// chain (Cardano when none) into the CSS slots and Vuetify. Watching the theme
// too, with flush 'post' so this runs after that global watcher, keeps the
// previewed chain, here and in onboarding's "Add account" preview (it shares
// selectedNetwork). Vuetify is re-pointed only on a flip: on a network change
// the network selector already does it.
watch([selectedNetwork, resolvedTheme], ([n, theme], previous) => {
  applyChainAccent(n?.blockchain, theme);
  if (previous && previous[1] !== theme) updateVuetifyTheme(n?.blockchain ?? 'Cardano', theme);
}, { immediate: true, flush: 'post' });
// The preview writes the shared slots, but useChainAccent writes them again only
// when the signed-in wallet's CHAIN changes. A page that opens before the worker's
// login reaches it lands here first, and the wallet's chain is already set (or is
// set while this page is open), so the dashboard kept the preview's Cardano accent
// until a reload (issue 1582). Hand the slots back to the signed-in wallet on the way out.
onUnmounted(() => {
  const chain = walletStore.loggedWallet?.chain;
  if (chain) applyChainAccent(chain);
});

// "Add account" (?addAccount=<wallet id>): open onboarding on that wallet's device
// and network. The wallet list can still be hydrating, so this also waits for it.
const route = useRoute();
const addAccountTo = ref<Wallet | null>(null);
const directImport = ref(false);
const importOnly = computed(() => route?.query['addWallet'] === '1' && route.query['importWallets'] === '1' && !route.query['addAccount']);
watch(importOnly, requested => {
  if (requested) {
    addAccountTo.value = null;
    directImport.value = false;
    started.value = true;
  }
}, { immediate: true });
const storageBuild = import.meta.env.MODE === 'eternl-storage' && !import.meta.env.DEV;
const showEternlPreview = computed(() => (storageBuild || import.meta.env.DEV) && !route?.query['addAccount'] && !importOnly.value);

// A hover in the sign-in list can preview another chain. The shortcut always
// starts on Cardano. The method picker also allows explicit test networks.
function startEternl(): void {
  if (!showEternlPreview.value) return;
  selectedNetwork.value = networks.resolveNetwork(Blockchain.CARDANO, Network.MAINNET);
  directImport.value = true;
  started.value = true;
}

if (storageBuild && route?.query['eternlCheck'] === '1') startEternl();

function exitEternl(): void {
  directImport.value = false;
  started.value = false;
}

// Behind isMultiAccountEnabled, like every other way in; the flags load late too.
watch(() => [route?.query['addAccount'], geroStore.wallets, featureFlagsStore.isMultiAccountEnabled()] as const, ([id, wallets, enabled]) => {
  const wallet = id ? wallets[Number(id)] : undefined;
  if (!wallet || !enabled || !canAddAccounts(wallet)) return;
  const head = parentWallet(wallet, wallets) ?? wallet;
  if (addAccountTo.value?.id === head.id) return;
  addAccountTo.value = head;
  selectedNetwork.value = networks.resolveNetwork(head.chain, head.network) ?? selectedNetwork.value;
  started.value = true;
}, { immediate: true });
// Hovering a testnet wallet in the sign-in list previews its network, and the way to Get Started
// crosses that list: a new wallet opens on Mainnet, and Testnet is always the user's own choice.
watch(started, (s) => {
  if (!s || addAccountTo.value || !isTestnet(selectedNetwork.value)) return;
  const net = mainnetOrDefault(selectedNetwork.value.blockchain);
  if (net.blockchain !== selectedNetwork.value.blockchain) updateVuetifyTheme(net.blockchain, resolvedTheme.value);
  selectedNetwork.value = net;
});
// With wallets here already, getting started adds another wallet (an added account is not one).
watch(started, (s) => { if (s && hasWallets.value && !addAccountTo.value) trackUsage({ type: 'feature_open', subject: 'wallet_add' }); });

const onOnboardingNetwork = (n: NetworkInfo): void => {
  selectedNetwork.value = n;
};

// The left wallet list previews a chain's theme on hover (nice on the intro hero).
// But once Get Started is open the user is explicitly choosing a chain/network in
// the dialog — hovering a wallet must NOT hijack that choice or the theme/logo.
// So wallet-list-driven network changes only apply before onboarding starts.
const onWalletListNetwork = (n: NetworkInfo): void => {
  if (!started.value) selectedNetwork.value = n;
};
</script>
<style scoped lang="scss">
.welcome-root {
  position: fixed;
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
}

.welcome-background {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
}

.welcome-background-image {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: none;
  image-rendering: -webkit-optimize-contrast;
  image-rendering: crisp-edges;
  opacity: 0;
  /* Pure cross-fade between chains — no vertical slide (a translateY here both
     left a black gap at the top and made the image jump on hover). */
  transition: opacity var(--g-dur-slow) var(--g-ease);
}

.welcome-background-image.background-active {
  opacity: 1;
}

/* cardanoBg.png ships pre-flipped on both axes for the dashboard backdrop;
   the welcome canvas wants the original orientation. */
.welcome-background-image--cardano {
  transform: scale(-1, -1);
}

/* Light (Frost): the same artwork, inverted with the hues turned back (black sky
   becomes white). `is-light` is bound only in the light theme. */
.welcome-background.is-light .welcome-background-image {
  filter: invert(1) hue-rotate(180deg);
}

.language-selector-container {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
  position: fixed;
  top: 0;
  right: 0;
  z-index: var(--g-z-sheet);
  border-radius: var(--g-r-control);
  padding: var(--g-s-1) var(--g-s-2);
}

/* The Help button keeps a transparent border so the pressed state (raised fill, hairline) never shifts layout. */
.language-selector-container .v-btn.g-btn.welcome-help-button {
  border: 1px solid transparent;
}
.language-selector-container .v-btn.g-btn.welcome-help-button--open {
  --g-btn-fg: var(--g-text-1);
  background: var(--g-raised);
  border-color: var(--g-hairline-2);
}

.welcome-container {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  z-index: 1;
  max-width: 1440px;
  margin: 0 auto;
}

/* RIGHT COLUMN - CLEAN BACKGROUND */
.welcome-right-column {
  width: 73%;
  height: 100%;
  position: relative;
  /* No glass material here: the hero and the onboarding card carry their own. */
  background: transparent;
}

/* Zero wallets: the sign-in panel is gone, the hero owns the full width */
.welcome-right-column--full {
  width: 100%;
}

.right-content {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  position: relative;
}

.right-panel {
  flex: 1;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  min-height: 0;
  overflow-y: auto; /* the onboarding hero can exceed short viewports */
  padding: var(--g-s-4);
}

/* The first setup step is laid out to fit without scrolling (WalletOnboarding.vue). In a window
   too small even for that it still moves by wheel, touch and keyboard, with no bar drawn. */
.right-panel:has(.onboarding-content--start) {
  scrollbar-width: none;
}

/* The hero is centered while it fits; `safe` pins it to the top (scrollable,
   never clipped) once a short window makes it overflow. */
.right-panel--intro {
  align-items: safe center;
}

/* Reveal transition: only the intro fades OUT. The onboarding card mounts fully
   opaque — animating its opacity makes Chrome drop the glass blur for a few
   frames (card flashes transparent then snaps in). */
.onboarding-reveal-leave-active {
  transition: opacity var(--g-dur-base) var(--g-ease);
}

.onboarding-reveal-leave-to {
  opacity: 0;
}

/* Responsive */
/* Too narrow for the list and the setup card together. The card's Cancel leads back to the list;
   adding an account has no such button, so it keeps the list. */
@media (max-width: 1023px) {
  .welcome-left-column--setup {
    display: none;
  }

  .welcome-left-column--setup + .welcome-right-column {
    width: 100%;
  }
}

@media (max-height: 519px) {
  .right-panel:has(.onboarding-content--start) {
    padding-block: var(--g-s-2);
  }
}
/* With its title gone (WalletOnboarding.vue), the card starts below Help, theme and language. */
@media (max-height: 459px) {
  .right-panel:has(.onboarding-content--start) {
    padding-top: 42px;
  }
}

@media (max-width: 768px) {
  .welcome-container {
    flex-direction: column;
  }

  .welcome-left-column {
    height: auto;
    min-height: 300px;
    width: 450px;
  }

  .welcome-right-column {
    width: 100%;
    height: auto;
    flex: 1;
  }

  /* Setup has the page to itself here: .right-panel is what moves, never content cut off by the window. */
  .welcome-left-column--setup + .welcome-right-column,
  .welcome-right-column--full {
    min-height: 0;
  }
}
</style>
