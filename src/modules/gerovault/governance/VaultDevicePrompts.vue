<template>
  <LedgerPromptSheet v-if="support === 'ledger'" />
  <KeystonePromptSheet v-if="support === 'keystone'" />
  <TrezorPromptSheet v-if="support === 'trezor'" />
</template>

<script setup lang="ts">
/**
 * The device prompt sheets for a vault signature made outside the vault screens (the governance
 * pages: Become a DRep for a vault, a vault's vote on an action). The vault screens host their own.
 * Without one, a Ledger, Trezor or Keystone signs with no on-screen list of what the device should
 * show, so the signer has nothing to compare the device's addresses with (GV-62).
 */
import { computed } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { signerSupport, type SignerWallet } from '@/modules/gerovault/spend/signer';
import LedgerPromptSheet from '@/modules/gerovault/ledger/LedgerPromptSheet.vue';
import KeystonePromptSheet from '@/modules/gerovault/keystone/KeystonePromptSheet.vue';
import TrezorPromptSheet from '@/modules/gerovault/trezor/TrezorPromptSheet.vue';

const support = computed(() => signerSupport(walletStore.loggedWallet as SignerWallet | null));
</script>
