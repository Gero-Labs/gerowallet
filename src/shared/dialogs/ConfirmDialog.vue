<template>
  <!-- The questions of one useConfirm(), placed once in the asking component's template. -->
  <BaseDialog
    alert
    size="sm"
    :is-open="confirmer.open"
    :title="request?.title"
    @close="confirmer.answer(false)"
    @closed="confirmer.closed()"
  >
    <template v-if="request?.message" #default>
      <p class="t-body confirm-dialog__message" data-test="confirm-dialog-message">{{ request.message }}</p>
    </template>
    <template #actions>
      <GButton tier="secondary" data-test="confirm-dialog-cancel" @click="confirmer.answer(false)">
        {{ request?.cancelLabel ?? t('common.cancel') }}
      </GButton>
      <GButton :tier="request?.tone === 'destructive' ? 'destructive' : 'primary'" data-test="confirm-dialog-confirm" @click="confirmer.answer(true)">
        {{ request?.confirmLabel }}
      </GButton>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import BaseDialog from './BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import type { Confirmer } from './useConfirm';

defineOptions({ name: 'ConfirmDialog' });

const props = defineProps<{
  /** What useConfirm() returned. */
  confirmer: Confirmer;
}>();

const { t } = useTranslation();
const request = computed(() => props.confirmer.request);
</script>

<style scoped>
.confirm-dialog__message {
  margin: 0;
  color: var(--g-text-2);
}
</style>
