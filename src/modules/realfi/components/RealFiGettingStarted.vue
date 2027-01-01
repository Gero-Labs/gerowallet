<template>
  <section class="realfi-getting-started">
    <ol class="realfi-getting-started__steps">
      <!-- Mainnet buys USDrf in two swaps, ADA → USDCx → USDrf, one step each. A step ticks
           itself off from what the wallet holds (USDrf counts for both), and its button goes. -->
      <li
        v-if="mainnet"
        class="realfi-getting-started__step"
        :class="{ 'realfi-getting-started__step--done': usdcxDone }"
      >
        <div class="realfi-getting-started__head">
          <span class="realfi-getting-started__number t-caption g-num" aria-hidden="true">
            <svg v-if="usdcxDone" class="realfi-getting-started__tick" viewBox="0 0 24 24" width="14" height="14"><path d="M21 7 9 19l-5.5-5.5 1.41-1.41L9 16.17 19.59 5.59z" /></svg>
            <template v-else>1</template>
          </span>
          <h3 class="t-body realfi-getting-started__title">{{ $t('realfi.gettingStarted.usdcxTitle') }}</h3>
          <span v-if="usdcxDone" class="realfi-getting-started__sr-only">{{ $t('common.done') }}</span>
          <IsoScene v-if="!compact" name="earnUsdcx" class="realfi-getting-started__art" />
        </div>
        <p v-if="canAcquire && hasUsdcx" class="t-body-sm">
          {{ $t('realfi.gettingStarted.haveUsdcx', { amount: usdcxLabel }) }}
        </p>
        <template v-if="!usdcxDone">
          <template v-if="canAcquire">
            <p class="t-body-sm">{{ $t('realfi.gettingStarted.needUsdcx') }}</p>
            <p v-if="canSwapUsdrf" class="t-caption">{{ $t('realfi.gettingStarted.getUsdcxNote') }}</p>
            <div class="realfi-getting-started__actions">
              <GButton tier="secondary" compact @click="$emit('get-usdcx')">
                {{ $t('realfi.gettingStarted.getUsdcx') }}
              </GButton>
            </div>
          </template>
          <template v-else>
            <p class="t-body-sm">{{ $t('realfi.gettingStarted.usdcxBody') }}</p>
            <p class="t-caption">{{ $t(`realfi.gettingStarted.swapStatus.${swapStatus}`) }}</p>
            <GButton v-if="canRetryAvailability" tier="secondary" compact @click="$emit('retry-availability')">
              {{ $t('realfi.gettingStarted.retryAvailability') }}
            </GButton>
          </template>
        </template>
      </li>
      <li
        class="realfi-getting-started__step"
        :class="{ 'realfi-getting-started__step--done': usdrfDone }"
      >
        <div class="realfi-getting-started__head">
          <span class="realfi-getting-started__number t-caption g-num" aria-hidden="true">
            <svg v-if="usdrfDone" class="realfi-getting-started__tick" viewBox="0 0 24 24" width="14" height="14"><path d="M21 7 9 19l-5.5-5.5 1.41-1.41L9 16.17 19.59 5.59z" /></svg>
            <template v-else>{{ usdrfStep }}</template>
          </span>
          <h3 class="t-body realfi-getting-started__title">{{ $t('realfi.gettingStarted.acquireTitle') }}</h3>
          <span v-if="usdrfDone" class="realfi-getting-started__sr-only">{{ $t('common.done') }}</span>
          <IsoScene v-if="!compact" name="earnSwap" class="realfi-getting-started__art" />
        </div>
        <template v-if="!mainnet">
          <p class="t-body-sm">{{ $t('realfi.gettingStarted.preprodAcquireBody') }}</p>
          <GButton tier="secondary" compact @click="$emit('get-usdrf')">
            {{ $t('realfi.gettingStarted.preprodCta') }}
          </GButton>
        </template>
        <template v-else-if="!usdrfDone">
          <p class="t-body-sm">
            {{ $t(canSwapUsdrf ? 'realfi.gettingStarted.acquireBody' : 'realfi.gettingStarted.usdrfSwapPending') }}
          </p>
          <p v-if="canSwapUsdrf" class="t-caption">{{ $t('realfi.gettingStarted.routeNote') }}</p>
          <!-- Swaps that are off show their status at the first step still open. -->
          <p v-if="!canAcquire && usdcxDone" class="t-caption">
            {{ $t(`realfi.gettingStarted.swapStatus.${swapStatus}`) }}
          </p>
          <div class="realfi-getting-started__actions">
            <GButton v-if="canSwapUsdrf" tier="secondary" compact @click="$emit('get-usdrf')">
              {{ $t('realfi.gettingStarted.getUsdrf') }}
            </GButton>
            <!-- Whenever Gero can't swap into USDrf, RealFi's own app is the way there. -->
            <GButton v-else tier="secondary" compact @click="$emit('open-realfi')">
              {{ $t('realfi.start.cta') }}
            </GButton>
            <GButton
              v-if="!canAcquire && usdcxDone && canRetryAvailability"
              tier="secondary"
              compact
              @click="$emit('retry-availability')"
            >
              {{ $t('realfi.gettingStarted.retryAvailability') }}
            </GButton>
          </div>
        </template>
      </li>
      <li class="realfi-getting-started__step">
        <div class="realfi-getting-started__head">
          <span class="realfi-getting-started__number t-caption g-num" aria-hidden="true">{{ usdrfStep + 1 }}</span>
          <h3 class="t-body realfi-getting-started__title">{{ $t('realfi.gettingStarted.stakeTitle') }}</h3>
          <IsoScene v-if="!compact" name="earnStake" class="realfi-getting-started__art" />
        </div>
        <p class="t-body-sm">{{ $t('realfi.gettingStarted.stakeBody') }}</p>
        <p class="t-caption">{{ $t('realfi.order.unstakeNoteNoDate') }}</p>
        <GButton
          v-if="hasUsdr && (canStake || canStakeExternally)"
          tier="secondary"
          compact
          @click="$emit('stake')"
        >
          {{ $t(canStake ? 'realfi.start.stakeCta' : 'realfi.start.readyCta') }}
        </GButton>
      </li>
    </ol>
    <a
      v-if="mainnet"
      class="t-caption realfi-getting-started__policy"
      href="https://docs.realfi.co/compliance/jurisdictional-eligibility"
      target="_blank"
      rel="noopener noreferrer"
    >
      {{ $t('realfi.gettingStarted.checkRestrictions') }}
    </a>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import IsoScene from '@/shared/components/iso/IsoScene.vue';

const props = withDefaults(
  defineProps<{
    mainnet: boolean;
    hasUsdr: boolean;
    canStake: boolean;
    canStakeExternally: boolean;
    // ADA → USDCx in Gero: the first leg, available whenever Gero can swap into USDCx.
    canAcquire: boolean;
    // USDCx → USDrf in Gero; off until the aggregator serves that route.
    canSwapUsdrf: boolean;
    // USDCx already in the wallet, and how much ("12.50 USDCx").
    hasUsdcx?: boolean;
    usdcxLabel?: string;
    swapStatus: 'disabled' | 'unknown' | 'loading' | 'available' | 'unavailable';
    canRetryAvailability: boolean;
    compact?: boolean;
  }>(),
  { compact: false, hasUsdcx: false, usdcxLabel: '' },
);

// USDrf already in the wallet skips the USDCx leg too.
const usdcxDone = computed(() => props.hasUsdcx || props.hasUsdr);
const usdrfDone = computed(() => props.hasUsdr);
// Preprod has no USDCx step, so the later steps move up a number.
const usdrfStep = computed(() => (props.mainnet ? 2 : 1));

defineEmits<{
  (event: 'get-usdrf'): void;
  (event: 'get-usdcx'): void;
  (event: 'open-realfi'): void;
  (event: 'retry-availability'): void;
  (event: 'stake'): void;
}>();
</script>

<style lang="scss" scoped>
.realfi-getting-started {
  width: 100%;
  text-align: left;
  container-type: inline-size;
}

// Stacked, then every step in one row: they never wrap 2 + 1. Sized by the guide's own
// width, since the nav drawer and the side panel change what it gets.
.realfi-getting-started__steps {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--g-s-4);
  padding: 0;
  margin: 0;
  list-style: none;
}

.realfi-getting-started__step {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  align-items: flex-start;
  min-width: 0;

  > p {
    margin: 0;
    color: var(--g-text-2);
  }

  > .t-caption {
    color: var(--g-text-3);
  }
}

.realfi-getting-started__step + .realfi-getting-started__step {
  padding-top: var(--g-s-4);
  border-top: 1px solid var(--g-hairline-1);
}

@container (min-width: 720px) {
  .realfi-getting-started__steps {
    grid-template-columns: none;
    grid-auto-columns: minmax(0, 1fr);
    grid-auto-flow: column;
  }

  .realfi-getting-started__step + .realfi-getting-started__step {
    padding-top: 0;
    padding-left: var(--g-s-4);
    border-top: 0;
    border-left: 1px solid var(--g-hairline-1);
  }
}

.realfi-getting-started__head {
  display: flex;
  gap: var(--g-s-2);
  align-items: center;
  width: 100%;
}

.realfi-getting-started__title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-weight: 600;
  color: var(--g-text-1);
}

/* One box for all the scenes (their canvases differ in width), so the titles line up. The
   drawings leave a wide empty rim, so they are enlarged past it. */
.realfi-getting-started__art {
  flex: none;
  width: 104px;
  height: 60px;
  transform: scale(1.4);
}

.realfi-getting-started__number {
  display: grid;
  flex: none;
  width: 24px;
  height: 24px;
  place-items: center;
  border: 1px solid var(--g-hairline-3);
  border-radius: var(--g-r-pill);
  color: var(--g-text-2);
}

// A done step's number turns into a tick.
.realfi-getting-started__step--done .realfi-getting-started__number {
  border-color: var(--g-success-line);
  background: var(--g-success-fill);
  color: var(--g-success);
}

.realfi-getting-started__tick {
  fill: currentColor;
}

.realfi-getting-started__sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.realfi-getting-started__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}

.realfi-getting-started__policy {
  display: inline-block;
  margin-top: var(--g-s-4);
  color: var(--g-text-2);
  text-decoration: underline;
  text-underline-offset: var(--g-s-1);
}
</style>
