<template>
  <div>
    <component :is="$route.meta['layout'] || 'div'">
      <router-view></router-view>
    </component>
    <v-overlay :model-value="isLoading" persistent class="align-center justify-center" opacity="0.9" style="text-align: center;">
      <v-card flat style="background-color: transparent!important; text-align: -webkit-center;">
        <video :src="assetsUtil.loadingAnimation" playsinline autoplay muted loop style="width: 120px; object-fit: contain; object-position: center bottom; left: 0; top: 0;">
        </video>
        <v-progress-linear
            :model-value="progress"
            :indeterminate="progress === 0"
            color="#16d9f3"
            :bg-color="loadingTrack"
            height="20"
            rounded
            class="glow-bar"
            style="width: 220px"
        >
          <span v-if="progress > 0" class="loading-percent">{{ progress }}%</span>
        </v-progress-linear>
        <!-- Plain text only: the sync server feeds this overlay, so it must never
             render markup. Line breaks are "\n" (pre-line). -->
        <v-card-text class="loading-text">{{ text }}</v-card-text>
      </v-card>
    </v-overlay>
    <!-- Global, so every hardware-wallet signing path gets the "continue on
         your device" prompt without each dialog re-declaring it. -->
    <HardwareSignPrompt />
    <notifications></notifications>
    <!-- Pushes that arrive while this page is focused (B8): top right, its own host. -->
    <NotifySnackbar />
    <!-- The lens filters the `glass-lens` material bends through. -->
    <GlassLensDefs />
    <!-- A notification about a wallet other than the open one asks before switching (B4). -->
    <NotifyPendingOpen v-if="isDashboardShell" />
  </div>
</template>
<script setup lang="ts">
import { ref, computed, toRefs, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router';
import i18n, { updateI18nLocale } from '@/plugins/i18n';
import assts from '@/utils/assets';
import { loadingState } from '@/stores/loading';
import { geroStore } from '@/stores/geroStore';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import ContentLayout from '@/modules/navigation/layouts/ContentLayout.vue';
import PopupLayout from '@/modules/navigation/layouts/PopupLayout.vue';
import HardwareSignPrompt from '@/shared/components/HardwareSignPrompt.vue';
import NotifyPendingOpen from '@/shared/components/NotifyPendingOpen.vue';
import { useChainAccent } from '@/shared/composables/useChainAccent';
import { startAppearanceSync } from '@/shared/appearance/useAppearance';
import { useMidnightTokenCatalog } from '@/shared/composables/useMidnightTokenCatalog';
import { useGovernanceHydration } from '@/shared/composables/useGovernanceHydration';
import NotifySnackbar from '@/shared/components/NotifySnackbar.vue';
import GlassLensDefs from '@/shared/components/glass/GlassLensDefs.vue';
import { useNotifyPresent } from '@/shared/composables/useNotifyPresent';
import { debugLog } from '@/utils/debug';
import { setUsageSurface } from '@/services/usageCounters/trackUsage';
import { reportPageOpened } from '@/services/usageCounters/reportPageOpened';

// Answer the worker's NOTIFY_PRESENT when this page is the focused one (B8).
useNotifyPresent('dashboard');

// Bootstrap the single chain-accent writer at the dashboard root. It lives here
// rather than in ContentLayout because ContentLayout unmounts on the welcome
// route, which would strand the module-level latch as a permanent no-op.
useChainAccent();
// Keeps data-theme in step with the stored appearance and the system scheme.
startAppearanceSync();
// Token names on Midnight screens come from Nexus's catalog (midnightTokenCatalog.ts).
useMidnightTokenCatalog();
// Same root, same reason: the CIP-149 hydration must be live from login, not
// from the first governance-view mount, so a withdrawal built on the dashboard
// still carries the committed donation.
useGovernanceHydration();

const { loading, isRestoring, text, progress } = toRefs(loadingState);
const geroConfig = toRefs(geroStore).config;

const assetsUtil = ref(assts);
// The loading overlay dims with Vuetify's black scrim in both appearances, so
// its track, text and percent stay light-on-black.
const loadingTrack = 'rgba(255,255,255,0.15)'; // theme-invariant: on the black loading scrim
const route = useRoute();

const isLoading = computed(() => {
  return loading.value || isRestoring.value;
});

// Full-page dashboard only. This options entry also renders the dApp popup
// windows (PopupLayout: connect / sign-tx / sign-data / WC proposal) and the
// standalone BlankLayout screens (welcome, passkey-auth, ledger-ble-sign) —
// small, single-purpose windows where a wallet-switch prompt has no place.
// Comparing against the layout COMPONENT (not a route name list) is what keeps
// a future route correct by default: it inherits the right answer from the
// layout it already declares in router.ts. The Gero Companion dock used to be
// gated here too; it now lives inside ContentLayout's <v-app>, where Vuetify's
// overlay stacking and scroll lock can see it.
const isDashboardShell = computed(() => route.meta?.['layout'] === ContentLayout);

// Anonymous usage counters. The same layout test: an approval window is a PopupLayout route, any
// other screen of this entry counts as the dashboard. The app mounts before the first route
// resolves, so the surface is named once the router is ready.
const router = useRouter();
onMounted(() => {
  void router.isReady().then(() => {
    setUsageSurface(route.meta?.['layout'] === PopupLayout ? 'popup' : 'dashboard');
    reportPageOpened();
  }).catch(() => debugLog('usage counters: router not ready'));
});

// Check auto-lock immediately when page loads/becomes visible
onMounted(async () => {
  try {
    await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.CHECK_AUTO_LOCK,
      data: {}
    });
  } catch (error) {
    console.error('❌ Failed to trigger auto-lock check on mount:', error);
  }

  // CIP-45: bring the discovery peer up so paired dApps can reconnect (deferred, non-critical).
  setTimeout(async () => {
    const { featureFlagsStore } = await import('@/stores/featureFlagsStore');
    if (!featureFlagsStore.isCip45Enabled()) return;
    // Only the dashboard hosts the peer — approval popups are separate app
    // instances whose empty session state would clobber the dashboard's UI.
    try {
      const currentWindow = await chrome.windows.getCurrent();
      if (currentWindow?.type === 'popup') return;
    } catch {
      // If the window type can't be read, fall through and host as before.
    }
    const { cip45Service } = await import('@/services/cip45/cip45.service');
    cip45Service.resumeIfPaired().catch((error) => {
      debugLog('CIP-45: resumeIfPaired failed', error);
    });
  }, 3000);
});

// Watch geroStore for locale changes (global preference) instead of walletStore
// CRITICAL: The initial locale is set by main.ts BEFORE Vue mounts
// This watcher should only react to SUBSEQUENT changes made by the user
watch(() => geroConfig.value?.locale, async (newLocale, oldLocale) => {
  if (!newLocale || i18n.locale === newLocale) return;
  // The persisted locale was loaded before mount; ignore an unhydrated default.
  if (!oldLocale && newLocale === 'us' && i18n.locale !== 'us') return;
  await updateI18nLocale(newLocale);
}, { immediate: true });
</script>
<style lang="scss">
/* The loading overlay sits on Vuetify's black scrim in both appearances. */
.loading-percent {
  color: black; /* theme-invariant: on the fixed cyan progress fill */
  font-size: 11px;
  font-weight: 700;
}
.loading-text {
  color: white; /* theme-invariant: on the black loading scrim */
  height: 76px;
  white-space: pre-line;
}
.v-application {
  background-color: var(--v-background-base) !important;
}
.v-navigation-drawer {
  background-color: var(--v-navigationDrawerBackground-base) !important;
}
.v-app-bar.v-toolbar.v-sheet {
  background-color: transparent !important;
}
.v-card {
  background-color: var(--v-cardBackground-base) !important;
}
/* Softens the page around an open dialog so the dialog's glass reads as the top layer. */
.v-dialog.v-overlay--active {
  -webkit-backdrop-filter: blur(8px);
  backdrop-filter: blur(8px);
}
.v-carousel__controls {
  background-color: transparent!important;
}
.dialogStyle {
  -webkit-backdrop-filter: blur(12px) brightness(0.2);
  backdrop-filter: blur(12px);
  background: var(--g-veil-67);
  border: solid 2px var(--g-tint-27);
}

.dialogStyle.darken {
  background: var(--g-veil-88);
}

.v-dialog:not(.v-dialog--fullscreen) > .v-overlay__content {
  max-height: 100%;
}

.v-text-field--outlined.no-margin-append-outer .v-input__append-outer {
  margin: 0 0 0 4px !important;
}

.v-text-field--outlined.no-margin-append-outer .v-input__append-inner {
  margin: 0 !important;
}

.custom-tooltip {
  background-color: var(--g-glass-fill) !important;
  backdrop-filter: blur(20px) saturate(1.8) !important;
  -webkit-backdrop-filter: blur(20px) saturate(1.8) !important;
  border: 1px solid var(--g-tint-15) !important;
  border-radius: 12px !important;
  box-shadow: var(--g-shadow-glass) !important;
  isolation: isolate !important;
  padding: 12px 16px !important;
  max-width: 300px !important;
}
.v-snack:not(.v-snack--has-background) .v-snack__wrapper {
  box-shadow: var(--g-shadow-glass) !important;
  background-color: transparent;
  border-radius: 12px !important;
}

.voerro-notification-theme-error {
  border-radius: 12px !important;
  border: 1px solid #ff6464d1!important;
  color: var(--g-note-text-error);
}

.voerro-notification-theme-success {
  border-radius: 12px !important;
  border: 1px solid #47cd89d1!important;
  color: var(--g-note-text-success);
}

.voerro-notification {
  background-color: var(--g-glass-fill) !important;
  backdrop-filter: blur(20px) saturate(1.8) !important;
  -webkit-backdrop-filter: blur(20px) saturate(1.8) !important;
  border: 1px solid var(--g-tint-15);
  border-radius: 12px !important;
  box-shadow: var(--g-shadow-glass) !important;
  isolation: isolate !important;
  padding: 12px 16px !important;
  font-size: 14px !important;
  overflow-wrap: anywhere;
}

.voerro-notifications-container {
  z-index: 99999 !important;
  border-radius: .3rem;
  width: max-content !important;
  max-width: min(480px, calc(100vw - 40px)) !important;
  min-width: unset !important;
}

.v-select.v-text-field input {
  cursor: pointer!important;
}

.glow-bar,
.glow-bar * {
  text-align: left !important;
}

.glow-bar {
  border: 1px solid rgba(22, 217, 243, 0.3) !important;
  background: rgba(255, 255, 255, 0.05) !important; /* theme-invariant: loading bar on the black scrim */
}

.glow-bar .v-progress-linear__background {
  background: transparent !important;
}

.glow-bar .v-progress-linear__determinate {
  position: relative !important;
  background: #0a8fa8 !important;
  overflow: hidden !important;
}

.glow-bar .v-progress-linear__determinate::before {
  content: '';
  position: absolute;
  top: 0;
  left: -100%;
  width: 80%;
  height: 100%;
  background: linear-gradient(90deg, transparent, rgba(126, 240, 255, 0.3), transparent);
  animation: shimmer-sweep 3s ease-in-out infinite;
}

@keyframes shimmer-sweep {
  0% { left: -80%; }
  100% { left: 100%; }
}
</style>
