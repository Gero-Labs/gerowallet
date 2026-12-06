<template>
  <BaseDialog
    :is-open="isOpen && !keystoneOpen"
    :title="t('tax.proof.dialogTitle')"
    icon="mdi-key-outline"
    size="sm"
    :min-height="0"
    :loading="loading"
    @close="cancel"
  >
    <v-card-text class="pt-2 pb-0 px-5">
      <p class="t-body-sm tax-proof__body">{{ t('tax.proof.dialogBody') }}</p>
      <v-form ref="form" v-model="valid" class="mt-4" @submit.prevent>
        <PassKeyPasswordField
          v-if="method === 'password'"
          ref="passwordField"
          :model-value="spendingPassword"
          dense
          outlined
          hide-details
          :placeholder="t('navigation.typeYourSpendingPassword')"
          :label="t('wallet.spendingPassword')"
          :rules="[rules.required()]"
          :disabled="loading"
          required
          @update:model-value="spendingPassword = $event"
          @enter="sign()"
          @passkey-autofill-success="sign()"
        />
        <!-- The button runs WebAuthn itself and reports back afterwards, so the request is captured
             on the click that starts it, not on the callback. -->
        <PassKeyAuthButton
          v-else-if="method === 'passkey'"
          :disabled="loading"
          block
          @click="armPassKey"
          @success="signWithPassKey"
          @error="onPassKeyError"
        />
        <ToggleSwitch
          v-else-if="method === 'ledger'"
          :text-left="t('wallet.usb')"
          icon-left="mdi-usb"
          :text-right="t('wallet.bluetooth')"
          icon-right="mdi-bluetooth"
          :model-value="isBluetooth"
          :disabled="loading"
          @update:model-value="isBluetooth = $event"
        />
        <v-alert v-else-if="method === 'trezor'" type="info" color="primary" variant="text" density="compact" class="my-0">
          {{ t('wallet.confirmOnTrezor') }}
        </v-alert>
      </v-form>
    </v-card-text>
    <v-card-actions class="tax-proof__actions px-5 pb-5 pt-3">
      <v-btn variant="outlined" color="error" data-test="tax-proof-cancel" @click="cancel">
        {{ t('common.cancel') }}
      </v-btn>
      <v-btn
        v-if="method !== 'passkey'"
        class="geroButton"
        :loading="loading"
        :disabled="loading || (method === 'password' && !valid)"
        data-test="tax-proof-confirm"
        @click="sign()"
      >
        {{ t('tax.proof.sign') }}
      </v-btn>
    </v-card-actions>
  </BaseDialog>
  <KeystoneSignDialog
    v-if="keystoneOpen"
    :is-open="keystoneOpen"
    :keystone-type="keystoneType"
    :keystone-cbor="keystoneCbor"
    :ur-types="['cardano-sign-data-signature']"
    @scan="onKeystoneScan"
    @error="onKeystoneError"
    @close="onKeystoneClose"
  />
</template>

<script setup lang="ts">
/**
 * Signs the tax proof (`taxGrants.ts`): the logged account's stake key signs
 * `gero-tax/v1|<stake address>|<backend nonce>` as a CIP-30 data signature, by the wallet's own way
 * of signing data. It is Gero's own
 * request, from an extension page, so it goes through the extension-only `SIGN_DATA` (as the
 * Cashback claim does), never the dApp `signData` handler. Nothing is spent.
 *
 * - Password: checked first, so a typo spends no nonce. PassKey: the root key bytes go to the worker
 *   for the one request and are wiped. Google (MPC): the worker's unlocked session signs.
 * - Ledger and Keystone sign the reward address as CIP-8 asks. Trezor is asked for the reward
 *   address in the COSE header (`rewardAddressHeader`), which the backend requires.
 * The dialog answers with the grant request's outcome; a declined signature is `declined`.
 */
import { computed, onScopeDispose, provide, ref, toRefs, watch } from 'vue';
import type { UR } from '@keystonehq/keystone-sdk';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import KeystoneSignDialog from '@/shared/dialogs/KeystoneSignDialog.vue';
import PassKeyPasswordField from '@/shared/components/PassKeyPasswordField.vue';
import PassKeyAuthButton from '@/shared/components/PassKeyAuthButton.vue';
import ToggleSwitch from '@/shared/components/ToggleSwitch.vue';
import { authorizationScopeKey } from '@/shared/composables/authorizationScope';
import { useTranslation } from '@/shared/composables/useTranslation';
import { passwordCheckFailure } from '@/shared/utils/passwordCheck';
import { getErrorMessage } from '@/shared/utils/errorHandler';
import { accountIndexFromKeys } from '@/shared/utils/walletAccount';
import { dispatchTrezor } from '@/shared/utils/trezorDispatch';
import { createKeystoneDataSignRequest, parseDataSignature } from '@/shared/utils/keystone';
import ledger from '@/shared/utils/ledger';
import { getStakeKey } from '@/chrome/serialization';
import { Messaging, type BackgroundResponse, type SignDataResponse, type VerifyPasswordResponse } from '@/chrome/messaging';
import { MessageTypes } from '@/models/MessageTypes';
import { walletStore } from '@/stores/walletStore';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import snackbar from '@/plugins/snackbar';
import hardwareLoading from '@/plugins/hardwareLoading';
import rules from '@/utils/rules';
import networks from '@/utils/networks';
import { taxProofMethod } from './accountTax';
import type { TaxTransport } from './taxClient';
import { requestTaxGrant, type TaxGrantOutcome, type TaxProofSignature, type TaxProofSigner } from './taxGrants';

defineOptions({ name: 'TaxProofDialog' });

const props = defineProps<{
  isOpen: boolean;
  /** The logged account's mainnet key stake address. */
  stakeAddress: string;
  /** Tests hand it in. */
  transport?: TaxTransport;
}>();
const emit = defineEmits<{
  done: [outcome: TaxGrantOutcome];
  close: [];
}>();

const { t } = useTranslation();
const { loggedWallet, keys } = toRefs(walletStore);
const method = computed(() => taxProofMethod(loggedWallet.value));

const form = ref<{ validate: () => Promise<{ valid: boolean }>; resetValidation: () => void } | null>(null);
const passwordField = ref<{ showError: (message: string) => void } | null>(null);
const spendingPassword = ref('');
const valid = ref(false);
const loading = ref(false);
const isBluetooth = ref(false);

// ── Keystone: the request goes out as a QR, the signature comes back as one.
const keystoneOpen = ref(false);
const keystoneType = ref('');
const keystoneCbor = ref('');
let keystoneWaiting: ((signed: TaxProofSignature | null) => void) | null = null;
let keystoneParse: ((ur: UR) => TaxProofSignature) | null = null;

/** The request shown when PassKey authentication started; null once it is stale. */
let passKeyCurrent: (() => boolean) | null = null;

// One request at a time: a change of wallet, address or open state ends the one shown.
let openedForWalletId: number | null = null;
let epoch = 0;
let disposed = false;
function captureAuthorization(): () => boolean {
  const captured = epoch;
  return () => !disposed && props.isOpen && captured === epoch && loggedWallet.value?.id === openedForWalletId;
}
provide(authorizationScopeKey, { capture: captureAuthorization });
onScopeDispose(() => {
  disposed = true;
  epoch++;
  settleKeystone(null);
});

watch(() => [props.isOpen, props.stakeAddress, loggedWallet.value?.id, walletStore.isLocked] as const, ([open]) => {
  epoch++;
  spendingPassword.value = '';
  valid.value = false;
  openedForWalletId = open ? (loggedWallet.value?.id ?? null) : null;
  passKeyCurrent = null;
  loading.value = false;
  settleKeystone(null);
  form.value?.resetValidation();
}, { flush: 'sync', immediate: true });

function cancel(): void {
  epoch++;
  passKeyCurrent = null;
  settleKeystone(null);
  emit('close');
}

/** A device or wallet that said no, as opposed to one that failed. */
function isDecline(error: unknown): boolean {
  return /reject|denied|declin|cancel|abort/i.test(getErrorMessage(error, ''));
}

function unwrapSignData(res: unknown): TaxProofSignature {
  const response = res as { data?: { signature?: string; key?: string; error?: string }; error?: string } | undefined;
  if (response?.error) throw new Error(response.error);
  if (response?.data?.error) throw new Error(response.data.error);
  if (!response?.data?.signature || !response.data.key) throw new Error(t('tax.proof.failed'));
  return { signature: response.data.signature, key: response.data.key };
}

async function run(signer: TaxProofSigner, current: () => boolean = captureAuthorization()): Promise<void> {
  if (!props.isOpen) return;
  loading.value = true;
  try {
    const outcome = await requestTaxGrant(props.stakeAddress, (address, payloadHex) => (current() ? signer(address, payloadHex) : Promise.resolve(null)), props.transport);
    if (current()) emit('done', outcome);
  } catch (error: unknown) {
    if (!current()) return;
    if (isDecline(error)) {
      emit('done', { kind: 'declined' });
    } else {
      snackbar.setError(getErrorMessage(error, t('tax.proof.failed')));
      emit('done', { kind: 'failed' });
    }
  } finally {
    if (current()) loading.value = false;
  }
}

/** The worker signs for the logged account; `password` empty for Google, `privateKeyBytes` for a PassKey. */
async function signInWorker(address: string, payloadHex: string, password: string, privateKeyBytes?: Uint8Array): Promise<TaxProofSignature> {
  return unwrapSignData(await Messaging.sendToBackgroundFromOptions({
    method: MessageTypes.SIGN_DATA,
    data: { address, payload: payloadHex, password, isUsb: false, ...(privateKeyBytes ? { privateKeyBytes: Array.from(privateKeyBytes) } : {}) },
  }));
}

async function signWithLedger(address: string, payloadHex: string): Promise<TaxProofSignature> {
  const network = networks.resolveNetwork(loggedWallet.value.chain, loggedWallet.value.network);
  hardwareLoading.begin('Ledger', t('wallet.ledgerPleaseConfirmDevice') as string);
  try {
    const known = ledger.createKnownAddressesFromKeys(keys.value, network);
    const signed = await ledger.signData(address, payloadHex, network, accountIndexFromKeys(keys.value), !isBluetooth.value, known);
    return { signature: signed.signatureHex, key: signed.signingPublicKeyHex };
  } finally {
    hardwareLoading.end();
  }
}

async function signWithTrezor(address: string, payloadHex: string): Promise<TaxProofSignature> {
  const data = { method: 'signData', address, payload: payloadHex, rewardAddressHeader: true };
  hardwareLoading.begin('Trezor', t('wallet.confirmOnTrezor') as string);
  try {
    const response = (featureFlagsStore.state.flags.isTrezorWebUsbEnabled
      ? await dispatchTrezor(data)
      : await Messaging.sendToBackgroundFromOptions({ method: MessageTypes.TREZOR, data })) as BackgroundResponse<SignDataResponse>;
    if (!response?.data?.success) throw new Error(response?.data?.error || t('wallet.trezorSigningFailed'));
    return { signature: response.data.signatureData.signatureHex, key: response.data.signatureData.signingPublicKeyHex };
  } finally {
    hardwareLoading.end();
  }
}

function settleKeystone(signed: TaxProofSignature | null): void {
  const settle = keystoneWaiting;
  keystoneWaiting = null;
  keystoneParse = null;
  keystoneOpen.value = false;
  settle?.(signed);
}

function signWithKeystone(address: string, payloadHex: string): Promise<TaxProofSignature | null> {
  const stakeKey = keys.value.stake.find(k => k.address === address);
  const xpub = loggedWallet.value?.publicKey ?? '';
  if (!stakeKey?.path || !xpub) return Promise.reject(new Error(t('wallet.addressNotFound')));
  const index = Number(stakeKey.path.split('/')[5]?.replace(/'/g, '') ?? '0');
  const { ur, builder, addressBytes, requestId } = createKeystoneDataSignRequest(address, payloadHex, loggedWallet.value?.xfp ?? '', getStakeKey(xpub, index).hex(), stakeKey.path);
  keystoneType.value = ur.type;
  keystoneCbor.value = ur.cbor.toString('hex');
  keystoneParse = scanned => parseDataSignature(scanned, builder, addressBytes, requestId);
  return new Promise(resolve => {
    keystoneWaiting = resolve;
    keystoneOpen.value = true;
  });
}

function onKeystoneScan(ur: UR): void {
  const parse = keystoneParse;
  if (!parse) return;
  try {
    settleKeystone(parse(ur));
  } catch (error: unknown) {
    snackbar.setError(getErrorMessage(error, t('wallet.keystoneQRScanError')));
  }
}

function onKeystoneError(message: string): void {
  snackbar.setError(message || t('wallet.keystoneQRScanError'));
}

function onKeystoneClose(): void {
  settleKeystone(null);
}

async function sign(): Promise<void> {
  if (loading.value) return;
  switch (method.value) {
    case 'password': {
      const current = captureAuthorization();
      if (!(await form.value?.validate())?.valid || !current()) return;
      const password = spendingPassword.value;
      loading.value = true;
      const verification = await Messaging.sendToBackgroundFromOptions({
        method: MessageTypes.VERIFY_SPENDING_PASSWORD,
        data: { password },
      }) as BackgroundResponse<VerifyPasswordResponse>;
      if (!current()) return;
      if (!verification?.data?.success) {
        loading.value = false;
        passwordField.value?.showError(passwordCheckFailure(verification, t('errors.wrongPassword')));
        return;
      }
      await run((address, payloadHex) => signInWorker(address, payloadHex, password), current);
      return;
    }
    case 'mpc':
      await run((address, payloadHex) => signInWorker(address, payloadHex, ''));
      return;
    case 'ledger':
      await run(signWithLedger);
      return;
    case 'trezor':
      await run(signWithTrezor);
      return;
    case 'keystone':
      await run(signWithKeystone);
      return;
    default:
      emit('done', { kind: 'badStakeAddress' });
  }
}

function armPassKey(): void {
  if (!loading.value) passKeyCurrent = captureAuthorization();
}

async function signWithPassKey(privateKeyBytes: Uint8Array): Promise<void> {
  const current = passKeyCurrent;
  passKeyCurrent = null;
  if (!current?.()) {
    privateKeyBytes.fill(0);
    return;
  }
  try {
    await run((address, payloadHex) => signInWorker(address, payloadHex, '', privateKeyBytes), current);
  } finally {
    privateKeyBytes.fill(0);
  }
}

function onPassKeyError(error: Error): void {
  snackbar.setError(error.message || t('security.passKeyAuthFailed'));
}
</script>

<style scoped lang="scss">
.tax-proof__body {
  color: var(--g-text-2);
}

.tax-proof__actions > .v-btn {
  flex: 1 1 0;
  min-width: 0;
}
</style>
