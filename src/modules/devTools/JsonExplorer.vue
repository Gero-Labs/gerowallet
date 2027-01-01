<template>
  <GButton compact tier="tertiary" prepend-icon="mdi-arrow-expand-all" data-test="expand-json" @click="open = true">
    {{ t('dev.expand') }}
  </GButton>
  <BaseDialog :is-open="open" :title="title" size="xl" :min-height="0" height="90vh" solid @close="open = false" @closed="clear">
    <div class="d-flex flex-wrap align-center ga-2 my-3">
      <v-text-field v-model="query" variant="outlined" density="compact" prepend-inner-icon="mdi-magnify"
        :label="t('dev.findJson')" hide-details clearable maxlength="4096" spellcheck="false" autocomplete="off"
        class="json-search" data-test="json-search" @keydown.enter.prevent="move($event.shiftKey ? -1 : 1)" />
      <div v-if="query" class="d-flex align-center ga-1">
        <span class="t-caption g-num" role="status">{{ matches.length ? (index + 1) + ' / ' + matches.length : t('common.noResults') }}</span>
        <v-btn variant="text" size="small" icon="mdi-chevron-up" :aria-label="t('common.previous')"
          :disabled="matches.length < 2" @click="move(-1)" />
        <v-btn variant="text" size="small" icon="mdi-chevron-down" :aria-label="t('common.next')"
          :disabled="matches.length < 2" @click="move(1)" />
      </div>
    </div>
    <pre ref="viewport" tabindex="0" dir="ltr" class="glass-tier g-mono json-content ma-0 pa-3" data-test="json-full"><template
      v-for="(piece, i) in highlighted" :key="i"><mark v-if="piece.hit">{{ piece.text }}</mark><span
      v-else :class="{ 'json-key': piece.key }">{{ piece.text }}</span></template></pre>
    <div class="d-flex flex-wrap justify-end align-center ga-3 mt-3">
      <CopyButton :value="text" :title="t('dev.copyJson')" small />
      <GButton compact prepend-icon="mdi-download-outline" data-test="download-json" @click="download">
        {{ t('dev.saveJson') }}
      </GButton>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import CopyButton from '@/shared/components/CopyButton.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

const props = defineProps<{ title: string; text: string; parts: string[]; filename: string }>();
const { t } = useTranslation();
const open = ref(false);
const query = ref<string | null>('');
const index = ref(0);
const viewport = ref<HTMLElement>();

// A pasted address, asset ID or JSON fragment is always literal. Keep offsets
// in the original string and render only one mark, even for thousands of hits.
const matches = computed(() => {
  if (!query.value) return [];
  const escaped = query.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Array.from(props.text.matchAll(new RegExp(escaped, 'gi')), m => m.index);
});
// Keep key colours on both sides of a match, including matches across a key and value.
const highlighted = computed(() => {
  const start = matches.value[index.value];
  const end = start + (query.value?.length ?? 0);
  let offset = 0;
  const pieces: { text: string; key?: boolean; hit?: boolean }[] = [];
  props.parts.forEach((text, i) => {
    const key = i % 2 === 1;
    const next = offset + text.length;
    if (start === undefined || next <= start || offset >= end) pieces.push({ text, key });
    else {
      if (offset < start) pieces.push({ text: text.slice(0, start - offset), key });
      if (offset <= start) pieces.push({ text: props.text.slice(start, end), hit: true });
      if (next > end) pieces.push({ text: text.slice(end - offset), key });
    }
    offset = next;
  });
  return pieces;
});
watch(query, () => { index.value = 0; });
watch([query, index], () => {
  const box = viewport.value;
  if (!box) return;
  const hit = box.querySelector('mark');
  if (!hit) { box.scrollTop = 0; return; }
  const top = hit.getBoundingClientRect().top - box.getBoundingClientRect().top;
  box.scrollTop += top - box.clientHeight / 2;
}, { flush: 'post' });

function move(direction: number) {
  const count = matches.value.length;
  if (count) index.value = (index.value + direction + count) % count;
}

function clear() {
  query.value = '';
}

function download() {
  const link = document.createElement('a');
  link.download = props.filename + '-decoded.json';
  link.href = URL.createObjectURL(new Blob([props.text], { type: 'application/json' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
</script>

<style scoped>
.json-search { min-width: min(100%, 220px); }
.json-content { white-space: pre-wrap; overflow: auto; height: 60vh; min-height: 0; }
.json-key { color: var(--g-accent); }
.json-content mark { background: var(--g-accent); color: var(--g-on-accent); }
</style>
