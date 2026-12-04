<template>
  <section class="vault-address glass-panel" data-test="vault-address">
    <div class="vault-address__head">
      <h2 class="t-label">{{ $t('gerovault.detail.address.title') }}</h2>
      <!-- Paying in (QR, copy) only once deposits are open, as Deposit is; before, the address is shown to check. -->
      <GButton v-if="receiving && !drill" tier="tertiary" compact aria-haspopup="dialog" data-test="vault-address-qr-toggle" @click="qrOpen = true">
        <v-icon size="small" start aria-hidden="true">mdi-qrcode</v-icon>{{ $t('gerovault.detail.address.showQr') }}
      </GButton>
    </div>
    <!-- The first-spend drill (GV-21): no address and no Receive until the vault has spent once; its deposit is the wallet's Send. -->
    <p v-if="drill" class="t-body-sm vault-address__closed" data-test="vault-address-drill">{{ $t('gerovault.drill.addressHidden') }}</p>
    <template v-else>
      <ChunkedValue :value="address" bech32 :copy="receiving" :copy-label="$t('gerovault.detail.address.copy')" testid="vault-address-value" />
      <p v-if="!receiving" class="t-caption vault-address__closed" data-test="vault-address-closed">{{ $t('gerovault.detail.address.notOpen') }}</p>
    </template>

    <!-- Receive (GV-98): the QR, what the address takes and what arrived, in a dialog, so the summary row
         never changes height. Mounted only while open, as the vault's other dialogs are: a mounted
         v-dialog adds a router guard to every navigation. -->
    <VaultReceiveDialog v-if="qrOpen" :is-open="qrOpen" :address="address" :arrivals="arrivals" :threshold="threshold" @close="qrOpen = false">
      <template v-if="$slots['limit']" #limit><slot name="limit" /></template>
    </VaultReceiveDialog>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import ChunkedValue from './ChunkedValue.vue';
import VaultReceiveDialog from '@/modules/gerovault/assets/VaultReceiveDialog.vue';
import type { Arrival } from '@/modules/gerovault/assets/receiveArrivals';

defineOptions({ name: 'VaultAddressPanel' });

withDefaults(defineProps<{
  address: string;
  /** Deposits are open (the funding check passed): offer the QR and Copy. */
  receiving?: boolean;
  /** The newest incoming payments, for the Receive dialog. */
  arrivals?: readonly Arrival[];
  threshold?: { threshold: number; owners: number };
  /** The vault is in its first-spend drill: neither the address nor Receive is shown. */
  drill?: boolean;
}>(), { receiving: true, arrivals: () => [], threshold: undefined, drill: false });
const qrOpen = ref(false);
</script>

<style scoped>
.vault-address {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  min-width: 0;
}
.vault-address__closed {
  margin: 0;
  color: var(--g-text-2);
}
.vault-address__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-2);
  min-height: var(--g-btn-h-compact);
}
.vault-address__head h2 {
  margin: 0;
}
</style>
