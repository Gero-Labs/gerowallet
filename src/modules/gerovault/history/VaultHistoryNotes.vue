<template>
  <!-- The owners' notes on one transaction (GV-114): each with its author, never in place of the request's memo. -->
  <div class="vault-notes" data-test="vault-history-notes">
    <span class="t-label">{{ $t('gerovault.notes.title') }}</span>
    <ul v-if="notes.length > 0" class="vault-notes__list">
      <li v-for="note in notes" :key="note.noteId" class="t-body-sm vault-notes__note" data-test="vault-history-note">
        <span class="vault-notes__text">{{ displayLabel(note.text) }}</span>
        <small class="vault-notes__meta" data-test="vault-history-note-meta">
          {{ note.proof === 'signed' ? $t('gerovault.notes.by', { name: ownerName(note.credential) }) : $t(`gerovault.activity.proof.${note.proof}`) }}
          <template v-if="note.reference"> · {{ $t('gerovault.notes.reference', { reference: displayLabel(note.reference) }) }}</template>
          <template v-if="note.pending"> · {{ $t('gerovault.notes.pending') }}</template>
        </small>
      </li>
    </ul>
    <p v-else-if="!adding" class="t-caption vault-notes__empty">{{ $t('gerovault.notes.none') }}</p>

    <template v-if="canAdd">
      <GButton v-if="!adding" tier="tertiary" compact data-test="vault-history-add-note" @click="adding = true">{{ $t('gerovault.notes.add') }}</GButton>
      <form v-else class="vault-notes__form" data-test="vault-history-note-form" @submit.prevent="save()">
        <v-textarea
          v-model="text"
          :label="$t('gerovault.notes.textLabel')"
          :maxlength="MAX_MEMO_CHARS"
          :counter-value="() => noteText.length"
          counter
          rows="2"
          auto-grow
          autocomplete="off"
          variant="outlined"
          density="compact"
          :disabled="busy"
          data-test="vault-history-note-text"
        />
        <v-text-field
          v-model="tags"
          :label="$t('gerovault.notes.tags')"
          :hint="$t('gerovault.notes.tagsHint')"
          persistent-hint
          :maxlength="MAX_MEMO_CHARS"
          :error-messages="tagsError"
          variant="outlined"
          density="compact"
          autocomplete="off"
          :disabled="busy"
          data-test="vault-history-note-tags"
        />
        <v-text-field
          v-model="reference"
          :label="$t('gerovault.proposals.send.referenceLabel')"
          :maxlength="MAX_REFERENCE_CHARS"
          :error-messages="referenceError"
          variant="outlined"
          density="compact"
          autocomplete="off"
          :disabled="busy"
          data-test="vault-history-note-reference"
        />
        <p class="t-caption vault-notes__hint">{{ $t('gerovault.notes.hint') }}</p>
        <GNote v-if="problem" tone="error" role="alert" data-test="vault-history-note-problem">{{ problem }}</GNote>
        <div class="vault-notes__actions">
          <GButton tier="tertiary" compact type="button" :disabled="busy" @click="cancel()">{{ $t('common.cancel') }}</GButton>
          <GButton tier="secondary" compact type="submit" :loading="busy" :disabled="!canSave" data-test="vault-history-note-save">{{ $t('gerovault.notes.save') }}</GButton>
        </div>
      </form>
    </template>
  </div>
</template>

<script setup lang="ts">
/**
 * Notes on a History row (GV-114). A note is sealed to the owners' devices and posted to the vault's
 * room; the background checks every argument again. Text and references are the author's own,
 * shown through `displayLabel` and never as verified.
 */
import { computed, ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import GNote from '@/shared/components/GNote.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { displayLabel } from '@/shared/gerovault';
import { MAX_MEMO_CHARS, MAX_REFERENCE_CHARS } from '@/shared/gerovault/proposals/constants';
import { isNoteText, isReference } from '@/shared/gerovault/proposals/payloads';
import { useProposalClient, type NoteView } from '@/modules/gerovault/proposals/proposalClient';
import { parseTags } from './transactionMetadata';

defineOptions({ name: 'VaultHistoryNotes' });

const props = defineProps<{
  notes: readonly NoteView[];
  txHash: string;
  walletId?: number;
  vaultId: string;
  ownerName: (credential: string) => string;
  /** This wallet's owner can post to the vault's room from this device. */
  canAdd: boolean;
}>();
const emit = defineEmits<{ added: [] }>();

const { t } = useTranslation();
const client = useProposalClient();
const adding = ref(false);
const text = ref('');
const tags = ref('');
const reference = ref('');
const busy = ref(false);
const problem = ref<string | null>(null);

const referenceError = computed(() => (reference.value.trim() === '' || isReference(reference.value.trim()) ? '' : t('gerovault.proposals.send.referenceInvalid')));
const parsedTags = computed(() => parseTags(tags.value));
const noteText = computed(() => [text.value.trim(), ...(parsedTags.value ?? []).map(tag => `#${tag}`)].filter(Boolean).join(' '));
const tagsError = computed(() => {
  if (!parsedTags.value) return t('gerovault.notes.tagsInvalid');
  return noteText.value.length > MAX_MEMO_CHARS ? t('gerovault.notes.tooLong', { max: MAX_MEMO_CHARS }) : '';
});
const canSave = computed(() => props.canAdd && !busy.value && isNoteText(noteText.value) && !tagsError.value && !referenceError.value);

/** What a refusal means here: no room for this wallet on this device, a full vault, or anything else. */
const ERROR_KEYS: Readonly<Record<string, string>> = { NO_ROOM: 'gerovault.notes.noRoom', NOT_OWN_DEVICE: 'gerovault.notes.noRoom', PROPOSER_DEVICE: 'gerovault.notes.noRoom', VIEWER_DEVICE: 'gerovault.notes.noRoom' };

async function save(): Promise<void> {
  if (!canSave.value || props.walletId === undefined) return;
  busy.value = true;
  problem.value = null;
  try {
    await client.addNote(props.walletId, props.vaultId, { txId: props.txHash, text: noteText.value, ...(reference.value.trim() ? { reference: reference.value.trim() } : {}) });
    cancel();
    emit('added');
  } catch (error) {
    const code = String((error as { code?: unknown } | null)?.code ?? '');
    const field = (error as { details?: { field?: unknown } } | null)?.details?.field;
    problem.value = t(field === 'notes_full' ? 'gerovault.notes.full' : ERROR_KEYS[code] ?? 'gerovault.notes.failed');
  } finally {
    busy.value = false;
  }
}

function cancel(): void {
  adding.value = false;
  text.value = '';
  tags.value = '';
  reference.value = '';
  problem.value = null;
}
</script>

<style scoped lang="scss">
.vault-notes { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-notes__list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-notes__note { display: flex; flex-direction: column; gap: 2px; color: var(--g-text-1); overflow-wrap: anywhere; }
.vault-notes__meta { color: var(--g-text-3); font-size: 12px; }
.vault-notes__empty,
.vault-notes__hint { margin: 0; color: var(--g-text-3); }
.vault-notes__form { display: flex; flex-direction: column; gap: var(--g-s-2); }
.vault-notes__actions { display: flex; justify-content: flex-end; gap: var(--g-s-2); }
</style>
