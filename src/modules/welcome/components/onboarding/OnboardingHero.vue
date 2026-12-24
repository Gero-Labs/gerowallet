<template>
  <!-- The welcome showcase. Two state-aware variants of the same panel:
       'first-run' (no wallets): logo + Welcome! + create-first-wallet CTA -
       a landing, not a login. 'storefront' (wallets exist, logged out): the
       left sign-in panel already carries logo + Welcome!, so this leads with
       the product pitch and a Get Started CTA for adding another wallet. -->
  <div class="onb-hero glass-panel glass-tiers-lit">
    <div class="onb-hero__head onb-rise" style="--onb-d: 0ms">
      <template v-if="variant === 'first-run'">
        <FestiveLogo>
          <img :src="geroNoText" class="onb-hero__logo" :alt="i18n.locale === 'jp' ? '' : $t('welcome.geroWallet')" />
        </FestiveLogo>
        <i18n-t
          v-if="i18n.locale === 'jp'"
          keypath="welcome.welcomeWithBrand"
          scope="global"
          tag="h1"
          class="onb-hero__title t-display"
          :aria-label="$t('welcome.welcomeWithBrand', { brand: $t('common.walletBrand') })"
        >
          <template #brand><ruby>GERO<rt>{{ $t('common.walletBrand') }}</rt></ruby></template>
        </i18n-t>
        <h1 v-else class="onb-hero__title t-display">{{ $t('welcome.welcomeMessage') }}</h1>
        <p class="onb-hero__sub t-body-lg">{{ $t('welcome.slideMultichainTitle') }}</p>
      </template>
      <h1 v-else class="onb-hero__title t-display">{{ $t('welcome.slideMultichainTitle') }}</h1>
      <p class="onb-hero__note t-body">{{ $t('welcome.slideMultichainSubtitle') }}</p>
      <div class="onb-hero__actions">
        <GButton tier="primary" class="onb-hero__cta" @click="$emit('get-started')">
          {{ variant === 'first-run' ? $t('welcome.createFirstWallet') : $t('welcome.getStarted') }}
          <v-icon end>mdi-arrow-right</v-icon>
        </GButton>
        <GButton v-if="showEternlPreview" tier="secondary" @click="$emit('preview-eternl')">
          <v-icon start>mdi-file-import-outline</v-icon>
          {{ $t('welcome.eternl.title') }}
        </GButton>
      </div>
    </div>

    <IsoMultichainScene class="onb-hero__scene onb-rise" style="--onb-d: 120ms" />

    <div class="onb-hero__tiles onb-rise" style="--onb-d: 240ms">
      <div class="onb-tile glass-tier">
        <IsoFeatureScene kind="security" class="onb-tile__scene" />
        <div class="onb-tile__copy">
          <div class="onb-tile__title t-body-lg">{{ $t('welcome.slideSecurityTitle') }}</div>
          <div class="onb-tile__desc t-body-sm">{{ $t('welcome.slideSecuritySubtitle') }}</div>
        </div>
      </div>
      <div class="onb-tile glass-tier">
        <IsoFeatureScene kind="earn" class="onb-tile__scene" />
        <div class="onb-tile__copy">
          <div class="onb-tile__title t-body-lg">{{ $t('welcome.slideEarnTitle') }}</div>
          <div class="onb-tile__desc t-body-sm">{{ $t('welcome.slideEarnSubtitle') }}</div>
        </div>
      </div>
      <div class="onb-tile glass-tier">
        <IsoFeatureScene kind="cashback" class="onb-tile__scene" />
        <div class="onb-tile__copy">
          <div class="onb-tile__title t-body-lg">{{ $t('welcome.slideCashbackTitle') }}</div>
          <div class="onb-tile__desc t-body-sm">{{ $t('welcome.slideCashbackSubtitle') }}</div>
        </div>
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import IsoMultichainScene from './IsoMultichainScene.vue';
import IsoFeatureScene from './IsoFeatureScene.vue';
import FestiveLogo from '@/shared/festive/FestiveLogo.vue';
import { geroNoText } from '@/utils/assets';
import i18n from '@/plugins/i18n';
import GButton from '@/shared/components/GButton/GButton.vue';

withDefaults(defineProps<{ variant?: 'first-run' | 'storefront'; showEternlPreview?: boolean }>(), {
  variant: 'first-run',
});

defineEmits<{ (e: 'get-started'): void; (e: 'preview-eternl'): void }>();
</script>
<style scoped>
/* The hero sits directly on the chain imagery with the shared frosted panel,
   rounded as a sheet like the onboarding card it swaps with. The feature
   tiles nest inside it on glass-tier, lit like the wallet search field. Type comes from the ramp classes in
   the markup; these rules only lay out.
   Vertical sizes (padding, logo, scene, tile art) follow the viewport height,
   so the whole hero fits the window without a scrollbar down to ~560px tall;
   the panel around it scrolls only below that. */
.onb-hero {
  width: 100%;
  max-width: 880px;
  align-self: center;
  margin: 0 auto;
  padding: clamp(var(--g-s-4), 3.5vh, var(--g-s-6)) var(--g-s-6) clamp(var(--g-s-3), 2.5vh, var(--g-s-5));
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: clamp(var(--g-s-1), 1vh, var(--g-s-2));
  border-radius: var(--g-r-sheet);
}

/* Staggered load reveal, same pattern as the dashboard empty-state hero */
.onb-rise {
  animation: onb-rise var(--g-dur-slow) var(--g-ease) both;
  animation-delay: var(--onb-d, 0ms);
}

@keyframes onb-rise {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: none; }
}

.onb-hero__head {
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: clamp(var(--g-s-1), 1vh, var(--g-s-2));
}

/* Grows faster than the other height-driven sizes: full size from ~860px tall,
   down to 56px at ~560px, so short windows still fit without a scrollbar. */
.onb-hero__logo {
  width: clamp(56px, calc(28vh - 100px), 140px);
  height: auto;
  aspect-ratio: 1;
  object-fit: contain;
  margin-bottom: var(--g-s-1);
}

.onb-hero__title rt {
  font-weight: 500;
}

.onb-hero__title {
  line-height: 1.15;
  margin: 0;
}

.onb-hero__sub {
  margin: 0;
}

.onb-hero__note {
  margin: 0;
  max-width: 460px;
}

.onb-hero__actions {
  margin-top: clamp(var(--g-s-1), 1.5vh, var(--g-s-3));
  display: flex;
  justify-content: center;
  flex-wrap: wrap;
  gap: var(--g-s-3);
}

.onb-hero__head :deep(.onb-hero__cta) {
  min-width: 230px;
}

/* Sized by height (the SVG keeps its 640:264 viewBox ratio), so a short
   window shrinks the scene instead of pushing the tiles below the fold. The
   doubled class outranks the scene's own `width: 100%`. */
.onb-hero .onb-hero__scene {
  width: auto;
  max-width: min(100%, 660px);
  height: clamp(80px, 20vh, 264px);
  aspect-ratio: 640 / 264;
  flex-shrink: 0;
}

.onb-hero__tiles {
  width: 100%;
  display: flex;
  gap: var(--g-s-3);
  margin-top: var(--g-s-1);
}

.onb-tile {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--g-s-2);
  padding: clamp(var(--g-s-3), 2vh, var(--g-s-4));
}

.onb-tile__scene {
  width: clamp(48px, 8vh, 84px);
  height: clamp(48px, 8vh, 84px);
  flex-shrink: 0;
}

.onb-tile__copy {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
}

.onb-tile__title {
  line-height: 1.25;
}

.onb-tile__desc {
  line-height: 1.45;
}

@media (prefers-reduced-motion: reduce) {
  .onb-rise { animation: none; }
}

/* Short windows and narrow ones (tiles stacked): art beside the copy, which
   roughly halves each tile's height. */
@media (max-height: 820px), (max-width: 760px) {
  .onb-tile {
    flex-direction: row;
    align-items: center;
    text-align: start;
    gap: var(--g-s-3);
  }
}

/* The hero is capped at 880px, so three tiles keep a row down to tablet widths. */
@media (max-width: 760px) {
  .onb-hero__tiles { flex-direction: column; }

  .onb-tile { width: 100%; }
}
</style>
