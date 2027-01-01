<template>
  <div class="step-start">
    <div class="step-choices">
    <!-- Imports add every wallet in the file on the network recorded with it, whatever is chosen
         below, so they sit apart from the chain and method choice as one compact row. -->
    <div v-if="!watchOnly && !walletStore.isLocked" class="import-row">
      <span class="t-label">{{ $t('walletImport.importRow') }}</span>
      <div class="import-row__actions">
        <GButton tier="tertiary" compact class="gero-archive" @click="openArchive(false)">
          <v-icon start size="18" aria-hidden="true">mdi-file-lock-outline</v-icon>{{ $t('walletImport.fromGero') }}
        </GButton>
        <!-- Import from other wallets ships behind isEternlImportEnabled (off until the flag service says true). -->
        <GButton v-if="eternlImportVisible" tier="tertiary" compact class="other-wallets" @click="openSources">
          <v-icon start size="18" aria-hidden="true">mdi-swap-horizontal</v-icon>{{ $t('walletImport.fromOther') }}
        </GButton>
      </div>
    </div>
    <p v-if="interrupted" class="t-body-sm mb-3" role="status">{{ $t('walletImport.interrupted') }}</p>
    <ImportSourceDialog v-if="showSources && !walletStore.isLocked" @close="showSources = false" @choose="openArchive(true)" />
    <WalletRestoreDialog v-if="showArchive && !walletStore.isLocked"
      :eternl="archiveFromEternl" @close="closeArchive" @pair="pairFromArchive"
      @done="closeArchive(); $emit('exit-import')" />
    <!-- ── Network (two-step: blockchain → network) ────────── -->
    <NetworkSelector :network="localNetwork" :dev-mode="devMode" :import-only="importOnly" @change="onNetworkChange" />

    <!-- ── Method (selectable cards, two to a row) ─────────── -->
    <div v-if="!watchOnly" class="start-choice">
    <div class="t-label start-choice__label">{{ $t('welcome.onboardingStepMethod') }}</div>
    <div class="method-list">
      <button
        type="button"
        class="method-card glass-tier"
        v-if="!importOnly"
        :class="{ 'method-card--active': selectedMethod === 'create' }"
        @click="selectedMethod = 'create'"
      >
        <span class="method-card__icon"><span class="method-card__glyph" :style="glyphStyle(walletSvg)" /></span>
        <span class="method-card__text">
          <span class="method-card__title t-body-lg">{{ $t('welcome.createWallet') }}</span>
          <span class="method-card__desc t-body-sm">{{ $t('welcome.createWalletDescription') }}</span>
        </span>
      </button>

      <button
        type="button"
        class="method-card glass-tier"
        :class="{ 'method-card--active': selectedMethod === 'restore' }"
        @click="selectedMethod = 'restore'"
      >
        <span class="method-card__icon"><span class="method-card__glyph" :style="glyphStyle(keyGeroSvg)" /></span>
        <span class="method-card__text">
          <span class="method-card__title t-body-lg">{{ $t('welcome.restoreWallet') }}</span>
          <span class="method-card__desc t-body-sm">{{ $t('welcome.restoreWalletDescription') }}</span>
        </span>
      </button>

      <button
        type="button"
        class="method-card glass-tier"
        :class="{ 'method-card--active': selectedMethod === 'pair', 'method-card--disabled': !pairSupported }"
        :disabled="!pairSupported"
        :title="pairSupported ? undefined : pairDescription"
        @click="selectedMethod = 'pair'"
      >
        <span class="method-card__icon"><span class="method-card__glyph" :style="glyphStyle(pairSvg)" /></span>
        <span class="method-card__text">
          <span class="method-card__title t-body-lg">{{ $t('welcome.pairHardwareWallet') }}</span>
          <span class="method-card__desc t-body-sm">{{ pairDescription }}</span>
        </span>
      </button>

      <button
        v-if="googleWalletVisible"
        type="button"
        class="method-card glass-tier"
        :class="{ 'method-card--active': selectedMethod === 'google', 'method-card--disabled': !googleWalletSupported }"
        :disabled="!googleWalletSupported"
        :title="googleWalletSupported ? undefined : $t('welcome.googleWalletNotSupportedOnNetwork')"
        @click="selectedMethod = 'google'"
      >
        <span class="method-card__icon"><span class="method-card__glyph" :style="glyphStyle(googleGlyph)" /></span>
        <span class="method-card__text">
          <span class="method-card__title t-body-lg">{{ $t('welcome.googleWalletMethod') }}</span>
          <span class="method-card__desc t-body-sm">
            {{ googleWalletSupported ? $t('welcome.googleWalletMethodDescription') : $t('welcome.googleWalletNotSupportedOnNetwork') }}
          </span>
        </span>
      </button>
    </div>
    </div>

    </div>

    <!-- Navigation, pinned to the bottom of the card -->
    <div class="onboarding-actions d-flex">
      <!-- On a narrow window the wallet list gives its place to this card (Welcome.vue), so the way back is here. -->
      <GButton v-if="importOnly || canCancel" tier="secondary" class="cancel-import" :class="{ 'cancel-import--narrow': !importOnly }" @click="$emit('exit-import')">{{ $t('common.cancel') }}</GButton>
      <!-- Dev builds only: watch a user-supplied address (read-only, no keys). It sits in the
           action row, so it never adds height to the choices above. -->
      <div v-if="watchVisible && !importOnly" class="watch-dev">
        <v-text-field
          v-model="watchAddress"
          density="compact"
          variant="outlined"
          hide-details
          :aria-label="$t('welcome.watchDevTitle')"
          :placeholder="$t('welcome.watchDevPlaceholder')"
          class="watch-dev__field"
        />
        <GButton
          tier="secondary"
          :loading="watchLoading"
          :disabled="!watchSubmittable"
          @click="onWatchSubmit()"
        >{{ $t('welcome.watchDevButton') }}</GButton>
      </div>
      <v-spacer />
      <GButton v-if="!watchOnly" tier="primary" :disabled="!selectedMethod" @click="onContinue()" class="step-next">{{ $t('common.continue') }}</GButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, getCurrentInstance, defineAsyncComponent } from 'vue';
import { walletStore } from '@/stores/walletStore';
import assets from '@/utils/assets';
import networks, { NetworkInfo } from '@/utils/networks';
import { Cardano } from '@cardano-sdk/core';
import { Blockchain, Network, Theme, WalletType } from '@/models/types';
import NetworkSelector from '@/modules/welcome/components/NetworkSelector.vue';
import featureFlagsStore from '@/stores/featureFlagsStore';
import GeroStore from '@/stores/geroStore';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { resolvedTheme } from '@/shared/appearance/useAppearance';
import { trackFunnel, trackNetworkChosen } from '@/services/usageCounters/trackFunnel';
import { isValidSolanaAddress } from '@/chains/solana/solanaKeyManager';

type Method = 'create' | 'restore' | 'pair' | 'google' | 'googleRestore';
// The funnel step each method starts; pairing counts once a device is picked (StepDevice).
const METHOD_STEP: Partial<Record<Method, 'create_started' | 'restore_started' | 'google_chosen'>> = {
  create: 'create_started', restore: 'restore_started', google: 'google_chosen', googleRestore: 'google_chosen',
};

const WalletRestoreDialog = defineAsyncComponent(() => import('@/modules/welcome/backup/WalletRestoreDialog.vue'));
const ImportSourceDialog = defineAsyncComponent(() => import('@/modules/welcome/backup/ImportSourceDialog.vue'));
const props = withDefaults(defineProps<{ network: NetworkInfo; devMode?: boolean; importOnly?: boolean; canCancel?: boolean }>(), {
  devMode: import.meta.env.DEV,
});
const localNetwork = ref<NetworkInfo>(props.network);
// The selector changes locally before onboarding acknowledges the new network.
// Keep imports and key creation disabled on both sides of a Musashi transition.
const selectedMusashi = computed(() => localNetwork.value?.network === Network.MUSASHI);
const activeMusashi = computed(() => props.network?.network === Network.MUSASHI);
const watchOnly = computed(() => selectedMusashi.value || activeMusashi.value);
const showArchive = ref(false);
const showSources = ref(false);
const archiveFromEternl = ref(false);
const eternlImportVisible = computed(() => !watchOnly.value && featureFlagsStore.isEternlImportEnabled());
watch(eternlImportVisible, visible => {
  if (!visible) showSources.value = false;
});
function openSources() {
  if (walletStore.isLocked || !eternlImportVisible.value) return;
  showSources.value = true;
}
/** Opens the import of a Gero backup, or (`eternl`) of an Eternl backup chosen under "From another wallet". */
function openArchive(eternl: boolean) {
  if (watchOnly.value || walletStore.isLocked || (eternl && !eternlImportVisible.value)) return;
  sessionStorage.removeItem(interruptionKey);
  interrupted.value = false;
  showSources.value = false;
  archiveFromEternl.value = eternl;
  showArchive.value = true;
}
function closeArchive() {
  showArchive.value = false;
}
// Retain only the notice across a lock redirect, never a file or wallet identifier.
const interruptionKey = 'gero.archiveInterrupted';
const interrupted = ref(sessionStorage.getItem(interruptionKey) === '1');
watch([() => walletStore.isLocked, () => walletStore.loggedWallet?.id], () => {
  if (showArchive.value) {
    interrupted.value = true;
    sessionStorage.setItem(interruptionKey, '1');
  }
  showArchive.value = false;
  showSources.value = false;
}, { flush: 'sync' });
const emit = defineEmits<{
  (e: 'exit-import'): void;
  (e: 'change', n: NetworkInfo): void;
  (e: 'select', method: Method): void;
}>();

const { t } = useTranslation();
// Keep in sync when the parent changes the network externally (e.g. hovering a
// wallet in the left list flows back down as a new prop).
watch(() => props.network, (n) => { localNetwork.value = n; });

const selectedMethod = ref<Method | null>(null);
watch(watchOnly, enabled => {
  if (enabled) {
    selectedMethod.value = null;
    showArchive.value = false;
    showSources.value = false;
  }
}, { flush: 'sync' });
const pairSupported = computed(() => !!localNetwork.value?.supportedHardware);
/** Also the card's title while it cannot be picked: a short window hides the descriptions. */
const pairDescription = computed(() => (pairSupported.value
  ? t('welcome.pairHardwareWalletDescription')
  : t('welcome.pairNotSupportedOnNetwork', { network: localNetwork.value?.title ?? '' })));

// Google wallet (MPC "Sign in with Google") — ships DARK behind a feature flag
// until audited, and only reconstructs a Cardano root key today (Plan D).
const googleWalletVisible = computed(() => featureFlagsStore.isGoogleWalletEnabled());
const googleWalletSupported = computed(() => localNetwork.value?.blockchain === Blockchain.CARDANO);

// Base icon shapes (recolored per network via CSS mask).
const walletSvg = assets.walletGeroSvg;
const keyGeroSvg = assets.keyGeroSvg;
const pairSvg = assets.pairGeroSvg;
const googleGlyph = assets.googleOutlineSvg; // outlined Google "G" — masked/tinted to match the other line glyphs

// On dark, method icons take the selected network's accent gradient (lighter -> base),
// matching the per-network logo gradients. Those stops are too pale to see on light, where
// every chain takes its accent.
const NET_GRADIENTS: Record<string, string> = {
  'Cardano': 'linear-gradient(160deg, #00eaef, #0ca3fb)',
  'Bitcoin': 'linear-gradient(160deg, #ffd279, #f7931a)',
};
const methodBg = computed(
  () => (resolvedTheme.value === 'dark' && NET_GRADIENTS[localNetwork.value?.blockchain || '']) || 'var(--g-accent)',
);
const glyphStyle = (url: string): Record<string, string> => ({
  '-webkit-mask-image': `url("${url}")`,
  'mask-image': `url("${url}")`,
  background: methodBg.value,
});

const onNetworkChange = (n: NetworkInfo): void => {
  localNetwork.value = n;
  emit('change', n);
  // Drop a stale Pair choice if the new network can't pair hardware.
  if (selectedMethod.value === 'pair' && !n.supportedHardware) {
    selectedMethod.value = null;
  }
  // Drop a stale Google wallet choice if the new network isn't Cardano.
  if ((selectedMethod.value === 'google' || selectedMethod.value === 'googleRestore') && n.blockchain !== Blockchain.CARDANO) {
    selectedMethod.value = null;
  }
};

const onContinue = (): void => {
  if (watchOnly.value || !selectedMethod.value) return;
  // The chain the user goes on with, kept default or picked: counted here, once, not on every pick.
  trackNetworkChosen(localNetwork.value?.blockchain);
  const funnelStep = METHOD_STEP[selectedMethod.value];
  if (funnelStep) trackFunnel({ type: funnelStep });
  emit('select', selectedMethod.value);
};

/** A backup listed a hardware wallet it could not add: leave the import and pair the device on that wallet's network. */
function pairFromArchive(network: NetworkInfo): void {
  closeArchive();
  if (walletStore.isLocked || !network.supportedHardware) return;
  onNetworkChange(network);
  selectedMethod.value = 'pair';
  onContinue();
}

// ── Dev-only watch wallet ────────────────────────────────────────────────
// Read-only wallet from a user-supplied base address — for inspecting what a
// user sees given their address. `import.meta.env.DEV` is baked at build
// time, so the whole block is compiled out of production builds.
// Cardano-family chains and Solana (where the address is the public key).
const vmProxy = getCurrentInstance()?.proxy;
const router = vmProxy?.$router;
const watchAddress = ref('');
watch(selectedMusashi, () => { watchAddress.value = ''; }, { flush: 'sync' });
const watchLoading = ref(false);
const watchVisible = computed(
  () =>
    import.meta.env.DEV &&
    !!props.devMode &&
    !props.importOnly &&
    selectedMusashi.value === activeMusashi.value &&
    localNetwork.value?.blockchain !== Blockchain.BITCOIN &&
    localNetwork.value?.blockchain !== Blockchain.MIDNIGHT
);

// Musashi watches testnet base addresses. Solana watches require a valid Solana address.
const watchSubmittable = computed(() => {
  const address = watchAddress.value.trim();
  if (!address || !watchVisible.value) return false;
  if (!watchOnly.value) return localNetwork.value?.blockchain !== Blockchain.SOLANA || isValidSolanaAddress(address);
  try {
    const parsed = Cardano.Address.fromBech32(address);
    return parsed.getNetworkId() === Cardano.NetworkId.Testnet && !!parsed.asBase() && parsed.toBech32() === address;
  } catch {
    return false;
  }
});

const onWatchSubmit = async (): Promise<void> => {
  const address = watchAddress.value.trim();
  if (!watchSubmittable.value) return;
  const chain = localNetwork.value?.blockchain;
  // A Solana record's publicKey is its base58 address (walletBg reads baseAddress from it).
  const isSolana = chain === Blockchain.SOLANA;
  watchLoading.value = true;
  try {
    // Reuses the hardware-wallet persistence path — it stores the record
    // verbatim (type Watch, watchAddress carried, no key material).
    const wallet = await GeroStore.createNewHardwareWallet({
      name: `Watch ${address.slice(0, 14)}…`,
      type: WalletType.Watch,
      watchAddress: address,
      publicKey: isSolana ? address : '',
      theme: Theme.GERO,
      chain,
      network: localNetwork.value?.network,
      icon: networks.resolveIconColor(localNetwork.value?.blockchain || '', localNetwork.value?.network || ''),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- messaging envelope is untyped, same as the other onboarding steps
    const response: any = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.LOGIN,
      data: { wallet },
    });
    if (response && !response.error) {
      router?.push('/').catch(() => {});
    }
  } catch (e) {
    console.error('Watch wallet creation failed:', e);
  } finally {
    watchLoading.value = false;
  }
};
</script>

<style scoped lang="scss">
/* The choices, then the action row pinned to the bottom of the card. This step never
   scrolls. The --start-* values, and what they are on a short window, are set in one place:
   .onboarding-content--start in WalletOnboarding.vue. */
.step-start {
  container: start / inline-size;
}

.step-choices {
  flex: 1 0 auto;
  padding-bottom: var(--start-gap);
}

.step-start .onboarding-actions {
  align-items: center;
  padding-top: var(--start-gap);
  border-top: 1px solid var(--g-hairline-1);
}

.cancel-import--narrow { display: none; }
@media (max-width: 1023px) {
  .cancel-import--narrow { display: inline-grid; }
}

.import-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-1) var(--g-s-3);
  margin-bottom: var(--start-gap-tight);
}
.import-row__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.method-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  /* Equal rows, tall enough for two lines of description: "not supported on this network"
     is longer than the text it replaces, and must not push Continue down. */
  grid-auto-rows: minmax(var(--start-card-height), 1fr);
  gap: var(--start-gap-inner, var(--g-s-2));
}

/* An odd last method takes the whole row instead of leaving a hole beside it. */
.method-card:last-child:nth-child(odd) {
  grid-column: 1 / -1;
}

.method-card {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  width: 100%;
  text-align: left;
  padding: var(--start-card-pad, var(--g-s-2)) var(--g-s-4);
  cursor: pointer;
  transition: border-color var(--g-dur-fast) var(--g-ease), background-color var(--g-dur-fast) var(--g-ease);
}

/* A choice card nested in the onboarding panel: the glass-tier material, its
   hover lift and its selected tint, never an accent repaint. */
.method-card:hover:not(.method-card--disabled) {
  @include g-glass-tier-hover;
}

.method-card--active,
.method-card--active:hover:not(.method-card--disabled) {
  @include g-glass-tier-active;
}

.method-card--disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.method-card__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  min-width: 28px;
  height: 28px;
}

.method-card__glyph {
  display: block;
  width: 24px;
  height: 24px;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: contain;
  mask-size: contain;
}

.method-card__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* Type comes from the ramp classes in the markup; these rules only space. */
.method-card__title {
  line-height: 1.25;
}
@media (max-height: 519px), (max-height: 679px) and (max-width: 751px) {
  .method-card__title { font-size: 14px; }
}

/* "Beta" beside a card's title: quiet, and its own element so no translation is joined. */
.method-card__desc {
  display: var(--start-desc);
  margin-top: 2px;
  line-height: 1.35;
}

/* A narrow card, and then one with room for the names only. */
@container start (max-width: 560px) {
  .method-card {
    gap: var(--g-s-2);
    padding-inline: var(--g-s-3);
  }
}
@container start (max-width: 400px) {
  .method-list { grid-auto-rows: minmax(56px, 1fr); }
  .method-card__icon,
  .method-card__desc { display: none; }
}

.watch-dev {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  flex: 0 1 380px;
  min-width: 0;
}

.watch-dev__field {
  flex: 1 1 auto;
  min-width: 0;
}
</style>
