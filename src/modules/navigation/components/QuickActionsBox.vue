<template>
  <div>
    <!-- hideButtons removes the action row but keeps this component mounted:
         it is the HOST for the quick-action dialogs (Buy/Receive/Swap/Perps),
         which the empty-state FundingCard and PerkTeasers still open. -->
    <div v-if="!hideButtons" :class="['quick-actions-container', { 'compact': compact }]">
      <div v-if="!isBuyDisabled" class="action-button-wrapper">
        <v-tooltip location="bottom"  :disabled="!compact" content-class="custom-tooltip">
          <template v-slot:activator="{ props: activatorProps }">
            <v-btn
              :class="['expandable-button', 'buy-button', { 'icon-only': compact }]"
              color="warning"
              :aria-label="$t('navigation.buySell')"
              height="28"
              @click="openDialog(dialogs.BUY)"
              v-bind="activatorProps"
            >
              <v-avatar rounded="0" size="14">
                <span
                  class="qa-icon"
                  :style="{ '--qa-icon': cssUrl(assets.dollarShieldSvg) }"
                  aria-hidden="true"
                ></span>
              </v-avatar>
              <span v-if="!compact" class="button-text">{{ $t('navigation.buySell') }}</span>
            </v-btn>
          </template>
          <span>{{ $t('navigation.buySell') }}</span>
        </v-tooltip>
      </div>

      <div v-if="!isMusashi" class="action-button-wrapper">
        <v-tooltip location="bottom"  :disabled="!compact" content-class="custom-tooltip">
          <template v-slot:activator="{ props: activatorProps }">
            <v-btn
              :class="['expandable-button', 'send-button', { 'icon-only': compact }]"
              color="primary"
              :aria-label="$t('navigation.send')"
              height="28"
              @click="openDialog(dialogs.SEND)"
              v-bind="activatorProps"
            >
              <v-avatar rounded="0" size="14">
                <span
                  class="qa-icon"
                  :style="{ '--qa-icon': cssUrl(assets.sendSvg) }"
                  aria-hidden="true"
                ></span>
              </v-avatar>
              <span v-if="!compact" class="button-text">{{ $t('navigation.send') }}</span>
            </v-btn>
          </template>
          <span>{{ $t('navigation.send') }}</span>
        </v-tooltip>
      </div>

      <div class="action-button-wrapper">
        <v-tooltip location="bottom"  :disabled="!compact" content-class="custom-tooltip">
          <template v-slot:activator="{ props: activatorProps }">
            <v-btn
              :class="['expandable-button', 'receive-button', { 'icon-only': compact }]"
              color="success"
              :aria-label="$t('navigation.receive')"
              height="28"
              @click="openDialog(dialogs.RECEIVE)"
              v-bind="activatorProps"
            >
              <v-avatar rounded="0" size="14">
                <span
                  class="qa-icon"
                  :style="{ '--qa-icon': cssUrl(assets.qrCodeSvg) }"
                  aria-hidden="true"
                ></span>
              </v-avatar>
              <span v-if="!compact" class="button-text">{{ $t('navigation.receive') }}</span>
            </v-btn>
          </template>
          <span>{{ $t('navigation.receive') }}</span>
        </v-tooltip>
      </div>
      <!-- Midnight P2P swap (preprod only, midnightSwapConfig.ts): its own page, not the DEX swap dialog. -->
      <div v-if="isMidnightSwap && !isSwapSupportedByNetwork" class="action-button-wrapper">
        <v-tooltip location="bottom"  :disabled="!compact" content-class="custom-tooltip">
          <template v-slot:activator="{ props: activatorProps }">
            <v-btn
              :class="['expandable-button', 'swap-button', { 'icon-only': compact }]"
              color="error"
              :aria-label="$t('swap.swap')"
              height="28"
              data-test="quick-action-midnight-swap"
              @click="router.push('/midnight-swap')"
              v-bind="activatorProps"
            >
              <v-avatar rounded="0" size="14">
                <span
                  class="qa-icon"
                  :style="{ '--qa-icon': cssUrl(assets.swapSvg) }"
                  aria-hidden="true"
                ></span>
              </v-avatar>
              <span v-if="!compact" class="button-text">{{ $t('swap.swap') }}</span>
            </v-btn>
          </template>
          <span>{{ $t('swap.swap') }}</span>
        </v-tooltip>
      </div>
      <div v-if="isSwapSupportedByNetwork" class="action-button-wrapper">
        <v-tooltip location="bottom"  :disabled="!compact" content-class="custom-tooltip">
          <template v-slot:activator="{ props: activatorProps }">
            <v-btn
              :class="['expandable-button', 'swap-button', { 'icon-only': compact }]"
              color="error"
              :aria-label="$t('swap.swap')"
              height="28"
              @click="openDialog(dialogs.SWAP)"
              :disabled="!isSwapEnabledByFeatureFlag"
              :loading="loadingSwap"
              v-bind="activatorProps"
            >
              <v-avatar rounded="0" size="14">
                <span
                  class="qa-icon"
                  :style="{ '--qa-icon': cssUrl(assets.swapSvg) }"
                  aria-hidden="true"
                ></span>
              </v-avatar>
              <span v-if="!compact" class="button-text">{{ $t('swap.swap') }}</span>
              <div v-if="!loadingSwap && !isSwapEnabledByFeatureFlag" class="ribbon top-right" aria-hidden="true">
                <span>{{ $t('common.offBadge') }}</span>
              </div>
            </v-btn>
          </template>
          <span>{{ $t('swap.swap') }}</span>
        </v-tooltip>
      </div>
      <div v-if="!isPerpetualsDisabled" class="action-button-wrapper">
        <v-tooltip location="bottom"  :disabled="!compact" content-class="custom-tooltip">
          <template v-slot:activator="{ props: activatorProps }">
            <v-btn
              :class="['expandable-button', 'perpetuals-button', { 'icon-only': compact }]"
              color="info"
              :aria-label="$t('perpetuals.perpetuals')"
              height="28"
              @click="openDialog(dialogs.PERPETUALS)"
              :disabled="priceStore.connectionStatus !== 'connected'"
              :loading="priceStore.connectionStatus === 'connecting'"
              v-bind="activatorProps"
            >
              <span
                class="qa-icon"
                :style="{ '--qa-icon': cssUrl(assets.barChart) }"
                aria-hidden="true"
              ></span>
              <span v-if="!compact" class="button-text">{{ $t('perpetuals.perpetuals') }}</span>
              <div v-if="priceStore.connectionStatus !== 'connected'" class="ribbon top-right" aria-hidden="true">
                <span>{{ $t('common.down') }}</span>
              </div>
            </v-btn>
          </template>
          <span>{{ $t('perpetuals.perpetuals') }}</span>
        </v-tooltip>
      </div>

    </div>
    <ReceiveDialog :isOpen="quickActionState.activeDialog === dialogs.RECEIVE" @close="closeDialog"></ReceiveDialog>
    <SwapDialog
      v-if="isSwapSupportedByNetwork"
      :isOpen="quickActionState.activeDialog === dialogs.SWAP"
      @close="closeDialog"
    ></SwapDialog>
    <BuyDialog :isOpen="!isBuyDisabled && quickActionState.activeDialog === dialogs.BUY" @close="closeDialog"></BuyDialog>
    <BitcoinSendDialog
      v-if="isBitcoin"
      :model-value="quickActionState.activeDialog === dialogs.SEND"
      @update:model-value="val => !val && closeDialog()"
    />
    <SolanaSendDialog
      v-else-if="isSolana"
      :model-value="quickActionState.activeDialog === dialogs.SEND"
      @update:model-value="val => !val && closeDialog()"
    />
    <SendDialog
      v-else-if="!isMusashi"
      :isOpen="quickActionState.activeDialog === dialogs.SEND"
      :initial-address="quickActionState.sendAddress ?? undefined"
      @close="closeDialog"
    ></SendDialog>
    <PerpetualsDialog v-if="!isPerpetualsDisabled" :visible="quickActionState.activeDialog === dialogs.PERPETUALS" @update:visible="val => !val && closeDialog()"></PerpetualsDialog>
  </div>
</template>
<script setup lang="ts">
import { toRefs, computed, watch } from 'vue';
import { useRouter } from 'vue-router';
import { isMidnightSwapNetwork } from '@/chains/midnight/midnightSwapConfig';
import { cssUrl } from '@/shared/utils/cssUrl';
import ReceiveDialog from '@/modules/dashboard/dialogs/ReceiveDialog.vue';
import SwapDialog from '@/modules/dashboard/dialogs/SwapDialog.vue';
import SendDialog from '@/modules/dashboard/dialogs/SendDialog.vue';
import BitcoinSendDialog from '@/modules/transactions/dialogs/BitcoinSendDialog.vue';
import SolanaSendDialog from '@/modules/transactions/dialogs/SolanaSendDialog.vue';
import BuyDialog from '@/modules/dashboard/dialogs/BuyDialog.vue';
import PerpetualsDialog from '@/modules/dashboard/dialogs/PerpetualsDialog.vue';
import networks from '@/utils/networks';
import assets from '@/utils/assets';
import { walletStore } from '@/stores/walletStore';
import featureFlagsStore from '@/stores/featureFlagsStore';
import { priceStore } from '@/stores/priceStore';
import { Blockchain, Network } from '@/models/types';
import { useQuickActionDialogs } from '@/shared/composables/useQuickActionDialogs';

defineProps<{
  compact?: boolean;
  hideButtons?: boolean;
}>();

const { loggedWallet } = toRefs(walletStore);
const isMusashi = computed(() => loggedWallet.value?.network === Network.MUSASHI);

const { state: quickActionState, openDialog, closeDialog } = useQuickActionDialogs();

const dialogs = {
  SEND: 'SEND',
  RECEIVE: 'RECEIVE',
  SWAP: 'SWAP',
  BUY: 'BUY',
  PERPETUALS: 'PERPETUALS',
} as const;

// The dialog state is shared with shortcuts and survives wallet changes.
watch([isMusashi, () => quickActionState.activeDialog], ([watchOnly, active]) => {
  if (watchOnly && active === dialogs.SEND) closeDialog();
}, { immediate: true });

const isBitcoin = computed(() => loggedWallet.value?.chain === Blockchain.BITCOIN);
const isSolana = computed(() => loggedWallet.value?.chain === Blockchain.SOLANA);
const isMidnightSwap = computed(() =>
  loggedWallet.value?.chain === Blockchain.MIDNIGHT && isMidnightSwapNetwork(loggedWallet.value?.network));
const router = useRouter();

const isBuyDisabled = computed(() => {
  if (loggedWallet.value) {
    return !networks.resolveBuySupported(loggedWallet.value.chain, loggedWallet.value.network);
  }
  return true;
});

// Loading state for swap feature flag
const loadingSwap = computed(() => {
  return featureFlagsStore.state.isLoading || !featureFlagsStore.state.isInitialized;
});

// Check if swap is enabled by feature flag
const isSwapEnabledByFeatureFlag = computed(() => {
  return featureFlagsStore.isSwapEnabled();
});

// Check if swap is supported by network
const isSwapSupportedByNetwork = computed(() => {
  if (loggedWallet.value) {
    return networks.resolveSwapSupport(loggedWallet.value?.chain, loggedWallet.value?.network);
  }
  return false;
});

const isPerpetualsDisabled = computed(() => {
  // Enable for Cardano mainnet and preprod for testing
  if (loggedWallet.value) {
    return !networks.resolvePerpetualsSupport(loggedWallet.value?.chain, loggedWallet.value?.network);
  }
  return true;
})
</script>
<style scoped src="../../../shared/styles/quick-actions.css"></style>
<style scoped>
.quick-actions-container {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  display: flex;
  height: 44px;
  /* No min-width: the pill hugs its buttons. Chains with few actions
     (Midnight: Send + Receive only) otherwise get wide empty side padding
     from a fixed floor + centered content. */
  width: max-content;
  border: 1px solid var(--g-hairline-3);
  /* The whole bar is the liquid-glass surface; the buttons inside are flat
     tints sharing this one frosted panel (was: glass per button). */
  background-color: var(--g-dock-glass) !important;
  backdrop-filter: blur(14px) saturate(1.3);
  -webkit-backdrop-filter: blur(14px) saturate(1.3);
  border-radius: var(--g-r-card);
  /* Concentric corners: the buttons inside take this radius minus the 8px padding. */
  --g-inset: var(--g-s-2);
  --g-r-in: max(var(--g-r-nested-min), calc(var(--g-r-card) - var(--g-inset)));
  padding: 8px;
  gap: 6px;
  align-items: center;
  justify-content: center;
  z-index: 5;
}

.quick-actions-container.compact {
  padding: 8px;
  gap: 4px;
  border: 1px solid var(--g-hairline-3);
  min-width: unset;
}

.action-button-wrapper {
  display: flex;
  align-content: center;
  text-align: center;
  flex-shrink: 0;
}

.expandable-button.icon-only {
  padding: 0 6px !important;
}

.expandable-button {
  min-width: auto !important;
  width: auto !important;
  padding: 0 12px 0 6px !important;
  border-radius: var(--g-r-in) !important;
  display: flex !important;
  justify-content: flex-start !important;
  align-items: center !important;
  position: relative;
  /* Buttons are flat inside the glass bar: a faint color tint + colored label,
     no per-button frost or border (the container carries the glass now).
     box-shadow:none kills Vuetify's default contained-button elevation, which
     otherwise draws a raised frame — most visible on the end buttons (Buy/Sell,
     Perps) and read as "weird borders". */
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  overflow: hidden;
  transition: background var(--g-dur-fast) ease;
}


.expandable-button .v-btn__content {
  display: flex !important;
  align-items: center !important;
  justify-content: flex-start !important;
  width: 100% !important;
  position: relative;
  z-index: 10;
  backdrop-filter: none !important;
  filter: none !important;
}

.button-text {
  color: var(--qa-ink);
  font-size: 12px;
  font-weight: 400;
  margin-left: 8px;
  white-space: nowrap;
  opacity: 1;
  backdrop-filter: none !important;
  filter: none !important;
  position: relative;
  z-index: 10;
}

/* Keep the original SVG colors and filters on dark glass. Light mode
   uses the icon as a mask so its strokes match the label exactly. */
.qa-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  background: var(--qa-ink);
  -webkit-mask: var(--qa-icon) no-repeat center / contain;
  mask: var(--qa-icon) no-repeat center / contain;
}

:root:not([data-theme='light']) .v-avatar .qa-icon {
  content: var(--qa-icon);
  object-fit: cover;
  background: none;
  mask: none;
  filter: var(--qa-dark-filter, none);
}

.send-button {
  --qa-dark-filter: invert(83%) sepia(48%) saturate(3753%) hue-rotate(133deg) brightness(92%) contrast(108%);
}
.receive-button {
  --qa-dark-filter: invert(83%) sepia(16%) saturate(992%) hue-rotate(92deg) brightness(94%) contrast(92%);
}
.swap-button {
  --qa-dark-filter: invert(62%) sepia(76%) saturate(306%) hue-rotate(314deg) brightness(105%) contrast(98%);
}

/* Right corner ribbon "Off" badge */
.ribbon {
  position: absolute;
  top: -0.375rem;
  right: -0.75rem;
  width: 1.75rem;
  height: 1.75rem;
  overflow: hidden;
  z-index: 20;
  pointer-events: none;
}

.ribbon span {
  position: absolute;
  display: block;
  width: 40px;
  padding: 2px 0;
  background-color: var(--g-error);
  color: var(--g-ribbon-text);
  font-size: 11px;
  font-weight: 700;
  text-shadow: 0 1px 1px rgba(0, 0, 0, 0.2); /* theme-invariant: under the label on the colored ribbon */
  text-align: center;
  right: -10px;
  top: 3px;
  transform: rotate(45deg);
  line-height: 1.2;
}

@media (max-width: 768px) {
  .ribbon {
    top: -5px;
    right: -10px;
    width: 24px;
    height: 24px;
  }

  .ribbon span {
    width: 35px;
    font-size: 11px;
    right: -8px;
    top: 2.5px;
  }
}

@media (max-width: 480px) {
  .ribbon {
    top: -4px;
    right: -8px;
    width: 20px;
    height: 20px;
  }

  .ribbon span {
    width: 32px;
    font-size: 11px;
    right: -6px;
    top: 2px;
  }
}

.ribbon span::before,
.ribbon span::after {
  content: "";
  position: absolute;
  top: 100%;
  z-index: -1;
  border-left: 2px solid transparent;
  border-right: 2px solid transparent;
  border-top: 2px solid color-mix(in srgb, var(--g-error) 65%, var(--g-canvas));
}

.ribbon span::before {
  left: 0;
}

.ribbon span::after {
  right: 0;
}
</style>
