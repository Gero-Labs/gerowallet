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

      <div class="labels-import">
        <h3 class="t-heading">{{ $t('settings.labels.import.title') }}</h3>
        <p class="t-caption labels-note">{{ $t('settings.labels.import.hint') }}</p>
        <p v-if="importError" class="t-caption labels-error" role="alert" data-test="btc-labels-import-error">{{ $t(importError, { max: MAX_IMPORTED_CONTACTS }) }}</p>
        <p v-if="addedCount > 0" class="t-caption labels-note" role="status" data-test="btc-labels-import-done">{{ $t('settings.labels.import.done', { n: addedCount }, addedCount) }}</p>

        <template v-if="found">
          <p v-if="found.contacts.length === 0" class="t-body-sm" data-test="btc-labels-import-none">{{ $t('settings.labels.import.none') }}</p>
          <template v-else>
            <p class="t-caption labels-note">{{ $t('settings.labels.import.check') }}</p>
            <ul class="labels-list" tabindex="0" :aria-label="$t('settings.labels.import.title')" data-test="btc-labels-import-list">
              <li v-for="contact in found.contacts" :key="contact.address">
                <span class="t-body-sm">{{ contact.name }}</span>
                <span class="t-caption g-mono labels-address">{{ contact.address }}</span>
              </li>
            </ul>
          </template>
          <p v-if="found.alreadySaved > 0" class="t-caption labels-note">{{ $t('settings.labels.import.alreadySaved', { n: found.alreadySaved }, found.alreadySaved) }}</p>
          <p v-if="found.skipped > 0" class="t-caption labels-note">{{ $t('settings.labels.import.skipped', { n: found.skipped }, found.skipped) }}</p>
          <GButton v-if="found.contacts.length > 0" tier="primary" block :loading="adding" data-test="btc-labels-import-add" @click="addContacts()">
            {{ $t('settings.labels.import.add', { n: found.contacts.length }, found.contacts.length) }}
          </GButton>
        </template>

        <GButton tier="secondary" block :disabled="adding" data-test="btc-labels-import-pick" @click="fileInput?.click()">{{ $t('settings.labels.import.pick') }}</GButton>
        <input ref="fileInput" type="file" accept=".jsonl,.json,.txt" class="g-sr-only" tabindex="-1" aria-hidden="true" data-test="btc-labels-import-file" @change="onFile($event)">
      </div>
    </v-card-text>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import {
  labelExport, labelRecords, MAX_IMPORTED_CONTACTS, MAX_LABEL_FILE_BYTES, readLabelFile, type LabelExportInput, type LabelImportResult,
} from '@/chains/bitcoin/bip329';
import { deriveBitcoinAddressSetFromXpubs } from '@/chains/bitcoin/bitcoinKeyManager';
import { addMissingContacts } from '@/db/wallet-db';
import { abbreviatedDescriptor, descriptorKey, type DescriptorAccount } from '@/chains/bitcoin/bitcoinDescriptor';
import { useBitcoinAddressUse } from '@/shared/composables/useBitcoinAddressUse';
import { resolveAccountIndex } from '@/shared/utils/walletAccount';

defineOptions({ name: 'BitcoinLabelsRow' });

/** The logged Bitcoin account, as the page's wallet record holds it, and its contacts. */
const props = defineProps<{
  wallet: { id?: number; name?: string; publicKey?: string; network?: string; addressType?: string; accountIndex?: number; xfp?: string; chain?: string; type?: string } | null;
  contacts: Record<string, { name?: string; address?: string }> | null | undefined;
}>();

const emit = defineEmits<{
  /** Contacts now in the wallet's database, for the page's own list. */
  (e: 'added', walletId: number, contacts: { name: string; address: string }[]): void;
}>();

/** At least how many receive and change addresses are known as the account's own when a file is read. */
const OWN_ADDRESS_DEPTH = 100;

const open = ref(false);
const addressUse = useBitcoinAddressUse(() => open.value);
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

const fileInput = ref<HTMLInputElement | null>(null);
const found = ref<Extract<LabelImportResult, { ok: true }> | null>(null);
const importError = ref('');
const adding = ref(false);
const addedCount = ref(0);
/** Moves on when the dialog opens again or another wallet logs in: a read still under way is dropped. */
let importRun = 0;

function resetImport() {
  importRun++;
  found.value = null;
  importError.value = '';
  addedCount.value = 0;
}

watch(() => props.wallet?.id, () => {
  resetImport();
  open.value = false;
});

/** Reads the chosen file on the device and shows what it would add; nothing is saved yet. */
async function onFile(event: Event) {
  const field = event.target as HTMLInputElement;
  const file = field.files?.[0];
  if (!file) return;
  resetImport();
  const run = importRun;
  const target = account.value;
  if (!target) return;
  try {
    if (file.size > MAX_LABEL_FILE_BYTES) {
      importError.value = 'settings.labels.import.error.tooLarge';
      return;
    }
    const text = await file.text();
    if (run !== importRun) return;
    const type = (target.addressType ?? 'segwit') as 'legacy' | 'segwit' | 'taproot';
    const { derivationMap } = deriveBitcoinAddressSetFromXpubs({ [type]: target.xpub }, target.network, {
      0: Math.max(OWN_ADDRESS_DEPTH, addressUse.value?.depth[0] ?? 0),
      1: Math.max(OWN_ADDRESS_DEPTH, addressUse.value?.depth[1] ?? 0),
    });
    const result = readLabelFile({
      text,
      network: target.network,
      saved: new Set(Object.keys(props.contacts ?? {})),
      isOwn: address => Object.hasOwn(derivationMap, address),
    });
    if ('error' in result) importError.value = `settings.labels.import.error.${result.error}`;
    else found.value = result;
  } catch {
    if (run === importRun) importError.value = 'settings.labels.import.error.unreadable';
  } finally {
    // The same file can be chosen again
    field.value = '';
  }
}

async function addContacts() {
  const walletId = props.wallet?.id;
  if (!found.value || adding.value || typeof walletId !== 'number') return;
  adding.value = true;
  importError.value = '';
  const run = importRun;
  try {
    const added = await addMissingContacts(walletId, found.value.contacts.map(({ name, address }) => ({ name, address })));
    emit('added', walletId, added);
    if (run !== importRun) return;
    found.value = null;
    addedCount.value = added.length;
  } catch {
    if (run === importRun) importError.value = 'settings.labels.import.error.save';
  } finally {
    adding.value = false;
  }
}

function openDialog() {
  resetImport();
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

.labels-import {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-1);
}

.labels-list {
  max-height: 240px;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;

  li {
    display: flex;
    flex-direction: column;
    padding: var(--g-s-2) 0;
    border-bottom: 1px solid var(--g-hairline-1);
  }
}

.labels-address {
  color: var(--g-text-2);
  overflow-wrap: anywhere;
}

.labels-error {
  color: rgb(var(--v-theme-error));
  margin: 0;
}
</style>
