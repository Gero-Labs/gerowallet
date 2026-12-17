<template>
  <BaseDialog
    :is-open="true"
    :width="520"
    :min-height="0"
    icon="mdi-swap-horizontal"
    icon-color="var(--g-accent)"
    :title="t('walletImport.otherTitle')"
    :subtitle="t('walletImport.otherSubtitle')"
    @close="emit('close')"
  >
    <v-card-text class="px-1 py-3">
      <div class="sources" role="list">
        <!-- One source today. Every source opens its own import, independent of the chain chosen on the setup screen. -->
        <button
          type="button"
          role="listitem"
          class="source glass-tier import-source-eternl"
          @click="emit('choose', 'eternl')"
        >
          <span class="source__text">
            <span class="source__title t-body-lg"
              >{{ t('walletImport.sourceEternl') }}<span class="source__beta t-caption">{{ t('settings.ownership.beta') }}</span></span
            >
            <span class="source__desc t-body-sm">{{ t('walletImport.sourceEternlDesc') }}</span>
          </span>
          <v-icon size="18" aria-hidden="true">mdi-chevron-right</v-icon>
        </button>
      </div>
    </v-card-text>
    <v-card-actions class="px-0 pb-0">
      <GButton tier="secondary" class="source-cancel" @click="emit('close')">{{ t('common.cancel') }}</GButton>
    </v-card-actions>
  </BaseDialog>
</template>

<script setup lang="ts">
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';

const emit = defineEmits<{ close: []; choose: [source: 'eternl'] }>();
const { t } = useTranslation();
</script>

<style scoped>
.sources {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
.source {
  display: flex;
  align-items: center;
  gap: var(--g-s-3);
  width: 100%;
  padding: var(--g-s-3) var(--g-s-4);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-card);
  color: var(--g-text-1);
  text-align: start;
  cursor: pointer;
}
.source:hover,
.source:focus-visible {
  border-color: var(--g-accent);
}
.source__text {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.source__title {
  display: flex;
  align-items: baseline;
  gap: var(--g-s-2);
}
.source__beta {
  color: var(--g-text-2);
}
.source__desc {
  color: var(--g-text-2);
}
</style>
