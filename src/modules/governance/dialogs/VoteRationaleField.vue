<template>
  <!-- A DRep's own reasons for one vote (CIP-136): the link to a document the voter already
       published, and the document's hash, from the file itself or from the link. -->
  <div class="vote-reasons" role="group" :aria-label="t('governance.voteReasons.reviewLabel')" data-test="vote-reasons-fields">
    <p class="t-caption vote-reasons__hint">{{ t('governance.voteReasons.hint') }}</p>

    <v-text-field
      :model-value="modelValue.url"
      type="url"
      :label="t('governance.voteReasons.link')"
      variant="outlined"
      density="compact"
      hide-details="auto"
      :disabled="disabled"
      :error="invalid"
      :error-messages="linkMessages"
      autocomplete="off"
      spellcheck="false"
      data-test="vote-reasons-url"
      @update:model-value="setUrl($event)"
      @blur="touched = true"
    />

    <div class="vote-reasons__sources">
      <input ref="fileInput" type="file" class="vote-reasons__file-input" data-test="vote-reasons-file" @change="hashFile($event)">
      <GButton tier="secondary" compact :disabled="disabled || reading" data-test="vote-reasons-pick" @click="fileInput?.click()">
        {{ t('gerovault.gov.vote.chooseFile') }}
      </GButton>
      <GButton
        tier="tertiary"
        compact
        :disabled="disabled || reading || !modelValue.url.trim()"
        :loading="reading"
        data-test="vote-reasons-from-link"
        @click="readFromLink()"
      >
        {{ t('governance.voteReasons.fromLink') }}
      </GButton>
    </div>

    <!-- One slot, two lines tall either way: the hint, then the hash in its place. -->
    <div class="t-caption vote-reasons__hash">
      <span v-if="modelValue.hash" class="vote-reasons__ok" :title="modelValue.hash" data-test="vote-reasons-hash">
        <v-icon size="14" aria-hidden="true">mdi-check</v-icon>
        {{ t(modelValue.source === 'link' ? 'governance.voteReasons.hashFromLink' : 'governance.voteReasons.hashFromFile', { hash: shortHash }) }}
      </span>
      <span v-else class="vote-reasons__hint">{{ t('governance.voteReasons.hashHint') }}</span>
    </div>

    <p v-if="problem" role="alert" class="t-caption vote-reasons__problem" data-test="vote-reasons-problem">
      {{ t(rationaleProblemKey(problem)) }}
    </p>
  </div>
</template>

<script setup lang="ts">
/**
 * The form half of a vote's rationale. It keeps nothing itself but what is in flight: the draft is
 * the dialog's (`v-model`).
 *
 * Two ways to the hash, and they prove different things. The file the voter picks is hashed here
 * and never leaves the device; the dialog then checks that the link serves those same bytes. The
 * link read through the wallet gives the hash of whatever is hosted, which always matches itself.
 * Which one was used travels with the draft (`source`) and is shown on the review.
 *
 * A problem from "Read it from the link" is shown here, under the button that caused it. The check
 * made when the reasons are attached is the dialog's, and is said at its button; this field is
 * only marked (`invalid`).
 */
import { computed, ref, watch } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { anchorHashOfFile, isAnchorLink } from '@/shared/utils/anchorInput';
import {
  VOTE_ANCHOR_SCHEMES,
  hashAtLink,
  rationaleProblemKey,
  type RationaleDraft,
  type RationaleProblem,
} from '@/modules/governance/dialogs/voteRationale';

defineOptions({ name: 'VoteRationaleField' });

const props = defineProps<{
  modelValue: RationaleDraft;
  disabled?: boolean;
  /** The dialog's check refused this rationale: mark the link, the reason is at its button. */
  invalid?: boolean;
}>();

const emit = defineEmits<{ (e: 'update:modelValue', draft: RationaleDraft): void }>();

const { t } = useTranslation();
const fileInput = ref<HTMLInputElement | null>(null);
const touched = ref(false);
const reading = ref(false);
const problem = ref<RationaleProblem | null>(null);

function update(patch: Partial<RationaleDraft>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch });
}

/** A hash read from the link is that link's: another link starts without one. A file's stays. */
function setUrl(value: unknown): void {
  const url = typeof value === 'string' ? value : '';
  problem.value = null;
  update(props.modelValue.source === 'link' ? { url, hash: '', source: '' } : { url });
}

const linkMessages = computed(() =>
  touched.value && props.modelValue.url.trim() && !isAnchorLink(props.modelValue.url, VOTE_ANCHOR_SCHEMES)
    ? [t('governance.voteReasons.problem.link')]
    : [],
);

const shortHash = computed(() => `${props.modelValue.hash.slice(0, 10)}…${props.modelValue.hash.slice(-6)}`);

async function hashFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) return;
  const hash = await anchorHashOfFile(file);
  // The same file may be picked again after it was edited: let `change` fire for it.
  if (input) input.value = '';
  problem.value = null;
  update({ hash, source: 'file' });
}

/** Bumped for every read, and when the link changes: a slow answer for an old link is dropped. */
let readRevision = 0;
watch(() => props.modelValue.url, () => { readRevision++; });

async function readFromLink(): Promise<void> {
  if (reading.value) return;
  const revision = ++readRevision;
  reading.value = true;
  problem.value = null;
  touched.value = true;
  try {
    const read = await hashAtLink(props.modelValue.url);
    if (revision !== readRevision) return;
    // A link the vote cannot carry is said at the field itself (`linkMessages`).
    if (read.ok === false) problem.value = read.problem === 'link' ? null : read.problem;
    else update({ hash: read.hash, source: 'link' });
  } finally {
    reading.value = false;
  }
}
</script>

<style scoped lang="scss">
.vote-reasons {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  min-width: 0;
}
.vote-reasons__hint {
  margin: 0;
  color: var(--g-text-3);
}
.vote-reasons__sources {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  flex-wrap: wrap;
}
.vote-reasons__file-input {
  display: none;
}
.vote-reasons__hash {
  display: flex;
  align-items: flex-start;
  min-height: 2lh;
}
.vote-reasons__ok {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  color: var(--g-success);
  overflow-wrap: anywhere;
}
.vote-reasons__problem {
  margin: 0;
  color: var(--g-error);
}
</style>
