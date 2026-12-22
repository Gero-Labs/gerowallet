<template>
  <section class="earn-hub" data-test="earn-hub">
    <header>
      <h2 class="t-heading">{{ $t('earn.hub.title') }}</h2>
      <p class="t-body-sm earn-hub__muted">{{ $t('earn.hub.subtitle') }}</p>
    </header>

    <div class="earn-hub__grid">
      <article
        v-for="p in products"
        :key="p.id"
        class="earn-hub__card"
        :class="{ 'earn-hub__card--off': p.state.kind === 'comingSoon' || p.state.kind === 'unavailable' }"
        :data-test="`earn-hub-${p.id}`"
      >
        <div class="earn-hub__top">
          <div class="earn-hub__logo" :class="`earn-hub__logo--${p.id}`">
            <img :src="LOGOS[p.id]" :alt="$t('earn.hub.logoAlt', { name: p.name })" />
          </div>
          <div class="earn-hub__chips">
            <span class="t-caption earn-hub__chip">{{ $t(`earn.hub.${p.id}.kind`) }}</span>
            <span v-if="p.preview" class="t-caption earn-hub__chip earn-hub__chip--info">{{ $t('earn.hub.preview') }}</span>
          </div>
        </div>

        <div class="earn-hub__title">
          <h3 class="t-title earn-hub__name">{{ p.name }}</h3>
          <v-progress-circular
            v-if="isDropsOpen(p) && dropsStatus === 'loading'"
            indeterminate
            size="16"
            width="2"
            :aria-label="$t('earn.hub.drops.checking')"
            data-test="earn-hub-drops-loading"
          />
        </div>
        <p class="t-body-sm earn-hub__muted earn-hub__body">{{ $t(`earn.hub.${p.id}.body`) }}</p>

        <div
          v-if="isDropsOpen(p) && dropsStatus !== 'off' && dropsStatus !== 'loading'"
          class="earn-hub__claimable"
          :class="{ 'earn-hub__claimable--ready': dropsStatus === 'ready' }"
          aria-live="polite"
          data-test="earn-hub-drops-status"
        >
          <template v-if="dropsStatus === 'ready'">
            <span class="t-caption earn-hub__claimable-label">{{ $t('earn.hub.drops.ready') }}</span>
            <span v-for="row in dropsRows" :key="row.id" class="t-body g-num earn-hub__claimable-amount">
              {{ $t('earn.drops.amount', { amount: row.amount, name: row.name }) }}
            </span>
          </template>
          <span v-else-if="dropsStatus === 'none'" class="t-body-sm earn-hub__muted">{{ $t('earn.drops.empty') }}</span>
          <span v-else class="t-body-sm earn-hub__muted">{{ $t('earn.hub.drops.unknown') }}</span>
        </div>

        <div class="earn-hub__action">
          <GButton
            v-if="p.state.kind === 'open' || p.state.kind === 'external'"
            tier="primary"
            block
            :title="p.state.kind === 'external' ? $t('earn.hub.external', { site: p.state.site }) : undefined"
            :data-test="`earn-hub-open-${p.id}`"
            @click="act(p.state)"
          >
            {{ isDropsOpen(p) && dropsStatus === 'ready' ? $t('earn.drops.claim') : $t('earn.hub.open', { name: p.name }) }}
            <v-icon v-if="p.state.kind === 'external'" size="small" end aria-hidden="true">mdi-open-in-new</v-icon>
          </GButton>
          <p v-else class="t-body-sm earn-hub__muted earn-hub__status">
            {{ p.state.kind === 'comingSoon' ? $t('earn.hub.comingSoon') : $t(`earn.hub.unavailable.${p.state.reason}`) }}
          </p>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { walletStore } from '@/stores/walletStore';
import { earnProducts, type EarnProduct, type EarnProductId, type EarnProductState, type EarnTab } from './earnProducts';
import { useDropsClaimable } from '@/modules/drops/useDropsClaimable';
import realfiLogo from '@/assets/partners/realfi.svg';
import fluidLogo from '@/assets/partners/fluidtokens.svg';
import dripLogo from '@/assets/partners/dripdropz.svg';
import geroLogo from '@/assets/svg/gero-notext.svg';

defineOptions({ name: 'EarnHub' });

const emit = defineEmits<{ open: [tab: EarnTab] }>();

/** Product logos, bundled with the build and drawn as images only (never inline SVG). */
const LOGOS: Record<EarnProductId, string> = { realfi: realfiLogo, fluid: fluidLogo, drip: dripLogo, drops: geroLogo };

const products = computed(() => {
  const w = walletStore.loggedWallet;
  return earnProducts(w?.chain, w?.network);
});

/** Gero Drops shows what the wallet can claim on its card, so nobody has to open it to find out. */
const { status: dropsStatus, rows: dropsRows } = useDropsClaimable();

function isDropsOpen(p: EarnProduct): boolean {
  return p.id === 'drops' && p.state.kind === 'open';
}

/** Only the fixed partner URLs from `earnProducts` reach `window.open`, so there is nothing to inject. */
function act(state: EarnProductState): void {
  if (state.kind === 'open') emit('open', state.tab);
  else if (state.kind === 'external') window.open(state.url, '_blank', 'noopener,noreferrer');
}
</script>

<style lang="scss" scoped>
.earn-hub {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--g-s-5);
}
.earn-hub > header {
  text-align: center;
}
.earn-hub__muted {
  color: var(--g-text-2);
}
.earn-hub__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--g-s-4);
  width: 100%;
  max-width: 1080px;
}
.earn-hub__card {
  @include g-glass-panel(false);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-5);
  border-radius: var(--g-r-card);
}
.earn-hub__card--off .earn-hub__logo {
  opacity: 0.6;
}
.earn-hub__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--g-s-2);
  /* One fixed height, the logo's: the chips never push the title down, so every card's title lines up. */
  height: 48px;
  margin-bottom: var(--g-s-2);
}
/* A logo tile, a control-sized solid so every partner's mark reads on the same ground. */
.earn-hub__logo {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  padding: var(--g-s-2);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.earn-hub__logo img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
/* Chips stack on the right, inside the logo's height (two fit), so the card's width never cuts them. */
.earn-hub__chips {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  min-width: 0;
  gap: var(--g-s-1);
}
/* A chip wider than the space left beside the logo is shortened with an ellipsis. */
.earn-hub__chip {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 2px var(--g-s-2);
  white-space: nowrap;
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
}
.earn-hub__chip--info {
  border-color: color-mix(in srgb, var(--g-accent) 40%, transparent);
  color: var(--g-accent);
}
.earn-hub__title {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}
.earn-hub__name {
  margin: 0;
}
.earn-hub__claimable {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
}
.earn-hub__claimable--ready {
  border-color: color-mix(in srgb, var(--g-accent) 40%, transparent);
}
.earn-hub__claimable-label {
  color: var(--g-text-2);
}
.earn-hub__claimable-amount {
  color: var(--g-text-1);
}
.earn-hub__body {
  flex: 1;
  margin: 0;
}
.earn-hub__action {
  margin-top: var(--g-s-2);
}
.earn-hub__status {
  padding: var(--g-s-2) 0;
  text-align: center;
}
</style>
