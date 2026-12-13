<template>
  <section class="vault-invite-settings" :class="{ 'glass-panel': card }" data-test="vault-invite-settings">
    <div class="vault-invite-settings__head">
      <h3 class="t-body vault-invite-settings__title">{{ $t('gerovault.invitations.title') }}</h3>
      <p class="t-body-sm gvc-muted vault-invite-settings__hint">{{ $t('gerovault.invitations.hint') }}</p>
      <div class="vault-invite-settings__status" role="status" data-test="vault-invite-device">
        <span class="gvc-chip t-caption" :class="deviceStatus === 'ready' ? 'gvc-chip--ok' : 'gvc-chip--wait'">{{ $t(deviceKey) }}</span>
        <GButton v-if="deviceStatus === 'failed'" tier="tertiary" compact data-test="vault-invite-device-retry" @click="checkDevice()">
          {{ $t('gerovault.invitations.device.retry') }}
        </GButton>
      </div>
    </div>

    <div v-if="logged" class="vault-invite-settings__row">
      <button type="button" class="vault-invite-settings__label" :disabled="findableDisabled" @click="findable = !findable">
        <span class="t-body">{{ $t('gerovault.invitations.findable.title') }}</span>
        <span class="t-caption gvc-muted">{{ findableHint }}</span>
      </button>
      <ToggleSwitch
        :label="$t('gerovault.invitations.findable.title')"
        text-left="OFF"
        text-right="ON"
        font-size="10px"
        :model-value="findable"
        :disabled="findableDisabled"
        data-test="vault-invite-findable"
        @update:model-value="(on: boolean) => { findable = on; }"
      />
    </div>
    <p v-if="problem" class="t-caption vault-invite-settings__problem" role="alert">{{ problem }}</p>

    <!-- The addresses this device refuses invitations from (kept by the background, never in chrome.storage.local). -->
    <BlockedAddresses :wallet-id="blockWalletId" />

    <!-- The wallet proof that puts this wallet in gero-sync's directory: the same step alerts use. -->
    <BaseDialog
      v-if="authOpen"
      :isOpen="authOpen"
      icon="mdi-account-check-outline"
      :title="$t('gerovault.invitations.auth.title')"
      :subtitle="$t('gerovault.invitations.auth.body')"
      size="sm"
      :min-height="0"
      :loading="authBusy"
      @close="cancelAuth"
    >
      <v-card-text class="px-0 pt-2 pb-0">
        <PassKeyAuthButton v-if="isPrfWallet" :disabled="authBusy" @success="onPasskeySuccess" @error="onPasskeyError" />
        <v-text-field
          v-else
          v-model="authPassword"
          type="password"
          variant="outlined"
          density="compact"
          autofocus
          hide-details
          :label="$t('wallet.spendingPassword')"
          :disabled="authBusy"
          @keyup.enter="confirmWithPassword()"
        />
        <p v-if="authError" class="t-caption vault-invite-settings__problem mt-2" role="alert">{{ authError }}</p>
      </v-card-text>
      <v-card-actions v-if="!isPrfWallet" class="px-0 pt-4 pb-0">
        <GButton tier="primary" block :loading="authBusy" :disabled="!authPassword" @click="confirmWithPassword()">
          {{ $t('gerovault.invitations.auth.confirm') }}
        </GButton>
      </v-card-actions>
    </BaseDialog>
  </section>
</template>

<script setup lang="ts">
/**
 * GeroVault invitations, apart from alerts: whether this device can receive cosigners' answers (gero-sync
 * holds its invite key), and whether cosigners can invite the open wallet by address (its link in the
 * directory, muted so it never alerts). Both work with browser alerts and notifications off. Shown on
 * the Vaults page and under Settings > Notifications. The worker does the work (NOTIFY_* messages).
 */
import { computed, onMounted, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { alertsOn, findableOn } from '@/services/notify/notifyLinks';
import { notifySettingsStore } from '@/stores/notifySettingsStore';
import { walletStore } from '@/stores/walletStore';
import BlockedAddresses from './BlockedAddresses.vue';
import '@/modules/gerovault/create/createCard.css';

defineOptions({ name: 'VaultInvitationsSettings' });
/** `card`: its own glass panel (the Vaults page); otherwise a plain section of a settings list. */
withDefaults(defineProps<{ card?: boolean }>(), { card: false });

const { t } = useTranslation();
const store = notifySettingsStore;
const busy = computed(() => store.state.loading);
const logged = computed(() => store.state.state?.logged ?? null);
const link = computed(() => store.loggedLink());

/** The open wallet, when it is a Cardano wallet an address can be read against; else nothing can be added. */
const blockWalletId = computed(() => {
  const w = walletStore.loggedWallet as { id?: unknown } | null;
  return logged.value?.eligible && typeof w?.id === 'number' ? w.id : null;
});

// ---- This device ----
type DeviceStatus = 'checking' | 'ready' | 'failed';
const deviceStatus = ref<DeviceStatus>('checking');
const deviceKey = computed(() => `gerovault.invitations.device.${deviceStatus.value}`);
async function checkDevice(): Promise<void> {
  deviceStatus.value = 'checking';
  const r = await store.ensureVaultDevice();
  // 'unavailable': no invite key here yet (vault invitations off for this build): nothing to show as broken.
  deviceStatus.value = r === 'ready' ? 'ready' : 'failed';
}

// ---- This wallet in the directory ----
const problem = ref('');
const alertsKeepIt = computed(() => alertsOn(link.value));
const findableDisabled = computed(() => busy.value || !logged.value?.eligible || alertsKeepIt.value);
const findableHint = computed(() => {
  if (!logged.value?.eligible) return t('gerovault.invitations.findable.ineligible');
  if (alertsKeepIt.value) return t('gerovault.invitations.findable.hintAlerts');
  return findableOn(link.value) ? t('gerovault.invitations.findable.hintOn') : t('gerovault.invitations.findable.hintOff');
});
const findable = computed({
  get: () => findableOn(link.value),
  set: (on: boolean) => { void setFindable(on); },
});

function resultProblem(r: string): string {
  if (r === 'ok' || r === 'off' || r === 'deferred') return '';
  if (r === 'proof_failed' || r === 'proof_invalid') return t('notify.wallet.authFailed');
  if (r === 'device_not_ready') return t('gerovault.invite.problem.DEVICE_NOT_READY');
  if (r === 'ineligible') return t('gerovault.invitations.findable.ineligible');
  if (r === 'limit') return t('notify.wallet.limitWallets');
  return t('notify.saveFailed');
}

async function setFindable(on: boolean): Promise<void> {
  if (findableDisabled.value) return;
  problem.value = '';
  const r = await store.setVaultFindable(on);
  if (r === 'needs_auth') { openAuth(); return; }
  problem.value = resultProblem(r);
  if (on && r === 'ok') deviceStatus.value = 'ready';
}

// ---- Auth step (password or PassKey), as the alerts step ----
const authOpen = ref(false);
const authPassword = ref('');
const authBusy = ref(false);
const authError = ref('');
const isPrfWallet = computed(() => {
  const w = walletStore.loggedWallet as { encryptionMethod?: string; prfEncryptedPrivateKey?: string; webAuthnCredentialId?: string } | null;
  return w?.encryptionMethod === 'prf' || (!!w?.prfEncryptedPrivateKey && !!w?.webAuthnCredentialId);
});
function openAuth(): void { authError.value = ''; authPassword.value = ''; authOpen.value = true; }
function cancelAuth(): void { authOpen.value = false; authPassword.value = ''; authError.value = ''; authBusy.value = false; }
async function runAuth(auth: { password?: string; privateKeyBytes?: number[] }): Promise<void> {
  if (authBusy.value) return;
  authBusy.value = true;
  authError.value = '';
  try {
    const r = await store.setVaultFindable(true, auth);
    if (r !== 'ok') { authError.value = resultProblem(r) || t('notify.wallet.authFailed'); return; }
    deviceStatus.value = 'ready';
    cancelAuth();
  } finally { authBusy.value = false; }
}
function confirmWithPassword(): void { if (authPassword.value) void runAuth({ password: authPassword.value }); }
function onPasskeySuccess(bytes: Uint8Array): void { void runAuth({ privateKeyBytes: Array.from(bytes) }); }
function onPasskeyError(e: Error): void { authError.value = e?.message || t('notify.wallet.authFailed'); }

onMounted(async () => {
  if (!store.state.loaded) await store.refresh();
  await checkDevice();
});
</script>

<style scoped>
.vault-invite-settings {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  text-align: left;
}
.vault-invite-settings.glass-panel {
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
}
.vault-invite-settings__head {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
}
.vault-invite-settings__title,
.vault-invite-settings__hint {
  margin: 0;
  color: var(--g-text-1);
}
.vault-invite-settings__title {
  font-weight: 600;
}
.vault-invite-settings__hint {
  color: var(--g-text-2);
}
.vault-invite-settings__status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}
.vault-invite-settings__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
}
.vault-invite-settings__label {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  color: var(--g-text-1);
  text-align: left;
  cursor: pointer;
}
.vault-invite-settings__label:disabled {
  cursor: default;
}
.vault-invite-settings__problem {
  margin: 0;
  color: var(--g-error);
}
</style>
