<template>
  <div class="onboarding-wrapper">
    <!-- Single content card — only the active step is rendered -->
    <v-card class="glass-panel glass-tiers-lit onboarding-content" :class="{ 'onboarding-content--start': onStart }" flat>
      <div v-if="!previewOpen" class="content-header">
        <div class="content-title t-heading">{{ $t(currentStep.titleKey) }}</div>
        <div class="content-desc t-body">{{ $t(currentStep.descKey) }}</div>
      </div>
      <div class="content-body">
        <EternlStep v-if="previewOpen && EternlStep" class="onboarding-step"
          :key="network.network"
          :network="network"
          @back="leavePreview"
          @finish="$emit('exit-eternl-preview')"
        />
        <StepStart class="onboarding-step"
          v-else-if="currentStep.key === 'start'"
          :import-only="importOnly"
          :can-cancel="canCancel"
          @exit-import="$emit('exit-import')"
          :network="network"
          @change="onNetworkChange"
          @select="onMethodSelect"
        />
        <StepSecurity class="onboarding-step"
          v-else-if="currentStep.key === 'security'"
          :network="network"
          :offer-accounts="multiAccountCreate"
          @select="onSecuritySelect"
          @next="step++"
          @back="step--"
        />
        <StepCreateConfirm class="onboarding-step"
          v-else-if="currentStep.key === 'createConfirm'"
          :network="network"
          :security-method="securityMethod"
          :name="walletName"
          :account-count="multiAccountCreate ? accountCount : 1"
          @back="step--"
        />
        <StepSeedPhrase class="onboarding-step"
          v-else-if="currentStep.key === 'seed'"
          :network="network"
          :busy="derivingAccounts"
          @change="onMnemonicChange"
          @passphrase="restorePassphrase = $event"
          @next="onSeedNext"
          @back="step--"
        />
        <StepRestoreConfirm class="onboarding-step"
          v-else-if="currentStep.key === 'restoreConfirm'"
          :network="network"
          :security-method="securityMethod"
          :name="walletName"
          :mnemonic="mnemonic"
          :passphrase="restorePassphrase"
          :accounts="multiAccountRestore ? chosenAccounts : undefined"
          @back="step--"
        />
        <StepDevice class="onboarding-step"
          v-else-if="currentStep.key === 'device'"
          :network="network"
          @select="onDeviceSelect"
          @next="step++"
          @back="step--"
        />
        <StepConnect class="onboarding-step"
          v-else-if="currentStep.key === 'connect'"
          :network="network"
          :wallet-type="walletType"
          :account-indices="multiAccount ? accountIndices : undefined"
          :trezor-derivation-type="fixedTrezorDerivation"
          @connected="onConnected"
          @back="step--"
        />
        <StepAccounts class="onboarding-step"
          v-else-if="currentStep.key === 'accounts'"
          :network="network"
          v-model:selected="selectedAccountIndices"
          v-model:offered="offeredAccountIndices"
          :accounts="scannedAccounts"
          :source="selectedMethod === 'restore' ? 'seed' : 'device'"
          :busy="derivingAccounts"
          @next="onAccountsChosen"
          @scan-more="onScanMore"
          @back="onAccountsBack"
        />
        <StepJoinAccounts class="onboarding-step"
          v-else-if="currentStep.key === 'joinAccounts' && joinWallet"
          :wallet="joinWallet"
          :accounts="chosenAccounts"
          @back="step--"
        />
        <StepAddAccount class="onboarding-step"
          v-else-if="currentStep.key === 'addAccount' && addAccountTo"
          :network="network"
          :wallet="addAccountTo"
          @back="step--"
        />
        <StepReview class="onboarding-step"
          v-else-if="currentStep.key === 'review'"
          :network="network"
          :wallet-type="walletType"
          :connection="connection"
          :accounts="multiAccount ? chosenAccounts : undefined"
          :group-public-key="scannedAccounts.find((account) => account.accountIndex === 0)?.publicKey"
          :name="walletName"
          @update:name="walletName = $event"
          @back="step--"
        />
        <StepGoogleSignIn class="onboarding-step"
          v-else-if="currentStep.key === 'googleSignin'"
          :network="network"
          @signed-in="onGoogleSignedIn"
          @restore="onGoogleRestoreFromSignin"
          @back="step--"
        />
        <StepGoogleSecure class="onboarding-step"
          v-else-if="currentStep.key === 'googleSecure'"
          :network="network"
          :id-token="googleIdToken"
          :google-picture="googlePicture"
          :google-name="googleName"
          @created="onGoogleCreated"
          @back="step--"
        />
        <StepGoogleBackup class="onboarding-step"
          v-else-if="currentStep.key === 'googleBackup'"
          :network="network"
          :id-token="googleIdToken"
          :wallet-id="googleWalletId"
          :recovery-share="googleRecoveryShare"
          :public-key="googlePublicKey"
          :recovery-password="googleRecoveryPassword"
          @next="step++"
        />
        <StepGoogleConfirm class="onboarding-step"
          v-else-if="currentStep.key === 'googleConfirm'"
          :network="network"
          :name="walletName"
          :email="googleEmail"
          :wallet-id="googleWalletId"
          :id-token="googleIdToken"
          :auth-payload="googleAuthPayload"
        />
        <StepGoogleRestore class="onboarding-step"
          v-else-if="currentStep.key === 'googleRestore'"
          :network="network"
          :prefill-id-token="googleIdToken"
          :prefill-email="googleEmail"
          :prefill-picture="googlePicture"
          :prefill-name="googleName"
          @back="step--"
        />
      </div>
    </v-card>
  </div>
</template>
<script setup lang="ts">
import { ref, computed, defineAsyncComponent, onMounted, onUnmounted } from 'vue';
import networks, { NetworkInfo } from '@/utils/networks';
import { restoreChainAccent } from '@/shared/composables/restoreChainAccent';
import { generateWalletName } from '@/shared/utils/walletNameGenerator';
import { Blockchain, Network, WalletType, type Wallet, type WalletTypeValue } from '@/models/types';
import { trezorDerivationOf } from '@/shared/utils/trezorDerivation';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import snackbar from '@/plugins/snackbar';
import { useTranslation } from '@/shared/composables/useTranslation';
import { ACCOUNTS_PER_SCAN, mergeScannedAccounts, nextScanIndices } from '@/shared/utils/accountDiscovery';
import { isHardwareWallet, type AccountXpub } from '@/shared/utils/walletAccount';
import StepStart from './steps/StepStart.vue';
import StepSecurity from './steps/StepSecurity.vue';
import StepCreateConfirm from './steps/StepCreateConfirm.vue';
import StepSeedPhrase from './steps/StepSeedPhrase.vue';
import StepRestoreConfirm from './steps/StepRestoreConfirm.vue';
import StepDevice from './steps/StepDevice.vue';
import StepConnect from './steps/StepConnect.vue';
import StepAccounts from './steps/StepAccounts.vue';
import StepReview from './steps/StepReview.vue';
import StepJoinAccounts from './steps/StepJoinAccounts.vue';
import StepAddAccount from './steps/StepAddAccount.vue';
import StepGoogleSignIn from './steps/StepGoogleSignIn.vue';
import StepGoogleSecure from './steps/StepGoogleSecure.vue';
import StepGoogleBackup from './steps/StepGoogleBackup.vue';
import StepGoogleConfirm from './steps/StepGoogleConfirm.vue';
import StepGoogleRestore from './steps/StepGoogleRestore.vue';
import type { GoogleAuthPayload } from './steps/googleWalletMessages';

interface ConnectionPayload {
  publicKey: string;
  keys: Array<{ publicKey: string; chainCode: string; path: string }>;
  btSupported: boolean;
  xfp?: string;
  firmwareVersion?: string;
  accounts?: AccountXpub[];
  /** Trezor Cardano: the derivation type the device was read with (trezorDerivation.ts). */
  trezorDerivationType?: number;
}

interface StepDef {
  key: string;
  titleKey: string;
  subtitleKey: string;
  descKey: string;
}

// `network` is the single source of truth, owned by Welcome.vue and passed in.
// The network step emits changes up via `network-change`; Welcome updates the
// prop and also drives the background from it.
const props = defineProps<{
  network: NetworkInfo;
  /**
   * Add more accounts of this wallet: the pair flow for a hardware wallet's
   * device, the add-account step for a recovery-phrase, PassKey or Google wallet.
   */
  addAccountTo?: Wallet | null;
  allowEternlPreview?: boolean;
  startEternlPreview?: boolean;
  importOnly?: boolean;
  /** There are wallets to go back to: the first step offers Cancel where the list beside it is hidden. */
  canCancel?: boolean;
}>();
const emit = defineEmits<{
  (e: 'network-change', n: NetworkInfo): void;
  (e: 'exit-eternl-preview'): void;
  (e: 'exit-import'): void;
}>();

// The live import is packaged only in an explicit offline test build. Hot
// reload remains a sample-only walkthrough, and release bundles get neither.
const EternlStep = import.meta.env.DEV
  ? defineAsyncComponent(() => import('./steps/StepEternlPreview.vue'))
  : import.meta.env.MODE === 'eternl-storage'
    ? defineAsyncComponent(() => import('./steps/StepEternlImport.vue'))
    : null;
const previewRequested = ref(!!props.startEternlPreview);
const allowPreview = computed(() =>
  !!EternlStep && !!props.allowEternlPreview && !props.addAccountTo && props.network.blockchain === Blockchain.CARDANO &&
  [Network.MAINNET, Network.PREPROD, Network.PREVIEW].some(n => n === props.network.network)
);
const previewOpen = computed(() => allowPreview.value && previewRequested.value);
function leavePreview(): void {
  if (props.startEternlPreview) emit('exit-eternl-preview');
  else previewRequested.value = false;
}

const step = ref<number>(1);
const selectedMethod = ref<'create' | 'restore' | 'pair' | 'google' | 'googleRestore' | 'addAccount' | null>(null);
const securityMethod = ref<'prf' | 'password'>('prf');
const walletName = ref<string>(generateWalletName());
const mnemonic = ref<string[]>([]);
/** Restore of a Bitcoin wallet: its BIP-39 passphrase, empty for none. Held in memory only. */
const restorePassphrase = ref('');
const walletType = ref<WalletTypeValue | undefined>(undefined);
const connection = ref<ConnectionPayload | null>(null);

// Multi-account (Cardano, behind isMultiAccountEnabled): the accounts a device
// exported or a restored recovery phrase derives, and the ones chosen.
const { t } = useTranslation();
// Pairing lists several accounts for Cardano and Solana devices.
const multiAccount = computed(() => featureFlagsStore.isMultiAccountEnabled()
  && (props.network?.blockchain === Blockchain.CARDANO || props.network?.blockchain === Blockchain.SOLANA));
// A restore also lists Bitcoin, Midnight and Solana accounts; pairing a Bitcoin device
// still adds account #0 only, and Midnight has no hardware wallets.
const PHRASE_ACCOUNT_CHAINS: readonly string[] = [Blockchain.BITCOIN, Blockchain.MIDNIGHT, Blockchain.SOLANA];
const multiAccountRestore = computed(() => multiAccount.value
  || (featureFlagsStore.isMultiAccountEnabled() && PHRASE_ACCOUNT_CHAINS.includes(props.network?.blockchain ?? '')));
// Creating a recovery-phrase or PassKey wallet asks how many accounts to start with.
const multiAccountCreate = computed(() => selectedMethod.value === 'create' && multiAccountRestore.value);
const accountCount = ref(1);
const restoreChain = computed(() => {
  // Bitcoin only (StepSeedPhrase offers it nowhere else): the accounts come from the phrase with it
  const passphrase = props.network.blockchain === Blockchain.BITCOIN ? restorePassphrase.value : '';
  return { chain: props.network.blockchain, network: props.network.network, ...(passphrase ? { passphrase } : {}) };
});
const FIRST_SCAN = Array.from({ length: ACCOUNTS_PER_SCAN }, (_, i) => i);
const accountIndices = ref<number[]>(FIRST_SCAN);
const scannedAccounts = ref<AccountXpub[]>([]);
const chosenAccounts = ref<AccountXpub[]>([]);
// StepAccounts' choice, kept here: a further device scan remounts that step.
const selectedAccountIndices = ref<number[]>([]);
const offeredAccountIndices = ref<number[]>([]);
/** A restored recovery phrase whose account #0 Gero already has: the chosen accounts join it. */
const joinWallet = ref<Wallet | null>(null);
/** A further scan of a Trezor asks for the type the first scan chose (issue 1495). */
const scanTrezorDerivation = ref<number | undefined>(undefined);
/**
 * The derivation a Trezor is read with without probing: a paired wallet's own when adding
 * accounts to it, else the first scan's on a further scan. Undefined: pairing probes all three.
 */
const fixedTrezorDerivation = computed<number | undefined>(() => {
  const wallet = props.addAccountTo;
  if (wallet && wallet.type === WalletType.Trezor && wallet.chain === Blockchain.CARDANO) return trezorDerivationOf(wallet);
  return scanTrezorDerivation.value;
});
const resetAccounts = (): void => {
  scanTrezorDerivation.value = undefined;
  accountIndices.value = FIRST_SCAN;
  scannedAccounts.value = [];
  chosenAccounts.value = [];
  selectedAccountIndices.value = [];
  offeredAccountIndices.value = [];
  joinWallet.value = null;
};

// Google wallet (MPC "Sign in with Google") flow state — never logged.
const googleIdToken = ref<string>('');
const googleEmail = ref<string>('');
const googlePicture = ref<string>('');
const googleName = ref<string>('');
const googleWalletId = ref<number>(0);
const googleRecoveryShare = ref<string>('');
const googlePublicKey = ref<string>('');
const googleAuthPayload = ref<GoogleAuthPayload>({ authMethod: 'password', spendingPassword: '' });
const googleRecoveryPassword = ref<string>('');

const steps = computed<StepDef[]>(() => {
  const base: StepDef[] = [
    { key: 'start', titleKey: props.importOnly ? 'walletImport.title' : 'welcome.onboardingStepStart', subtitleKey: 'welcome.onboardingSubStart', descKey: props.importOnly ? 'walletImport.subtitle' : 'welcome.onboardingDescStart' },
  ];
  if (selectedMethod.value === 'create') {
    return [
      ...base,
      { key: 'security', titleKey: 'welcome.onboardingStepSecurity', subtitleKey: 'welcome.onboardingSubSecurity', descKey: 'welcome.onboardingDescSecurity' },
      { key: 'createConfirm', titleKey: 'welcome.onboardingStepConfirm', subtitleKey: 'welcome.onboardingSubConfirm', descKey: 'welcome.onboardingDescCreateConfirm' },
    ];
  }
  if (selectedMethod.value === 'restore') {
    return [
      ...base,
      { key: 'seed', titleKey: 'welcome.onboardingStepSeed', subtitleKey: 'welcome.onboardingSubSeed', descKey: 'welcome.onboardingDescSeed' },
      ...(multiAccountRestore.value
        ? [{ key: 'accounts', titleKey: 'accounts.stepTitle', subtitleKey: 'accounts.stepSubtitle', descKey: 'accounts.stepDescriptionSeed' }]
        : []),
      // The accounts join a stored account #0, whose password or PassKey covers them.
      ...(joinWallet.value
        ? [{ key: 'joinAccounts', titleKey: 'welcome.onboardingStepConfirm', subtitleKey: 'welcome.onboardingSubConfirm', descKey: 'accounts.joinDescription' }]
        : [
          { key: 'security', titleKey: 'welcome.onboardingStepSecurity', subtitleKey: 'welcome.onboardingSubSecurity', descKey: 'welcome.onboardingDescSecurity' },
          { key: 'restoreConfirm', titleKey: 'welcome.onboardingStepConfirm', subtitleKey: 'welcome.onboardingSubConfirm', descKey: 'welcome.onboardingDescRestoreConfirm' },
        ]),
    ];
  }
  if (selectedMethod.value === 'addAccount') {
    return [
      ...base,
      { key: 'addAccount', titleKey: 'accounts.addAccount', subtitleKey: 'accounts.stepSubtitle', descKey: 'accounts.addAccountDescription' },
    ];
  }
  if (selectedMethod.value === 'pair') {
    return [
      ...base,
      { key: 'device', titleKey: 'welcome.onboardingStepDevice', subtitleKey: 'welcome.onboardingSubDevice', descKey: 'welcome.onboardingDescDevice' },
      { key: 'connect', titleKey: 'welcome.onboardingStepConnect', subtitleKey: 'welcome.onboardingSubConnect', descKey: 'welcome.onboardingDescConnect' },
      ...(multiAccount.value
        ? [{ key: 'accounts', titleKey: 'accounts.stepTitle', subtitleKey: 'accounts.stepSubtitle', descKey: 'accounts.stepDescription' }]
        : []),
      { key: 'review', titleKey: 'welcome.onboardingStepReview', subtitleKey: 'welcome.onboardingSubConfirm', descKey: 'welcome.onboardingDescCreateConfirm' },
    ];
  }
  if (selectedMethod.value === 'google') {
    return [
      ...base,
      { key: 'googleSignin', titleKey: 'welcome.onboardingStepGoogleSignIn', subtitleKey: 'welcome.onboardingSubGoogleSignIn', descKey: 'welcome.onboardingDescGoogleSignIn' },
      { key: 'googleSecure', titleKey: 'welcome.onboardingStepGoogleSecure', subtitleKey: 'welcome.onboardingSubGoogleSecure', descKey: 'welcome.onboardingDescGoogleSecure' },
      { key: 'googleBackup', titleKey: 'welcome.onboardingStepGoogleBackup', subtitleKey: 'welcome.onboardingSubGoogleBackup', descKey: 'welcome.onboardingDescGoogleBackup' },
      { key: 'googleConfirm', titleKey: 'welcome.onboardingStepConfirm', subtitleKey: 'welcome.onboardingSubConfirm', descKey: 'welcome.onboardingDescCreateConfirm' },
    ];
  }
  if (selectedMethod.value === 'googleRestore') {
    return [
      ...base,
      { key: 'googleRestore', titleKey: 'welcome.onboardingStepGoogleRestore', subtitleKey: 'welcome.onboardingSubGoogleRestore', descKey: 'welcome.onboardingDescGoogleRestore' },
    ];
  }
  return base;
});

// The currently active step definition. Clamped so it never points past the
// list (the list shrinks/grows when the method changes).
const currentStep = computed<StepDef>(() => steps.value[Math.min(step.value, steps.value.length) - 1]);

/** The first step (network and method) shows everything at once; the later ones may scroll inside the card. */
const onStart = computed(() => !previewOpen.value && currentStep.value.key === 'start');

const onMethodSelect = (m: 'create' | 'restore' | 'pair' | 'google' | 'googleRestore' | 'addAccount'): void => {
  selectedMethod.value = m;
  mnemonic.value = [];
  restorePassphrase.value = '';
  connection.value = null;
  walletType.value = undefined;
  resetAccounts();
  // Reset Google flow state on (re)entry so a previous attempt never leaks
  // into a new one (idToken/passwords/recoveryShare are session-scoped only).
  googleIdToken.value = '';
  googleEmail.value = '';
  googleWalletId.value = 0;
  googleRecoveryShare.value = '';
  googlePublicKey.value = '';
  googleAuthPayload.value = { authMethod: 'password', spendingPassword: '' };
  googleRecoveryPassword.value = '';
  // Network + Method share step 1 — method-specific steps start at 2.
  step.value = 2;
};

const onGoogleSignedIn = (payload: { idToken: string; email: string; picture: string; name: string }): void => {
  googleIdToken.value = payload.idToken;
  googleEmail.value = payload.email;
  googlePicture.value = payload.picture;
  googleName.value = payload.name;
  step.value++;
};

/** From the Google create sign-in step: account is enrolled on the backend but has
 *  no wallet on this device → switch to the Google restore flow, carrying the
 *  already-signed-in Google session so the restore step skips a second sign-in. */
const onGoogleRestoreFromSignin = (payload: { idToken: string; email: string; picture: string; name: string }): void => {
  googleIdToken.value = payload.idToken;
  googleEmail.value = payload.email;
  googlePicture.value = payload.picture;
  googleName.value = payload.name;
  selectedMethod.value = 'googleRestore';
  step.value = 2; // googleRestore steps = [start, googleRestore]
};

const onGoogleCreated = (payload: {
  walletId: number;
  recoveryShare: string;
  publicKey: string;
  authPayload: GoogleAuthPayload;
  recoveryPassword: string;
  name: string;
}): void => {
  googleWalletId.value = payload.walletId;
  googleRecoveryShare.value = payload.recoveryShare;
  googlePublicKey.value = payload.publicKey;
  googleAuthPayload.value = payload.authPayload;
  googleRecoveryPassword.value = payload.recoveryPassword;
  walletName.value = payload.name;
  step.value++;
};
const onNetworkChange = (n: NetworkInfo): void => {
  emit('network-change', n);
  // If the new network can't pair hardware, drop a stale Pair selection so the
  // user is forced to re-pick a supported method at the Method step.
  if (selectedMethod.value === 'pair' && !n.supportedHardware) {
    selectedMethod.value = null;
  }
  // Google wallet only reconstructs a Cardano root key today — drop a stale
  // selection if the new network isn't Cardano.
  if ((selectedMethod.value === 'google' || selectedMethod.value === 'googleRestore') && n.blockchain !== Blockchain.CARDANO) {
    selectedMethod.value = null;
  }
};
const onSecuritySelect = (m: 'prf' | 'password', name: string, count = 1): void => {
  securityMethod.value = m;
  walletName.value = name;
  accountCount.value = count;
};
const onMnemonicChange = (m: string[]): void => {
  mnemonic.value = m;
};
const onDeviceSelect = (t: WalletTypeValue): void => {
  walletType.value = t;
};
const onConnected = (payload: ConnectionPayload): void => {
  if (payload.accounts) {
    // A later scan asks for account 0 again: it must be the device the first scan read.
    const merged = mergeScannedAccounts(scannedAccounts.value, payload.accounts);
    if (!merged) {
      snackbar.setError(t('accounts.differentDevice'));
      return;
    }
    scannedAccounts.value = merged;
  }
  connection.value = payload;
  step.value++;
};
const restoredMnemonic = (): string => mnemonic.value.join(' ');
/** Accounts are being derived from the typed phrase: about half a second each on Midnight. */
const derivingAccounts = ref(false);
async function deriveRestoredAccounts(indices: number[]): Promise<AccountXpub[]> {
  derivingAccounts.value = true;
  try {
    const { deriveAccountXpubsFromMnemonic } = await import('@/shared/utils/softwareAccounts');
    return await deriveAccountXpubsFromMnemonic(restoredMnemonic(), indices, restoreChain.value);
  } finally {
    derivingAccounts.value = false;
  }
}
/** Restore: list the recovery phrase's first accounts before choosing how to secure it. */
const onSeedNext = async (): Promise<void> => {
  if (derivingAccounts.value) return;
  if (multiAccountRestore.value) scannedAccounts.value = await deriveRestoredAccounts(FIRST_SCAN);
  step.value++;
};
const onAccountsChosen = async (accounts: AccountXpub[]): Promise<void> => {
  chosenAccounts.value = accounts;
  if (selectedMethod.value === 'restore') {
    const first = scannedAccounts.value.find((account) => account.accountIndex === 0);
    const { findExistingWallet } = await import('@/db/gero-db');
    joinWallet.value = first
      ? await findExistingWallet({ chain: props.network.blockchain, network: props.network.network, publicKey: first.publicKey })
      : null;
  }
  step.value++;
};
const onScanMore = async (): Promise<void> => {
  const next = nextScanIndices(scannedAccounts.value.map((account) => account.accountIndex));
  if (selectedMethod.value === 'restore') {
    // Derived from the recovery phrase in memory: no device to ask again.
    if (derivingAccounts.value) return;
    const more = await deriveRestoredAccounts(next.filter((index) => index !== 0));
    scannedAccounts.value = [...scannedAccounts.value, ...more];
    return;
  }
  accountIndices.value = next;
  scanTrezorDerivation.value = connection.value?.trezorDerivationType;
  step.value--;
};
const onAccountsBack = (): void => {
  resetAccounts();
  step.value--;
};

// Prefetch the PassKey capability probe the moment onboarding opens: on
// Windows the first getClientCapabilities() call can take seconds while the
// Windows Hello service spins up, and the result is memoized — so by the time
// the user reaches the security step it resolves instantly instead of the
// step flashing a false "PassKey not supported" notice.
onMounted(() => {
  // "Add account": a hardware wallet goes straight to connecting its device, which
  // lists the accounts it already has as added; any other wallet to its own step.
  if (props.addAccountTo && isHardwareWallet(props.addAccountTo)) {
    onMethodSelect('pair');
    walletType.value = props.addAccountTo.type;
    step.value = steps.value.findIndex((s) => s.key === 'connect') + 1;
  } else if (props.addAccountTo) {
    onMethodSelect('addAccount');
  }
  import('@/shared/utils/webauthn-prf')
    .then(({ isPrfSupported }) => isPrfSupported())
    .catch(() => { /* probe result is consumed (and errors surfaced) in StepSecurity */ });
});

// The network step previews its accent by mutating the global Vuetify theme.
// On the way out, restore the signed-in wallet's accent, or the default theme
// when there is none, so a not-yet-created wallet never leaves the app re-themed.
onUnmounted(() => {
  restoreChainAccent(networks.networks[0].blockchain);
});
</script>
<style scoped>
.onboarding-wrapper {
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  align-self: safe center; /* vertically centered within the right column, never cut at the top */
  display: flex;
  flex-direction: column;
}

/* CONTENT */
.onboarding-content {
  width: 100%;
  min-width: 0;
  /* Consistent height across every step; only very tall steps (seed phrase)
     overflow and scroll inside. */
  height: 620px;
  max-height: calc(100vh - 80px);
  padding: var(--g-s-5);
  border-radius: var(--g-r-sheet) !important;
  display: flex;
  flex-direction: column;
  overflow: visible;
}

/* The first step never scrolls. It has the same card height as every other step, and on a
   shorter window it gives up space in steps instead: the intro line, then the method
   descriptions, then the labels move beside their controls, then the spacing and the title.
   All of it is set here, and read by StepStart.vue and NetworkSelector.vue. */
.onboarding-content--start {
  --start-gap: var(--g-s-4);
  --start-gap-tight: var(--g-s-3);
  --start-label-gap: var(--g-s-2);
  --start-note-gap: var(--g-s-2);
  --start-intro: block;
  --start-desc: block;
  --start-card-height: 75px;
  --start-card-pad: var(--g-s-2);
  height: auto;
  min-height: min(620px, calc(100vh - 80px));
  max-height: none;
}

.onboarding-content--start .content-desc { display: var(--start-intro); }

.onboarding-content--start :deep(.start-choice + .start-choice),
.onboarding-content--start :deep(.network-selector + .start-choice) {
  margin-top: var(--start-gap);
}
.onboarding-content--start :deep(.start-choice__label) {
  margin-bottom: var(--start-label-gap);
}

@media (max-height: 759px) {
  .onboarding-content--start {
    --start-gap: var(--g-s-3);
    --start-gap-tight: var(--g-s-2);
    --start-intro: none;
    padding: var(--g-s-4) var(--g-s-5);
  }
  .onboarding-content--start .content-header { margin-bottom: var(--g-s-3); }
}
@media (max-height: 679px) {
  .onboarding-content--start {
    --start-label-gap: var(--g-s-1);
    --start-note-gap: var(--g-s-1);
    --start-desc: none;
    --start-card-height: 44px;
  }
}
@media (max-height: 569px) and (min-width: 752px) {
  .onboarding-content--start :deep(:is(.start-choice, .import-row)) {
    display: grid;
    grid-template-columns: 104px minmax(0, 1fr);
    column-gap: 0;
    align-items: center;
  }
  .onboarding-content--start :deep(.start-choice__label) { margin-bottom: 0; }
}
@media (max-width: 440px) {
  .onboarding-content--start { --start-intro: none; }
}
@media (max-height: 519px), (max-height: 679px) and (max-width: 751px) {
  .onboarding-content--start {
    --start-gap: var(--g-s-2);
    --start-card-height: 40px;
    --start-card-pad: var(--g-s-1);
    --start-tile-pad: var(--g-s-1);
    --start-gap-inner: var(--g-s-1);
    padding: var(--g-s-2) var(--g-s-5);
  }
}
/* The shortest window has no line to spare for the title: it is left to screen readers. */
@media (max-height: 459px) {
  .onboarding-content--start { min-height: calc(100vh - 96px); }
  .onboarding-content--start .content-header {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: 0;
    overflow: hidden;
    clip-path: inset(50%);
  }
}

.onboarding-content--start .content-body {
  flex: 1 0 auto;
  overflow: visible;
}

.content-header {
  margin-bottom: var(--g-s-5);
}

/* Type comes from the ramp classes in the markup; these rules only space. */
.content-title {
  line-height: 1.2;
  margin-top: 2px;
}

.content-desc {
  line-height: 1.5;
  margin-top: var(--g-s-2);
}

.content-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  /* Never `visible`: beside a scrolling y-axis it computes to `auto`, and a button growing
     under the pointer then shows a horizontal scrollbar. The side padding, taken back by the
     margin, gives that growth room so the clip never cuts the button. */
  overflow-x: hidden;
  border-radius: 0;
  padding: 0 var(--g-s-3) var(--g-s-1);
  margin: 0 calc(-1 * var(--g-s-3));
  display: flex;
  flex-direction: column;
}

/* Each step fills the body so its action row pins to the card bottom; tall
   steps grow and the body scrolls. */
.content-body :deep(.onboarding-step) {
  flex: 1 0 auto;
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

/* A checkbox label carries a ramp class, which sets its tone, so Vuetify's
   medium-emphasis fade would only dim it a second time. */
.content-body :deep(.v-checkbox .v-label) {
  opacity: 1;
}

.content-body :deep(.onboarding-actions) {
  margin-top: auto;
  padding-top: var(--g-s-4);
  gap: var(--g-s-3);
}

/* A step may opt into an internal scroll (content scrolls, action row stays a
   fixed footer OUTSIDE the scrollbar). Such a step fills the body exactly so the
   outer .content-body never scrolls — the scrollbar lives on .step-scroll and
   covers content only. A step just needs to wrap its content in .step-scroll and
   keep .onboarding-actions as a sibling after it. */
.content-body :deep(.onboarding-step:has(.step-scroll)) {
  height: 100%;
  min-height: 0;
  flex: 1 1 auto;
}

.content-body :deep(.step-scroll) {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
}

.content-body :deep(.onboarding-step:has(.step-scroll) .onboarding-actions) {
  flex-shrink: 0;
  margin-top: 0;
  padding-top: var(--g-s-4);
  border-top: 1px solid var(--g-hairline-1);
}

/* Vuetify's .v-btn--block sets `flex: 1 0 auto` (for full-width in a row).
   Inside .onboarding-step (a flex column), that flex-grow:1 makes a block
   button stretch vertically to fill a short step's free space. Pin it to its
   natural height; min-width:100% from --block still gives full width. */
.content-body :deep(.onboarding-step .v-btn--block) {
  flex: 0 0 auto;
}

@media (max-width: 768px) {
  .onboarding-root {
    flex-direction: column;
  }
  .onboarding-rail {
    flex: 0 0 auto;
  }
}
</style>
