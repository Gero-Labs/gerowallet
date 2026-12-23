<template>
  <v-dialog
    max-width="1000"
    content-class="rounded-xxl dialogStyle"
    :persistent="true"
    :model-value="isOpen"
  >
    <div style="position: relative; overflow: hidden;">
    <v-carousel
      v-model="carousel"
      class="welcome-tour"
      :class="{ 'tour-cover': carousel === 0 }"
      height="500"
      :continuous="false"
    >
      <v-carousel-item>
        <v-card style="position: relative; display: grid;">
          <v-img
            :src="assets.welcomeImage"
            style="width: 100%; min-height: 500px; grid-column: 1; z-index: 1; grid-row: 1; object-fit: cover; object-position: center bottom;"
            :alt="$t('common.welcomeToGeroDashboard')"
          />
        </v-card>
        <div class="tour-caption">
          {{ $t('navigation.checkOutWhatsNew') }}
        </div>
      </v-carousel-item>
      <v-carousel-item>
        <div class="d-flex flex-wrap flex-grow-1 mx-4 mt-6">
          <v-row class="mx-10">
            <v-col cols="6">
              <v-card class="transparent">
                <v-card-title class="justify-center pb-0">
                  {{ $t('navigation.whatsNew') }}
                </v-card-title>
                <v-card-text>
                  <v-list class="transparent">
                    <v-list-item link @mouseenter="setImprovedPerformance" class="tour-feature my-3 px-0">
                      <v-img
                        :src="assets.improvedUxSS"
                        :alt="$t('navigation.improvedUx')"
                        class="feature-art" cover
                      />
                      <v-list-item-title class="feature-label">
                        {{ $t('navigation.improvedPerformanceAndUX') }}
                      </v-list-item-title>
                    </v-list-item>
                    <v-list-item link @mouseenter="setGeroCard" class="tour-feature my-3 px-0">
                      <v-img
                        :src="assets.geroCardSS"
                        :alt="$t('card.geroCard')"
                        class="feature-art" cover
                      />
                      <v-list-item-title class="feature-label">
                        {{ $t('card.geroCryptoCard') }}
                      </v-list-item-title>
                    </v-list-item>
                    <v-list-item link @mouseenter="setPerpetuals" class="tour-feature my-3 px-0">
                      <v-img
                        :src="assets.perpetualsSS"
                        :alt="$t('perpetuals.perpetuals')"
                        class="feature-art" cover
                      />
                      <v-list-item-title class="feature-label">
                        {{ $t('perpetuals.perpetuals') }}
                      </v-list-item-title>
                    </v-list-item>
                    <v-list-item link @mouseenter="setPassKey" class="tour-feature my-3 px-0">
                      <v-img
                        :src="assets.passKeySS"
                        :alt="$t('navigation.passKeySecurityFeature')"
                        class="feature-art" cover
                      />
                      <v-list-item-title class="feature-label">
                        {{ $t('navigation.passKeySecurityFeature') }}
                      </v-list-item-title>
                    </v-list-item>
                    <v-list-item link @mouseenter="setMoreCashback" class="tour-feature my-3 px-0">
                      <v-img
                        :src="assets.cashbackNewSS"
                        :alt="$t('cashback.cashbackNew')"
                        class="feature-art" cover
                      />
                      <v-list-item-title class="feature-label">
                        {{ $t('cashback.moreCashbackDeals') }}
                      </v-list-item-title>
                    </v-list-item>
                  </v-list>
                </v-card-text>
              </v-card>
            </v-col>
            <v-col cols="6">
              <v-card class="fill-height transparent">
                <v-card-title style="height: 46px"></v-card-title>
                <v-card-text class="fill-height pb-0 mt-5" style="height:322px; color: var(--g-text-1); font-size: 16px; text-align: center; align-content: center; background-color: var(--g-canvas); border-radius: var(--g-r-card); font-weight: 300" v-html="text">
                </v-card-text>
              </v-card>
            </v-col>
          </v-row>
        </div>
      </v-carousel-item>
      <v-carousel-item>
        <div class="tour-slide tour-actions" :style="{ '--tour-art': cssUrl(assets.cardanoBackground) }">
          <h2 class="t-title">{{ $t('navigation.quickActions') }}</h2>
          <!-- A preview only. Each action is explained in the list below. -->
          <div class="tour-preview" aria-hidden="true">
            <span
              v-for="action in actions"
              :key="action.label"
              class="expandable-button"
              :class="action.button"
            >
              <span class="tour-icon" :style="{ maskImage: cssUrl(action.icon) }"></span>
              {{ $t(action.label) }}
            </span>
          </div>
          <ul class="action-guide">
            <li v-for="action in actions" :key="action.label" :class="action.button">
              <span class="tour-icon" :style="{ maskImage: cssUrl(action.icon) }" aria-hidden="true"></span>
              <strong>{{ $t(action.label) }}</strong>
              <p>{{ $t(action.description) }}</p>
            </li>
          </ul>
          <p class="tour-hint">{{ $t('navigation.accessQuickActions') }}</p>
        </div>
      </v-carousel-item>
      <v-carousel-item>
        <div class="tour-slide tour-mission" :style="{ '--tour-art': cssUrl(assets.cardanoBackground) }">
          <div class="text-center">
            <p style="font-size: 20px;"><strong>{{ $t('navigation.ourMission') }}</strong></p>
            <p>{{ $t('navigation.checkOutBlog') }}</p>
            <p>{{ $t('navigation.enjoyGeroDashboard') }}</p>
          </div>
          <div class="text-center pt-6 g-ink-in-light">
            <span>{{ $t('navigation.availableOnSocial') }}</span>
            <div>
              <v-btn icon variant="text" aria-label="GeroWallet" href="https://gerowallet.io" target="_blank" class="mx-2">
                <v-avatar size="36" rounded="0">
                  <v-icon style="font-size: 28px;">mdi-web</v-icon>
                </v-avatar>
              </v-btn>
              <v-btn icon variant="text" href="https://twitter.com/GeroWallet" target="_blank" class="mx-2">
                <v-avatar rounded="0">
                  <v-img :src="assets.xSvg" width="24" height="24" alt="x" ></v-img>
                </v-avatar>
              </v-btn>
              <v-btn icon variant="text" href="https://discord.gg/CK9RADpAcZ" target="_blank" class="mx-2">
                <v-avatar rounded="0">
                  <v-img :src="assets.discordSvg" width="24" height="24" alt="discord" ></v-img>
                </v-avatar>
              </v-btn>
              <v-btn icon variant="text" href="https://t.me/GeroWallet" target="_blank" class="mx-2">
                <v-avatar rounded="0">
                  <v-img :src="assets.telegramSvg" width="24" height="24" alt="Telegram" ></v-img>
                </v-avatar>
              </v-btn>
              <v-btn icon variant="text" aria-label="Instagram" href="https://www.instagram.com/gerowallet.io/" target="_blank" class="mx-2">
                <v-avatar size="36" rounded="0">
                  <v-icon style="font-size: 30px;">mdi-instagram</v-icon>
                </v-avatar>
              </v-btn>
              <v-btn icon variant="text" aria-label="YouTube" href="https://www.youtube.com/@Gerowallet" target="_blank" class="mx-2">
                <v-avatar size="36" rounded="0">
                  <v-icon style="font-size: 30px;">mdi-youtube</v-icon>
                </v-avatar>
              </v-btn>
              <v-btn icon variant="text" href="https://gerowallet.medium.com/" target="_blank" class="mx-2">
                <v-avatar rounded="0">
                  <v-img :src="assets.mediumSvg" width="24" height="24" alt="Medium" ></v-img>
                </v-avatar>
              </v-btn>
              <v-btn icon variant="text" aria-label="GitHub" href="https://github.com/Gero-Labs/gerowallet" target="_blank" class="mx-2">
                <v-avatar size="36" rounded="0">
                  <v-icon style="font-size: 30px;">mdi-github</v-icon>
                </v-avatar>
              </v-btn>
            </div>
            <v-btn class="geroButton mt-4" size="x-large" style="font-size: 14px" @click="setWelcomeDone">
              {{ $t('navigation.getStarted') }}
            </v-btn>
          </div>
          <div class="tour-hint">
            {{ $t('navigation.needRefresher') }}
          </div>
        </div>
      </v-carousel-item>
    </v-carousel>
    </div>
  </v-dialog>
</template>
<script setup lang="ts">
import { ref, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { cssUrl } from '@/shared/utils/cssUrl';
import assets from '@/utils/assets';

const { t } = useTranslation();

const props = defineProps({
  isOpen: {
    type: Boolean,
    default: false,
  }
});

const emit = defineEmits(['close']);

const carousel = ref(0);
const actions = [
  { button: 'buy-button', icon: assets.dollarShieldSvg, label: 'navigation.buySell', description: 'navigation.buyOrSellDescription' },
  { button: 'send-button', icon: assets.sendSvg, label: 'common.send', description: 'navigation.sendDescription' },
  { button: 'receive-button', icon: assets.qrCodeSvg, label: 'common.receive', description: 'navigation.receiveDescription' },
  { button: 'swap-button', icon: assets.swapSvg, label: 'swap.swap', description: 'navigation.swapDescription' },
  { button: 'perpetuals-button', icon: assets.barChart, label: 'perpetuals.perpetuals', description: 'navigation.perpetualsDescription' },
] as const;

const text = ref(`<p><strong>${t('navigation.improvedPerformanceAndUX')}</strong></p>
           <p>${t('navigation.improvedPerformanceDesc1')}</p>
           <p>${t('navigation.improvedPerformanceDesc2')}</p>`);
watch(() => props.isOpen, (value) => {
  if (!value) {
    setTimeout(() => carousel.value = 0, 2000);
  }
});
const setWelcomeDone = () => {
  emit('close')
};

const setImprovedPerformance = () => {
  text.value = `<p><strong>${t('navigation.improvedPerformanceAndUX')}</strong></p>
           <p>${t('navigation.improvedPerformanceDesc1')}</p>
           <p>${t('navigation.improvedPerformanceDesc2')}</p>`
};

const setGeroCard = () => {
  text.value = `<p><strong>${t('navigation.geroCryptoCardLaunching')}</strong></p>
                   <p>${t('navigation.geroCryptoCardDesc1')}</p>
                   <p>${t('navigation.geroCryptoCardDesc2')}</p>`
};

const setPerpetuals = () => {
  text.value = `<p><strong>${t('navigation.perpetualsWithStrike')}</strong></p>
                   <p>${t('navigation.perpetualsDesc1')}</p>
                   <p>${t('navigation.perpetualsDesc2')}</p>`
};

const setPassKey = () => {
  text.value = `<p><strong>${t('navigation.passKeySecurityFeature')}</strong></p>
                   <p>${t('navigation.passKeyDesc1')}</p>
                   <p>${t('navigation.passKeyDesc2')}</p>`
};

const setMoreCashback = () => {
  text.value = `<p><strong>${t('navigation.moreCashbackDeals')}</strong></p>
                   <p>${t('navigation.moreCashbackDesc1')}</p>
                   <p>${t('navigation.moreCashbackDesc2')}</p>`
};
</script>
<style scoped src="../styles/quick-actions.css"></style>
<style scoped>
.welcome-tour {
  background: var(--g-canvas);
  color: var(--g-text-1);
}

.welcome-tour :deep(.v-carousel__controls) {
  color: var(--g-text-1);
}

.tour-cover :deep(.v-carousel__controls) {
  color: var(--g-on-media);
}

.welcome-tour :deep(.v-carousel__controls__item.v-btn--active .v-icon) {
  opacity: 1;
}

/* The cover image and feature banners keep their dark artwork in both themes. */
.tour-caption {
  position: absolute;
  inset: auto 0 0;
  z-index: 2;
  padding: 42px 16px 50px;
  color: var(--g-on-media);
  background: linear-gradient(transparent, color-mix(in srgb, var(--g-scrim) 80%, transparent));
  text-align: center;
  font-size: 14px;
}

.tour-feature {
  position: relative;
  overflow: hidden;
  border-radius: var(--g-r-card);
  height: 54px;
  background-color: var(--g-scrim);
}

.feature-art {
  position: absolute;
  inset: 0;
}

.feature-art::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, color-mix(in srgb, var(--g-scrim) 70%, transparent) 0%, transparent 90%);
}

.feature-label {
  position: relative;
  padding-inline: 16px;
  text-align: left;
  color: var(--g-on-media);
  font-weight: 500;
}

.tour-slide {
  height: 100%;
  overflow-y: auto;
  padding: 36px 64px 60px;
  text-align: center;
  color: var(--g-text-1);
  background: linear-gradient(var(--g-veil-90), var(--g-veil-90)), var(--tour-art) center 25% / cover;
}

.tour-mission {
  padding-top: 60px;
  background-size: cover, 150%;
  background-repeat: no-repeat;
  background-color: var(--g-canvas);
}

.tour-mission .v-btn--icon {
  color: var(--g-text-1);
}

.tour-preview {
  display: inline-flex;
  flex-wrap: wrap;
  justify-content: center;
  margin: 28px auto 36px;
  padding: 8px;
  gap: 6px;
  border-radius: var(--g-r-card);
  border: 1px solid var(--g-hairline-3);
  background: var(--g-dock-glass);
}

.expandable-button {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 0 6px;
  height: 28px;
  border-radius: var(--g-r-chip);
  color: var(--qa-ink);
  font-size: 12px;
}

.tour-icon {
  display: inline-block;
  width: 14px;
  height: 14px;
  background: currentColor;
  mask: no-repeat center / contain;
}

.action-guide {
  list-style: none;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: var(--g-s-3);
}

.action-guide li {
  color: var(--qa-color);
  font-size: 14px;
}

.action-guide .tour-icon {
  display: block;
  width: 32px;
  height: 32px;
  margin: 0 auto 8px;
}

.action-guide p {
  margin-top: 6px;
  color: var(--g-text-2);
  font-size: 12px;
  line-height: 1.45;
}

.tour-hint {
  margin-top: 32px;
  font-size: 14px;
  color: var(--g-text-2);
}

@media (max-width: 760px) {
  .tour-slide {
    padding-inline: 52px;
  }

  .action-guide {
    grid-template-columns: repeat(auto-fit, minmax(125px, 1fr));
  }
}
</style>
