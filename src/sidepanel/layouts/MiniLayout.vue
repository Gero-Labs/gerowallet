<template>
  <div class="mini-layout">
    <!-- Wavy background image (same as dashboard) -->
    <div
      class="mini-bg"
      :class="{ 'mini-bg--midnight': isMidnight, 'mini-bg--cardano': isCardanoBg, 'is-light': resolvedTheme === 'light' }"
      :style="{ backgroundImage: `url(${bgImage})` }"
    ></div>
    <!-- Seasonal: over the art, behind the content. -->
    <FestiveSnow />

    <main class="mini-content">
      <MiniHeader
        @wallet-switch="$emit('wallet-switch')"
        @notifications="$emit('notifications')"
        @settings="$emit('settings')"
      />
      <router-view v-slot="{ Component, route: viewRoute }">
        <transition :name="transitionName" mode="out-in">
          <component :is="Component" :key="viewRoute.path" />
        </transition>
      </router-view>
    </main>
    <BottomNav @action="onNavAction" />

    <!-- Center nav action: the same swap sheet Quick Actions opens, hosted here
         so it is reachable from every page. -->
    <SwapSheet v-model="showSwap" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import MiniHeader from '../components/MiniHeader.vue';
import BottomNav from '../components/BottomNav.vue';
import SwapSheet from '../components/flows/SwapSheet.vue';
import FestiveSnow from '@/shared/festive/FestiveSnow.vue';
import assets from '@/utils/assets';
import { walletStore } from '@/stores/walletStore';
import { Blockchain } from '@/models/types';
import { useChainContext } from '../composables/useChainContext';
import { resolvedTheme } from '@/shared/appearance/useAppearance';

const showSwap = ref(false);

function onNavAction(id: string) {
  if (id === 'swap') showSwap.value = true;
}

const { isMidnight } = useChainContext();
// Backdrop matches the logged wallet's chain, same assets the full dashboard
// (ContentLayout) and onboarding use.
const bgImage = computed(() => {
  switch (walletStore.loggedWallet?.chain) {
    case Blockchain.BITCOIN:
      return assets.bitcoinBg;
    case Blockchain.MIDNIGHT:
      return assets.midnightBg;
    case Blockchain.SOLANA:
      return assets.solanaBg;
    default:
      return assets.cardanoBg;
  }
});

// cardanoBg.png is pre-flipped on disk; keyed on the asset (not the chain) so the
// transform override always travels with the file that needs it.
const isCardanoBg = computed(() => bgImage.value === assets.cardanoBg);

// Tab order for directional slide (the center slot is a sheet action, not a route)
const tabOrder: Record<string, number> = {
  '/': 0,
  '/earn': 1,
  '/market': 2,
  '/activity': 3,
  '/feed': 4,
};

const transitionName = ref('page-fade');
const route = useRoute();
let prevIndex = tabOrder[route.path] ?? -1;

watch(() => route.path, (to) => {
  const toIndex = tabOrder[to];
  const fromIndex = prevIndex;

  if (toIndex !== undefined && fromIndex !== undefined && fromIndex >= 0) {
    // Both are nav tabs — slide directionally
    transitionName.value = toIndex > fromIndex ? 'page-slide-left' : 'page-slide-right';
  } else {
    // Sub-page (e.g. perps) — simple fade
    transitionName.value = 'page-fade';
  }

  prevIndex = toIndex ?? -1;
});
</script>

<style scoped>
.mini-layout {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: var(--g-canvas);
  overflow: hidden;
  position: relative;
}

.mini-bg {
  position: absolute;
  top: -20%;
  left: 50%;
  width: 140%;
  height: 70%;
  z-index: 0;
  background-size: cover;
  background-position: center bottom;
  background-repeat: no-repeat;
  transform: translateX(-50%) scaleY(-0.5) scaleX(-1);
  pointer-events: none;
  filter: brightness(0.45);
  opacity: 0;
  transition: opacity 0.3s ease-in-out;
}

.mini-bg[style*='url('] {
  opacity: 1;
}

/* cardanoBg.png ships pre-flipped on both axes (the dashboard backdrop uses it
   as-is), so only the squash remains here — the two sign flips above would
   undo the baked-in flip and show the waves the wrong way round. */
.mini-bg--cardano {
  transform: translateX(-50%) scaleY(0.5);
}

/* Midnight starfield: render naturally — the flip/squash transform above is
   art-direction for the Cardano waves and distorts the night sky. Same
   fade-to-black mask as the dashboard's midnight-background-dashboard, tuned
   to start darkening at the DUST battery (~1/3 down) so the token list and
   nav sit on near-black instead of fighting the stars. */
.mini-bg--midnight {
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  transform: none;
  background-position: center;
  filter: brightness(0.6);
  mask-image: linear-gradient(
    to bottom,
    rgba(0, 0, 0, 1) 0%, /* theme-invariant: a mask reads only alpha */
    rgba(0, 0, 0, 1) 8%, /* theme-invariant: a mask reads only alpha */
    rgba(0, 0, 0, 0.5) 18%, /* theme-invariant: a mask reads only alpha */
    rgba(0, 0, 0, 0.15) 30%, /* theme-invariant: a mask reads only alpha */
    rgba(0, 0, 0, 0) 42% /* theme-invariant: a mask reads only alpha */
  );
  -webkit-mask-image: linear-gradient(
    to bottom,
    rgba(0, 0, 0, 1) 0%, /* theme-invariant: a mask reads only alpha */
    rgba(0, 0, 0, 1) 8%, /* theme-invariant: a mask reads only alpha */
    rgba(0, 0, 0, 0.5) 18%, /* theme-invariant: a mask reads only alpha */
    rgba(0, 0, 0, 0.15) 30%, /* theme-invariant: a mask reads only alpha */
    rgba(0, 0, 0, 0) 42% /* theme-invariant: a mask reads only alpha */
  );
}

/* Light (Frost): the same artwork inverted with the hues turned back, as the
   dashboard does, so the black sky becomes white and the chain colours stay.
   Replaces the dark brightness filters; `is-light` is bound only in light. */
.mini-bg.is-light {
  filter: invert(1) hue-rotate(180deg);
}

.mini-content {
  flex: 1;
  overflow-y: auto;
  overflow-x: hidden;
  position: relative;
  z-index: 1;
}

/* ── Page transitions ── */

/* Fade (for sub-pages like perps) */
.page-fade-enter-active,
.page-fade-leave-active {
  transition: opacity 0.18s ease;
}
.page-fade-enter-from,
.page-fade-leave-to {
  opacity: 0;
}

/* Slide left (navigating forward in tabs) */
.page-slide-left-enter-active,
.page-slide-left-leave-active {
  transition: transform 0.22s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.22s ease;
}
.page-slide-left-enter-from {
  transform: translateX(24px);
  opacity: 0;
}
.page-slide-left-leave-to {
  transform: translateX(-24px);
  opacity: 0;
}

/* Slide right (navigating backward in tabs) */
.page-slide-right-enter-active,
.page-slide-right-leave-active {
  transition: transform 0.22s cubic-bezier(0.25, 0.46, 0.45, 0.94), opacity 0.22s ease;
}
.page-slide-right-enter-from {
  transform: translateX(-24px);
  opacity: 0;
}
.page-slide-right-leave-to {
  transform: translateX(24px);
  opacity: 0;
}
</style>
