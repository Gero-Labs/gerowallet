<template>
  <section class="vault-address glass-panel" data-test="vault-address">
    <div class="vault-address__head">
      <h2 class="t-label">{{ $t('gerovault.detail.address.title') }}</h2>
      <GButton tier="tertiary" compact aria-haspopup="dialog" data-test="vault-address-qr-toggle" @click="qrOpen = true">
        <v-icon size="small" start aria-hidden="true">mdi-qrcode</v-icon>{{ $t('gerovault.detail.address.showQr') }}
      </GButton>
    </div>
    <ChunkedValue :value="address" bech32 copy :copy-label="$t('gerovault.detail.address.copy')" testid="vault-address-value" />

    <!-- The QR opens in a dialog, so the summary row never changes height. Mounted only while open,
         as the vault's other dialogs are: a mounted v-dialog adds a router guard to every navigation. -->
    <BaseDialog v-if="qrOpen" :is-open="qrOpen" size="sm" :min-height="0" :title="$t('gerovault.detail.address.title')" @close="qrOpen = false">
      <div class="vault-address__dialog" data-test="vault-address-qr-dialog">
        <VaultQr :value="address" :label="$t('gerovault.detail.address.qrLabel')" />
        <ChunkedValue :value="address" bech32 copy :copy-label="$t('gerovault.detail.address.copy')" testid="vault-address-qr-value" />
        <GButton tier="primary" data-test="vault-address-qr-done" @click="qrOpen = false">{{ $t('common.done') }}</GButton>
      </div>
    </BaseDialog>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import ChunkedValue from './ChunkedValue.vue';
import VaultQr from './VaultQr.vue';

defineOptions({ name: 'VaultAddressPanel' });

defineProps<{ address: string }>();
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
.vault-address__dialog {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--g-s-4);
  min-width: 0;
}
.vault-address__dialog > :not(.vault-qr) {
  align-self: stretch;
}
</style>
