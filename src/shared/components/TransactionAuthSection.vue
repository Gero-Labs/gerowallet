<template>
  <div v-if="hasContent" class="transaction-auth-section">
    <!-- PRF Wallet: PassKey Button or Submit Button -->
    <template v-if="isPrfWallet">
      <PassKeyAuthButton
        v-if="!isSigned"
        :disabled="loading"
        :text="passkeyText"
        @success="$emit('passkey-success', $event)"
        @prf-output="$emit('passkey-prf-output', $event)"
        @error="$emit('passkey-error', $event)"
        :style="buttonStyle"
        :class="buttonClass"
      />
      <v-btn
        v-else
        :color="submitColor"
        :elevation="submitElevation"
        @click="$emit('submit')"
        :height="buttonHeight"
        :disabled="loading"
        :loading="loading"
        :variant="submitOutlined ? 'outlined' : 'elevated'"
        :class="buttonClass"
        :style="buttonStyle"
      >
        {{ submitText }}
      </v-btn>
    </template>

    <!-- Password Wallet: Password Field -->
    <PassKeyPasswordField
      v-else-if="isPasswordWallet && !isSigned"
      :ref="setPasswordRef"
      :model-value="password"
      @update:model-value="$emit('update:password', $event)"
      outlined
      dense
      hide-details
      :label="passwordLabel"
      :rules="passwordRules"
      :disabled="loading"
      required
      @enter="$emit('submit')"
      @passkey-autofill-success="$emit('autofill-success')"
      @passkey-autofill-error="$emit('autofill-error', $event)"
      :style="buttonStyle"
    />

    <!-- Hardware Wallet: BT Toggle -->
    <div v-else-if="showBtToggle" class="py-0" style="align-content: center;">
      <v-card-subtitle class="pa-0 text-center justify-center pt-0" style="color: var(--g-text-0)">
        <ToggleSwitch
          :text-left="usbText"
          icon-left="mdi-usb"
          :text-right="bluetoothText"
          icon-right="mdi-bluetooth"
          :model-value="isBT"
          @update:model-value="$emit('update:isBT', $event)"
          :disabled="loading"
        />
      </v-card-subtitle>
    </div>

    <!-- Default slot for additional content -->
    <slot />
  </div>
</template>

<script setup lang="ts">
import { computed, useSlots, type ComponentPublicInstance } from 'vue';
import { WalletType } from '@/models/types';
import PassKeyAuthButton from './PassKeyAuthButton.vue';
import PassKeyPasswordField from './PassKeyPasswordField.vue';
import ToggleSwitch from './ToggleSwitch.vue';

interface Props {
  walletType?: string;
  isPrfWallet: boolean;
  isSigned: boolean;
  loading: boolean;
  password?: string;
  passwordLabel?: string;
  passwordRules?: ((value: string) => boolean | string)[];
  submitText: string;
  /** The PassKey button's label before signing; empty keeps its own ("Authenticate with PassKey"). */
  passkeyText?: string;
  submitColor?: string;
  submitElevation?: number;
  submitOutlined?: boolean;
  buttonHeight?: number | string;
  buttonStyle?: string;
  buttonClass?: string;
  showBtToggle?: boolean;
  isBT?: boolean;
  usbText?: string;
  bluetoothText?: string;
}

const props = withDefaults(defineProps<Props>(), {
  passkeyText: '',
  submitColor: 'primary',
  submitElevation: 0,
  submitOutlined: false,
  buttonHeight: 40,
  buttonStyle: 'max-width: 295px; margin-bottom: 1px;',
  buttonClass: 'mb-2',
  showBtToggle: false,
  isBT: false,
  usbText: 'USB',
  bluetoothText: 'Bluetooth',
  password: '',
  passwordLabel: '',
  passwordRules: () => [],
});

const emit = defineEmits<{
  (e: 'passkey-success', bytes: Uint8Array): void;
  /**
   * Raw PRF output from the WebAuthn ceremony, emitted alongside `passkey-success`.
   * Chains that need the raw PRF (e.g. Midnight, to decrypt the mnemonic with
   * `decryptMnemonicWithPrfOutput`) listen here; Cardano consumers ignore it
   * because the `passkey-success` event already carries the decrypted Cardano
   * private key.
   */
  (e: 'passkey-prf-output', bytes: Uint8Array): void;
  (e: 'passkey-error', error: Error): void;
  (e: 'autofill-success'): void;
  (e: 'autofill-error', error: string): void;
  (e: 'submit'): void;
  (e: 'update:password', value: string): void;
  (e: 'update:isBT', value: boolean): void;
  (e: 'password-field-ref', ref: InstanceType<typeof PassKeyPasswordField> | null): void;
}>();

function setPasswordRef(instance: Element | ComponentPublicInstance | null) {
  // This function ref is attached only to PassKeyPasswordField above.
  emit('password-field-ref', instance as InstanceType<typeof PassKeyPasswordField> | null);
}

const isPasswordWallet = computed(() =>
  props.walletType === WalletType.Normal && !props.isPrfWallet
);

const slots = useSlots();

/**
 * Whether any of the three branches above actually renders a control.
 *
 * Wallets that need no local auth input — hardware wallets without a BT toggle
 * (Keystone, or a USB-only Ledger/Trezor), MPC/Google wallets, and password
 * wallets once the tx is signed — match none of them. The wrapper still carried
 * `width: 100%`, and callers lay it out as a flex sibling of the action button
 * with `justify-content: space-evenly`. Since Vuetify's `.v-btn` is
 * `flex: 0 0 auto` it cannot shrink, so the empty full-width wrapper absorbed
 * the remaining space and pinned the button flush right instead of centred.
 * Render nothing at all in that case so the button is the only flex item.
 */
const hasContent = computed(() =>
  props.isPrfWallet ||
  (isPasswordWallet.value && !props.isSigned) ||
  props.showBtToggle ||
  !!slots['default'],
);
</script>

<style scoped>
.transaction-auth-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
}
</style>
