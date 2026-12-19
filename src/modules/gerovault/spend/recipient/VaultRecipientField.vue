<template>
  <!-- One recipient (GV-99, the design canvas "Recipient: every state"): a contact, another of the
       owner's vaults, a $handle or a pasted address. Once picked, the full address shows; a name is
       this device's label beside it, never instead of it. -->
  <div class="recipient-field" data-test="recipient-field">
    <!-- Picked: the address the proposal will pay, in full. -->
    <div v-if="modelValue.choice" class="glass-tier recipient-field__chosen" data-test="recipient-chosen">
      <div class="recipient-field__chosen-head">
        <span class="recipient-field__who">
          <span class="t-body recipient-field__strong recipient-field__ellipsis" data-test="recipient-label">{{ chosenTitle }}</span>
          <span class="t-caption recipient-field__source" data-test="recipient-source">{{ chosenSource }}</span>
        </span>
        <GButton tier="tertiary" compact :disabled="disabled" data-test="recipient-change" @click="change()">{{ $t('gerovault.recipient.change') }}</GButton>
      </div>
      <ChunkedAddress :address="modelValue.choice.address" />
      <p v-if="modelValue.choice.source.kind === 'handle'" class="t-caption recipient-field__muted">{{ $t('gerovault.recipient.handleFixed') }}</p>
      <!-- From a CIP-13 payment link (issue 1875): a claim, so the owner checks it. -->
      <p v-if="linkNote" class="t-caption recipient-field__muted" role="status" data-test="recipient-link-note">
        {{ linkNote.amountAda ? $t('paymentLink.filled', { amount: $t('gerovault.spend.ada', { amount: linkNote.amountAda }) }) : $t('paymentLink.filledAddress') }}
        <span v-if="linkNote.ignored.length > 0" class="recipient-field__ignored" data-test="recipient-link-ignored">{{ $t('paymentLink.ignored', { names: linkNote.ignored.join(', ') }) }}</span>
      </p>
      <GNote v-if="modelValue.choice.scriptWarning" role="status" data-test="recipient-script-warning">{{ $t('gerovault.recipient.scriptWarning') }}</GNote>
      <template v-if="canSave">
        <div v-if="saving" class="recipient-field__save">
          <v-text-field
            v-model="saveName"
            :label="$t('gerovault.recipient.contactName')"
            variant="outlined"
            density="compact"
            hide-details
            autocomplete="off"
            data-test="recipient-save-name"
          />
          <GButton tier="secondary" compact :disabled="saveName.trim() === ''" data-test="recipient-save-confirm" @click="saveContact()">{{ $t('common.save') }}</GButton>
        </div>
        <GButton v-else tier="tertiary" compact class="recipient-field__save-open" data-test="recipient-save" @click="openSave()">{{ $t('gerovault.recipient.saveContact') }}</GButton>
      </template>
    </div>

    <!-- Not picked yet: one field for a name, a handle or an address. -->
    <template v-else>
      <v-text-field
        :model-value="modelValue.entry"
        :label="$t('gerovault.recipient.label')"
        :placeholder="mainnet ? $t('gerovault.recipient.placeholder') : $t('gerovault.recipient.placeholderTestnet')"
        :error-messages="fieldError"
        :loading="resolving"
        :disabled="disabled"
        variant="outlined"
        density="compact"
        hide-details="auto"
        autocomplete="off"
        spellcheck="false"
        data-test="recipient-address"
        @update:model-value="onInput($event ?? '')"
        @keydown.enter.prevent="commit()"
        @blur="commit()"
      >
        <template #append-inner>
          <span class="recipient-field__actions">
            <button type="button" class="t-caption recipient-field__action" :disabled="disabled" data-test="recipient-contacts" @click="browsing = !browsing">
              {{ $t('gerovault.recipient.contacts') }}
            </button>
            <button v-if="canPaste" type="button" class="t-caption recipient-field__action" :disabled="disabled" data-test="recipient-paste" @click="paste()">
              {{ $t('gerovault.recipient.paste') }}
            </button>
            <button type="button" class="t-caption recipient-field__action" :disabled="disabled" data-test="recipient-scan" @click="scanning = true">
              {{ $t('gerovault.recipient.scan') }}
            </button>
          </span>
        </template>
      </v-text-field>
      <QRAddressScannerDialog
        :is-open="scanning"
        :chain="Blockchain.CARDANO"
        :network="mainnet ? Network.MAINNET : Network.PREPROD"
        @close="scanning = false"
        @scan="onScan"
      />
      <p v-if="resolving" class="t-body-sm recipient-field__muted" role="status" data-test="recipient-resolving">{{ $t('gerovault.recipient.resolving', { handle: modelValue.entry.trim() }) }}</p>

      <div v-if="matches.length > 0" class="glass-popover recipient-field__matches" role="listbox" :aria-label="$t('gerovault.recipient.matches')" data-test="recipient-matches">
        <button
          v-for="match in matches"
          :key="`${match.kind}:${match.address}`"
          type="button"
          role="option"
          :aria-selected="false"
          class="recipient-field__match"
          data-test="recipient-match"
          @mousedown.prevent
          @click="pick(match)"
        >
          <span class="recipient-field__avatar" aria-hidden="true">{{ initial(match.name) }}</span>
          <span class="recipient-field__match-text">
            <span class="t-body-sm recipient-field__strong recipient-field__ellipsis">{{ displayLabel(match.name) }}</span>
            <span class="t-caption g-mono recipient-field__muted">{{ match.kind === 'vault' ? $t('gerovault.recipient.yourVault') : '' }} {{ shortAddress(match.address) }}</span>
          </span>
        </button>
      </div>
      <p v-else-if="browsing" class="t-body-sm recipient-field__muted" data-test="recipient-no-contacts">{{ $t('gerovault.recipient.noContacts') }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { shortAddress } from '@/modules/gerovault/proposals/proposalDisplay';
import ChunkedAddress from '@/modules/gerovault/spend/components/ChunkedAddress.vue';
import QRAddressScannerDialog from '@/modules/dashboard/dialogs/QRAddressScannerDialog.vue';
import { Blockchain, Network } from '@/models/types';
import { CIP13_REFUSAL_KEYS, isCip13Link, parseCip13, type Cip13Payment } from '@/shared/utils/cip13';
import {
  RECIPIENT_REFUSAL_KEYS,
  RecipientRefused,
  checkRecipient,
  contactOf,
  looksLikeAddress,
  looksLikeHandle,
  matchRecipients,
  resolveHandle,
  type ContactRecord,
  type RecipientChoice,
  type RecipientContext,
  type RecipientMatch,
  type RecipientRefusal,
  type RecipientValue,
} from './recipientModel';

defineOptions({ name: 'VaultRecipientField' });

const props = withDefaults(defineProps<{
  modelValue: RecipientValue;
  context: RecipientContext;
  /** Handles resolve on Cardano mainnet only. */
  mainnet: boolean;
  contacts: Readonly<Record<string, ContactRecord>>;
  /** The owner's other accepted vaults, by name. */
  vaults: readonly { readonly vaultId: string; readonly name: string; readonly address: string }[];
  /** An error the form found under this field (a build refusal). */
  error?: string;
  disabled?: boolean;
  /** Test seam: the handle service. */
  resolver?: (handle: string, mainnet: boolean) => ReturnType<typeof resolveHandle>;
}>(), { error: '', disabled: false, resolver: undefined });

const emit = defineEmits<{
  (e: 'update:modelValue', value: RecipientValue): void;
  (e: 'save-contact', contact: ContactRecord): void;
  /** A payment link filled this field (issue 1875): its ADA amount, for the amount field beside it. */
  (e: 'payment-link', payment: Cip13Payment): void;
}>();

const { t } = useTranslation();
const refusal = ref<RecipientRefusal | null>(null);
const resolving = ref(false);
const browsing = ref(false);
const saving = ref(false);
const saveName = ref('');
const scanning = ref(false);
/** Why a payment link was not taken (an i18n key), and the link that filled the field. */
const linkRefusal = ref('');
const linkNote = ref<Cip13Payment | null>(null);
const canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Bumped by every new entry: a lookup that answers for an older one is dropped. */
let generation = 0;

const fieldError = computed(() => {
  if (refusal.value) return t(RECIPIENT_REFUSAL_KEYS[refusal.value]);
  return linkRefusal.value ? t(linkRefusal.value) : props.error;
});

const matches = computed<RecipientMatch[]>(() => {
  const entry = props.modelValue.entry.trim();
  if (props.modelValue.choice || looksLikeHandle(entry) || looksLikeAddress(entry)) return [];
  if (!browsing.value && entry === '') return [];
  return matchRecipients(browsing.value && entry === '' ? '' : entry, props.contacts, props.vaults);
});

const chosenTitle = computed(() => {
  const source = props.modelValue.choice?.source;
  if (!source) return '';
  if (source.kind === 'contact') return displayLabel(source.name);
  if (source.kind === 'vault') return source.name ? displayLabel(source.name) : t('gerovault.recipient.yourVault');
  if (source.kind === 'handle') return source.handle;
  const contact = contactOf(props.modelValue.choice!.address, props.contacts);
  return contact ? displayLabel(contact.name) : t('gerovault.recipient.pasted');
});

const chosenSource = computed(() => {
  const choice = props.modelValue.choice;
  if (!choice) return '';
  switch (choice.source.kind) {
    case 'contact': return t('gerovault.recipient.source.contact');
    case 'vault': return t('gerovault.recipient.source.vault');
    case 'handle': return t('gerovault.recipient.source.handle', { time: new Date(choice.source.resolvedAtMs).toLocaleTimeString() });
    default: return contactOf(choice.address, props.contacts) ? t('gerovault.recipient.source.matchesContact') : t('gerovault.recipient.source.notContact');
  }
});

/** A handle or a pasted address that is not saved yet can be. */
const canSave = computed(() => {
  const choice = props.modelValue.choice;
  return !!choice && (choice.source.kind === 'handle' || choice.source.kind === 'address') && !contactOf(choice.address, props.contacts);
});

function update(value: Partial<RecipientValue>): void {
  emit('update:modelValue', { ...props.modelValue, ...value });
}

function onInput(entry: string): void {
  generation++;
  refusal.value = null;
  linkRefusal.value = '';
  linkNote.value = null;
  resolving.value = false;
  if (timer) clearTimeout(timer);
  const text = entry.trim();
  if (isCip13Link(text)) {
    const read = parseCip13(text, props.mainnet);
    if (read.ok) applyLink(read.payment);
    else {
      linkRefusal.value = CIP13_REFUSAL_KEYS[read.refusal];
      update({ entry, choice: null });
    }
    return;
  }
  update({ entry, choice: null });
  if (looksLikeHandle(text) && text.length > 1) timer = setTimeout(() => { void lookUp(text); }, 700);
  else if (looksLikeAddress(text)) choose(text, { kind: 'address' });
}

/** Enter or leaving the field: settle what was typed now instead of after the pause. */
function commit(): void {
  const text = props.modelValue.entry.trim();
  if (props.modelValue.choice || text === '' || resolving.value) return;
  if (looksLikeHandle(text)) {
    if (timer) clearTimeout(timer);
    void lookUp(text);
  } else if (!looksLikeAddress(text) && matches.value.length === 1) {
    pick(matches.value[0]);
  }
}

function choose(address: string, source: RecipientChoice['source']): void {
  try {
    const choice = checkRecipient(address, props.context, source);
    refusal.value = null;
    browsing.value = false;
    update({ choice });
  } catch (error) {
    refusal.value = error instanceof RecipientRefused ? error.refusal : 'unreadable';
  }
}

/**
 * A CIP-13 payment link: its address checked as a pasted one, and its ADA amount handed to the form.
 * Nothing is built or sent from a link; the owner still presses the button.
 */
function applyLink(payment: Cip13Payment): void {
  try {
    const choice = checkRecipient(payment.address, props.context, { kind: 'address' });
    refusal.value = null;
    browsing.value = false;
    linkNote.value = payment;
    update({ entry: payment.address, choice });
    emit('payment-link', payment);
  } catch (error) {
    refusal.value = error instanceof RecipientRefused ? error.refusal : 'unreadable';
    update({ entry: payment.address, choice: null });
  }
}

function onScan(address: string, payment?: Cip13Payment): void {
  scanning.value = false;
  generation++;
  refusal.value = null;
  linkRefusal.value = '';
  linkNote.value = null;
  if (payment) applyLink(payment);
  else onInput(address);
}

async function lookUp(handle: string): Promise<void> {
  const mine = ++generation;
  resolving.value = true;
  try {
    const resolved = await (props.resolver ?? resolveHandle)(handle, props.mainnet);
    if (mine !== generation) return;
    choose(resolved.address, { kind: 'handle', handle: handle.toLowerCase(), resolvedAtMs: Date.now() });
  } catch (error) {
    if (mine !== generation) return;
    refusal.value = error instanceof RecipientRefused ? error.refusal : 'handle_unreachable';
  } finally {
    if (mine === generation) resolving.value = false;
  }
}

function pick(match: RecipientMatch): void {
  update({ entry: match.name });
  choose(match.address, match.kind === 'vault'
    ? { kind: 'vault', vaultId: match.vaultId ?? '', name: match.name }
    : { kind: 'contact', name: match.name });
}

function change(): void {
  generation++;
  saving.value = false;
  linkNote.value = null;
  update({ choice: null });
}

async function paste(): Promise<void> {
  try {
    const text = await navigator.clipboard.readText();
    if (text) onInput(text.trim());
  } catch {
    // No permission or nothing to read: the owner types or pastes by hand.
  }
}

function openSave(): void {
  const source = props.modelValue.choice?.source;
  saveName.value = source?.kind === 'handle' ? source.handle : '';
  saving.value = true;
}

function saveContact(): void {
  const choice = props.modelValue.choice;
  if (!choice || saveName.value.trim() === '') return;
  emit('save-contact', {
    name: saveName.value.trim(),
    address: choice.address,
    ...(choice.source.kind === 'handle' ? { handle: choice.source.handle } : {}),
  });
  saving.value = false;
}

const initial = (name: string) => (displayLabel(name).trim()[0] ?? '?').toUpperCase();

onBeforeUnmount(() => { if (timer) clearTimeout(timer); });
</script>

<style scoped>
.recipient-field { display: flex; flex-direction: column; gap: var(--g-s-2); min-width: 0; }
.recipient-field__chosen { display: flex; flex-direction: column; gap: var(--g-s-2); padding: var(--g-s-3) var(--g-s-4); }
.recipient-field__chosen-head { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--g-s-2); }
.recipient-field__who { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.recipient-field__source { color: var(--g-text-2); }
.recipient-field__strong { color: var(--g-text-1); }
.recipient-field__muted { color: var(--g-text-3); margin: 0; }
.recipient-field__ignored { display: block; }
.recipient-field__ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.recipient-field__save { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--g-s-2); align-items: center; }
.recipient-field__save-open { align-self: flex-start; }
.recipient-field__actions { display: inline-flex; gap: var(--g-s-1); }
.recipient-field__action { border: 0; background: transparent; color: var(--g-accent); cursor: pointer; padding: var(--g-s-1) var(--g-s-2); border-radius: var(--g-r-chip); }
.recipient-field__action:disabled { color: var(--g-text-3); cursor: default; }
.recipient-field__matches { display: flex; flex-direction: column; gap: 2px; padding: var(--g-s-1); border-radius: var(--g-r-card); }
.recipient-field__match { display: grid; grid-template-columns: 28px minmax(0, 1fr); gap: var(--g-s-3); align-items: center; padding: var(--g-s-2); border: 0; border-radius: var(--g-r-control); background: transparent; color: inherit; text-align: left; cursor: pointer; }
.recipient-field__match:hover, .recipient-field__match:focus-visible { background: var(--g-hairline-1); }
.recipient-field__match-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
/* At side-panel width the field keeps its whole width for the text: Contacts and Paste fold to icons. */
@media (max-width: 480px) {
  .recipient-field__action { padding: var(--g-s-1); }
  .recipient-field__chosen { padding: var(--g-s-3); }
  .recipient-field__match { grid-template-columns: 24px minmax(0, 1fr); gap: var(--g-s-2); }
}
/* An avatar is a control-sized mark: a solid fill. */
.recipient-field__avatar { width: 28px; height: 28px; border-radius: var(--g-r-pill); display: grid; place-items: center; background: var(--g-raised); border: 1px solid var(--g-hairline-2); color: var(--g-text-1); font-weight: 600; }
</style>
