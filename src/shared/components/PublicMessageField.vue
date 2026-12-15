<template>
  <div class="public-message-field">
    <GButton v-if="!open && !text" ref="addButton" tier="tertiary" compact :disabled="disabled" data-test="add-public-message" @click="show()">
      <v-icon size="small" start aria-hidden="true">mdi-message-plus-outline</v-icon>{{ $t('publicMessage.add') }}
    </GButton>
    <!-- The notes are always on show, one per line, so nothing moves when the first character
         is typed. The field grows with the text up to five rows: at two fixed rows a message
         of three lines (any sentence, in the side panel) scrolled inside the field and hid its
         own start. -->
    <v-textarea
      v-else
      ref="field"
      v-model="text"
      :label="$t('publicMessage.label')"
      :messages="notes"
      :maxlength="MESSAGE_INPUT_LIMIT"
      :counter="MESSAGE_INPUT_LIMIT"
      :disabled="disabled"
      variant="outlined"
      density="compact"
      rows="2"
      max-rows="5"
      auto-grow
      no-resize
      autocomplete="off"
      data-test="public-message-input"
      @update:focused="focused = $event"
    >
      <template #append-inner>
        <v-btn variant="text" icon="mdi-close" size="x-small" :disabled="disabled" :aria-label="$t('common.remove')" data-test="remove-public-message" @click="remove()" />
      </template>
    </v-textarea>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch, type ComponentPublicInstance } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { MESSAGE_INPUT_LIMIT } from '@/shared/utils/cip20';

const props = defineProps<{
  disabled?: boolean;
  /** A vault request: every owner's wallet must be able to read the message before it can sign. */
  vault?: boolean;
}>();
const text = defineModel<string>({ required: true });
const { t } = useTranslation();

const open = ref(false);
const focused = ref(false);
const field = ref<ComponentPublicInstance | null>(null);
const addButton = ref<ComponentPublicInstance | null>(null);

const notes = computed(() => [
  t('publicMessage.warning'),
  ...(props.vault ? [t('publicMessage.vaultVersion')] : []),
]);

const elementOf = (component: ComponentPublicInstance | null): HTMLElement | null =>
  (component?.$el instanceof HTMLElement ? component.$el : null);

/** The button was pressed to write a message: the caret goes straight into the field. */
async function show(): Promise<void> {
  open.value = true;
  await nextTick();
  elementOf(field.value)?.querySelector('textarea')?.focus();
}

/** Focus returns to the button that replaces the field, not to the page. */
async function remove(): Promise<void> {
  text.value = '';
  open.value = false;
  await nextTick();
  elementOf(addButton.value)?.focus();
}

// Cleared from outside (a payment was sent, another vault opened): back to the button. While
// it is being typed in it stays, even when emptied.
watch(text, (value) => {
  if (!value && !focused.value) open.value = false;
});
</script>

<style scoped>
.public-message-field { min-width: 0; text-align: start; }
/* The notes run to several lines here. Vuetify sets a message's line height for one line
   (equal to the font size), which packs wrapped lines on top of each other. */
.public-message-field :deep(.v-messages__message) { line-height: 1.3; }
.public-message-field :deep(.v-messages__message + .v-messages__message) { margin-top: var(--g-s-1); }
</style>
