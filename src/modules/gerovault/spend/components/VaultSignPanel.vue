<template>
  <!-- Signing this wallet's part. A recovery-phrase wallet types the spending password; a PassKey
       wallet confirms with its PassKey (and its spending password too, when it set one); every
       other kind of wallet is told plainly that it cannot sign for a vault here yet. -->
  <section class="vault-sign" :class="{ 'vault-sign--inline': inline }" data-test="sign-panel">
    <p v-if="signed" class="t-body vault-sign__done" role="status" data-test="sign-done">
      <v-icon size="16" aria-hidden="true">mdi-check-circle</v-icon>{{ $t('gerovault.spend.sign.signed') }}
    </p>

    <!-- A Ledger signs on the device (GV-106): the sheet lists what it will show before it is asked. -->
    <div v-else-if="support === 'ledger'" class="vault-sign__form" data-test="sign-ledger">
      <p v-if="vaultId && !ledgerChecked" class="t-caption vault-sign__hint" data-test="sign-ledger-check-hint">{{ $t('gerovault.ledger.sign.checkFirst') }}</p>
      <GButton class="vault-sign__button" tier="primary" :loading="busy" :disabled="disabled" data-test="sign-ledger-button" @click="emit('sign', '')">
        <v-icon size="small" start aria-hidden="true">mdi-usb-flash-drive-outline</v-icon>{{ $t('gerovault.ledger.sign.button') }}
      </GButton>
    </div>
    <!-- A Keystone signs from a QR code (GV-108): the sheet lists what it will show, then reads its answer. -->
    <div v-else-if="support === 'keystone'" class="vault-sign__form" data-test="sign-keystone">
      <GButton class="vault-sign__button" tier="primary" :loading="busy" :disabled="disabled" data-test="sign-keystone-button" @click="emit('sign', '')">
        <v-icon size="small" start aria-hidden="true">mdi-qrcode-scan</v-icon>{{ $t('gerovault.keystone.sign.button') }}
      </GButton>
    </div>
    <!-- A Trezor signs on the device (GV-107), never as the vault's DRep: such a request is refused here, before the device is asked. -->
    <GNote v-else-if="support === 'trezor' && trezorRefused" icon="mdi-usb-flash-drive-outline" role="status" data-test="sign-trezor-governance">
      {{ $t('gerovault.trezor.error.governance') }}
    </GNote>
    <div v-else-if="support === 'trezor'" class="vault-sign__form" data-test="sign-trezor">
      <GButton class="vault-sign__button" tier="primary" :loading="busy" :disabled="disabled" data-test="sign-trezor-button" @click="emit('sign', '')">
        <v-icon size="small" start aria-hidden="true">mdi-usb-flash-drive-outline</v-icon>{{ $t('gerovault.trezor.sign.button') }}
      </GButton>
    </div>
    <GNote v-else-if="support === 'hardware'" icon="mdi-usb-flash-drive-outline" role="status" data-test="sign-not-yet">
      {{ $t('gerovault.spend.sign.hardwareNotYet') }}
    </GNote>
    <GNote v-else-if="support === 'none'" icon="mdi-lock-outline" role="status" data-test="sign-not-yet">
      {{ $t('gerovault.spend.sign.unsupported') }}
    </GNote>

    <!-- PassKey (PRF) wallet: the WebAuthn ceremony runs here in the page, as for an ordinary send;
         the root key bytes go to the background for this one signature and are wiped by the caller. -->
    <div v-else-if="support === 'passkey'" class="vault-sign__form" data-test="sign-passkey">
      <v-text-field
        v-if="passwordToo"
        v-model="password"
        class="vault-sign__field"
        type="password"
        autocomplete="current-password"
        :label="$t('wallet.spendingPassword')"
        density="compact"
        variant="outlined"
        hide-details="auto"
        :disabled="disabled || busy"
        data-test="sign-passkey-password"
      />
      <PassKeyAuthButton
        class="vault-sign__button"
        :block="!inline"
        :disabled="disabled || busy || (passwordToo && !password)"
        :text="$t('gerovault.spend.sign.passkeyButton')"
        data-test="sign-passkey-button"
        @success="passKeySigned"
        @error="passKeyFailed()"
      />
    </div>

    <form v-else class="vault-sign__form" @submit.prevent="submit">
      <PassKeyPasswordField
        v-model="password"
        class="vault-sign__field"
        outlined
        dense
        hide-details="auto"
        autocomplete="current-password"
        :disabled="disabled || busy"
        @enter="submit"
      />
      <GButton class="vault-sign__button" tier="primary" type="submit" :loading="busy" :disabled="disabled || !password" data-test="sign-button">
        {{ $t('gerovault.spend.sign.button') }}
      </GButton>
    </form>

    <!-- In one row (a dialog's foot) nothing is shown under the controls: the failure goes to the host's own message line. -->
    <GNote v-if="!inline && (error || passKeyError)" tone="error" icon="mdi-alert-circle-outline" role="alert" data-test="sign-error">{{ error || passKeyError }}</GNote>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import PassKeyPasswordField from '@/shared/components/PassKeyPasswordField.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { ledgerCheckedHere } from '@/modules/gerovault/ledger/ledgerCheckMemory';
import type { VaultSignerSupport } from '../signer';
import { trezorGovernanceRefused } from '@/modules/gerovault/trezor/trezorVaultRules';

const props = withDefaults(defineProps<{
  support: VaultSignerSupport;
  /** This wallet's signature is already collected. */
  signed?: boolean;
  /** The sheet refuses, or another step is running. */
  disabled?: boolean;
  busy?: boolean;
  /** The last attempt's error, as text. */
  error?: string | null;
  /** A PassKey wallet that also set a spending password: the background checks both. */
  passwordToo?: boolean;
  /** The field and the button in one row that never wraps (the foot of the Sign proposal dialog): the field is what shrinks. */
  inline?: boolean;
  /** The vault being signed for: a Ledger owner is offered the script check until this device ran it. */
  vaultId?: string;
  /** The transaction body being signed: a Trezor owner is told before the device is asked when a Trezor cannot sign it. */
  bodyCbor?: string | null;
}>(), { signed: false, disabled: false, busy: false, error: null, passwordToo: false, inline: false, vaultId: undefined, bodyCbor: null });

/**
 * `sign(password)` for a recovery-phrase wallet; `sign(password, rootKeyBytes)` for a PassKey
 * wallet (`password` empty unless it set one). The receiver owns the bytes and wipes them.
 * `failed(text)`: the PassKey did not confirm; an inline panel shows nothing itself.
 */
const emit = defineEmits<{ (e: 'sign', password: string, rootKeyBytes?: Uint8Array): void; (e: 'failed', text: string): void }>();

const { t } = useTranslation();
/** Whether this device's Ledger check of the vault passed once (`LedgerScriptCheck`): a hint, never a gate. */
const ledgerChecked = computed(() => !!props.vaultId && ledgerCheckedHere(props.vaultId));
/** A DRep action or a vote, which no Trezor can sign (GV-107). */
const trezorRefused = computed(() => props.support === 'trezor' && !!props.bodyCbor && trezorGovernanceRefused(props.bodyCbor));
const password = ref('');
const passKeyError = ref<string | null>(null);

function submit(): void {
  if (props.disabled || props.busy || !password.value) return;
  // The password leaves the field before it is handed on, and is not kept here.
  const typed = password.value;
  password.value = '';
  emit('sign', typed);
}

function passKeySigned(rootKeyBytes: Uint8Array): void {
  passKeyError.value = null;
  if (props.disabled || props.busy || (props.passwordToo && !password.value)) {
    rootKeyBytes.fill(0);
    return;
  }
  const typed = password.value;
  password.value = '';
  emit('sign', typed, rootKeyBytes);
}

function passKeyFailed(): void {
  passKeyError.value = t('security.passKeyAuthFailed');
  emit('failed', passKeyError.value);
}
</script>

<style scoped>
.vault-sign {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
.vault-sign__form {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}
/* One row that never wraps: the button keeps its place and its width, the password field takes what is left. */
.vault-sign--inline .vault-sign__form {
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--g-s-2);
}
.vault-sign--inline .vault-sign__field {
  flex: 1 1 140px;
  min-width: 0;
}
.vault-sign--inline .vault-sign__button {
  flex: none;
}
.vault-sign__hint {
  margin: 0;
  color: var(--g-text-2);
}
.vault-sign__done {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  margin: 0;
  color: var(--g-success);
}
</style>
