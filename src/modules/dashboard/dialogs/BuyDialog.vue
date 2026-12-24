<template>
  <BaseDialog
    :isOpen="isOpen"
    @close="$emit('close')"
    :title="t('wallet.buySell')"
    :subtitle="t('wallet.buySellSubtitle')"
    :min-height="300"
    :persistent="false"
    :img="assets.dollarShieldSvg"
    imgStyle="filter: brightness(0) saturate(100%) invert(100%) sepia(49%) saturate(2%) hue-rotate(47deg) brightness(118%) contrast(101%);"
  >
    <v-card class="transparent bs-card" flat>
      <v-card-text>
        <v-alert
          v-if="signingError"
          type="warning"
          density="compact"
          closable
          class="mb-2"
          style="font-size: 12px;"
          @update:model-value="signingError = ''"
        >
          {{ signingError }}
        </v-alert>
        <v-stepper v-model="step" flat style="background-color: transparent">
          <v-stepper-header style="box-shadow: unset">
            <v-stepper-item
              :complete="step > 1"
              :value="1"
            >
              {{ $t('wallet.buySell') }}
            </v-stepper-item>
            <v-divider></v-divider>
            <v-stepper-item
              :value="2"
            >
              {{ $t('wallet.finalize') }}
            </v-stepper-item>
          </v-stepper-header>
          <v-stepper-window :model-value="step" class="ma-0">
            <v-stepper-window-item :value="1" class="overflow-visible pa-0" style="height: 440px">
              <v-card class="transparent bs-card fill-height bs-start" flat>
                <div class="bs-start__choices">
                  <button type="button" class="bs-choice" @click="chooseBuy">
                    <span class="bs-choice__icon" aria-hidden="true">
                      <v-icon size="24">mdi-arrow-down</v-icon>
                    </span>
                    <span class="bs-choice__text">
                      <span class="bs-choice__title">{{ buyLabel }}</span>
                      <span class="bs-choice__desc">{{ buyDescription }}</span>
                    </span>
                    <v-icon class="bs-choice__chevron" size="20" aria-hidden="true">mdi-chevron-right</v-icon>
                  </button>
                  <button type="button" class="bs-choice" @click="chooseSell">
                    <span class="bs-choice__icon" aria-hidden="true">
                      <v-icon size="24">mdi-arrow-up</v-icon>
                    </span>
                    <span class="bs-choice__text">
                      <span class="bs-choice__title">{{ sellLabel }}</span>
                      <span class="bs-choice__desc">{{ sellDescription }}</span>
                    </span>
                    <v-icon class="bs-choice__chevron" size="20" aria-hidden="true">mdi-chevron-right</v-icon>
                  </button>
                </div>
                <div class="bs-start__provider t-caption">{{ $t('common.poweredBy') }} MoonPay</div>
              </v-card>
            </v-stepper-window-item>
            <v-stepper-window-item class="overflow-visible pa-0" :value="2" style="height: 440px">
              <v-card
                class="transparent bs-card fill-height"
                flat
              >
                <v-card-text
                  class="text-center justify-center py-0" style="align-content: center; margin: auto; overflow-y: clip; width: 420px; max-width: 100%; height: 100%"
                >
                  <v-progress-circular size="60" color="primary" indeterminate v-show="loading" />
                  <iframe v-if="url && method" v-show="!loading"
                    style="border-radius: 24px; border: 1px solid var(--g-line-454)"
                    allow="accelerometer; autoplay; camera; gyroscope; payment"
                    height="100%"
                    :src="url"
                    width="100%"
                    @load="onIframeLoad"
                  />
                </v-card-text>
              </v-card>
            </v-stepper-window-item>
          </v-stepper-window>
        </v-stepper>
      </v-card-text>
      <v-card-actions class="justify-center pt-0">
        <v-btn
          v-if="step > 1"
          color="primary"
          @click="step--"
        >
          {{ $t('common.back') }}
        </v-btn>
        <div v-else style="height: 36px" />
      </v-card-actions>
    </v-card>
  </BaseDialog>
</template>
<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { ref, watch, toRefs, computed, nextTick } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import moonPayApi, { REGION_RESTRICTED } from '@/api/moonpay-api';
import assets from '@/utils/assets';
import { walletStore } from '@/stores/walletStore';
import { Blockchain } from '@/models/types';
import { buildMoonPayUrl, moonPayAddress } from '@/shared/utils/moonpayUrl';
import { resolvedTheme } from '@/shared/appearance/useAppearance';

//@ts-ignore
const moonPayApiKey = import.meta.env.VITE_MOONPAY_API_KEY;

const props = defineProps({
  isOpen: {
    type: Boolean,
    default: false,
  },
});

defineEmits(['close']);
const { loggedWallet } = toRefs(walletStore);

const url = ref('');
const step = ref(1);
const methods = {
  BUY: 'BUY',
  SELL: 'SELL'
};
const { t } = useTranslation();

const isBitcoin = computed(() => loggedWallet.value?.chain === Blockchain.BITCOIN);

const buyLabel = computed(() => isBitcoin.value ? t('wallet.buyBTC') : t('wallet.buyADA'));
const buyDescription = computed(() => isBitcoin.value ? t('wallet.buyBTCDescription') : t('wallet.buyADADescription'));
const sellLabel = computed(() => isBitcoin.value ? t('wallet.sellBTC') : t('wallet.sellADA'));
const sellDescription = computed(() => isBitcoin.value ? t('wallet.sellBTCDescription') : t('wallet.sellADADescription'));

// MoonPay is the only fiat on/off-ramp (Guardarian was removed 2026-09), so
// choosing Buy or Sell loads the widget directly — no provider step.
const method = ref<string | undefined>(undefined);
const loading = ref(true);
const signingError = ref('');

const onIframeLoad = () => {
  loading.value = false;
};

const chooseBuy = () => loadMoonPay(methods.BUY);
const chooseSell = () => loadMoonPay(methods.SELL);

// A slow signing request must not be overwritten by a later pick: each call
// takes a ticket, and only the newest one is allowed to commit its URL.
let signTicket = 0;

const loadMoonPay = async (chosen: string) => {
  const ticket = ++signTicket;
  // No address means nowhere to send bought coins or refund a sale: open no widget.
  const address = moonPayAddress(loggedWallet.value?.baseAddress);
  if (!address) {
    signingError.value = t('wallet.moonpayNoAddress');
    return;
  }
  method.value = chosen;
  url.value = '';
  loading.value = true;
  signingError.value = '';
  // Leave the choice screen at once so a second click cannot start a rival
  // request while the first is still signing.
  step.value = 2;

  const unsigned = buildMoonPayUrl({
    side: chosen === methods.BUY ? 'buy' : 'sell',
    chain: loggedWallet.value?.chain,
    address,
    theme: resolvedTheme.value,
    apiKey: moonPayApiKey,
  });

  try {
    const signed = await moonPayApi.moonPaySign(unsigned);
    if (ticket !== signTicket) return;
    if (signed === REGION_RESTRICTED) {
      // A refusal, not a signing fault: never fall back to the unsigned widget.
      step.value = 1;
      await nextTick(); // the step watcher clears the message
      signingError.value = t('wallet.moonpayRegionRestricted');
      return;
    }
    if (typeof signed === 'string' && signed.includes('signature=')) {
      url.value = signed;
    } else {
      console.warn('MoonPay signing failed - loading the unsigned widget.');
      url.value = unsigned;
      signingError.value = t('wallet.moonpaySigningWarning');
    }
  } catch (error) {
    if (ticket !== signTicket) return;
    console.error(error);
    // Without a URL the iframe never renders and the spinner never clears.
    // MoonPay is the only ramp now, so there is no other provider to fall
    // back to - show the unsigned widget and say that signing failed.
    url.value = unsigned;
    signingError.value = t('wallet.moonpaySigningWarning');
  }
};

watch(() => props.isOpen, (newVal) => {
  if (!newVal) {
    step.value = 1;
    url.value = '';
    method.value = undefined;
    signingError.value = '';
  }
});

// Back from the widget: drop the iframe so the next choice starts clean.
watch(step, (newVal) => {
  if (newVal === 1) {
    url.value = '';
    method.value = undefined;
    loading.value = true;
    signingError.value = '';
  }
});
</script>

<style lang="scss">
.overflow-visible .v-stepper__wrapper {
  overflow: visible;
  height: 100%;
}
iframe html {
  background-color: transparent;
}

/* The dialog's own glass shows through: these cards are layout, not surfaces.
   (`.transparent` alone is see-through only inside Settings in dark.) */
.bs-card.v-card {
  --v-cardBackground-base: transparent;
  background: transparent;
}

/* Stepper: Vuetify paints the step numbers in surface-variant, which vanishes on the
   glass dialog. Hairline ring for steps ahead, accent fill for the current and done ones. */
.bs-card .v-stepper-item__avatar.v-avatar {
  background: transparent;
  border: 1px solid var(--g-hairline-3);
  color: var(--g-text-2);
  font-weight: 600;
}

.bs-card .v-stepper-item--selected .v-stepper-item__avatar.v-avatar,
.bs-card .v-stepper-item--complete .v-stepper-item__avatar.v-avatar {
  background: var(--g-accent);
  border-color: var(--g-accent);
  color: var(--g-canvas);
}

.bs-card .v-stepper-item--selected .v-stepper-item__title {
  color: var(--g-text-1);
  font-weight: 600;
}

.bs-card .v-stepper-header .v-divider {
  border-color: var(--g-hairline-2);
  opacity: 1;
}

/* Buy / Sell start step: two choices centred in the fixed-height step, provider at the foot. */
.bs-start.v-card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 0 var(--g-s-5);
}

.bs-start__choices {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  margin-top: auto;
}

.bs-start__provider {
  margin-top: auto;
  padding-bottom: var(--g-s-2);
  text-align: center;
  color: var(--g-text-3);
}

/* Buy / Sell choice cards: clean raised tiles, accent lift on hover.
   Real <button> elements (keyboard-operable money path). */
.bs-choice {
  @include g-glass-tier;
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  gap: var(--g-s-4);
  font: inherit;
  cursor: pointer;
  padding: var(--g-s-5);
  text-align: left;
  transition: border-color var(--g-dur-fast) ease, transform var(--g-dur-fast) ease,
    box-shadow var(--g-dur-fast) ease;
}

.bs-choice:hover {
  border-color: var(--g-accent);
  transform: translateY(-2px);
  box-shadow: var(--g-shadow-menu);
}

.bs-choice__icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: var(--g-r-pill);
  color: var(--g-accent);
  background: color-mix(in srgb, var(--g-accent) 14%, transparent);
}

.bs-choice__text {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.bs-choice__chevron {
  flex: none;
  color: var(--g-text-3);
}

.bs-choice__title {
  font-size: 16px;
  font-weight: 600;
  color: var(--g-text-1);
  margin-bottom: 2px;
}

.bs-choice__desc {
  font-size: 13px;
  line-height: 1.4;
  color: var(--g-text-3);
}
</style>
