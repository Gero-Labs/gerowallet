<template>
  <!-- A Send screen refuses a destination that is one of this wallet's vaults while its deposit
       gate is closed (useDepositGuard.ts): why, and a way to the vault. -->
  <GNote tone="error" icon="mdi-cash-lock" role="alert" data-test="vault-deposit-blocked">
    <template v-if="block.reason === 'STORE_UNAVAILABLE'">{{ $t('gerovault.sendGuard.unavailable') }}</template>
    <template v-else>
      <strong>{{ headline }}</strong>
      {{ $t(`gerovault.detail.funding.${block.reason}`) }}
      <div v-if="canOpen && block.vaultId" class="vault-deposit-note__actions">
        <GButton tier="tertiary" compact data-test="vault-deposit-open" @click="openVault()">
          {{ $t('gerovault.create.openVault') }}
        </GButton>
      </div>
    </template>
  </GNote>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import GNote from '@/shared/components/GNote.vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { depositBlockMessage, type DepositBlock } from '../useDepositGuard';

defineOptions({ name: 'VaultDepositNote' });

const props = defineProps<{
  block: DepositBlock;
  /** Whether the vault screens can be opened from here (the vaults flag is on). */
  canOpen?: boolean;
}>();
const emit = defineEmits<{ (event: 'open', vaultId: string): void }>();

const { t } = useTranslation();

const headline = computed(() => depositBlockMessage(props.block, t));

function openVault(): void {
  if (props.block.vaultId) emit('open', props.block.vaultId);
}
</script>

<style scoped>
.vault-deposit-note__actions {
  margin-top: var(--g-s-1);
}
</style>
