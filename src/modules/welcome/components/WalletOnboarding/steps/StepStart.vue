<template>
  <div class="step-start">
    <div class="step-scroll">
    <!-- File and reminder flows use the network recorded with each account. -->
    <button v-if="!watchOnly && !walletStore.isLocked && pendingCount" type="button"
      class="method-card glass-tier resume-hardware mb-3" @click="openArchive(true)">
      <span class="method-card__icon"><v-icon size="24" color="var(--g-accent)">mdi-clock-outline</v-icon></span>
      <span class="method-card__text">
        <!-- Hardware recovery ships as beta in 2.8.3: no device run was done before release. -->
        <span class="method-card__title t-body-lg">{{ $t('reconnect.resume') }}<span class="method-card__beta t-caption">{{ $t('settings.ownership.beta') }}</span></span>
        <span class="method-card__desc t-body-sm">{{ $t('reconnect.pending', { count: pendingCount }) }}</span>
      </span>
      <v-icon class="ml-auto" size="18">mdi-chevron-right</v-icon>
    </button>
    <button v-if="!watchOnly && !walletStore.isLocked" type="button" class="method-card glass-tier gero-archive mb-3"
       :class="{ 'method-card--active': selectedMethod === 'archive' }"
      :aria-pressed="selectedMethod === 'archive'" @click="selectedMethod = 'archive'">
      <span class="method-card__icon"><v-icon size="24" color="var(--g-accent)">mdi-file-lock-outline</v-icon></span>
      <span class="method-card__text">
        <span class="method-card__title t-body-lg">{{ $t('walletImport.gero') }}</span>
        <span class="method-card__desc t-body-sm">{{ $t('walletImport.fromFile') }}</span>
      </span>
      <v-icon class="ml-auto" size="18">{{ selectedMethod === 'archive' ? 'mdi-check-circle' : 'mdi-circle-outline' }}</v-icon>
    </button>
    <button v-if="!watchOnly && !walletStore.isLocked" type="button" class="method-card glass-tier eternl-hardware mb-3"
      :class="{ 'method-card--active': selectedMethod === 'hardwareArchive' }"
      :aria-pressed="selectedMethod === 'hardwareArchive'" @click="selectedMethod = 'hardwareArchive'">
      <span class="method-card__icon"><v-icon size="24" color="var(--g-accent)">mdi-usb</v-icon></span>
      <span class="method-card__text">
        <span class="method-card__title t-body-lg">{{ $t('reconnect.eternl') }}<span class="method-card__beta t-caption">{{ $t('settings.ownership.beta') }}</span></span>
        <span class="method-card__desc t-body-sm">{{ $t('reconnect.eternlSub') }}</span>
      </span>
      <v-icon class="ml-auto" size="18">{{ selectedMethod === 'hardwareArchive' ? 'mdi-check-circle' : 'mdi-circle-outline' }}</v-icon>
    </button>
    <p v-if="interrupted" class="t-body-sm mb-3" role="status">{{ $t('walletImport.interrupted') }}</p>
    <WalletRestoreDialog v-if="showArchive && !walletStore.isLocked" :pending="resume"
      :eternl="!resume && selectedMethod === 'hardwareArchive'" @close="closeArchive"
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
        v-if="allowEternlPreview"
        type="button"
        class="method-card glass-tier"
        :class="{ 'method-card--active': selectedMethod === 'eternl' }"
        :aria-pressed="selectedMethod === 'eternl'"
        @click="selectedMethod = 'eternl'"
      >
        <span class="method-card__icon"><v-icon size="24" color="var(--g-accent)">mdi-file-import-outline</v-icon></span>
        <span class="method-card__text">
          <span class="method-card__title t-body-lg">{{ $t('welcome.eternl.title') }}</span>
          <span class="method-card__desc t-body-sm">{{ $t('welcome.eternl.method') }}</span>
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
          :disabled="!canWatch"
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
import { Cardano } from '@cardano-sdk/core';
import { walletStore } from '@/stores/walletStore';
import assets from '@/utils/assets';
import networks, { NetworkInfo } from '@/utils/networks';
import { Blockchain, Network, Theme, WalletType } from '@/models/types';
import NetworkSelector from '@/modules/welcome/components/NetworkSelector.vue';
import featureFlagsStore from '@/stores/featureFlagsStore';
import GeroStore from '@/stores/geroStore';
import { Messaging } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import GButton from '@/shared/components/GButton/GButton.vue';
import { trackFunnel, trackNetworkChosen } from '@/services/usageCounters/trackFunnel';

type Method = 'create' | 'restore' | 'pair' | 'google' | 'googleRestore';
// The funnel step each method starts; pairing counts once a device is picked (StepDevice).
const METHOD_STEP: Partial<Record<Method, 'create_started' | 'restore_started' | 'google_chosen'>> = {
  create: 'create_started', restore: 'restore_started', google: 'google_chosen', googleRestore: 'google_chosen',
};

const WalletRestoreDialog = defineAsyncComponent(() => import('@/modules/welcome/backup/WalletRestoreDialog.vue'));
const showArchive = ref(false);
const resume = ref(false);
const pendingCount = ref(0);
async function refreshReminders() {
  pendingCount.value = 0;
  if (walletStore.isLocked || typeof indexedDB === 'undefined') return;
  try {
    const { pendingHardware } = await import('@/modules/welcome/backup/hardware');
    const entries = await pendingHardware();
    if (!walletStore.isLocked) pendingCount.value = entries.length;
  } catch {
    // A failed reminder lookup must not disable onboarding or other imports.
    pendingCount.value = 0;
  }
}
watch(() => walletStore.isLocked, refreshReminders, { immediate: true });
function openArchive(pending: boolean) {
  if (watchOnly.value || walletStore.isLocked) return;
  sessionStorage.removeItem(interruptionKey);
  interrupted.value = false;
  resume.value = pending;
  showArchive.value = true;
}
function closeArchive() {
  showArchive.value = false;
  void refreshReminders();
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
}, { flush: 'sync' });
const props = defineProps<{ network: NetworkInfo; devMode?: boolean; allowEternlPreview?: boolean; importOnly?: boolean }>();
const emit = defineEmits<{
  (e: 'preview-eternl'): void;
  (e: 'exit-import'): void;
  (e: 'change', n: NetworkInfo): void;
  (e: 'select', method: Method): void;
}>();

const localNetwork = ref<NetworkInfo>(props.network);
// Keep in sync when the parent changes the network externally (e.g. hovering a
// wallet in the left list flows back down as a new prop).
watch(() => props.network, (n) => { localNetwork.value = n; });

const selectedMethod = ref<Method | 'eternl' | 'archive' | 'hardwareArchive' | null>(null);
const watchOnly = computed(() => localNetwork.value?.network === Network.MUSASHI);
watch(watchOnly, enabled => {
  if (enabled) {
    selectedMethod.value = null;
    showArchive.value = false;
  }
}, { flush: 'sync' });
watch(() => props.allowEternlPreview, allowed => {
  if (!allowed && selectedMethod.value === 'eternl') selectedMethod.value = null;
});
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
  if (watchOnly.value) return;
  if (selectedMethod.value === 'archive' || selectedMethod.value === 'hardwareArchive') {
    openArchive(false);
    return;
  }
  if (selectedMethod.value === 'eternl') {
    if (props.allowEternlPreview) emit('preview-eternl');
    return;
  }
  if (!selectedMethod.value) return;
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
// switch. Cardano-family chains only (Shelley address model).
const vmProxy = getCurrentInstance()?.proxy;
const router = vmProxy?.$router;
const watchAddress = ref('');
const watchLoading = ref(false);
const watchVisible = computed(
  () =>
    import.meta.env.DEV &&
    !!props.devMode &&
    !props.importOnly &&
    localNetwork.value?.blockchain !== Blockchain.BITCOIN &&
    localNetwork.value?.blockchain !== Blockchain.MIDNIGHT
);

const canWatch = computed(() => {
  const address = watchAddress.value.trim();
  if (!address || !watchVisible.value) return false;
  if (!watchOnly.value) return true;
  try {
    const parsed = Cardano.Address.fromBech32(address);
    return parsed.getNetworkId() === Cardano.NetworkId.Testnet && !!parsed.asBase() && parsed.toBech32() === address;
  } catch {
    return false;
  }
});

const onWatchSubmit = async (): Promise<void> => {
  const address = watchAddress.value.trim();
  if (!canWatch.value) return;
  watchLoading.value = true;
  try {
    // Reuses the hardware-wallet persistence path — it stores the record
    // verbatim (type Watch, watchAddress carried, no key material).
    const wallet = await GeroStore.createNewHardwareWallet({
      name: `Watch ${address.slice(0, 14)}…`,
      type: WalletType.Watch,
      watchAddress: address,
      publicKey: '',
      theme: Theme.GERO,
      chain: localNetwork.value?.blockchain,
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
.method-card__beta {
  margin-left: var(--g-s-2);
  color: var(--g-text-2);
}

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
