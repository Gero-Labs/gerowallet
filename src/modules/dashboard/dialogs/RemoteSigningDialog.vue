<template>
  <v-dialog
    :model-value="isOpen"
    max-width="480"
    scrollable
    @update:model-value="(v) => { if (!v) $emit('close'); }"
  >
    <v-card class="liquid-glass remote-signing-card" rounded="lg">
      <v-card-title class="d-flex align-center px-4 pt-4 pb-2">
        <v-icon start color="var(--g-text-0)" class="mr-2">mdi-cellphone-link</v-icon>
        <span class="rs-title">{{ $t('crossDevice.settings.title') }}</span>
        <v-spacer />
        <v-btn icon variant="text" size="small" @click="$emit('close')"><v-icon>mdi-close</v-icon></v-btn>
      </v-card-title>

      <v-card-text class="px-4 pb-4">
        <!-- Master enable -->
        <div class="rs-row d-flex align-center">
          <div class="flex-grow-1">
            <div class="rs-label">{{ $t('crossDevice.settings.enable') }}</div>
            <div class="rs-hint">{{ $t('crossDevice.settings.enableHint') }}</div>
          </div>
          <v-switch
            :model-value="enabled"
            :loading="busy"
            color="var(--g-accent)"
            inset
            hide-details
            class="mt-0 ml-2"
            @update:model-value="onToggleEnabled"
          />
        </div>

        <template v-if="enabled">
          <!-- A1: no valid wallet-control proof for this device; re-sign one under auth -->
          <v-alert v-if="needsProof" density="compact" variant="text" type="warning" class="rs-note mt-3 mb-0">
            <div class="d-flex align-center">
              <span class="rs-note-text flex-grow-1">{{ $t('crossDevice.settings.reconfirmBody') }}</span>
              <v-btn size="small" variant="outlined" color="warning" class="ml-3" :loading="busy" @click="startReconfirm">
                {{ $t('crossDevice.settings.reconfirm') }}
              </v-btn>
            </div>
          </v-alert>

          <v-divider class="rs-divider" />

          <!-- Signing policy -->
          <div class="rs-label mb-1">{{ $t('crossDevice.settings.policy') }}</div>
          <v-radio-group :model-value="policy" hide-details class="mt-0 rs-policy" @update:model-value="onPolicyChange">
            <v-radio value="ask" color="var(--g-accent)">
              <template #label>
                <div>
                  <div class="rs-radio-title">{{ $t('crossDevice.settings.policyAsk') }}</div>
                  <div class="rs-hint">{{ $t('crossDevice.settings.policyAskHint') }}</div>
                </div>
              </template>
            </v-radio>
            <v-radio value="require_remote" color="var(--g-accent)" :disabled="!hasPairedDevice">
              <template #label>
                <div>
                  <div class="rs-radio-title">{{ $t('crossDevice.settings.policyRequire') }}</div>
                  <div class="rs-hint">
                    {{ hasPairedDevice ? $t('crossDevice.settings.policyRequireHint') : $t('crossDevice.settings.needTrustedForPolicy') }}
                  </div>
                </div>
              </template>
            </v-radio>
          </v-radio-group>

          <!-- XDP master switch (R6). About Midnight, though it lives here: the phone's Midnight
               transaction comes over this wallet's pairing. Shown only where it can matter
               (`offersProving`), with the divider that sets it apart. -->
          <template v-if="offersProving">
            <v-divider class="rs-divider" />

            <div class="rs-row d-flex align-center">
              <div class="flex-grow-1">
                <div class="rs-label">{{ $t('crossDevice.settings.serveProofs') }}</div>
                <div class="rs-hint">{{ $t('crossDevice.settings.serveProofsHint') }}</div>
              </div>
              <v-switch
                :model-value="serveProofs"
                :loading="busy"
                color="var(--g-accent)"
                inset
                hide-details
                class="mt-0 ml-2"
                @update:model-value="onToggleServeProofs"
              />
            </div>
            <div v-if="serveProofs" class="rs-hint rs-serve-note">
              {{ $t('crossDevice.settings.serveProofsRequirement') }}
              <CommandBlock :command="dockerRunCommand" class="rs-command" />
            </div>
          </template>

          <v-divider class="rs-divider" />

          <!-- This device -->
          <div v-if="selfEntry" class="rs-label mb-2">{{ $t('crossDevice.settings.thisDevice') }}</div>
          <div v-if="selfEntry" class="rs-device rs-self d-flex align-center">
            <v-icon class="mr-3" color="var(--g-text-3)">{{ platformIcon(selfEntry.device.platform) }}</v-icon>
            <div class="flex-grow-1">
              <div class="rs-device-label">{{ selfEntry.device.label || $t('crossDevice.settings.unnamed') }}</div>
              <div class="rs-fingerprint">{{ fingerprint(selfEntry.device.pubKey) }}</div>
            </div>
          </div>

          <!-- QR scan-to-pair: the fast path — the phone's camera does the pairing -->
          <v-btn
            v-if="!isHardwareWallet"
            block
            color="var(--g-accent)"
            class="black--text font-weight-bold rs-pair-btn"
            @click="openPairingQr"
          >
            <v-icon start size="small">mdi-qrcode-scan</v-icon>
            {{ $t('crossDevice.pair.button') }}
          </v-btn>

          <!-- Other devices -->
          <div class="rs-label mb-2 mt-3">{{ $t('crossDevice.settings.detected') }}</div>
          <p class="rs-pair-hint">{{ $t('crossDevice.settings.pairHint') }}</p>

          <div v-if="deviceList.length === 0" class="rs-empty">
            <v-icon color="var(--g-text-3)" class="mb-1">mdi-cellphone-off</v-icon>
            <div class="rs-hint">{{ $t('crossDevice.settings.noDevices') }}</div>
            <div class="rs-hint">{{ $t('crossDevice.settings.noDevicesHint') }}</div>
          </div>

          <div
            v-for="entry in deviceList"
            :key="entry.device.deviceId"
            class="rs-device d-flex align-center"
            :class="{ 'rs-trusted': entry.trusted, 'rs-offline': !entry.online }"
          >
            <v-icon class="mr-3" :color="entry.trusted ? 'var(--g-accent)' : 'var(--g-text-3)'">
              {{ platformIcon(entry.device.platform) }}
            </v-icon>
            <div class="flex-grow-1">
              <div class="rs-device-label">
                {{ entry.device.label || $t('crossDevice.settings.unnamed') }}
                <span
                  v-if="entry.trusted"
                  class="rs-badge"
                  :class="pairVerified(entry.device.deviceId) ? 'rs-verified' : 'rs-sas'"
                >
                  <v-icon size="x-small" :color="pairVerified(entry.device.deviceId) ? 'success' : 'var(--g-text-3)'">
                    {{ pairVerified(entry.device.deviceId) ? 'mdi-shield-check' : 'mdi-shield-account-outline' }}
                  </v-icon>
                  {{ pairVerified(entry.device.deviceId) ? $t('crossDevice.settings.walletVerified') : $t('crossDevice.settings.sasOnly') }}
                </span>
                <span class="rs-status t-label" :class="entry.online ? 'rs-online' : 'rs-off'">
                  {{ entry.online ? $t('crossDevice.settings.online') : $t('crossDevice.settings.offline') }}
                </span>
              </div>
              <div class="rs-fingerprint">{{ fingerprint(entry.device.pubKey) }}</div>
              <div v-if="entry.trusted && trustedAt(entry.device.deviceId)" class="rs-hint">
                {{ $t('crossDevice.settings.trustedOn', { date: trustedAt(entry.device.deviceId) }) }}
              </div>
              <!-- XDP: per-device serving. Only for paired devices, and only
                   once the master switch is on — a lone per-device toggle that
                   silently does nothing is worse than not showing it. -->
              <div v-if="entry.trusted && serveProofs" class="rs-serve d-flex align-center mt-1">
                <v-switch
                  :model-value="deviceServes(entry.device.deviceId)"
                  :loading="busy"
                  color="var(--g-accent)"
                  inset
                  hide-details
                  density="compact"
                  class="mt-0 mr-2"
                  @update:model-value="onToggleDeviceServe(entry.device.deviceId, $event)"
                />
                <span class="rs-hint">{{ $t('crossDevice.settings.serveThisDevice') }}</span>
              </div>
            </div>
            <v-btn
              v-if="!entry.trusted"
              size="small"
              variant="outlined"
              color="var(--g-accent)"
              :disabled="!entry.online"
              :loading="busy"
              @click="startPairing(entry)"
            >{{ $t('crossDevice.settings.pair') }}</v-btn>
            <v-btn
              v-else
              size="small"
              variant="text"
              color="error"
              :loading="busy"
              @click="onUntrust(entry.device.deviceId)"
            >{{ $t('crossDevice.settings.untrust') }}</v-btn>
          </div>
        </template>

        <v-alert density="compact" variant="text" color="var(--g-text-3)" class="rs-note mt-4 mb-0">
          <div class="d-flex">
            <v-icon size="small" color="var(--g-text-3)" class="mr-2 mt-1">mdi-information-outline</v-icon>
            <span class="rs-note-text">{{ $t('crossDevice.settings.securityNote') }}</span>
          </div>
        </v-alert>
      </v-card-text>
    </v-card>

    <!-- SAS pairing confirmation: the code must be compared on both devices -->
    <v-dialog :model-value="!!pairingCandidate" max-width="360" @update:model-value="(v) => { if (!v) pairingCandidate = null; }">
      <v-card class="liquid-glass rs-confirm-card" rounded="lg" v-if="pairingCandidate">
        <v-card-title class="rs-title px-4 pt-4 pb-1">{{ $t('crossDevice.settings.pairConfirmTitle') }}</v-card-title>
        <v-card-text class="px-4 pb-2">
          <p class="rs-hint mb-3">
            {{ $t('crossDevice.settings.pairConfirmBody', { device: pairingCandidate.device.label || $t('crossDevice.settings.unnamed') }) }}
          </p>
          <div class="rs-confirm-code">{{ fingerprint(pairingCandidate.device.pubKey) }}</div>
        </v-card-text>
        <v-card-actions class="px-4 pb-4 pt-0">
          <v-btn variant="text" size="small" @click="pairingCandidate = null">{{ $t('common.cancel') }}</v-btn>
          <v-spacer />
          <v-btn size="small" color="var(--g-accent)" class="black--text font-weight-bold" :loading="busy" @click="confirmPairing">
            {{ $t('crossDevice.settings.pairConfirmMatch') }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- QR scan-to-pair: the phone scans this code; we poll for the pinned result -->
    <v-dialog :model-value="qrDialogOpen" max-width="360" @update:model-value="(v) => { if (!v) closePairingQr(); }">
      <v-card class="liquid-glass rs-confirm-card" rounded="lg">
        <v-card-title class="rs-title px-4 pt-4 pb-1">
          <span>{{ qrState === 'paired' ? $t('crossDevice.pair.pairedTitle') : $t('crossDevice.pair.title') }}</span>
          <v-spacer />
          <v-btn icon variant="text" size="small" @click="closePairingQr"><v-icon>mdi-close</v-icon></v-btn>
        </v-card-title>
        <v-card-text class="px-4 pb-4 text-center">
          <!-- minting the payload -->
          <div v-if="qrState === 'loading'" class="rs-qr-loading">
            <v-progress-circular indeterminate color="var(--g-accent)" />
          </div>

          <!-- no code: no valid proof (prompt to re-enable), or the relay has not registered this browser yet -->
          <div v-else-if="qrState === 'error'">
            <v-icon color="error" size="40">mdi-alert-circle-outline</v-icon>
            <p class="rs-hint mt-3" data-test="pair-qr-error">{{ $t(qrErrorKey) }}</p>
          </div>

          <!-- waiting: show the QR + a live "waiting for your phone" state -->
          <template v-else-if="qrState === 'waiting'">
            <p class="rs-hint mb-3">{{ $t('crossDevice.pair.scanHint') }}</p>
            <div class="rs-qr-frame">
              <div ref="qrContainer" class="rs-qr"></div>
              <span class="rs-qr-scanline"></span>
            </div>
            <div class="rs-waiting mt-3">
              <v-progress-circular indeterminate size="16" width="2" color="var(--g-accent)" class="mr-2" />
              {{ $t('crossDevice.pair.waiting') }}
            </div>
          </template>

          <!-- paired: success morph -->
          <div v-else-if="qrState === 'paired'" class="rs-qr-success">
            <v-icon color="success" size="60">mdi-shield-check</v-icon>
            <p class="rs-paired-title mt-3">
              {{ $t('crossDevice.pair.pairedWith', { device: pairedResult && pairedResult.label ? pairedResult.label : $t('crossDevice.settings.unnamed') }) }}
            </p>
          </div>

          <!-- expired: single-use nonce timed out -->
          <div v-else-if="qrState === 'expired'">
            <v-icon color="warning" size="40">mdi-clock-alert-outline</v-icon>
            <p class="rs-hint mt-3 mb-3">{{ $t('crossDevice.pair.expired') }}</p>
            <v-btn size="small" color="var(--g-accent)" class="black--text font-weight-bold" @click="openPairingQr">
              {{ $t('crossDevice.pair.newCode') }}
            </v-btn>
          </div>
        </v-card-text>
      </v-card>
    </v-dialog>

    <!-- Enable-time auth: sign the one-time wallet-control proof before turning on -->
    <v-dialog :model-value="enableAuthOpen" max-width="380" persistent @update:model-value="(v) => { if (!v) cancelEnableAuth(); }">
      <v-card class="liquid-glass rs-confirm-card" rounded="lg">
        <v-card-title class="rs-title px-4 pt-4 pb-1">
          {{ $t(reconfirmMode ? 'crossDevice.settings.reconfirmTitle' : 'crossDevice.settings.enableAuthTitle') }}
        </v-card-title>
        <v-card-text class="px-4 pb-2">
          <p class="rs-hint mb-3">
            {{ $t(reconfirmMode ? 'crossDevice.settings.reconfirmBody' : 'crossDevice.settings.enableAuthBody') }}
          </p>

          <PassKeyAuthButton
            v-if="isPrfWallet"
            :disabled="enableBusy"
            @success="onEnablePasskeySuccess"
            @error="onEnablePasskeyError"
          />
          <v-text-field
            v-else
            v-model="enablePassword"
            type="password"
            variant="outlined"
            density="compact"
            autofocus
            hide-details
            :label="$t('wallet.spendingPassword')"
            :disabled="enableBusy"
            @keyup.enter="confirmEnableWithPassword"
          />

          <div v-if="enableError" class="rs-error mt-2">{{ enableError }}</div>
        </v-card-text>
        <v-card-actions class="px-4 pb-4 pt-0">
          <v-btn variant="text" size="small" :disabled="enableBusy" @click="cancelEnableAuth">{{ $t('common.cancel') }}</v-btn>
          <v-spacer />
          <v-btn
            v-if="!isPrfWallet"
            size="small"
            color="var(--g-accent)"
            class="black--text font-weight-bold"
            :loading="enableBusy"
            :disabled="!enablePassword"
            @click="confirmEnableWithPassword"
          >{{ $t(reconfirmMode ? 'crossDevice.settings.reconfirm' : 'crossDevice.settings.enableConfirm') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import QRCodeStyling from 'qr-code-styling';
import { remoteSigningStore, type CrossDeviceListEntry, type PairedResult } from '@/stores/remoteSigningStore';
import { pairingFingerprint, type SigningPolicy } from '@/services/crossDevice/crossDeviceTrust';
import { PROOF_SERVER_DOCKER_COMMAND as dockerRunCommand } from '@/chains/midnight/midnightConfig';
import CommandBlock from '@/shared/components/CommandBlock.vue';
import { encodePairingQr, type PairingQrPayload } from '@/services/crossDevice/pairingQr';
import type { RelayRefusal } from '@/services/crossDevice/relayRegistration';
import snackbar from '@/plugins/snackbar';
import { useTranslation } from '@/shared/composables/useTranslation';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import { walletStore } from '@/stores/walletStore';
import { geroStore } from '@/stores/geroStore';
import { holdsMidnightWallet } from '@/chains/midnight/midnightWallets';
import { WalletType } from '@/models/types';

const props = defineProps<{ isOpen: boolean }>();
// Template emits via $emit('close'); declared here for type-checking.
defineEmits<{ (e: 'close'): void }>();
const { t } = useTranslation();

const state = remoteSigningStore.state;

const busy = computed(() => state.loading);
const enabled = computed(() => state.settings.enabled);
// A1: on, but no valid wallet-control proof for this device (see remoteSigningStore).
const needsProof = computed(() => remoteSigningStore.needsProof());
const policy = computed(() => state.settings.policy);
// XDP: master serving switch + per-device opt-in.
const serveProofs = computed(() => state.settings.serveProofs === true);
// Proving for the phone is of use only to someone with a Midnight wallet, so a Gero that holds none
// is not shown it. One that has it on always is, whatever its wallets: it must be possible to turn
// it off. Someone with Midnight on the phone only sees it once a Midnight wallet is added here.
const offersProving = computed(() => serveProofs.value || holdsMidnightWallet(geroStore.wallets));
const deviceServes = (deviceId: string): boolean =>
  state.settings.trustedDevices[deviceId]?.serveProofs === true;
// Persistent pairing gates the policy toggle (survives the phone going offline).
const hasPairedDevice = computed(() => remoteSigningStore.hasPairedDevice());

const selfEntry = computed(() => state.devices.find((e) => e.isSelf) || null);

// Merge the live registry with persisted paired devices, so a paired phone still
// appears (as "offline") when it briefly drops instead of vanishing from the list.
// Live entries win; a paired device not currently live is synthesized from
// settings so the user can still see and untrust it. Pairing is only offered for
// ONLINE untrusted devices (an offline device isn't in the registry to verify).
type DeviceRow = CrossDeviceListEntry & { online: boolean };
const deviceList = computed<DeviceRow[]>(() => {
  const live: DeviceRow[] = state.devices.filter((e) => !e.isSelf).map((e) => ({ ...e, online: true }));
  const liveIds = new Set(live.map((e) => e.device.deviceId));
  const offline: DeviceRow[] = Object.values(state.settings.trustedDevices)
    .filter((td) => !liveIds.has(td.deviceId))
    .map((td) => ({
      device: {
        deviceId: td.deviceId, pubKey: td.pubKey, label: td.label,
        platform: td.platform, hasSigningKey: true,
      } as CrossDeviceListEntry['device'],
      trusted: true,
      isSelf: false,
      online: false,
    }));
  return [...live, ...offline];
});

const fingerprint = (pubKey: string) => pairingFingerprint(pubKey);

const platformIcon = (platform: string) => {
  if (platform === 'ios') return 'mdi-apple-ios';
  if (platform === 'android') return 'mdi-android';
  if (platform === 'extension') return 'mdi-google-chrome';
  return 'mdi-devices';
};

// True if the pairing verified a wallet-control proof (vs SAS-only). Drives the
// "wallet-verified" / "SAS only" badge — the log-free readout for the interop test.
const pairVerified = (deviceId: string): boolean =>
  !!state.settings.trustedDevices[deviceId]?.verified;

const trustedAt = (deviceId: string): string => {
  const d = state.settings.trustedDevices[deviceId];
  if (!d?.trustedAt) return '';
  try {
    return new Date(d.trustedAt * 1000).toLocaleDateString();
  } catch {
    return '';
  }
};

// Wallet-type detection drives the enable-time auth: software wallets sign the
// one-time wallet-control proof (password or passkey), hardware wallets cannot
// COSE-sign in the background (v1 exclusion) so they enable without one.
const loggedWallet = computed(() => walletStore.loggedWallet as {
  type?: string; encryptionMethod?: string; prfEncryptedPrivateKey?: string; webAuthnCredentialId?: string;
} | null);
const isPrfWallet = computed(() =>
  loggedWallet.value?.encryptionMethod === 'prf'
  || (!!loggedWallet.value?.prfEncryptedPrivateKey && !!loggedWallet.value?.webAuthnCredentialId),
);
const isHardwareWallet = computed(() => {
  const type = loggedWallet.value?.type;
  return type === WalletType.Ledger || type === WalletType.Trezor || type === WalletType.Keystone;
});

const enableAuthOpen = ref(false);
const enablePassword = ref('');
const enableBusy = ref(false);
const enableError = ref('');
// The same auth step, reused to re-sign the proof while remote signing stays on (A1).
const reconfirmMode = ref(false);

function startReconfirm() {
  reconfirmMode.value = true;
  enableError.value = '';
  enablePassword.value = '';
  enableAuthOpen.value = true;
}

async function onToggleEnabled(value: boolean) {
  if (!value) {
    await remoteSigningStore.setEnabled(false);
    return;
  }
  // Turning ON. Hardware wallets enable directly (no background COSE proof in v1).
  if (isHardwareWallet.value) {
    await remoteSigningStore.setEnabled(true);
    return;
  }
  reconfirmMode.value = false;
  enableError.value = '';
  enablePassword.value = '';
  enableAuthOpen.value = true;
}

async function runEnableProof(auth: { password?: string; privateKeyBytes?: number[] }) {
  if (enableBusy.value) return;
  enableBusy.value = true;
  enableError.value = '';
  try {
    const res = await remoteSigningStore.produceProof(auth);
    if (!res.success) {
      enableError.value = t('crossDevice.settings.enableProofFailed');
      return;
    }
    // Re-confirm: already enabled, the background re-registered with the fresh
    // proof; just pick up needsProof=false. Enable: turn it on now.
    if (reconfirmMode.value) await remoteSigningStore.refresh();
    else await remoteSigningStore.setEnabled(true);
    enableAuthOpen.value = false;
    enablePassword.value = '';
  } catch (e) {
    enableError.value = (e as Error)?.message || t('crossDevice.settings.enableProofFailed');
  } finally {
    enableBusy.value = false;
  }
}

function confirmEnableWithPassword() {
  if (!enablePassword.value) return;
  void runEnableProof({ password: enablePassword.value });
}

function onEnablePasskeySuccess(bytes: Uint8Array) {
  void runEnableProof({ privateKeyBytes: Array.from(bytes) });
}

function onEnablePasskeyError(e: Error) {
  enableError.value = e?.message || t('crossDevice.settings.enableProofFailed');
}

function cancelEnableAuth() {
  enableAuthOpen.value = false;
  enablePassword.value = '';
  enableError.value = '';
  enableBusy.value = false;
}

async function onPolicyChange(value: SigningPolicy) {
  if (value === 'require_remote' && !hasPairedDevice.value) return; // guarded in UI
  await remoteSigningStore.setPolicy(value);
}

// XDP (R6). No auth step and no confirm dialog, unlike enabling remote SIGNING:
// serving a proof authorizes nothing — the tx is already signed, and the desktop
// cannot alter what it proves. The toggles are the whole consent surface.
async function onToggleServeProofs(value: boolean) {
  await remoteSigningStore.setServeProofs(!!value);
}

async function onToggleDeviceServe(deviceId: string, value: boolean) {
  await remoteSigningStore.setDeviceServeProofs(deviceId, !!value);
}

// SAS pairing: never trust straight from the list. Open a confirm step so the
// user actively asserts the pairing code matches on both devices first.
const pairingCandidate = ref<CrossDeviceListEntry | null>(null);

function startPairing(entry: CrossDeviceListEntry) {
  pairingCandidate.value = entry;
}

async function confirmPairing() {
  const entry = pairingCandidate.value;
  if (!entry) return;
  const ok = await remoteSigningStore.trust(entry.device.deviceId);
  pairingCandidate.value = null;
  if (!ok) snackbar.setError(t('crossDevice.settings.pairFailed'));
}

async function onUntrust(deviceId: string) {
  await remoteSigningStore.untrust(deviceId);
  // If untrusting removed the last paired device, drop back to "ask" so the policy is coherent.
  if (!hasPairedDevice.value && policy.value === 'require_remote') {
    await remoteSigningStore.setPolicy('ask');
  }
}

// ---- QR scan-to-pair -------------------------------------------------------
// The phone's camera does the pairing: we render a QR carrying this device's
// identity + wallet-control proof + a single-use nonce, then poll the background
// for the pinned result while the code is on screen.
type QrState = 'loading' | 'waiting' | 'paired' | 'expired' | 'error';
const qrDialogOpen = ref(false);
const qrState = ref<QrState>('loading');
// Why no code is shown, when the worker gave a reason: the relay does not count this
// browser's session, so a phone that scanned a code could not reach it.
const qrRefusal = ref<RelayRefusal | null>(null);
// Two things the user can do. `needs_proof` (the relay refused this browser's proof)
// and no cached proof at all are the same one: authorize again. Only a browser the
// relay has not registered yet has its own text: try again.
const qrErrorKey = computed(() => (qrRefusal.value === 'not_registered'
  ? 'crossDevice.requestNotRegistered'
  : 'crossDevice.pair.noProof'));
const qrPayload = ref<PairingQrPayload | null>(null);
const pairedResult = ref<PairedResult | null>(null);
const qrContainer = ref<HTMLElement | null>(null);
let qrCode: QRCodeStyling | null = null;
let qrPoll: ReturnType<typeof setInterval> | null = null;
let qrAutoDismiss: ReturnType<typeof setTimeout> | null = null;

function stopQrPoll() {
  if (qrPoll) { clearInterval(qrPoll); qrPoll = null; }
}

async function renderQr(payload: PairingQrPayload) {
  await nextTick(); // wait for the waiting-state container to mount
  const el = qrContainer.value;
  if (!el) return;
  // Recreate each time: the container remounts with the dialog / "show new code".
  qrCode = new QRCodeStyling({
    width: 260,
    height: 260,
    type: 'svg',
    data: encodePairingQr(payload),
    margin: 2,
    // Level M (not Q): the payload embeds the wallet-control proof (~1-1.5 KB), so
    // trade some redundancy for capacity. No center logo, for the same reason.
    qrOptions: { typeNumber: 0, mode: 'Byte', errorCorrectionLevel: 'M' },
    backgroundOptions: { color: '#ffffff' }, // theme-invariant: scanners need the QR on white
    dotsOptions: { color: '#0a0c10' }, // theme-invariant: QR modules stay dark
    cornersSquareOptions: { type: 'extra-rounded', color: '#0a0c10' }, // theme-invariant: QR modules stay dark
    cornersDotOptions: { type: 'dot', color: '#00b6d4' },
  });
  el.innerHTML = '';
  qrCode.append(el);
}

async function tickQr() {
  const payload = qrPayload.value;
  if (!payload || qrState.value !== 'waiting') return;
  // Single-use nonce expiry (local check; the background enforces it authoritatively).
  if (Math.floor(Date.now() / 1000) >= payload.exp) {
    qrState.value = 'expired';
    stopQrPoll();
    return;
  }
  const paired = await remoteSigningStore.getPairingStatus();
  if (paired && qrState.value === 'waiting') {
    qrState.value = 'paired';
    pairedResult.value = paired;
    stopQrPoll();
    void remoteSigningStore.refreshDevices(); // the new phone appears with the verified badge
    if (qrAutoDismiss) clearTimeout(qrAutoDismiss);
    qrAutoDismiss = setTimeout(closePairingQr, 2200);
  }
}

async function openPairingQr() {
  qrState.value = 'loading';
  qrRefusal.value = null;
  pairedResult.value = null;
  qrDialogOpen.value = true;
  let payload: PairingQrPayload | null = null;
  let refusal: RelayRefusal | null = null;
  try {
    ({ payload, refusal } = await remoteSigningStore.getPairingQr());
  } catch {
    payload = null;
  }
  // Bail if the user closed the dialog while the mint was in flight, so we don't
  // resurrect state or start an orphaned poll that closePairingQr() already tore down.
  if (!qrDialogOpen.value) return;
  if (!payload) {
    // No cached wallet-control proof (or no stake), or the relay does not count this
    // browser's session: can't render a QR that would work.
    qrRefusal.value = refusal;
    qrState.value = 'error';
    return;
  }
  qrPayload.value = payload;
  qrState.value = 'waiting';
  await renderQr(payload);
  if (!qrDialogOpen.value) return; // closed during render
  stopQrPoll();
  qrPoll = setInterval(() => { void tickQr(); }, 1000);
}

function closePairingQr() {
  qrDialogOpen.value = false;
  stopQrPoll();
  if (qrAutoDismiss) { clearTimeout(qrAutoDismiss); qrAutoDismiss = null; }
  qrPayload.value = null;
  pairedResult.value = null;
  qrCode = null;
  qrState.value = 'loading';
  qrRefusal.value = null;
}

// While the dialog is open, poll the live device list. The background device
// registry populates ASYNCHRONOUSLY: a DEVICES snapshot arrives only after the
// relay round-trip, a sibling may connect after the dialog opens, and the MV3
// service worker recycles roughly every 42s (each cold start re-registers and
// re-fetches a fresh snapshot). A one-shot fetch on open therefore races the
// registry and often shows an empty list even when a phone is connected. Polling
// makes the list eventually-consistent for as long as the user is looking at it.
let devicePoll: ReturnType<typeof setInterval> | null = null;
function stopDevicePoll() {
  if (devicePoll) { clearInterval(devicePoll); devicePoll = null; }
}

// Refresh whenever the dialog opens; drop any in-flight SAS confirm + enable-auth
// on close so a stale screen can never resurface on reopen (the component stays
// mounted via :is-open, so this state would otherwise persist).
watch(
  () => props.isOpen,
  (open) => {
    if (open) {
      void remoteSigningStore.refresh();
      stopDevicePoll();
      devicePoll = setInterval(() => { void remoteSigningStore.refreshDevices(); }, 3000);
    } else {
      stopDevicePoll();
      pairingCandidate.value = null;
      cancelEnableAuth();
      closePairingQr();
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  stopDevicePoll();
  stopQrPoll();
  if (qrAutoDismiss) clearTimeout(qrAutoDismiss);
});
</script>

<style scoped>
.remote-signing-card {
  background: var(--g-card-solid) !important;
  color: var(--g-text-1);
}
.rs-title { font-size: 20px; font-weight: 600; color: var(--g-text-1); }
.rs-row { padding: 6px 0; }
/* A row is a text beside a switch. The text takes what is left and wraps in it. */
.rs-row > .flex-grow-1 { min-width: 0; }
/* The switch keeps its own width. As a flex item Vuetify's input grows and shrinks with the row
   (`.v-input { flex: 1 1 auto }`, and its control column may shrink to nothing), so beside a long
   text it was squeezed and its track stuck out past the dialog's edge, cut off. */
.rs-row :deep(.v-switch),
.rs-serve :deep(.v-switch) { flex: 0 0 auto; }
.rs-label { font-size: 14px; font-weight: 600; color: var(--g-text-1); }
.rs-hint { font-size: 12px; color: var(--g-text-3); line-height: 1.35; }
.rs-radio-title { font-size: 14px; color: var(--g-text-1); }
.rs-policy :deep(.v-radio) { align-items: flex-start; margin-bottom: 10px; }
.rs-divider { margin: 14px 0; border-color: var(--g-hairline-1); }
/* XDP serving: the docker command is a literal the user retypes, so it gets the
   mono face; the per-device row sits under the device meta as a sub-control. */
.rs-serve-note { margin-top: 6px; font-family: var(--g-font-mono); word-break: break-all; }
.rs-device {
  padding: 10px 12px;
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  margin-bottom: 8px;
}
.rs-device.rs-trusted { border-color: color-mix(in srgb, var(--g-accent) 40%, transparent); background: color-mix(in srgb, var(--g-accent) 5%, transparent); }
.rs-device.rs-offline { opacity: 0.6; }
.rs-status { margin-left: 6px; }
.rs-status.rs-online { color: var(--g-success); }
.rs-status.rs-off { color: var(--g-text-3); }
.rs-badge { font-size: 11px; letter-spacing: 0.3px; margin-left: 6px; white-space: nowrap; }
.rs-badge.rs-verified { color: var(--g-success); }
.rs-badge.rs-sas { color: var(--g-text-3); }
.rs-self { opacity: 0.85; }
.rs-device-label { font-size: 14px; color: var(--g-text-1); }
.rs-fingerprint { font-size: 12px; color: var(--g-text-3); font-family: var(--g-font-mono); letter-spacing: 0.5px; }
.rs-pair-hint { font-size: 12px; color: var(--g-text-3); margin-bottom: 10px; }
.rs-empty { text-align: center; padding: 20px 8px; }
.rs-note { border: 1px solid var(--g-hairline-1) !important; }
.rs-note-text { font-size: 12px; color: var(--g-text-3); line-height: 1.4; }
.rs-confirm-card { background: var(--g-card-solid-hi) !important; color: var(--g-text-1); }
.rs-error { font-size: 12px; color: var(--g-error); line-height: 1.35; }
.rs-confirm-code {
  font-family: var(--g-font-mono);
  font-size: 24px;
  font-weight: 700;
  letter-spacing: 3px;
  text-align: center;
  color: var(--g-accent);
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--g-accent) 35%, transparent);
  border-radius: var(--g-r-control);
  background: color-mix(in srgb, var(--g-accent) 6%, transparent);
}

/* QR scan-to-pair */
.rs-pair-btn { margin: 4px 0 14px; }
.rs-qr-loading { padding: 40px 0; }
.rs-qr-frame {
  position: relative;
  width: 260px;
  max-width: 100%;
  margin: 0 auto;
  border-radius: var(--g-r-card);
  overflow: hidden;
  background: #fff; /* theme-invariant: scanners need the QR on white */
}
.rs-qr { display: block; line-height: 0; }
.rs-qr :deep(svg) { display: block; width: 100%; height: auto; }
/* A cyan scanline sweeping the code to signal "waiting / scanning". */
.rs-qr-scanline {
  position: absolute;
  left: 6%;
  right: 6%;
  top: 0;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--g-accent), transparent);
  box-shadow: 0 0 10px var(--g-accent);
  animation: rs-scan 2.2s ease-in-out infinite;
}
@keyframes rs-scan {
  0% { top: 6%; opacity: 0; }
  15% { opacity: 1; }
  85% { opacity: 1; }
  100% { top: 94%; opacity: 0; }
}
.rs-waiting { font-size: 13px; color: var(--g-text-2); display: flex; align-items: center; justify-content: center; }
.rs-qr-success { padding: 20px 0 8px; animation: rs-pop 0.4s cubic-bezier(0.2, 1.4, 0.4, 1); }
.rs-paired-title { font-size: 16px; font-weight: 600; color: var(--g-text-1); }
@keyframes rs-pop {
  0% { transform: scale(0.7); opacity: 0; }
  100% { transform: scale(1); opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .rs-qr-scanline, .rs-qr-success { animation: none; }
}
.rs-command {
  margin-top: var(--g-s-2);
}
</style>