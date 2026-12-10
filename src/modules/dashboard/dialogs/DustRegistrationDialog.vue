<template>
  <BaseDialog
    :isOpen="isOpen"
    @close="$emit('close')"
    :title="t('midnight.registerForDust')"
    :subtitle="t('midnight.registerForDustSubtitle')"
    :loading="loading"
    icon="mdi-shield-star"
    :width="560"
    :min-height="480"
  >
    <v-card-text class="px-0" style="z-index: 1">
      <!-- Status pill: compact one-liner with a colored dot. Replaces the
           previous full-bleed v-alert which dominated the dialog visually. -->
      <div class="status-pill" :class="`status-pill--${statusKey}`">
        <span class="status-dot" :class="`status-dot--${statusKey}`"></span>
        <span class="status-pill-label">{{ statusLabel }}</span>
        <v-spacer />
        <span class="status-pill-help">{{ statusHelp }}</span>
      </div>
      <MidnightDustUpgradeNotice
        v-if="isOpen && dustLive.nativeRegistrationCleared.value && loggedWallet?.baseAddress"
        network="preprod"
        :address="loggedWallet.baseAddress"
      />
      <!-- Midnight data is paused: the relay can't show a registration yet. Its own
           line, not the pill's short help slot. -->
      <p v-if="pausedNoteShown" class="paused-note t-body-sm" data-test="dust-paused-note">
        {{ t('midnight.dataPaused.cnightPending') }}
      </p>

      <!-- Incoming DUST from a Cardano wallet just registered to this address
           (bound to a Cardano stake credential, so the status pill above, which
           tracks this wallet's own DUST account, can't show it). -->
      <div v-if="incomingCnightPending > 0" class="incoming-pending">
        <span class="status-dot status-dot--pending"></span>
        <span>{{ t('midnight.cnightIncomingPending', { count: incomingCnightPending }) }}</span>
        <v-spacer />
        <span class="status-pill-help" data-test="incoming-pending-help">{{ pendingHelp }}</span>
      </div>

      <!-- Hero card: the DUST recipient address. This is the thing the user is
           registering — give it visual weight. When dust=='' (legacy wallet),
           the same card swaps to an upgrade prompt instead of the address. -->
      <div class="recipient-card" v-if="dustAddress">
        <div class="recipient-label t-label">{{ t('midnight.dustRecipientAddress') }}</div>
        <div class="recipient-row">
          <div class="recipient-address">
            <div class="recipient-address-text">{{ middleTruncate(dustAddress, 18, 8) }}</div>
            <div class="recipient-network">{{ networkLabel }} · DUST address</div>
          </div>
          <CopyButton :value="dustAddress" small />
        </div>
      </div>

      <!-- Upgrade card: shown when dust='' so the legacy wallet user can derive.
           Same recipient-card shape so the layout doesn't shift between states. -->
      <div class="recipient-card recipient-card--upgrade" v-else>
        <div class="recipient-label t-label">{{ t('midnight.dustRecipientAddress') }}</div>
        <div class="upgrade-body">
          <v-icon size="small" color="amber" class="mr-2">mdi-alert-outline</v-icon>
          <span class="upgrade-text">
            {{ isPrfWallet ? t('midnight.upgradeAddressesNoticePrf') : t('midnight.upgradeAddressesNotice') }}
          </span>
        </div>
        <v-text-field
          v-if="!isPrfWallet"
          v-model="upgradePassword"
          :label="t('wallet.spendingPassword')"
          type="password"
          density="compact"
          variant="outlined"
          hide-details
          class="mt-2"
          :disabled="upgradeBusy"
          @keydown.enter="runUpgrade"
        />
        <div v-if="upgradeError" class="error--text text-caption mt-2">
          {{ upgradeError }}
        </div>
        <v-btn
          block
          size="small"
          color="primary"
          class="mt-3"
          :loading="upgradeBusy"
          :disabled="!isPrfWallet && !upgradePassword"
          @click="runUpgrade"
        >
          <v-icon size="small" start>{{ isPrfWallet ? 'mdi-fingerprint' : 'mdi-key-variant' }}</v-icon>
          {{ isPrfWallet ? t('midnight.authorizeWithPasskey') : t('midnight.deriveDustAddress') }}
        </v-btn>
      </div>

      <!-- Flow diagram: 3-stop horizontal map of the registration. Replaces
           the previous 3-bullet "How it works" block. Each stop is iconic. -->
      <div class="flow-diagram">
        <div class="flow-stop">
          <div class="flow-stop-icon flow-stop-icon--cardano">
            <v-icon size="small" color="white">mdi-link-variant</v-icon> <!-- theme-invariant: on the fixed coloured flow-stop disc -->
          </div>
          <div class="flow-stop-label">Cardano cNIGHT</div>
        </div>
        <div class="flow-arrow">
          <v-icon size="small" color="var(--g-text-3)">mdi-arrow-right</v-icon>
          <span class="flow-arrow-label t-label">{{ t('midnight.flowSign') }}</span>
        </div>
        <div class="flow-stop">
          <div class="flow-stop-icon flow-stop-icon--validator">
            <v-icon size="small" color="white">mdi-shield-key</v-icon> <!-- theme-invariant: on the fixed coloured flow-stop disc -->
          </div>
          <div class="flow-stop-label">{{ t('midnight.flowValidator') }}</div>
        </div>
        <div class="flow-arrow">
          <v-icon size="small" color="var(--g-text-3)">mdi-arrow-right</v-icon>
          <span class="flow-arrow-label t-label">{{ t('midnight.relayFewHours') }}</span>
        </div>
        <div class="flow-stop">
          <div class="flow-stop-icon flow-stop-icon--midnight">
            <v-icon size="small" color="white">mdi-star-four-points</v-icon> <!-- theme-invariant: on the fixed coloured flow-stop disc -->
          </div>
          <div class="flow-stop-label">{{ t('midnight.flowDust') }}</div>
        </div>
      </div>

      <!-- Generation stats: visible only after registration. Mirrors Cardano
           staking's "active delegation" detail surface. -->
      <div v-if="registrationStatus === 'Registered'" class="generation-stats">
        <div class="stat-pair">
          <div class="stat-label">{{ t('midnight.nightRegistered') }}</div>
          <div class="stat-value">{{ formatNight(nightRegistered) }} {{ nightCurrency }}</div>
        </div>
        <div class="stat-pair">
          <div class="stat-label">{{ t('midnight.generationRate') }}</div>
          <div class="stat-value">{{ formatDust(dustGenerating) }} {{ dustCurrency }}/s</div>
        </div>
        <div class="stat-pair">
          <div class="stat-label">{{ t('midnight.capacity') }}</div>
          <div class="stat-value">
            {{ formatDust(dustCurrent) }} / {{ formatDust(dustCap) }} {{ dustCurrency }}
          </div>
        </div>
        <v-progress-linear
          rounded
          color="var(--g-accent)"
          height="6"
          :model-value="capProgress"
          striped
          class="mt-2"
        />
      </div>
    </v-card-text>

    <!-- Primary action: gradient button matches the wallet's geroButton style.
         The CTA changes per status so the user always sees the right next step. -->
    <v-card-actions class="px-0 pt-0" style="display: block">
      <!-- Unregistered / Invalid: Midnight-native register (Path A) flow -->
      <template v-if="registrationPending || canRegister">
        <!-- Stage 1: pre-build CTA. For PRF wallets `startRegistration` skips
             straight to the PassKey gesture; password wallets get the input. -->
        <template v-if="registrationPending || !inSigningPhase">
          <!-- The server took a native registration the chain doesn't show yet
               (midnightDustRegistrationPending.ts): it stands in for Register,
               which isn't offered again meanwhile. Past the time limit it reads
               "Not confirmed", and Dismiss brings Register back. No Check again:
               the registration route returns only the extrinsic hash, which the
               indexer can't look up. Path B and the portal stay below. -->
          <div
            v-if="registrationPending"
            class="registration-pending"
            :class="registrationPending === 'pending' ? 'registration-pending--waiting glass-tier' : 'registration-pending--unconfirmed'"
            data-test="dust-registration-pending"
          >
            <v-icon size="16" :color="registrationPending === 'pending' ? undefined : 'warning'" class="registration-pending__icon" aria-hidden="true">
              {{ registrationPending === 'pending' ? 'mdi-clock-outline' : 'mdi-alert-circle-outline' }}
            </v-icon>
            <span class="registration-pending__text t-body-sm" role="status">
              {{ registrationPending === 'pending' ? t('midnight.dustRegistration.submitted') : t('midnight.pending.notConfirmed') }}
            </span>
            <GButton
              v-if="registrationPending === 'unconfirmed'"
              tier="tertiary"
              compact
              data-test="dust-registration-dismiss"
              @click="dismissRegistrationPending()"
            >{{ t('midnight.pending.dismiss') }}</GButton>
          </div>
          <template v-else>
            <v-btn
              block
              size="large"
              class="geroButton"
              :disabled="!dustAddress"
              :aria-disabled="writesPaused ? 'true' : undefined"
              :aria-describedby="writesPaused ? 'dust-register-paused' : undefined"
              :ripple="!writesPaused"
              data-test="dust-register"
              @click="startRegistration"
            >
              <v-icon start>mdi-shield-plus</v-icon>
              {{ t('midnight.registerForDust') }}
            </v-btn>
            <!-- Native registration is held (update required, the network upgrade, or
                 a rebuild in progress): Register stays, held but focusable, with this
                 reason linked to it. The Cardano-held NIGHT sources below stay available. -->
            <GNote
              v-if="writesPaused"
              id="dust-register-paused"
              :icon="sendHold.icon.value"
              role="status"
              class="mt-2"
              data-test="dust-register-paused"
            >
              {{ writesHeldText }}
            </GNote>
          </template>

          <!-- Path B: register Cardano-held NIGHT natively (cross-wallet DUST
               sources panel), with the external portal kept as a low-prominence
               fallback. -->
          <v-btn block variant="outlined" class="mt-3" @click="sourcesOpen = true">
            <v-icon start size="small">mdi-source-branch</v-icon>
            {{ t('midnight.dustSourcesTitle') }}
          </v-btn>
          <div class="text-center mt-2">
            <v-btn size="small" variant="text" color="var(--g-text-2)" @click="openRedemptionPortal">
              <v-icon size="small" start>mdi-open-in-new</v-icon>
              {{ t('midnight.openRedemptionPortal') }}
            </v-btn>
          </div>
        </template>

        <!-- Stage 2: password input (or PassKey gesture) + Sign & Register.
             Path A is a single round-trip: build + sign + submit in one BG call. -->
        <template v-else>
          <v-text-field
            v-if="!isPrfWalletForSign"
            v-model="localPassword"
            :label="t('wallet.spendingPassword')"
            type="password"
            variant="outlined"
            density="compact"
            :disabled="submitBusy"
            @keydown.enter="confirmRegistration"
            class="mb-2"
          />

          <div v-if="submitError" class="error--text text-caption mb-2">
            {{ submitError }}
          </div>

          <v-btn
            block
            size="large"
            class="geroButton"
            :loading="submitBusy"
            :disabled="!canConfirmRegistration"
            @click="confirmRegistration"
          >
            <v-icon start>{{ isPrfWalletForSign ? 'mdi-fingerprint' : 'mdi-shield-check' }}</v-icon>
            {{ isPrfWalletForSign ? t('midnight.authorizeWithPasskey') : t('midnight.signAndRegister') }}
          </v-btn>

          <div class="text-center mt-2">
            <v-btn size="small" variant="text" :disabled="submitBusy" @click="resetRegistrationState">
              {{ t('common.cancel') }}
            </v-btn>
          </div>
        </template>
      </template>

      <v-btn
        v-else-if="registrationStatus === 'Pending'"
        block
        size="large"
        variant="outlined"
        @click="$emit('close')"
      >
        <v-icon start>mdi-clock-outline</v-icon>
        {{ t('common.close') }}
      </v-btn>
      <template v-else>
        <v-btn block size="large" variant="outlined" @click="$emit('close')">
          {{ t('common.done') }}
        </v-btn>
        <div class="text-center mt-2">
          <v-btn size="small" variant="text" color="var(--g-text-2)" @click="sourcesOpen = true">
            <v-icon size="small" start>mdi-source-branch</v-icon>
            {{ t('midnight.dustSourcesTitle') }}
          </v-btn>
        </div>
      </template>
    </v-card-actions>

    <!-- Cross-wallet DUST sources (Path B): register/redirect Cardano-held
         NIGHT to generate DUST at this wallet's own DUST address. -->
    <CnightDustSourcesDialog :isOpen="sourcesOpen" @close="sourcesOpen = false" />
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, toRefs, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import GNote from '@/shared/components/GNote.vue';
import MidnightDustUpgradeNotice from '@/shared/components/MidnightDustUpgradeNotice.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { geroStore } from '@/stores/geroStore';
import CnightDustSourcesDialog from '@/modules/dashboard/dialogs/CnightDustSourcesDialog.vue';
import { midnightStore } from '@/stores/midnightStore';
import { walletStore } from '@/stores/walletStore';
import { Network } from '@/models/types';
import { resolveAccountIndex, secretsWalletId } from '@/shared/utils/walletAccount';
import { MIDNIGHT_DECIMALS } from '@/chains/midnight/midnightTypes';
import { useTranslation } from '@/shared/composables/useTranslation';
import { useMidnightDustLive } from '@/shared/composables/useMidnightDustLive';
import { useMidnightSendHold } from '@/shared/composables/useMidnightSendHold';
import { useMidnightDataFreshness } from '@/shared/composables/useMidnightDataFreshness';
import { useApprovalFreshness, awaitFreshApproval } from '@/shared/composables/useApprovalFreshness';
import { useRawPrfPopup } from '@/shared/composables/useRawPrfPopup';
import { useNow } from '@/shared/composables/useNow';
import {
  clearDustRegistrationPending, confirmDustRegistrationPending, dustRegistrationPendingRevision, dustRegistrationPendingState, markDustRegistrationPending,
  pruneDustRegistrationPending,
} from '@/chains/midnight/midnightDustRegistrationPending';
import { getDustPendingForDestination } from '@/shared/composables/useDustPending';
import snackbar from '@/plugins/snackbar';

const props = defineProps<{ isOpen: boolean; recoverFee?: boolean; sidePanel?: boolean }>();
defineEmits<{ (e: 'close'): void }>();

const { t } = useTranslation();
const loading = ref(false);
/** Cross-wallet DUST sources panel (Path B). */
const sourcesOpen = ref(false);

// Legacy-wallet upgrade state
const upgradePassword = ref('');
const upgradeBusy = ref(false);
const upgradeError = ref<string | null>(null);

const { addresses, balances, dustState } = toRefs(midnightStore);
const { loggedWallet } = toRefs(walletStore);

const encryptionMethod = computed<'password' | 'prf' | undefined>(
  () => loggedWallet.value?.encryptionMethod,
);
const isPrfWallet = computed(() => encryptionMethod.value === 'prf');

const NIGHT_DIVISOR = 10n ** BigInt(MIDNIGHT_DECIMALS.NIGHT);
const DUST_DIVISOR = 10n ** BigInt(MIDNIGHT_DECIMALS.DUST);

const isMainnet = computed(() => loggedWallet.value?.network === Network.MAINNET);
const nightCurrency = computed(() => (isMainnet.value ? 'NIGHT' : 'tNIGHT'));
const dustCurrency = computed(() => (isMainnet.value ? 'DUST' : 'tDUST'));
const networkLabel = computed(() => loggedWallet.value?.network ?? Network.MAINNET);

const dustAddress = computed(() => addresses.value?.dust ?? '');

// Incoming cNIGHT registrations targeting THIS wallet's DUST address: a Cardano
// wallet (possibly a different seed) was just registered to generate DUST here.
// Bound to the Cardano stake credential, so this wallet's own dustState won't
// reflect it — surface it from the local pending tracker. Refreshed on open.
const incomingCnightPending = ref(0);
function refreshIncomingPending() {
  incomingCnightPending.value = dustAddress.value
    ? getDustPendingForDestination(dustAddress.value).length
    : 0;
}
watch(() => props.isOpen, (open) => { if (open) refreshIncomingPending(); }, { immediate: true });
watch(dustAddress, refreshIncomingPending);

// Live DUST state — polled from Nexus every 5s, extrapolated locally
// every 1s. Module-scoped singleton so the portfolio + this dialog share
// one poll loop.
const dustLive = useMidnightDustLive();

// ── A native registration the server took, until the chain shows it ──
const pendingNow = useNow(30_000);
const registrationPending = computed(() => {
  void dustRegistrationPendingRevision.value; // re-read after every write
  return dustRegistrationPendingState(loggedWallet.value?.baseAddress ?? '', pendingNow.value);
});
// Old records and those of removed wallets go (only once the wallet list is there).
onMounted(() => {
  const known = Object.values(geroStore.wallets ?? {}).map((w) => (w as { baseAddress?: string }).baseAddress ?? '');
  pruneDustRegistrationPending(known.includes(loggedWallet.value?.baseAddress ?? '') ? known : []);
});
function dismissRegistrationPending() {
  clearDustRegistrationPending(loggedWallet.value?.baseAddress ?? '');
}
const nightRegistered = computed(() => {
  if (dustLive.hasData.value) return dustLive.nightRegistered.value;
  return balances.value?.nightRegistered ?? 0n;
});
const dustGenerating = computed(() => {
  if (dustLive.hasData.value) return dustLive.dustGenerating.value;
  return balances.value?.dustGenerating ?? 0n;
});

// Must read the SUMMED status (Path A + Path B), not the raw Path-A-only
// store field — otherwise a Path-B-registered wallet shows "Registered" on
// the dashboard battery but this dialog still renders the Unregistered
// branch with a "Register for DUST generation" CTA, exactly the false
// prompt this feature exists to remove.
// `useMidnightDustLive.registrationStatus` already implements this exact
// hasData-gated Path-A-signal-vs-store fallback internally (see its
// computed) — re-deriving it here just gives the rule a second place to
// drift from the source of truth.
const registrationStatus = computed<'Unregistered' | 'Pending' | 'Registered' | 'Invalid'>(
  () => dustLive.registrationStatus.value as 'Unregistered' | 'Pending' | 'Registered' | 'Invalid',
);
const canRegister = computed(() => registrationStatus.value === 'Unregistered' || registrationStatus.value === 'Invalid'
  || (props.recoverFee && registrationStatus.value === 'Registered' && dustLive.canRecoverNativeRegistration.value));
// Portfolio and recovery share a receipt. A cached Registered status can predate its submission.
watch([() => loggedWallet.value?.baseAddress, registrationStatus, () => dustLive.nativeRegistrationConfirmedAt.value],
  ([address, status, confirmedAt]) => {
    if (!address) return;
    if (status === 'Pending') clearDustRegistrationPending(address);
    else if (confirmedAt) confirmDustRegistrationPending(address, confirmedAt);
  }, { immediate: true });

// Live DUST balance + cap — composable handles polling + 1s tick. Fall back
// to gero-sync's AccountInfo snapshot before the first poll completes.
const dustCurrent = computed<bigint>(() => {
  if (dustLive.hasData.value) return dustLive.dustBalance.value;
  return dustState.value?.current ?? 0n;
});
const dustCap = computed(() => {
  if (dustLive.hasData.value) return dustLive.dustCap.value;
  return dustState.value?.cap ?? 0n;
});
const capProgress = computed(() => {
  if (dustCap.value === 0n) return 0;
  const pct = Number((dustCurrent.value * 10000n) / dustCap.value) / 100;
  return Math.min(100, pct);
});

const statusKey = computed(() => {
  switch (registrationStatus.value) {
    case 'Registered': return 'registered';
    case 'Pending': return 'pending';
    case 'Invalid': return 'invalid';
    default: return 'unregistered';
  }
});

const statusLabel = computed(() => {
  switch (registrationStatus.value) {
    case 'Registered': return t('midnight.statusRegistered');
    case 'Pending': return t('midnight.statusPending');
    case 'Invalid': return t('midnight.statusInvalid');
    default: return t('midnight.statusUnregistered');
  }
});

// While Midnight data is paused the relay cannot show a registration, so
// "a few hours" would be a promise the wallet cannot keep.
const { paused: midnightDataPaused } = useMidnightDataFreshness();
// The pill keeps its short help; while paused that help is dropped and the
// sentence goes on its own line under the pill.
const pendingHelp = computed(() => (midnightDataPaused.value ? '' : t('midnight.relayFewHours')));
const pausedNoteShown = computed(() => midnightDataPaused.value
  && (registrationStatus.value === 'Pending' || incomingCnightPending.value > 0));

const statusHelp = computed(() => {
  switch (registrationStatus.value) {
    case 'Registered': return '';
    case 'Pending': return pendingHelp.value;
    case 'Invalid': return '';
    default: return '';
  }
});

function formatBigDecimal(value: bigint, divisor: bigint, fractionDigits: number): string {
  if (value < 0n) value = 0n;
  const whole = value / divisor;
  const remainder = value % divisor;
  if (fractionDigits === 0) return whole.toLocaleString('en-US');
  const remainderStr = remainder.toString().padStart(divisor.toString().length - 1, '0');
  const fraction = remainderStr.slice(0, fractionDigits).padEnd(fractionDigits, '0');
  return `${whole.toLocaleString('en-US')}.${fraction}`;
}

function formatNight(value: bigint): string {
  return formatBigDecimal(value, NIGHT_DIVISOR, 2);
}

function formatDust(value: bigint): string {
  return formatBigDecimal(value, DUST_DIVISOR, 4);
}

function middleTruncate(s: string, head = 16, tail = 8): string {
  if (!s || s.length <= head + tail + 1) return s;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

async function runUpgrade() {
  const current = registrationApproval.capture();
  if (upgradeBusy.value || !current()) return;
  upgradeError.value = null;
  const wallet = loggedWallet.value;
  if (!wallet) {
    upgradeError.value = 'No wallet logged in';
    return;
  }

  upgradeBusy.value = true;
  try {
    let mnemonic = '';
    if (isPrfWallet.value) {
      if (!wallet.prfEncryptedMnemonic) {
        throw new Error('PRF wallet has no encrypted mnemonic. Re-restore from your seed phrase.');
      }
      if (!wallet.webAuthnCredentialId) {
        throw new Error('PRF wallet missing credential ID. Re-pair your PassKey or re-restore.');
      }
      let prf: Uint8Array | undefined;
      try {
        if (props.sidePanel) {
          prf = await requestRawPrf(current, wallet.id);
          const { decryptMnemonicWithPrfOutput } = await import('@/shared/utils/webauthn-prf');
          if (!current()) return;
          mnemonic = await decryptMnemonicWithPrfOutput(wallet.prfEncryptedMnemonic, prf,
            wallet.webAuthnCredentialId, secretsWalletId(wallet).toString());
        } else {
          const { decryptMnemonicWithPrf } = await import('@/shared/utils/webauthn-prf');
          if (!current()) return;
          mnemonic = await decryptMnemonicWithPrf(wallet.prfEncryptedMnemonic, wallet.webAuthnCredentialId,
            secretsWalletId(wallet).toString());
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        throw new Error(`PassKey authorization failed: ${msg}`);
      } finally {
        prf?.fill(0);
      }
    } else {
      if (!wallet.encryptedMnemonic) {
        throw new Error('Wallet has no encrypted mnemonic. Re-restore from your seed phrase.');
      }
      const { decrypt, SecretPurpose } = await import('@/shared/utils/crypto');
      try {
        mnemonic = decrypt(wallet.encryptedMnemonic, upgradePassword.value, SecretPurpose.Mnemonic);
      } catch {
        throw new Error('Wrong spending password');
      }
    }

    const { deriveMidnightAddresses } = await import('@/chains/midnight/midnightKeyManager');
    if (!current()) return;
    const derived = await deriveMidnightAddresses(mnemonic, wallet.network, resolveAccountIndex(wallet));

    const { Messaging } = await import('@/chrome/messaging');
    const { MessageTypes } = await import('@/models/MessageTypes');
    if (!current()) return;
    const response = await Messaging.sendToBackgroundFromOptions({
      method: MessageTypes.UPDATE_MIDNIGHT_PUBLIC_KEY,
      data: {
        walletId: wallet.id,
        publicKey: JSON.stringify(derived),
      },
    }) as { data: { success: boolean; error?: string } };
    if (!response?.data?.success) {
      throw new Error(response?.data?.error || 'Failed to persist updated addresses');
    }

    const { midnightActions } = await import('@/stores/midnightStore');
    if (!current()) return;
    midnightActions.setActive(derived);

    upgradePassword.value = '';
  } catch (e) {
    if (current()) upgradeError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (current()) upgradeBusy.value = false;
  }
}

async function openRedemptionPortal() {
  if (dustAddress.value && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(dustAddress.value);
    } catch {
      // Clipboard write can fail in restricted contexts; not fatal.
    }
  }
  // The dedicated DUST mapping portal (NOT redeem.midnight.gd, which is the
  // Glacier Drop claim portal and has no DUST registration flow).
  const portalUrl = isMainnet.value
    ? 'https://midnight-dust-mainnet.nethermind.io/'
    : 'https://dust.preview.midnight.network/';
  window.open(portalUrl, '_blank', 'noopener,noreferrer');
}

// ─── DUST registration — Path A (Midnight-native NIGHT-for-DUST) ─────────────
//
// The wallet's own NIGHT UTxOs get registered to generate DUST for the
// wallet's own DUST address. Signed locally with the NightExternal key
// (same key the unshielded send pipeline already uses). No Cardano
// interaction, no ADA needed.
//
// Two phases:
//   • Stage 1: user clicks "Register" → spending password or PassKey gesture
//     gathered → call `registerNightForDust` which orchestrates
//     getKeys → build → sign → submit in one round-trip.
//   • UI lock during the round-trip (5–10s).
//
// Path B (Cardano-side mapping validator) remains in the codebase for users
// holding cNIGHT on Cardano but is no longer the primary action — see the
// Cardano wallet view for that flow (planned).

const submitBusy = ref(false);
const submitError = ref<string | null>(null);
/** Spending-password input bound to the password wallet sign UI. */
const localPassword = ref('');
/** Switches the action area from "Register" CTA to the password / PassKey gate. */
const inSigningPhase = ref(false);
/**
 * Why native registration on this wallet's network is held, if it is, as one
 * reason: update required, the network upgrade, or a rebuild in progress
 * (useMidnightSendHold.ts). `writesPaused` is "held for any of them".
 */
const sendHold = useMidnightSendHold(() => loggedWallet.value?.network);
const writesPaused = sendHold.held;
const writesHeldText = sendHold.registrationText;
// Turned on while the password step is open: back out, so no password or PassKey is asked for.
watch(writesPaused, (paused) => {
  if (paused && inSigningPhase.value && !submitBusy.value) resetRegistrationState();
});

const isPrfWalletForSign = computed(() => isPrfWallet.value);
const { requestRawPrf, cancelPopups } = useRawPrfPopup();
const registrationApproval = useApprovalFreshness(
  () => [loggedWallet.value?.id, loggedWallet.value?.network, loggedWallet.value?.webAuthnCredentialId,
    loggedWallet.value?.baseAddress, dustAddress.value, writesPaused.value, canRegister.value],
  () => props.isOpen && !walletStore.isLocked,
  () => {
    cancelPopups();
    resetRegistrationState();
    upgradeBusy.value = false;
    upgradePassword.value = '';
    upgradeError.value = null;
  },
);

function resetRegistrationState() {
  submitBusy.value = false;
  submitError.value = null;
  inSigningPhase.value = false;
  localPassword.value = '';
}

function startRegistration() {
  if (!dustAddress.value || writesPaused.value || registrationPending.value) return;
  if (!canRegister.value || submitBusy.value) return;
  // For PRF wallets, kick straight into the PassKey gesture (no input field).
  // For password wallets, show the inline password field first.
  inSigningPhase.value = true;
  if (isPrfWalletForSign.value) {
    confirmRegistration();
  }
}

const canConfirmRegistration = computed(() => {
  if (submitBusy.value || writesPaused.value) return false;
  if (!dustAddress.value) return false;
  if (isPrfWalletForSign.value) return true;
  return !!localPassword.value;
});

async function confirmRegistration() {
  const wallet = loggedWallet.value;
  const current = registrationApproval.capture();
  if (!wallet || !current() || !canRegister.value || registrationPending.value || submitBusy.value || writesPaused.value) return;
  if (!dustAddress.value) return;
  if (!wallet.baseAddress) {
    submitError.value = 'Wallet missing Midnight address';
    snackbar.setError(submitError.value);
    return;
  }

  const { baseAddress: fromAddress, network } = wallet;
  const receiver = dustAddress.value;
  const password = isPrfWalletForSign.value ? undefined : localPassword.value;
  let prfSecret: Uint8Array | undefined;
  submitBusy.value = true;
  submitError.value = null;
  try {
    if (isPrfWalletForSign.value) {
      if (!wallet.webAuthnCredentialId) {
        throw new Error('PRF wallet missing credential ID');
      }
      if (props.sidePanel) {
        prfSecret = await requestRawPrf(current, wallet.id);
      } else {
        const { evaluateWalletPrf } = await import('@/shared/utils/passkeyPrf');
        prfSecret = await awaitFreshApproval(async () => new Uint8Array(await evaluateWalletPrf(wallet)), current);
      }
    }

    const { registerNightForDust } = await import('@/services/midnight-tx.service');
    if (!current()) return;
    const result = await registerNightForDust(
      network,
      {
        fromAddress,
        dustReceiverAddressBech32: receiver,
      },
      { password, prfSecret },
      current,
    );

    // Branch on the typed outcome (Dynamic.xyz-style status enum) so the user
    // sees the right next step instead of a raw HTTP error.
    if (result.status === 'submitted') {
      // Submitted, not registered: the dialog shows "Waiting for confirmation"
      // and offers no second Register until the chain shows it.
      markDustRegistrationPending(fromAddress, result.txHash ?? '');
      if (current()) resetRegistrationState();
    } else if (!current()) {
      return;
    } else if (result.status === 'no_night_utxos') {
      // Not a failure — the wallet just needs funding first. Keep the dialog
      // open with actionable guidance rather than a scary error toast.
      submitError.value = t('midnight.dustNeedsNightFirst');
      snackbar.setError(submitError.value);
    } else if (result.message === 'NO_COLLATERAL') {
      submitError.value = t('midnight.dustNoCollateral');
      snackbar.setError(submitError.value);
    } else {
      submitError.value = result.message || t('midnight.dustRegistrationFailed');
      snackbar.setError(submitError.value);
    }
  } catch (e) {
    if (!current()) return;
    // registerNightForDust only throws for truly unexpected errors now
    // (credential decrypt, PRF ceremony) — expected states come back as a
    // typed outcome above.
    submitError.value = e instanceof Error ? e.message : String(e);
    snackbar.setError(submitError.value);
  } finally {
    prfSecret?.fill(0);
    if (current()) submitBusy.value = false;
  }
}

void props;
</script>

<style scoped lang="scss">
/* ── Status pill ─────────────────────────────────────────────────────────────
   Compact one-liner replacing the previous full-bleed alert. Color-coded dot
   communicates state at a glance without dominating the dialog. */

.status-pill {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--g-r-control);
  background: var(--g-hairline-1);
  border: 1px solid var(--g-hairline-1);
  margin-bottom: 16px;
  font-size: 12px;
}

/* Incoming-cNIGHT pending row: sits just under the status pill, warning-tinted
   like the pending state. */
.incoming-pending {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--g-r-control);
  background: var(--g-warning-fill);
  border: 1px solid var(--g-warning-line);
  margin-top: -8px;
  margin-bottom: 16px;
  font-size: 12px;
  font-weight: 600;
  color: var(--g-text-1);
}

.registration-pending {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  min-height: var(--g-btn-h);
  padding: var(--g-s-2) var(--g-s-3);
  border-radius: var(--g-r-control);
  color: var(--g-text-1);
}

/* Submitted and waiting: neutral, the nested glass tier. */
.registration-pending--waiting .registration-pending__icon {
  color: var(--g-text-2);
}

/* Not confirmed after the time limit: the muted warning pair. */
.registration-pending--unconfirmed {
  background: var(--g-warning-fill);
  border: 1px solid var(--g-warning-line);
}

.registration-pending__text {
  flex: 1;
  min-width: 0;
}

.status-pill-label {
  font-weight: 600;
  color: var(--g-text-1);
}

.status-pill-help {
  color: var(--g-text-3);
  font-size: 11px;
  font-family: var(--g-font-mono);
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  position: relative;
}

.status-dot::after {
  content: '';
  position: absolute;
  inset: -3px;
  border-radius: 50%;
  opacity: 0.5;
  animation: dot-pulse 2.4s ease-in-out infinite;
}

.status-dot--unregistered { background: var(--g-text-3); }
.status-dot--unregistered::after { background: var(--g-text-3); }

.status-dot--pending { background: var(--g-warning); }
.status-dot--pending::after { background: var(--g-warning); }

.status-dot--registered { background: var(--g-success); }
.status-dot--registered::after { background: var(--g-success); }

.status-dot--invalid { background: var(--g-error); }
.status-dot--invalid::after { background: var(--g-error); }

@keyframes dot-pulse {
  0%, 100% { transform: scale(1); opacity: 0.4; }
  50% { transform: scale(1.6); opacity: 0; }
}

.status-pill--unregistered {
  border-color: var(--g-hairline-1);
}
.status-pill--pending {
  background: var(--g-warning-fill);
  border-color: var(--g-warning-line);
}
.status-pill--registered {
  background: var(--g-success-fill);
  border-color: var(--g-success-line);
}
.status-pill--invalid {
  background: var(--g-error-fill);
  border-color: var(--g-error-line);
}

/* ── Recipient card ──────────────────────────────────────────────────────────
   The DUST address is the focal element of the dialog — give it a card with
   real visual weight so the user knows that's what they're mapping TO. */

.recipient-card {
  background: var(--g-warning-fill);
  border: 1px solid var(--g-warning-line);
  border-radius: var(--g-r-card);
  padding: 14px 16px;
  margin-bottom: 16px;
}

.recipient-card--upgrade {
  background: var(--g-warning-fill);
  border-color: var(--g-warning-line);
}

.recipient-label {
  margin-bottom: 8px;
}

.recipient-row {
  display: flex;
  align-items: center;
}

.recipient-address {
  flex: 1 1 auto;
  min-width: 0;
}

.recipient-address-text {
  font-family: var(--g-font-mono);
  font-size: 13px;
  color: var(--g-text-1);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.recipient-network {
  font-size: 11px;
  color: var(--g-text-3);
  margin-top: 2px;
}

.upgrade-body {
  display: flex;
  align-items: flex-start;
  font-size: 12px;
  color: var(--g-text-2);
  line-height: 1.5;
}

.upgrade-text {
  flex: 1 1 auto;
}

/* ── Flow diagram ────────────────────────────────────────────────────────────
   Horizontal 3-stop map. Replaces the prior 3-bullet "How it works" block —
   the icons + arrows communicate the cross-chain flow at a glance. */

.flow-diagram {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 12px 0 16px;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--g-hairline-1);
}

.flow-stop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  min-width: 0;
}

.flow-stop-icon {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--g-hairline-2);
}

.flow-stop-icon--cardano {
  background: linear-gradient(135deg, #0033ad 0%, #1c4ec5 100%);
}

.flow-stop-icon--validator {
  background: linear-gradient(135deg, #3a3a4a 0%, #6b6b8a 100%);
}

.flow-stop-icon--midnight {
  background: linear-gradient(135deg, #00838f 0%, #00bcd4 100%);
}

.flow-stop-label {
  font-size: 11px;
  color: var(--g-text-2);
  text-align: center;
  white-space: nowrap;
  font-weight: 500;
}

.flow-arrow {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  min-width: 0;
}

/* ── Generation stats (post-registration) ──────────────────────────────────── */

.generation-stats {
  @include g-glass-tier(false);
  border-radius: var(--g-r-control);
  padding: 12px 14px;
  margin-top: 8px;
}

.stat-pair {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 4px 0;
}

.stat-label {
  font-size: 11px;
  color: var(--g-text-3);
}

.stat-value {
  font-family: var(--g-font-mono);
  font-size: 12px;
  font-weight: 500;
  color: var(--g-text-1);
}
/* "Midnight data is paused" under the status pill, on the spacing grid. */
.paused-note {
  margin: var(--g-s-2) 0 0;
}
</style>
