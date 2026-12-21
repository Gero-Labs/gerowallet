<template>
  <v-list-item v-if="descriptors" class="px-2 py-1" data-test="btc-descriptor-row" @click="open = true">
    <v-avatar class="my-0">
      <v-icon start class="mr-1">mdi-eye-outline</v-icon>
    </v-avatar>
    <div class="py-0 g-list-content">
      <v-list-item-title class="text-left">
        <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('settings.descriptor.title') }}</h3>
      </v-list-item-title>
      <v-list-item-subtitle class="text-left">{{ $t('settings.descriptor.subtitle') }}</v-list-item-subtitle>
    </div>
    <div class="my-0 g-list-icon" style="align-self: center">
      <v-icon size="large">mdi-chevron-right</v-icon>
    </div>
  </v-list-item>

  <BaseDialog
    v-if="descriptors"
    :isOpen="open"
    size="md"
    :min-height="0"
    :title="$t('settings.descriptor.title')"
    :subtitle="$t('settings.descriptor.hint')"
    @close="open = false"
  >
    <v-card-text class="descriptor-body" data-test="btc-descriptor-dialog">
      <div class="descriptor-qr">
        <VaultQr :value="descriptors.multipath" :label="$t('settings.descriptor.qrLabel')" :size="220" />
      </div>
      <div class="descriptor-text g-mono" data-test="btc-descriptor-multipath">{{ descriptors.multipath }}</div>
      <div class="descriptor-copy">
        <CopyButton :value="descriptors.multipath" :title="$t('common.copy')" />
      </div>
      <p class="t-caption descriptor-note">{{ $t('settings.descriptor.privacy') }}</p>
      <p v-if="!descriptors.hasOrigin" class="t-caption descriptor-note" data-test="btc-descriptor-no-origin">
        {{ $t('settings.descriptor.noOrigin') }}
      </p>
      <v-expansion-panels variant="accordion" class="descriptor-split">
        <v-expansion-panel>
          <v-expansion-panel-title>{{ $t('settings.descriptor.separately') }}</v-expansion-panel-title>
          <v-expansion-panel-text>
            <p class="t-caption descriptor-note">{{ $t('settings.descriptor.separatelyHint') }}</p>
            <div v-for="chain in chains" :key="chain.key" class="descriptor-chain">
              <div class="t-label">{{ $t(chain.label) }}</div>
              <div class="descriptor-text g-mono" :data-test="`btc-descriptor-${chain.key}`">{{ chain.value }}</div>
              <CopyButton :value="chain.value" x-small />
            </div>
          </v-expansion-panel-text>
        </v-expansion-panel>
      </v-expansion-panels>
    </v-card-text>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import VaultQr from '@/modules/gerovault/detail/components/VaultQr.vue';
import { accountDescriptors, type AccountDescriptors } from '@/chains/bitcoin/bitcoinDescriptor';
import { resolveAccountIndex } from '@/shared/utils/walletAccount';

defineOptions({ name: 'BitcoinDescriptorRow' });

/** The logged Bitcoin account, as the page's wallet record holds it. */
const props = defineProps<{
  wallet: { publicKey?: string; network?: string; addressType?: string; accountIndex?: number; xfp?: string; chain?: string; type?: string } | null;
}>();

const open = ref(false);

/** The account's descriptors, or null when the record holds no readable account key. */
const descriptors = computed<AccountDescriptors | null>(() => {
  const wallet = props.wallet;
  if (!wallet?.publicKey || !wallet.network) return null;
  try {
    return accountDescriptors({
      xpub: String(wallet.publicKey),
      network: wallet.network,
      addressType: wallet.addressType,
      // Read through the one account-index rule: a malformed index hides the row
      accountIndex: resolveAccountIndex(wallet as Parameters<typeof resolveAccountIndex>[0]),
      masterFingerprint: wallet.xfp,
    });
  } catch {
    return null;
  }
});

const chains = computed(() => descriptors.value
  ? [
    { key: 'receive', label: 'settings.descriptor.receive', value: descriptors.value.receive },
    { key: 'change', label: 'settings.descriptor.change', value: descriptors.value.change },
  ]
  : []);
</script>

<style scoped lang="scss">
.descriptor-body {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}

.descriptor-qr {
  display: flex;
  justify-content: center;
}

/* A descriptor is copied, not read: wrap it anywhere so the whole string stays visible. */
.descriptor-text {
  word-break: break-all;
  font-size: 12px;
  color: var(--g-text-1);
}

.descriptor-copy {
  display: flex;
  justify-content: center;
}

.descriptor-note {
  color: var(--g-text-2);
  margin: 0;
}

.descriptor-chain {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  margin-top: var(--g-s-3);
}
</style>
