<template>
  <section class="earn-hub" data-test="earn-hub">
    <header>
      <h2 class="t-heading">{{ $t('earn.hub.title') }}</h2>
      <p class="t-body earn-hub__subtitle">{{ $t('earn.hub.subtitle') }}</p>
    </header>

    <div class="earn-hub__grid">
      <article
        v-for="p in products"
        :key="p.id"
        class="earn-hub__card"
        :class="{ 'earn-hub__card--off': p.state.kind === 'comingSoon', 'earn-hub__card--waiting': isWaiting(p) }"
        :data-test="`earn-hub-${p.id}`"
      >
        <div class="earn-hub__top">
          <div class="earn-hub__logo">
            <v-icon v-if="ICONS[p.id]" size="22" color="var(--g-accent)" aria-hidden="true">{{ ICONS[p.id] }}</v-icon>
            <img v-else :src="LOGOS[p.id]" :alt="$t('earn.hub.logoAlt', { name: nameOf(p) })" />
          </div>
          <div class="earn-hub__heading">
            <div class="earn-hub__title">
              <h3 class="t-body-lg earn-hub__name">{{ nameOf(p) }}</h3>
              <v-progress-circular
                v-if="isDropsOpen(p) && dropsStatus === 'loading'"
                indeterminate
                size="14"
                width="2"
                :aria-label="$t('earn.hub.drops.checking')"
                data-test="earn-hub-drops-loading"
              />
            </div>
            <span class="t-caption">{{ $t(`earn.hub.${p.id}.kind`) }}</span>
          </div>
          <span v-if="p.preview" class="t-caption earn-hub__chip">{{ $t('earn.hub.preview') }}</span>
        </div>

        <p class="t-body-sm earn-hub__body">{{ $t(`earn.hub.${p.id}.body`) }}</p>

        <!-- One line at the foot of every card: what is waiting on the left, the way in on the right. -->
        <div class="earn-hub__foot">
          <div
            v-if="isDropsOpen(p) && dropsStatus !== 'off' && dropsStatus !== 'loading'"
            class="earn-hub__claimable"
            aria-live="polite"
            data-test="earn-hub-drops-status"
          >
            <template v-if="dropsStatus === 'ready'">
              <span class="t-caption">{{ $t('earn.hub.drops.ready') }}</span>
              <span v-for="row in dropsRows" :key="row.id" class="t-body-lg g-num earn-hub__claimable-amount">
                {{ $t('earn.drops.amount', { amount: row.amount, name: row.name }) }}
              </span>
            </template>
            <span v-else-if="dropsStatus === 'none'" class="t-caption">{{ $t('earn.drops.empty') }}</span>
            <span v-else class="t-caption">{{ $t('earn.hub.drops.unknown') }}</span>
          </div>

          <div v-if="notices[p.id]" class="earn-hub__claimable" aria-live="polite" :data-test="`earn-hub-notice-${p.id}`">
            <span class="t-caption">{{ notices[p.id].label }}</span>
            <span v-for="amount in notices[p.id].amounts" :key="amount" class="t-body-lg g-num earn-hub__claimable-amount">{{ amount }}</span>
          </div>

          <GButton
            v-if="p.state.kind !== 'comingSoon'"
            class="earn-hub__open"
            :tier="isWaiting(p) ? 'primary' : 'secondary'"
            compact
            :title="p.state.kind === 'external' ? $t('earn.hub.external', { site: p.state.site }) : undefined"
            :data-test="`earn-hub-open-${p.id}`"
            @click="act(p)"
          >
            {{ actionLabel(p) }}
            <v-icon v-if="p.state.kind === 'external'" size="small" end aria-hidden="true">mdi-open-in-new</v-icon>
          </GButton>
          <span v-else class="t-body-sm earn-hub__soon">{{ $t('earn.hub.comingSoon') }}</span>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onActivated, onMounted } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { formatLovelaceAsAda2, formatTokenQuantity } from '@/shared/utils/format';
import featureFlagsStore from '@/stores/featureFlagsStore';
import { walletStore } from '@/stores/walletStore';
import networks from '@/utils/networks';
import { earnProducts, type EarnProduct, type EarnProductId, type EarnTab } from './earnProducts';
import { useEarnActions } from './useEarnActions';
import realfiLogo from '@/assets/partners/realfi.svg';
import fluidLogo from '@/assets/partners/fluidtokens.svg';
import dripLogo from '@/assets/partners/dripdropz.svg';
import geroLogo from '@/assets/svg/gero-notext.svg';

defineOptions({ name: 'EarnHub' });

/** `open`: a screen of the Earn page. `navigate`: another page. The host (dashboard or side panel) goes there. */
const emit = defineEmits<{ open: [tab: EarnTab]; navigate: [path: string] }>();
const { t } = useTranslation();

/** Partner logos, bundled with the build and drawn as images only (never inline SVG). */
const LOGOS: Partial<Record<EarnProductId, string>> = { realfi: realfiLogo, fluid: fluidLogo, drip: dripLogo, drops: geroLogo };
const ICONS: Partial<Record<EarnProductId, string>> = { staking: 'mdi-finance', cashback: 'mdi-shopping-outline' };

const wallet = computed(() => walletStore.loggedWallet);
/** What this wallet can open comes first; what is still to come goes to the end. */
const products = computed(() => {
  const all = earnProducts(wallet.value?.chain, wallet.value?.network, wallet.value?.baseAddress);
  const isSoon = (p: EarnProduct) => p.state.kind === 'comingSoon';
  return [...all.filter((p) => !isSoon(p)), ...all.filter(isSoon)];
});

/** What the wallet can claim or do, on the card it belongs to, so nobody has to open each one to find out. */
const { staking, realFiReady, cashback, dropsStatus, dropsRows, markSeen, refreshIfOld } = useEarnActions();

interface Notice { label: string; amounts: string[]; ready: boolean }

const notices = computed<Partial<Record<EarnProductId, Notice>>>(() => {
  const list: Partial<Record<EarnProductId, Notice>> = {};
  const action = staking.value;
  if (action?.kind === 'start') {
    list.staking = { label: t('earn.hub.staking.start'), amounts: [], ready: false };
  } else if (action) {
    const name = networks.resolveCurrencySymbol(wallet.value?.chain, wallet.value?.network);
    list.staking = {
      label: t(action.kind === 'locked' ? 'earn.hub.staking.locked' : 'earn.hub.staking.ready'),
      amounts: [t('earn.drops.amount', { amount: formatLovelaceAsAda2(action.lovelace), name })],
      ready: action.kind === 'withdraw',
    };
  }
  if (cashback.value.length > 0) {
    list.cashback = {
      label: t('earn.hub.drops.ready'),
      amounts: cashback.value.map((c) => t('earn.drops.amount', { amount: formatTokenQuantity(c.amount, 6), name: c.symbol })),
      ready: true,
    };
  }
  if (realFiReady.value) list.realfi = { label: t('realfi.claim.title'), amounts: [], ready: true };
  return list;
});

function nameOf(p: EarnProduct): string {
  return p.nameKey ? t(p.nameKey) : p.name ?? '';
}

function isDropsOpen(p: EarnProduct): boolean {
  return p.id === 'drops' && p.state.kind === 'open';
}

/** Rewards wait for a vote delegate, and this wallet can choose one on My governance. */
const chooseDelegate = computed(() => staking.value?.kind === 'locked' && featureFlagsStore.isGovernanceEnabled()
  && networks.resolveGovernanceSupport(wallet.value?.chain, wallet.value?.network));

/** Something to collect or settle now: the card stands out and gets the page's bright button. */
function isWaiting(p: EarnProduct): boolean {
  if (p.id === 'staking' && chooseDelegate.value) return true;
  return notices.value[p.id]?.ready === true || (isDropsOpen(p) && dropsStatus.value === 'ready');
}

function actionLabel(p: EarnProduct): string {
  if (p.id === 'staking' && chooseDelegate.value) return t('staking.voteSet');
  if (p.id === 'staking' && staking.value?.kind === 'withdraw') return t('staking.withdraw');
  if (p.id === 'cashback' && cashback.value.length > 0) return t('earn.drops.claim');
  if (isDropsOpen(p) && dropsStatus.value === 'ready') return t('earn.drops.claim');
  return t('earn.hub.open', { name: nameOf(p) });
}

/** Only the fixed partner URLs from `earnProducts` reach `window.open`, so there is nothing to inject. */
function act(p: EarnProduct): void {
  if (p.id === 'staking' && chooseDelegate.value) emit('navigate', '/governance/me');
  else if (p.state.kind === 'open') emit('open', p.state.tab);
  else if (p.state.kind === 'route') emit('navigate', p.state.path);
  else if (p.state.kind === 'external') window.open(p.state.url, '_blank', 'noopener,noreferrer');
}

function visited(): void {
  markSeen();
  refreshIfOld();
}
onMounted(visited);
// The dashboard keeps the page alive: coming back to it is a visit too.
onActivated(visited);
</script>

<style lang="scss" scoped>
.earn-hub {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--g-s-4);
}
.earn-hub > header {
  text-align: center;
}
.earn-hub__subtitle {
  margin: var(--g-s-1) 0 0;
  text-wrap: balance;
}
/* Three across on the dashboard, so six products take two rows; one across in the side panel. */
.earn-hub__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 264px), 1fr));
  gap: var(--g-s-3);
  width: 100%;
  max-width: 1080px;
}
.earn-hub__card {
  @include g-glass-panel(false);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
/* A network with one product: a card, not a banner. */
.earn-hub__card:only-child {
  justify-self: center;
  width: 100%;
  max-width: 420px;
}
.earn-hub__card--waiting {
  border-color: color-mix(in srgb, var(--g-accent) 45%, transparent);
}
.earn-hub__card--off .earn-hub__logo {
  opacity: 0.6;
}
.earn-hub__top {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
}
/* A logo tile, a control-sized solid so every partner's mark reads on the same ground. */
.earn-hub__logo {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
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
.earn-hub__heading {
  flex: 1;
  min-width: 0;
}
.earn-hub__title {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}
.earn-hub__name {
  margin: 0;
}
.earn-hub__chip {
  flex: none;
  padding: 2px var(--g-s-2);
  white-space: nowrap;
  border-radius: var(--g-r-pill);
  border: 1px solid color-mix(in srgb, var(--g-accent) 40%, transparent);
  color: var(--g-accent);
}
.earn-hub__body {
  flex: 1;
  margin: 0;
}
/* The button drops under a long notice instead of squeezing it. */
.earn-hub__foot {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--g-s-2);
  min-height: 40px;
}
.earn-hub__claimable {
  display: flex;
  flex: 1 1 104px;
  flex-direction: column;
  align-self: center;
  min-width: 0;
}
.earn-hub__claimable-amount {
  overflow-wrap: anywhere;
}
.earn-hub__open {
  flex: none;
  margin-inline-start: auto;
}
.earn-hub__soon {
  margin-inline-start: auto;
  color: var(--g-text-3);
}
</style>
