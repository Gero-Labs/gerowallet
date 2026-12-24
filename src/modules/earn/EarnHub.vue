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
        :class="{ 'earn-hub__card--off': p.state.kind === 'comingSoon', 'earn-hub__card--waiting': notices[p.id]?.waiting }"
        :data-test="`earn-hub-${p.id}`"
      >
        <div class="earn-hub__top">
          <div class="earn-hub__logo">
            <v-icon v-if="ICONS[p.id]" size="22" color="var(--g-accent)" aria-hidden="true">{{ ICONS[p.id] }}</v-icon>
            <img v-else :src="LOGOS[p.id]" :alt="$t('earn.hub.logoAlt', { name: nameOf(p) })" />
          </div>
          <div class="earn-hub__heading">
            <div class="earn-hub__title">
              <h3 class="t-body-lg earn-hub__name">
                <template v-if="p.state.kind === 'comingSoon'">{{ nameOf(p) }}</template>
                <!-- One real button whose hit area is the whole card, so the card opens by mouse, touch and keyboard. -->
                <button
                  v-else
                  type="button"
                  class="earn-hub__link"
                  :aria-label="$t('earn.hub.open', { name: nameOf(p) })"
                  :title="p.state.kind === 'external' ? $t('earn.hub.external', { site: p.state.site }) : undefined"
                  :data-test="`earn-hub-open-${p.id}`"
                  @click="act(p)"
                >
                  {{ nameOf(p) }}
                </button>
              </h3>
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
          <span v-if="p.state.kind === 'comingSoon'" class="t-caption">{{ $t('earn.hub.comingSoon') }}</span>
          <v-icon v-else class="earn-hub__arrow" size="20" aria-hidden="true">
            {{ p.state.kind === 'external' ? 'mdi-open-in-new' : 'mdi-chevron-right' }}
          </v-icon>
        </div>

        <!-- What is waiting takes the description's place: a wallet that earns here knows what the product is. -->
        <div v-if="notices[p.id]?.waiting" class="glass-tier earn-hub__waiting" aria-live="polite" :data-test="`earn-hub-notice-${p.id}`">
          <div class="earn-hub__amounts">
            <span class="t-caption">{{ notices[p.id].label }}</span>
            <span v-for="amount in notices[p.id].amounts" :key="amount" class="t-title g-num earn-hub__amount">{{ amount }}</span>
          </div>
          <GButton
            v-if="notices[p.id].action"
            class="earn-hub__action"
            tier="tertiary"
            compact
            :loading="p.id === 'staking' && withdrawing"
            :data-test="`earn-hub-action-${p.id}`"
            @click="notices[p.id].action.run()"
          >
            {{ notices[p.id].action.label }}
          </GButton>
        </div>
        <template v-else>
          <p class="t-body-sm earn-hub__body">{{ $t(`earn.hub.${p.id}.body`) }}</p>
          <span v-if="notices[p.id]" class="t-caption" aria-live="polite" :data-test="`earn-hub-notice-${p.id}`">{{ notices[p.id].label }}</span>
        </template>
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

/** `withdrawing`: the host is preparing the withdrawal. */
defineProps<{ withdrawing?: boolean }>();
/**
 * `open`: a screen of the Earn page. `navigate`: another page. `withdraw`: the staking rewards.
 * The host (dashboard or side panel) does it.
 */
const emit = defineEmits<{ open: [tab: EarnTab]; navigate: [path: string]; withdraw: [] }>();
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

/** `waiting`: something to collect, shown as a panel with its button. Without it the label is a line under the description. */
interface Notice { label: string; amounts: string[]; waiting: boolean; action?: { label: string; run: () => void } }

/** Rewards wait for a vote delegate, and this wallet can choose one on My governance. */
const canChooseDelegate = computed(() => featureFlagsStore.isGovernanceEnabled()
  && networks.resolveGovernanceSupport(wallet.value?.chain, wallet.value?.network));

function stakingNotice(): Notice | undefined {
  const action = staking.value;
  if (!action) return undefined;
  if (action.kind === 'start') return { label: t('earn.hub.staking.start'), amounts: [], waiting: false };
  const name = networks.resolveCurrencySymbol(wallet.value?.chain, wallet.value?.network);
  const amounts = [t('earn.drops.amount', { amount: formatLovelaceAsAda2(action.lovelace), name })];
  if (action.kind === 'withdraw') {
    return { label: t('earn.hub.staking.ready'), amounts, waiting: true, action: { label: t('staking.withdraw'), run: () => emit('withdraw') } };
  }
  return {
    label: t('earn.hub.staking.locked'),
    amounts,
    waiting: true,
    action: canChooseDelegate.value ? { label: t('staking.voteSet'), run: () => emit('navigate', '/governance/me') } : undefined,
  };
}

/** These are claimed on the product's own screen, so the button goes where the card does. */
const claimOn = (p: EarnProduct) => ({ label: t('earn.drops.claim'), run: () => act(p) });

function dropsNotice(p: EarnProduct): Notice | undefined {
  if (!isDropsOpen(p) || dropsStatus.value === 'off' || dropsStatus.value === 'loading') return undefined;
  if (dropsStatus.value !== 'ready') {
    return { label: t(dropsStatus.value === 'none' ? 'earn.drops.empty' : 'earn.hub.drops.unknown'), amounts: [], waiting: false };
  }
  return {
    label: t('earn.hub.drops.ready'),
    amounts: dropsRows.value.map((row) => t('earn.drops.amount', { amount: row.amount, name: row.name })),
    waiting: true,
    action: claimOn(p),
  };
}

const notices = computed<Partial<Record<EarnProductId, Notice>>>(() => {
  const list: Partial<Record<EarnProductId, Notice>> = {};
  for (const p of products.value) {
    if (p.id === 'staking') list.staking = stakingNotice();
    else if (p.id === 'drops') list.drops = dropsNotice(p);
    else if (p.id === 'cashback' && cashback.value.length > 0) {
      const amounts = cashback.value.map((c) => t('earn.drops.amount', { amount: formatTokenQuantity(c.amount, 6), name: c.symbol }));
      list.cashback = { label: t('earn.hub.drops.ready'), amounts, waiting: true, action: claimOn(p) };
    } else if (p.id === 'realfi' && realFiReady.value) {
      list.realfi = { label: t('realfi.claim.title'), amounts: [], waiting: true, action: claimOn(p) };
    }
  }
  return list;
});

function nameOf(p: EarnProduct): string {
  return p.nameKey ? t(p.nameKey) : p.name ?? '';
}

function isDropsOpen(p: EarnProduct): boolean {
  return p.id === 'drops' && p.state.kind === 'open';
}

/** Only the fixed partner URLs from `earnProducts` reach `window.open`, so there is nothing to inject. */
function act(p: EarnProduct): void {
  if (p.state.kind === 'open') emit('open', p.state.tab);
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
  position: relative;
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
.earn-hub__card:not(.earn-hub__card--off) {
  transition: border-color var(--g-dur-fast) var(--g-ease);
}
.earn-hub__card:not(.earn-hub__card--off):is(:hover, :focus-within) {
  border-color: color-mix(in srgb, var(--g-accent) 45%, transparent);
}
.earn-hub__card:not(.earn-hub__card--off):hover .earn-hub__arrow {
  color: var(--g-text-1);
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
.earn-hub__link {
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.earn-hub__link::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
}
.earn-hub__arrow {
  flex: none;
  color: var(--g-text-3);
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
/* The amount and its button; the button drops under a long label instead of squeezing it. */
.earn-hub__waiting {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-1) var(--g-s-2);
  padding: var(--g-s-2) var(--g-s-3);
}
.earn-hub__amounts {
  display: flex;
  flex: 1 1 120px;
  flex-direction: column;
  min-width: 0;
}
.earn-hub__amount {
  overflow-wrap: anywhere;
}
/* Above the card's own hit area. The negative end margin takes back part of the text button's own side
   padding, so its label sits near the panel's edge: keep it no larger than the panel's side padding. */
.earn-hub__action {
  position: relative;
  z-index: 1;
  flex: none;
  margin-inline: auto calc(-1 * var(--g-s-2));
}
</style>
