<template>
  <div class="network-selector">
    <!-- Blockchain family -->
    <div class="t-label mb-2">{{ $t('welcome.blockchain') }}</div>
    <div class="chain-row" :class="{ 'mb-3': devMode }">
      <button
        v-for="fam in families"
        :key="fam.name"
        type="button"
        class="chain-tile glass-tier"
        :class="{ 'chain-tile--active': fam.name === activeFamily, 'chain-tile--disabled': !isFamilySelectable(fam) }"
        :disabled="!isFamilySelectable(fam)"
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

    <!-- Network within the chosen family — dev only -->
    <template v-if="devMode">
      <div class="t-label mb-2">{{ $t('common.network') }}</div>
      <div class="net-row">
        <button
          v-for="net in activeNets"
          :key="net.blockchain + net.network"
          type="button"
          class="net-pill glass-tier t-body-sm"
          :class="{ 'net-pill--active': isNetActive(net), 'net-pill--disabled': isComingSoon(net) }"
          :disabled="isComingSoon(net)"
          :title="isReadOnly(net) ? $t('midnight.readOnly.label') : undefined"
          :aria-describedby="isReadOnly(net) && isNetActive(net) ? 'network-read-only-note' : undefined"
          @click="selectNet(net)"
        >
          <v-icon v-if="isReadOnly(net)" size="14" class="net-pill__read-only" aria-hidden="true">mdi-eye-outline</v-icon>
          {{ optionLabel(net) }}
        </button>
      </div>
      <!-- A network GeroWallet can only read for now (Midnight Preview): said
           before a wallet is made on it (writesSupported, midnightConfig.ts). -->
      <p v-if="activeReadOnly" id="network-read-only-note" class="net-note t-caption" data-test="network-read-only">
        {{ $t('midnight.readOnly.label') }}
      </p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import networks, { NetworkInfo } from '@/utils/networks';
import { updateVuetifyTheme } from '@/plugins/vuetify';
import { chainAvailable, networkAvailable } from '@/shared/utils/walletAvailability';
import { Blockchain } from '@/models/types';
import { isMidnightReadOnlyNetwork } from '@/chains/midnight/midnightConfig';

interface Family {
  name: string;
  icon: string;
  nets: NetworkInfo[];
  comingSoon: boolean;
}

const props = defineProps<{ network: NetworkInfo; devMode?: boolean }>();
const emit = defineEmits<{ (e: 'change', n: NetworkInfo): void }>();

// One family per blockchain. The blockchain enum values are already display
// names (e.g. "Cardano", "Bitcoin", "Midnight").
const familyName = (blockchain: string): string => blockchain;

// A network that is shown but cannot be picked. Bitcoin and Solana Mainnet ship `comingSoon` in
// networks.ts; the isBitcoinMainnetEnabled / isSolanaMainnetEnabled flags (gero-sync) lift that
// without a release.
const isComingSoon = (n: NetworkInfo): boolean => !networkAvailable(n);

const families = computed<Family[]>(() => {
  const order: string[] = [];
  const map = new Map<string, Family>();
  for (const n of networks.networks) {
    // Solana is not announced: while isSolanaEnabled is off it has no tile at all.
    if (n.blockchain === Blockchain.SOLANA && !chainAvailable(n.blockchain)) continue;
    const name = familyName(n.blockchain);
    if (!map.has(name)) {
      map.set(name, { name, icon: n.icon, nets: [], comingSoon: true });
      order.push(name);
    }
    const fam = map.get(name)!;
    fam.nets.push(n);
    if (!isComingSoon(n)) fam.comingSoon = false;
  }
  return order.map(k => map.get(k)!);
});

const activeFamily = computed<string>(() => familyName(props.network?.blockchain || ''));
const activeNets = computed<NetworkInfo[]>(() => families.value.find(f => f.name === activeFamily.value)?.nets || []);

const famHasLiveMainnet = (fam: Family): boolean => fam.nets.some(n => n.network === 'Mainnet' && !isComingSoon(n));
const currentIsTestnet = computed<boolean>(() => !!props.network && props.network.network !== 'Mainnet');

// Without dev mode a chain is only pickable if it has a live mainnet (a chain
// like Bitcoin that's testnet-only is hidden from regular users). With dev mode
// any chain that has at least one live network is pickable.
const isFamilySelectable = (fam: Family): boolean => {
  // Bitcoin is gated behind the isBitcoinEnabled flag (gero-sync). While off it
  // stays a disabled "Soon" tile regardless of its net defs — this is the release
  // gate that replaces the old hardcoded hide in networks.ts.
  if (!chainAvailable(fam.name)) return false;
  return props.devMode ? !fam.comingSoon : famHasLiveMainnet(fam);
};

const isNetActive = (net: NetworkInfo): boolean =>
  props.network?.blockchain === net.blockchain && props.network?.network === net.network;

/** A Midnight network GeroWallet can only read for now (its sends and registrations are held). */
const isReadOnly = (net: NetworkInfo | undefined): boolean =>
  net?.blockchain === Blockchain.MIDNIGHT && isMidnightReadOnlyNetwork(net.network);
const activeReadOnly = computed<boolean>(() => isReadOnly(props.network));

// Strip the family prefix so labels stay short: "Cardano Mainnet" -> "Mainnet".
const optionLabel = (net: NetworkInfo): string => {
  const fam = familyName(net.blockchain);
  return net.title.startsWith(fam + ' ') ? net.title.slice(fam.length + 1) : (net.title || net.network);
};

const commit = (net: NetworkInfo): void => {
  updateVuetifyTheme(net.blockchain);
  emit('change', net);
};

const selectFamily = (fam: Family): void => {
  if (!isFamilySelectable(fam)) return;
  if (fam.name === activeFamily.value) return;
  const liveMainnet = fam.nets.find(n => n.network === 'Mainnet' && !isComingSoon(n));
  const def = liveMainnet || fam.nets.find(n => !isComingSoon(n)) || fam.nets[0];
  if (def) commit(def);
};

const selectNet = (net: NetworkInfo): void => {
  if (isComingSoon(net)) return;
  commit(net);
};

// With dev mode off no testnet may stay selected: the pills that would show it are hidden.
// That holds when it is turned off, and when the step opens on a testnet (hovering a wallet
// in the sign-in list previews its network). A chain with no live mainnet falls back to Cardano.
const leaveTestnet = (): void => {
  if (props.devMode || !currentIsTestnet.value) return;
  const fam = families.value.find(f => f.name === activeFamily.value);
  const main = fam?.nets.find(n => n.network === 'Mainnet' && !isComingSoon(n));
  commit(main || networks.networks[0]);
};
watch(() => props.devMode, leaveTestnet);
onMounted(leaveTestnet);
</script>

<style scoped lang="scss">
// The chain tiles and network pills are choices nested in the onboarding
// panel: the glass-tier material with its hover lift and selected tint (the
// selected edge is --g-accent, which the welcome screen points at the chosen
// chain), shaped as pills. Type comes from the ramp classes in the markup.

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
  padding: var(--g-s-2) var(--g-s-4) var(--g-s-2) var(--g-s-3);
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

/* ── Network pills (dev mode) ─────────────────────── */
.net-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}

.net-pill {
  padding: var(--g-s-2) var(--g-s-4);
  border-radius: var(--g-r-pill);
  font-weight: 500;
  cursor: pointer;
  transition: color var(--g-dur-fast) var(--g-ease), background-color var(--g-dur-fast) var(--g-ease), border-color var(--g-dur-fast) var(--g-ease), opacity var(--g-dur-fast) var(--g-ease);

  &:hover:not(.net-pill--disabled) {
    @include g-glass-tier-hover;
    color: var(--g-text-1);
  }

  &--active,
  &--active:hover:not(.net-pill--disabled) {
    @include g-glass-tier-active;
    color: var(--g-text-1);
  }

  &--disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}

.net-pill__read-only {
  margin-right: var(--g-s-1);
  vertical-align: -2px;
}

.net-note {
  margin: var(--g-s-2) 0 0;
  color: var(--g-text-2);
}
</style>
