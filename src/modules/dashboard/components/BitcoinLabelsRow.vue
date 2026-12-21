<template>
  <v-list-item v-if="account" class="px-2 py-1" data-test="btc-labels-row" @click="openDialog">
    <v-avatar class="my-0">
      <v-icon start class="mr-1">mdi-tag-arrow-right-outline</v-icon>
    </v-avatar>
    <div class="py-0 g-list-content">
      <v-list-item-title class="text-left">
        <h3 style="color: var(--g-text-0); font-size: 16px;">{{ $t('settings.labels.title') }}</h3>
      </v-list-item-title>
      <v-list-item-subtitle class="text-left">{{ $t('settings.labels.subtitle') }}</v-list-item-subtitle>
    </div>
    <div class="my-0 g-list-icon" style="align-self: center">
      <v-icon size="large">mdi-chevron-right</v-icon>
    </div>
  </v-list-item>

  <BaseDialog
    v-if="account"
    :isOpen="open"
    size="sm"
    :min-height="0"
    :title="$t('settings.labels.title')"
    :subtitle="$t('settings.labels.hint')"
    @close="open = false"
  >
    <v-card-text class="labels-body" data-test="btc-labels-dialog">
      <div class="t-body g-num" data-test="btc-labels-count">
        {{ $t('common.labelValue', { label: $t('settings.labels.contactCount'), value: contactCount }) }}
      </div>
      <p v-if="contactCount > 0" class="t-caption labels-note">{{ $t('settings.labels.contactsNote') }}</p>
      <p class="t-caption labels-note">{{ $t('settings.labels.privacy') }}</p>
      <p v-if="failed" class="t-caption labels-error" role="alert" data-test="btc-labels-failed">{{ $t('settings.labels.failed') }}</p>
      <GButton tier="primary" block data-test="btc-labels-save" @click="save()">{{ $t('settings.labels.save') }}</GButton>
    </v-card-text>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { labelExport, labelRecords, type LabelExportInput } from '@/chains/bitcoin/bip329';
import { abbreviatedDescriptor, descriptorKey, type DescriptorAccount } from '@/chains/bitcoin/bitcoinDescriptor';
import { resolveAccountIndex } from '@/shared/utils/walletAccount';

defineOptions({ name: 'BitcoinLabelsRow' });

/** The logged Bitcoin account, as the page's wallet record holds it, and its contacts. */
const props = defineProps<{
  wallet: { name?: string; publicKey?: string; network?: string; addressType?: string; accountIndex?: number; xfp?: string; chain?: string; type?: string } | null;
  contacts: Record<string, { name?: string; address?: string }> | null | undefined;
}>();

const open = ref(false);
const failed = ref(false);

/** The account the labels belong to, or null when the record holds no readable account key. */
const account = computed<DescriptorAccount | null>(() => {
  const wallet = props.wallet;
  if (!wallet?.publicKey || !wallet.network) return null;
  try {
    const candidate: DescriptorAccount = {
      xpub: String(wallet.publicKey),
      network: wallet.network,
      addressType: wallet.addressType,
      // Read through the one account-index rule: a malformed index hides the row
      accountIndex: resolveAccountIndex(wallet as Parameters<typeof resolveAccountIndex>[0]),
      masterFingerprint: wallet.xfp,
    };
    // Both throw for a key or address type the export cannot write
    descriptorKey(candidate.xpub, candidate.network);
    abbreviatedDescriptor(candidate);
    return candidate;
  } catch {
    return null;
  }
});

const input = computed<LabelExportInput | null>(() => account.value
  ? { account: account.value, walletName: props.wallet?.name ?? '', contacts: Object.values(props.contacts ?? {}) }
  : null);

/** Contacts the file will name: those with a Bitcoin address of the account's network. */
const contactCount = computed(() => {
  if (!input.value) return 0;
  try {
    return labelRecords(input.value).filter(record => record.type === 'addr').length;
  } catch {
    return 0;
  }
});

function openDialog() {
  failed.value = false;
  open.value = true;
}

/** Writes the file on the device; nothing is sent anywhere. */
function save() {
  failed.value = false;
  if (!input.value) return;
  let url: string | null = null;
  try {
    const text = labelExport(input.value);
    url = URL.createObjectURL(new Blob([text], { type: 'application/jsonl' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `bitcoin-labels-${new Date().toISOString().slice(0, 10)}.jsonl`;
    link.click();
    open.value = false;
  } catch {
    failed.value = true;
  } finally {
    // Revoked on the next task, once the browser has taken the download
    if (url) {
      const done = url;
      setTimeout(() => URL.revokeObjectURL(done), 0);
    }
  }
}
</script>

<style scoped lang="scss">
.labels-body {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}

.labels-note {
  color: var(--g-text-2);
  margin: 0;
}

.labels-error {
  color: rgb(var(--v-theme-error));
  margin: 0;
}
</style>
