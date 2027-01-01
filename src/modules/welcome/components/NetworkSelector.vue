<template>
  <div class="network-selector">
    <!-- Blockchain family -->
    <div class="start-choice">
      <div class="t-label start-choice__label">{{ $t('welcome.blockchain') }}</div>
      <div class="chain-row">
        <button
          v-for="fam in families"
          :key="fam.name"
          type="button"
          class="chain-tile glass-tier"
          :class="{ 'chain-tile--active': fam.name === activeFamily, 'chain-tile--disabled': !isFamilySelectable(fam) }"
          :disabled="!isFamilySelectable(fam)"
          :aria-pressed="fam.name === activeFamily ? 'true' : 'false'"
          @click="selectFamily(fam)"
        >
          <v-avatar size="26" class="chain-tile__icon">
            <v-img :src="fam.icon" ></v-img>
          </v-avatar>
          <span class="chain-tile__label t-body">{{ fam.name }}</span>
          <span v-if="!isFamilySelectable(fam)" class="chain-tile__ribbon">
            <span class="chain-tile__fold"><span /></span>
            <span class="chain-tile__face"><span>{{ $t('welcome.soon') }}</span></span>
          </span>
        </button>
      </div>
    </div>

    <!-- Mainnet or Testnet is always in view, so nobody has to find a switch first. Testnet
         opens on one that works; the others of the chain sit beside it. -->
    <div class="start-choice">
      <div class="t-label start-choice__label">{{ $t('common.network') }}</div>
      <div class="start-choice__body">
        <div class="net-row">
          <GSegmented
            class="net-kind"
            :model-value="kind"
            :options="kinds"
            :ariaLabel="$t('common.network')"
            @update:model-value="selectKind"
          />
          <div v-if="kind === 'testnet' && offered(network)" class="net-names" role="group" :aria-label="$t('dev.testnet')">
            <template v-if="testnets.length > 1">
              <button
                v-for="net in testnets"
                :key="net.network"
                type="button"
                class="net-pill glass-tier t-body-sm"
                :class="{ 'net-pill--active': isNetActive(net) }"
                :aria-pressed="isNetActive(net) ? 'true' : 'false'"
                :title="isReadOnlyNetwork(net) ? $t('midnight.readOnly.label') : undefined"
                @click="commit(net)"
              >
                <v-icon v-if="isReadOnlyNetwork(net)" size="14" class="net-pill__read-only" aria-hidden="true">mdi-eye-outline</v-icon>
                {{ optionLabel(net) }}
              </button>
            </template>
            <!-- One testnet: named, with nothing to choose. -->
            <span v-else class="net-single t-body-sm">{{ optionLabel(network) }}</span>
          </div>
        </div>
        <!-- Always one line of text here, so choosing a network never moves what is below. -->
        <p class="net-note t-caption" aria-live="polite" data-test="network-note">{{ $t(noteKey) }}</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import networks, { NetworkInfo } from '@/utils/networks';
import { updateVuetifyTheme } from '@/plugins/vuetify';
import { chainAvailable } from '@/shared/utils/walletAvailability';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { useTranslation } from '@/shared/composables/useTranslation';
import GSegmented from '@/shared/components/GSegmented/GSegmented.vue';
import { Blockchain, Network } from '@/models/types';
import { isReadOnlyNetwork, isTestnet, mainnetOf, mainnetOrDefault, testnetFor, testnetsOf } from '@/modules/welcome/networkChoice';

type Kind = 'mainnet' | 'testnet';

interface Family {
  name: string;
  icon: string;
}

const props = defineProps<{ network: NetworkInfo; devMode?: boolean; importOnly?: boolean }>();
const emit = defineEmits<{ (e: 'change', n: NetworkInfo): void }>();
const { t } = useTranslation();

// One family per blockchain. The blockchain enum values are already display
// names (e.g. "Cardano", "Bitcoin", "Midnight").
const offered = (net: NetworkInfo): boolean =>
  net.network !== Network.MUSASHI || (!!props.devMode && !props.importOnly);
const families = computed<Family[]>(() => {
  const byName = new Map<string, Family>();
  for (const n of networks.networks) {
    if (!offered(n)) continue;
    // Solana is not announced: while isSolanaEnabled is off it has no tile at all.
    if (n.blockchain === Blockchain.SOLANA && !chainAvailable(n.blockchain)) continue;
    if (!byName.has(n.blockchain)) byName.set(n.blockchain, { name: n.blockchain, icon: n.icon });
  }
  return [...byName.values()];
});

const activeFamily = computed<string>(() => props.network?.blockchain || '');

// Mainnet or Testnet is read off the chosen network, never kept beside it, so the two
// cannot disagree.
const kind = computed<Kind>(() => (isTestnet(props.network) ? 'testnet' : 'mainnet'));
const kinds = computed(() => [
  { value: 'mainnet' as const, label: t('dev.mainnet'), dataTest: 'network-mainnet' },
  { value: 'testnet' as const, label: t('dev.testnet'), dataTest: 'network-testnet', disabled: !testnetFor(activeFamily.value) },
]);
const testnets = computed<NetworkInfo[]>(() => testnetsOf(activeFamily.value).filter(offered));

// The testnet last looked at, by name: another chain, or coming back from Mainnet, opens on
// the same one where it can.
const lastTestnet = ref<string | undefined>(undefined);
watch(() => props.network, (net) => { if (isTestnet(net)) lastTestnet.value = net.network; }, { immediate: true });

// A chain is pickable when it has a live network of the chosen kind: Solana Mainnet ships
// `comingSoon` (networks.ts) until its mainnet flag lifts it, so on Mainnet that tile says
// "Soon" while on Testnet it opens.
const networkForChain = (chain: string): NetworkInfo | undefined =>
  (kind.value === 'testnet' ? testnetFor(chain, lastTestnet.value) : mainnetOf(chain));
const isFamilySelectable = (fam: Family): boolean => !!networkForChain(fam.name);

const isNetActive = (net: NetworkInfo): boolean =>
  props.network?.blockchain === net.blockchain && props.network?.network === net.network;

/** What the chosen network is for. A network GeroWallet can only read says so before a wallet is made on it. */
const noteKey = computed<string>(() => {
  if (activeFamily.value === Blockchain.BITCOIN && featureFlagsStore.isBitcoinUnderMaintenance()) return 'bitcoin.maintenance.setupNote';
  if (kind.value === 'mainnet') return 'welcome.networkNoteMainnet';
  if (isReadOnlyNetwork(props.network)) return 'midnight.readOnly.label';
  return props.network.testnetNote ?? 'welcome.networkNoteTestnet';
});

// Strip the family prefix so labels stay short: "Cardano Preprod" -> "Preprod".
const optionLabel = (net: NetworkInfo): string => (
  net.title.startsWith(net.blockchain + ' ') ? net.title.slice(net.blockchain.length + 1) : (net.title || net.network)
);

const commit = (net: NetworkInfo): void => {
  if (!offered(net) || isNetActive(net)) return;
  updateVuetifyTheme(net.blockchain);
  emit('change', net);
};

const selectFamily = (fam: Family): void => {
  const net = networkForChain(fam.name);
  if (net && fam.name !== activeFamily.value) commit(net);
};

const selectKind = (next: Kind): void => {
  // A chain with no live mainnet leaves Testnet for the default network.
  const net = next === 'testnet' ? testnetFor(activeFamily.value, lastTestnet.value) : mainnetOrDefault(activeFamily.value);
  if (net) commit(net);
};
</script>

<style scoped lang="scss">
// The chain tiles and network pills are choices nested in the onboarding
// panel: the glass-tier material with its hover lift and selected tint (the
// selected edge is --g-accent, which the welcome screen points at the chosen
// chain), shaped as pills. Type comes from the ramp classes in the markup.
// `start-choice` (a label and its controls) is laid out by WalletOnboarding.vue, with the
// method choice below it.

/* ── Chain tiles ──────────────────────────────────── */
.chain-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}

.chain-tile {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  padding: var(--start-tile-pad, var(--g-s-2)) var(--g-s-4) var(--start-tile-pad, var(--g-s-2)) var(--g-s-3);
  border-radius: var(--g-r-pill);
  cursor: pointer;
  transition: border-color var(--g-dur-fast) var(--g-ease), background-color var(--g-dur-fast) var(--g-ease);

  &:hover:not(.chain-tile--disabled) { @include g-glass-tier-hover; }

  &--active,
  &--active:hover:not(.chain-tile--disabled) { @include g-glass-tier-active; }

  &--disabled {
    padding-right: calc(var(--g-s-6) + var(--g-s-2));
    cursor: not-allowed;
  }

  &--disabled &__label {
    color: var(--g-text-3);
  }

  &--disabled &__icon {
    opacity: 0.45;
  }

  &__label {
    color: var(--g-text-1);
    font-weight: 500;
  }
}

/* Corner ribbon "Soon" on a chain that can't be picked yet, like the
   dashboard's disabled-swap ribbon. Its text is the tile's own, so a disabled
   tile also says why to assistive tech. The strip is --g-ribbon, the red it
   had before the restyle (11px text reads at 5.8:1 on it).
   Two copies of one strip: the face is cut to the tile's pill, so the strip
   follows the rounded end instead of poking out past it; the fold, in a darker
   shade, is cut to the pill grown by 3px, so it only shows past the tile's
   edge at each end, as the ribbon folding over it. The strip crosses the
   rounded end far enough in for the longest translation in capitals
   ("PRONTO") to fit, and the disabled tile's wider end padding keeps the chain
   name clear of it. */
.chain-tile__ribbon {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.chain-tile__face,
.chain-tile__fold {
  position: absolute;
  inset: 0;

  span {
    position: absolute;
    top: 12px;
    right: -12px;
    display: block;
    width: 76px;
    height: 15px;
    transform: rotate(45deg);
  }
}

.chain-tile__face {
  clip-path: inset(0 round var(--g-r-pill));

  span {
    background-color: var(--g-ribbon);
    color: var(--g-text-1);
    font-size: 11px;
    font-weight: 700;
    line-height: 15px;
    text-align: center;
    text-transform: uppercase;
  }
}

.chain-tile__fold {
  clip-path: inset(-3px round var(--g-r-pill));

  span { background-color: color-mix(in srgb, var(--g-ribbon) 73%, var(--g-canvas)); }
}

/* ── Network: Mainnet or Testnet, then the testnets ─── */
.net-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-2) var(--g-s-3);
}

.net-names {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-height: 32px;
  padding-left: var(--g-s-3);
  border-left: 1px solid var(--g-hairline-3);
}

.net-pill {
  height: 32px;
  padding: 0 var(--g-s-3);
  border-radius: var(--g-r-pill);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--g-dur-fast) var(--g-ease), background-color var(--g-dur-fast) var(--g-ease), border-color var(--g-dur-fast) var(--g-ease);

  &:hover {
    @include g-glass-tier-hover;
    color: var(--g-text-1);
  }

  &--active,
  &--active:hover {
    @include g-glass-tier-active;
    color: var(--g-text-1);
  }
}

.net-pill__read-only {
  margin-right: var(--g-s-1);
  vertical-align: -2px;
}

.net-single {
  color: var(--g-text-1);
  font-weight: 500;
}

.net-note {
  margin: var(--start-note-gap, var(--g-s-2)) 0 0;
  color: var(--g-text-2);
}

/* Less padding on a narrow card, so four chains, or two testnets, still share a line. */
@container start (max-width: 560px) {
  .chain-tile:not(.chain-tile--disabled) { padding-inline: var(--g-s-2) var(--g-s-3); }
  .chain-row { gap: var(--g-s-1); }
  .net-row { column-gap: var(--g-s-2); }
  .net-names {
    gap: var(--g-s-1);
    padding-left: var(--g-s-2);
  }
  .net-pill { padding-inline: var(--g-s-2); }
}

/* Narrow: the testnets go on a line of their own, and their place is kept while Mainnet is
   chosen, so the methods below still do not move. */
@container start (max-width: 400px) {
  .start-choice__body { min-height: 116px; }
  .net-names {
    padding-left: 0;
    border-left: 0;
  }
}
</style>
