<template>
  <!-- A CIP-20 message, read as the text its items spell (`messageParagraphs`). The caption says
       whose text this is for the person reading: it is never shown without one. The corner radius is the
       glass tier's own (`--g-r-in`), so the card stays concentric wherever it is nested. -->
  <div v-if="lines?.length" class="public-message glass-tier" data-test="public-message">
    <span class="t-label">{{ $t('publicMessage.label') }}</span>
    <span class="public-message__text t-body-sm">{{ text }}</span>
    <span class="t-caption" data-test="public-message-note">{{ $t(NOTES[context]) }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { displayLabel } from '@/shared/gerovault/labels';
import { messageParagraphs } from '@/shared/utils/cip20';

const props = withDefaults(defineProps<{
  lines?: readonly string[];
  /**
   * Who is reading. `draft`: the author, before sending. `approval`: someone asked to sign a
   * transaction that carries it, who may not have written it. `sent`: a transaction on chain
   * that this wallet or vault signed. `history`: any other transaction on chain, where the text
   * is its sender's and nothing here has checked it.
   */
  context?: 'draft' | 'approval' | 'sent' | 'history';
}>(), { lines: undefined, context: 'history' });

const NOTES = {
  draft: 'publicMessage.warning',
  approval: 'publicMessage.approval',
  // Signed here: a warning about a stranger's links would be about the reader's own words.
  sent: 'publicMessage.approval',
  history: 'publicMessage.received',
} as const;

// Read as paragraphs: an item holds 64 bytes at most, which is wider than most of the cards
// this sits in, so items shown one per line would wrap and leave a stray word before each cut.
const text = computed(() => messageParagraphs(props.lines ?? []).map(displayLabel).join('\n'));
</script>

<style scoped>
.public-message {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  min-width: 0;
  padding: var(--g-s-3);
  text-align: start;
}
.public-message__text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
</style>
