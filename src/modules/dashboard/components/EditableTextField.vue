<template>
  <v-form ref="form" v-model="valid" @submit.prevent="saveEditing()">
    <!-- Read-only, not disabled, until the pencil is pressed: a disabled Vuetify field takes
         no pointer events, and that covers the buttons inside it. -->
    <v-text-field
      ref="field"
      v-click-outside="cancelEditing"
      v-model="value"
      :variant="props.outlined ? 'outlined' : 'filled'"
      :density="(props.dense) ? 'compact' : 'default'"
      :hide-details="hideDetails"
      :label="props.label"
      :placeholder="props.placeholder"
      :disabled="props.disabled"
      :readonly="props.readonly || !editing"
      :required="props.required"
      :rules="rules"
      :type="type"
      :min="props.min"
      :max="props.max"
      @keydown.esc="onEscape"
    >
      <template #append-inner>
        <v-btn
          class="px-0"
          min-width="30"
          size="small"
          height="24"
          :aria-label="$t('settings.editWalletName')"
          @click="enableEditing()"
          v-show="!editing && !props.readonly"
        >
          <v-icon size="small">
            mdi-pencil
          </v-icon>
        </v-btn>
        <v-btn
          color="error"
          class="mr-1 px-0"
          min-width="30"
          size="small"
          height="24"
          :aria-label="$t('common.cancel')"
          @click="cancelEditing()"
          v-show="editing"
        >
          <v-icon size="small">
            mdi-close
          </v-icon>
        </v-btn>
        <v-btn
          color="primary"
          class="px-0"
          min-width="30"
          size="small"
          height="24"
          :aria-label="$t('common.save')"
          @click="saveEditing()"
          v-show="editing"
          :disabled="!isValid || saving"
        >
          <v-icon size="small">
            mdi-check
          </v-icon>
        </v-btn>
      </template>
    </v-text-field>
  </v-form>
</template>
<script setup lang="ts">
import { ref, computed, nextTick, watch } from 'vue';
import type { VTextField, VForm } from 'vuetify/components';

interface Props {
  modelValue?: string;
  outlined?: boolean;
  dense?: boolean;
  hideDetails?: boolean;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  readonly?: boolean;
  required?: boolean;
  rules?: InstanceType<typeof VTextField>['$props']['rules'];
  type?: string;
  min?: number;
  max?: number;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  onSave: [value: string];
  'update:modelValue': [value: string];
}>();

const editing = ref(false)
const value = ref(props.modelValue ?? '')
let prevValue = ''
const form = ref<InstanceType<typeof VForm> | null>(null);
const field = ref<InstanceType<typeof VTextField> | null>(null);
const saving = ref(false);
const valid = ref<boolean>(false)

const isValid = computed(() => valid.value)

// Profile data can arrive after this field mounts. Keep the saved name in sync
// without publishing an unfinished edit to the parent.
watch(() => props.modelValue, (name) => {
  value.value = name ?? '';
  editing.value = false;
});

const enableEditing = async () => {
  prevValue = value.value
  editing.value = true
  await nextTick()
  field.value?.focus()
}

const cancelEditing = () => {
  if (!editing.value) return
  value.value = prevValue
  editing.value = false
}

// Escape leaves the edit, not the dialog around it.
const onEscape = (event: KeyboardEvent) => {
  if (!editing.value) return
  event.stopPropagation()
  cancelEditing()
}

// The parent stores the name and says whether that worked.
const saveEditing = async () => {
  if (!editing.value || saving.value) return
  saving.value = true
  try {
    value.value = value.value.trim()
    await nextTick()
    if (!(await form.value?.validate())?.valid) return
    editing.value = false
    emit('update:modelValue', value.value)
    emit('onSave', value.value)
  } finally {
    saving.value = false
  }
}

</script>
