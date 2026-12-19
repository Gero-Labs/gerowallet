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

        <h3 class="t-title earn-hub__name">{{ p.name }}</h3>
        <p class="t-body-sm earn-hub__muted earn-hub__body">{{ $t(`earn.hub.${p.id}.body`) }}</p>

        <div class="earn-hub__action">
          <GButton
            v-if="p.state.kind === 'open'"
            tier="primary"
            block
            :data-test="`earn-hub-open-${p.id}`"
            @click="emit('open', (p.state as { tab: EarnTab }).tab)"
          >{{ $t('earn.hub.open', { name: p.name }) }}</GButton>
          <template v-else-if="p.state.kind === 'external'">
            <GButton
              tier="secondary"
              block
              :data-test="`earn-hub-open-${p.id}`"
              @click="openExternal(p.state.url)"
            >
              <v-icon size="small" start aria-hidden="true">mdi-open-in-new</v-icon>
              {{ $t('earn.hub.open', { name: p.name }) }}
            </GButton>
            <p class="t-caption earn-hub__muted earn-hub__hint">{{ $t('earn.hub.external', { site: p.state.site }) }}</p>
          </template>
          <p v-else class="t-body-sm earn-hub__muted earn-hub__status">
            {{ p.state.kind === 'comingSoon' ? $t('common.comingSoon') : $t(`earn.hub.unavailable.${p.state.reason}`) }}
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
import { earnProducts, type EarnProductId, type EarnTab } from './earnProducts';
import realfiLogo from '@/assets/partners/realfi.svg';
import fluidLogo from '@/assets/partners/fluidtokens.svg';
import dripLogo from '@/assets/partners/dripdropz.svg';

defineOptions({ name: 'EarnHub' });

const emit = defineEmits<{ open: [tab: EarnTab] }>();

/** Partner logos, bundled with the build and drawn as images only (never inline SVG). */
const LOGOS: Record<EarnProductId, string> = { realfi: realfiLogo, fluid: fluidLogo, drip: dripLogo };

const products = computed(() => {
  const w = walletStore.loggedWallet;
  return earnProducts(w?.chain, w?.network);
});

/** Only the fixed partner URLs from `earnProducts` reach here, so there is nothing to inject. */
function openExternal(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}
</script>

<style lang="scss" scoped>
.earn-hub {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}
.earn-hub__muted {
  color: var(--g-text-2);
}
.earn-hub__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: var(--g-s-4);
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
  margin-bottom: var(--g-s-2);
}
/* A logo tile, a control-sized solid so every partner's mark reads on the same ground. */
.earn-hub__logo {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 48px;
  min-width: 48px;
  padding: var(--g-s-2);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  background: var(--g-raised);
}
.earn-hub__logo img {
  display: block;
  height: 100%;
  width: auto;
  max-width: 132px;
}
.earn-hub__logo--realfi {
  padding: 0;
  overflow: hidden;
}
.earn-hub__logo--realfi img {
  height: 48px;
}
.earn-hub__chips {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--g-s-1);
}
.earn-hub__chip {
  padding: 2px var(--g-s-2);
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
}
.earn-hub__chip--info {
  border-color: color-mix(in srgb, var(--g-accent) 40%, transparent);
  color: var(--g-accent);
}
.earn-hub__name {
  margin: 0;
}
.earn-hub__body {
  flex: 1;
  margin: 0;
}
.earn-hub__action {
  margin-top: var(--g-s-2);
}
.earn-hub__hint {
  margin-top: var(--g-s-1);
  text-align: center;
}
.earn-hub__status {
  padding: var(--g-s-2) 0;
  text-align: center;
}
</style>
