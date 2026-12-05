<template>
  <!-- The vault's shared address book (GV-33). Names only: it is never called a rule or a policy,
       because a native script never looks at where funds go. -->
  <section class="glass-panel address-book" aria-labelledby="vault-address-book-title" data-test="vault-address-book">
    <header class="address-book__head">
      <h2 id="vault-address-book-title" class="t-heading">{{ $t('gerovault.addressBook.title') }}</h2>
      <InfoTooltip :label="$t('gerovault.addressBook.title')" :text="$t('gerovault.addressBook.about')" />
    </header>
    <p class="t-body-sm address-book__text" data-test="address-book-advisory">{{ $t('gerovault.addressBook.advisory') }}</p>
    <p class="t-caption address-book__text">{{ $t('gerovault.addressBook.sharing') }}</p>

    <GNote v-if="view && !view.available" role="status" data-test="address-book-unavailable">{{ $t('gerovault.addressBook.unavailable') }}</GNote>
    <p v-else-if="view && !view.canEdit" class="t-caption address-book__text" data-test="address-book-read-only">{{ $t('gerovault.addressBook.readOnly') }}</p>

    <ul v-if="view && view.entries.length > 0" class="address-book__list">
      <li v-for="entry in view.entries" :key="entry.address" class="address-book__entry" data-test="address-book-entry">
        <div class="address-book__who">
          <span class="t-body address-book__label" data-test="address-book-label">{{ displayLabel(entry.label) }}</span>
          <ChunkedAddress :address="entry.address" class="t-caption" />
          <span class="t-caption address-book__by" data-test="address-book-by">{{ authorText(entry.author) }}</span>
        </div>
        <!-- The actions keep their place: a confirm swaps what the slot holds, never where. A rename
             happens in the form below, so no row changes height. -->
        <div v-if="view.canEdit" class="address-book__actions">
          <template v-if="removing === entry.address">
            <span class="t-caption">{{ $t('gerovault.addressBook.confirmRemove') }}</span>
            <GButton tier="destructive" compact :loading="busy === entry.address" data-test="address-book-confirm-remove" @click="remove(entry.address)">{{ $t('common.remove') }}</GButton>
            <GButton tier="tertiary" compact :disabled="busy !== null" @click="removing = null">{{ $t('common.cancel') }}</GButton>
          </template>
          <template v-else>
            <GButton tier="tertiary" compact :disabled="busy !== null" data-test="address-book-rename" @click="startEdit(entry.address, entry.label)">{{ $t('gerovault.addressBook.rename') }}</GButton>
            <GButton tier="tertiary" compact :disabled="busy !== null" data-test="address-book-remove" @click="startRemove(entry.address)">{{ $t('common.remove') }}</GButton>
          </template>
        </div>
      </li>
    </ul>
    <p v-else-if="view" class="t-caption address-book__text" data-test="address-book-empty">{{ $t('gerovault.addressBook.empty') }}</p>
    <p v-else-if="!loadFailed" class="t-caption address-book__text" role="status" data-test="address-book-loading">{{ $t('gerovault.addressBook.loading') }}</p>
    <div v-if="loadFailed" class="address-book__failed">
      <GNote tone="error" role="alert" data-test="address-book-load-error">{{ $t('gerovault.addressBook.error.load') }}</GNote>
      <GButton tier="secondary" compact :disabled="loading" data-test="address-book-retry" @click="load()">{{ $t('common.retry') }}</GButton>
    </div>
    <GNote v-if="listError" tone="error" role="alert" data-test="address-book-list-error">{{ listError }}</GNote>

    <!-- Add, or rename the entry chosen above: the same form, its button in the same place. -->
    <form v-if="view?.available && view.canEdit" class="glass-tier address-book__add" data-test="address-book-add" @submit.prevent="editing ? saveRename() : add()">
      <v-text-field
        v-model="newAddress"
        :label="$t('gerovault.addressBook.address')"
        density="compact"
        variant="outlined"
        hide-details="auto"
        spellcheck="false"
        autocomplete="off"
        class="g-mono"
        :readonly="editing !== null"
        data-test="address-book-new-address"
      />
      <v-text-field
        v-model="newLabel"
        :label="$t('gerovault.addressBook.label')"
        density="compact"
        variant="outlined"
        hide-details="auto"
        autocomplete="off"
        data-test="address-book-new-label"
      />
      <div class="address-book__form-actions">
        <GButton tier="secondary" type="submit" :loading="busy === 'add'" :disabled="busy !== null || !newAddress.trim() || !newLabel.trim()" data-test="address-book-add-button">
          {{ editing ? $t('gerovault.addressBook.save') : $t('common.add') }}
        </GButton>
        <GButton v-if="editing" tier="tertiary" :disabled="busy !== null" data-test="address-book-cancel-edit" @click="cancelEdit()">{{ $t('common.cancel') }}</GButton>
      </div>
      <GNote v-if="addError" tone="error" role="alert" class="address-book__add-error" data-test="address-book-add-error">{{ addError }}</GNote>
    </form>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import ChunkedAddress from '@/modules/gerovault/spend/components/ChunkedAddress.vue';
import { ProposalClientError, useProposalClient, type AddressBookView } from '@/modules/gerovault/proposals/proposalClient';

defineOptions({ name: 'VaultAddressBookCard' });

const props = defineProps<{
  walletId: number;
  vaultId: string;
  /** The vault's participants as this device knows them: who wrote each entry. */
  participants: readonly { readonly credential: string; readonly label?: string; readonly self?: boolean }[];
}>();

const { t } = useTranslation();
const client = useProposalClient();

const view = ref<AddressBookView | null>(null);
const busy = ref<string | null>(null);
const newAddress = ref('');
const newLabel = ref('');
const addError = ref<string | null>(null);
const listError = ref<string | null>(null);
const loading = ref(false);
const loadFailed = ref(false);
/** The entry being renamed in the form, by address. */
const editing = ref<string | null>(null);
const removing = ref<string | null>(null);

function authorText(credential: string): string {
  const who = props.participants.find(p => p.credential === credential);
  if (who?.self) return t('gerovault.addressBook.byYou');
  return t('gerovault.addressBook.by', { name: who?.label ? displayLabel(who.label) : t('gerovault.addressBook.aCoOwner') });
}

/** The words for a refusal: a field the page can fix, else the room did not take it. */
function errorText(error: unknown): string {
  const field = error instanceof ProposalClientError && error.code === 'INVALID_INPUT' ? error.details?.['field'] : undefined;
  if (field === 'address' || field === 'label' || field === 'full') return t(`gerovault.addressBook.error.${field}`);
  return t('gerovault.addressBook.error.failed');
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    view.value = await client.addressBook(props.walletId, props.vaultId, true);
    loadFailed.value = false;
  } catch {
    loadFailed.value = view.value === null;
  } finally {
    loading.value = false;
  }
}

async function add(): Promise<void> {
  if (busy.value) return;
  busy.value = 'add';
  addError.value = null;
  try {
    view.value = await client.setAddressBookEntry(props.walletId, props.vaultId, newAddress.value.trim(), newLabel.value);
    newAddress.value = '';
    newLabel.value = '';
  } catch (error) {
    addError.value = errorText(error);
  } finally {
    busy.value = null;
  }
}

function startEdit(address: string, label: string): void {
  removing.value = null;
  editing.value = address;
  newAddress.value = address;
  newLabel.value = label;
  addError.value = null;
}

function cancelEdit(): void {
  editing.value = null;
  newAddress.value = '';
  newLabel.value = '';
  addError.value = null;
}

async function saveRename(): Promise<void> {
  const address = editing.value;
  if (busy.value || !address) return;
  busy.value = 'add';
  addError.value = null;
  try {
    view.value = await client.setAddressBookEntry(props.walletId, props.vaultId, address, newLabel.value);
    cancelEdit();
  } catch (error) {
    addError.value = errorText(error);
  } finally {
    busy.value = null;
  }
}

function startRemove(address: string): void {
  if (editing.value) cancelEdit();
  removing.value = address;
}

async function remove(address: string): Promise<void> {
  if (busy.value) return;
  busy.value = address;
  listError.value = null;
  try {
    view.value = await client.removeAddressBookEntry(props.walletId, props.vaultId, address);
    removing.value = null;
  } catch (error) {
    listError.value = errorText(error);
  } finally {
    busy.value = null;
  }
}

onMounted(() => { void load(); });
</script>

<style scoped>
.address-book {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  min-width: 0;
}
.address-book h2,
.address-book__text {
  margin: 0;
}
.address-book__head {
  display: flex;
  align-items: center;
  gap: var(--g-s-1);
}
.address-book__text,
.address-book__by {
  color: var(--g-text-2);
}
.address-book__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}
.address-book__entry {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--g-s-3);
  padding: var(--g-s-2) 0;
  border-top: 1px solid var(--g-hairline-1);
}
.address-book__who {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
  flex: 1 1 auto;
}
.address-book__label {
  overflow-wrap: anywhere;
}
.address-book__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--g-s-1);
  flex: 0 0 auto;
}
.address-book__add {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) auto;
  align-items: start;
  gap: var(--g-s-2);
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
}
.address-book__form-actions {
  display: flex;
  gap: var(--g-s-1);
}
.address-book__add-error {
  grid-column: 1 / -1;
}
.address-book__failed {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}
@media (max-width: 720px) {
  .address-book__add {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
