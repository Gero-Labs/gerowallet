<template>
  <div class="step-start">
    <div class="step-scroll">
    <!-- Imports add every wallet in the file on the network recorded with it, whatever is chosen
         below, so they sit apart from the chain and method choice as one compact row. -->
    <div v-if="!watchOnly && !walletStore.isLocked" class="import-row mb-3">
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
      :eternl="archiveFromEternl" @close="closeArchive"
      @done="closeArchive(); $emit('exit-import')" />
    <!-- ── Network (two-step: blockchain → network) ────────── -->
    <NetworkSelector :network="localNetwork" :dev-mode="devMode" :import-only="importOnly" @change="onNetworkChange" />

    <v-divider class="my-3" style="border-color: var(--g-hairline-1);" />

    <!-- ── Method (stacked selectable cards) ───────────────── -->
    <div v-if="!watchOnly" class="t-label mb-2">{{ $t('welcome.onboardingStepMethod') }}</div>
    <div v-if="!watchOnly" class="method-list">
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
        @click="selectedMethod = 'pair'"
      >
        <span class="method-card__icon"><span class="method-card__glyph" :style="glyphStyle(pairSvg)" /></span>
        <span class="method-card__text">
          <span class="method-card__title t-body-lg">{{ $t('welcome.pairHardwareWallet') }}</span>
          <span class="method-card__desc t-body-sm">
            {{ pairSupported ? $t('welcome.pairHardwareWalletDescription') : $t('welcome.pairNotSupportedOnNetwork', { network: localNetwork ? localNetwork.title : '' }) }}
          </span>
        </span>
      </button>

      <button
        v-if="googleWalletVisible"
        type="button"
        class="method-card glass-tier"
        :class="{ 'method-card--active': selectedMethod === 'google', 'method-card--disabled': !googleWalletSupported }"
        :disabled="!googleWalletSupported"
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

    <!-- Dev builds only: watch a user-supplied address (read-only, no keys) -->
    <div v-if="watchVisible" class="watch-dev">
      <div class="t-label mb-2">{{ $t('welcome.watchDevTitle') }}</div>
      <div class="watch-dev__row">
        <v-text-field
          v-model="watchAddress"
          density="compact"
          variant="outlined"
          hide-details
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
    </div>

    </div>

    <!-- Navigation (footer — outside the scroll region above) -->
    <div v-if="!watchOnly || importOnly" class="onboarding-actions d-flex">
      <GButton v-if="importOnly" tier="secondary" class="cancel-import" @click="$emit('exit-import')">{{ $t('common.cancel') }}</GButton>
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
import { trackFunnel, trackNetworkChosen } from '@/services/usageCounters/trackFunnel';
import { isValidSolanaAddress } from '@/chains/solana/solanaKeyManager';

type Method = 'create' | 'restore' | 'pair' | 'google' | 'googleRestore';
// The funnel step each method starts; pairing counts once a device is picked (StepDevice).
const METHOD_STEP: Partial<Record<Method, 'create_started' | 'restore_started' | 'google_chosen'>> = {
  create: 'create_started', restore: 'restore_started', google: 'google_chosen', googleRestore: 'google_chosen',
};

const WalletRestoreDialog = defineAsyncComponent(() => import('@/modules/welcome/backup/WalletRestoreDialog.vue'));
const ImportSourceDialog = defineAsyncComponent(() => import('@/modules/welcome/backup/ImportSourceDialog.vue'));
const props = defineProps<{ network: NetworkInfo; devMode?: boolean; importOnly?: boolean }>();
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

// Google wallet (MPC "Sign in with Google") — ships DARK behind a feature flag
// until audited, and only reconstructs a Cardano root key today (Plan D).
const googleWalletVisible = computed(() => featureFlagsStore.isGoogleWalletEnabled());
const googleWalletSupported = computed(() => localNetwork.value?.blockchain === Blockchain.CARDANO);

// Base icon shapes (recolored per network via CSS mask).
const walletSvg = assets.walletGeroSvg;
const keyGeroSvg = assets.keyGeroSvg;
const pairSvg = assets.pairGeroSvg;
const googleGlyph = assets.googleOutlineSvg; // outlined Google "G" — masked/tinted to match the other line glyphs

// Method icons take the selected network's accent gradient (lighter -> base),
// matching the per-network logo gradients.
const NET_GRADIENTS: Record<string, string> = {
  'Cardano': 'linear-gradient(160deg, #00eaef, #0ca3fb)',
  'Bitcoin': 'linear-gradient(160deg, #ffd279, #f7931a)',
};
const methodBg = computed(
  () => NET_GRADIENTS[localNetwork.value?.blockchain || ''] || 'var(--v-primary-base)',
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

// ── Dev-only watch wallet ────────────────────────────────────────────────
// Read-only wallet from a user-supplied base address — for inspecting what a
// user sees given their address. `import.meta.env.DEV` is baked at build
// time, so the whole block is compiled out of production builds; the runtime
// devMode toggle additionally hides it behind the "Developer networks"
// switch. Cardano-family chains and Solana (where the address is the public key).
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
/* Fill the onboarding body and split into a scrollable content region plus a
   pinned action footer. The scrollbar lives on .step-scroll (content only), so
   the CONTINUE row sits below/outside it instead of scrolling with the list. */
.step-start {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.step-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

.step-start .onboarding-actions {
  flex-shrink: 0;
  margin-top: 0;
  padding-top: var(--g-s-4);
  border-top: 1px solid var(--g-hairline-1);
}

.import-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-1) var(--g-s-3);
}
.import-row__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.method-list {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}

.method-card {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  width: 100%;
  text-align: left;
  padding: var(--g-s-2) var(--g-s-4);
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

/* "Beta" beside a card's title: quiet, and its own element so no translation is joined. */
.method-card__desc {
  margin-top: 2px;
  line-height: 1.35;
}

.watch-dev {
  margin-top: var(--g-s-4);
  padding-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-1);
}

.watch-dev__row {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}

.watch-dev__field {
  flex: 1 1 auto;
}
</style>
