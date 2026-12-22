<template>
  <section class="bip39-passphrase" :class="{ 'bip39-passphrase--open': open }">
    <button
      type="button"
      class="bip39-passphrase__head"
      :aria-expanded="open ? 'true' : 'false'"
      :aria-controls="bodyId"
      data-test="passphrase-toggle"
      @click="toggle()"
    >
      <span class="t-label">{{ $t('settings.advanced') }}</span>
      <v-icon size="small" class="bip39-passphrase__chevron">mdi-chevron-down</v-icon>
    </button>

    <div v-if="open" :id="bodyId" class="bip39-passphrase__body">
      <p class="t-body-sm bip39-passphrase__intro">
        {{ $t(mode === 'create' ? 'welcome.passphraseIntroCreate' : 'welcome.passphraseIntroRestore') }}
      </p>

      <v-text-field
        :model-value="modelValue"
        density="compact"
        variant="filled"
        autocomplete="off"
        spellcheck="false"
        :label="$t('welcome.passphraseLabel')"
        :type="show ? 'text' : 'password'"
        :append-inner-icon="show ? 'mdi-eye' : 'mdi-eye-off'"
        :rules="[lengthRule]"
        data-test="passphrase-input"
        @click:append-inner="show = !show"
        @update:model-value="onInput"
      ></v-text-field>

      <p v-if="hasEdgeSpaces" class="t-caption bip39-passphrase__note" data-test="passphrase-spaces">
        {{ $t('welcome.passphraseSpaces') }}
      </p>

      <template v-if="mode === 'create' && modelValue">
        <v-text-field
          v-model="repeat"
          density="compact"
          variant="filled"
          autocomplete="off"
          spellcheck="false"
          :label="$t('gerovault.detail.recovery.ownRepeat')"
          :type="show ? 'text' : 'password'"
          :rules="[repeatRule]"
          data-test="passphrase-repeat"
        ></v-text-field>

        <v-alert
          color="warning"
          icon="mdi-alert-outline"
          variant="outlined"
          density="compact"
          border="start"
          class="mb-2"
          data-test="passphrase-warning"
        >
          <span class="t-body">{{ $t('welcome.passphraseWarning') }}</span>
        </v-alert>

        <v-checkbox
          v-model="acknowledged"
          color="primary"
          hide-details
          class="mb-1 mt-0"
          data-test="passphrase-ack"
        >
          <template v-slot:label>
            <span class="t-body">{{ $t('welcome.passphraseAcknowledge') }}</span>
          </template>
        </v-checkbox>
      </template>

      <p v-if="mode === 'restore' && modelValue" class="t-caption bip39-passphrase__note" data-test="passphrase-restore-hint">
        {{ $t('welcome.passphraseRestoreHint') }}
      </p>
    </div>
  </section>
</template>

<script setup lang="ts">
// An optional BIP-39 passphrase ("25th word") for a Bitcoin recovery-phrase or PassKey
// wallet, behind an Advanced disclosure. Empty is no passphrase: the wallet is the one
// the words alone give, as before. On create the passphrase is typed twice and its loss
// acknowledged, since the recovery phrase alone then opens another, empty wallet.
import { computed, ref, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { MAX_BIP39_PASSPHRASE_LENGTH } from '@/shared/utils/seedSecret';

const props = defineProps<{
  mode: 'create' | 'restore';
  modelValue: string;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
  /** Whether the step may go on with the passphrase as it stands (always true when empty). */
  (e: 'update:valid', valid: boolean): void;
}>();

const { t } = useTranslation();
const bodyId = `bip39-passphrase-${Math.random().toString(36).slice(2, 10)}`;
const open = ref(!!props.modelValue);
const show = ref(false);
const repeat = ref('');
const acknowledged = ref(false);

const lengthRule = (value: string): true | string =>
  (value ?? '').length <= MAX_BIP39_PASSPHRASE_LENGTH || t('welcome.passphraseTooLong', { max: MAX_BIP39_PASSPHRASE_LENGTH });
const repeatRule = (value: string): true | string =>
  value === props.modelValue || t('gerovault.detail.recovery.ownMismatch');

const hasEdgeSpaces = computed(() => !!props.modelValue && props.modelValue !== props.modelValue.trim());

const valid = computed(() => {
  const passphrase = props.modelValue ?? '';
  if (!passphrase) return true;
  if (passphrase.length > MAX_BIP39_PASSPHRASE_LENGTH) return false;
  if (props.mode === 'restore') return true;
  return repeat.value === passphrase && acknowledged.value;
});
watch(valid, (value) => emit('update:valid', value), { immediate: true });

function onInput(value: string | null): void {
  emit('update:modelValue', value ?? '');
}

/** Closing the disclosure drops what was typed, so no passphrase is used that is not shown. */
function toggle(): void {
  open.value = !open.value;
  if (!open.value) {
    show.value = false;
    repeat.value = '';
    acknowledged.value = false;
    emit('update:modelValue', '');
  }
}
</script>

<style scoped lang="scss">
.bip39-passphrase {
  margin-top: var(--g-s-3);
  border-top: 1px solid var(--g-hairline-1);
  padding-top: var(--g-s-2);
}

.bip39-passphrase__head {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  padding: var(--g-s-1) 0;
  border: 0;
  background: transparent;
  color: var(--g-text-2);
  cursor: pointer;

  &:hover {
    color: var(--g-text-1);
  }

  &:focus-visible {
    outline: 2px solid var(--g-accent);
    outline-offset: 2px;
    border-radius: var(--g-r-chip);
  }
}

.bip39-passphrase__chevron {
  transition: transform var(--g-dur-fast) var(--g-ease);
}

.bip39-passphrase--open .bip39-passphrase__chevron {
  transform: rotate(180deg);
}

.bip39-passphrase__body {
  padding-top: var(--g-s-2);
}

.bip39-passphrase__intro,
.bip39-passphrase__note {
  color: var(--g-text-2);
  margin-bottom: var(--g-s-2);
}
</style>
