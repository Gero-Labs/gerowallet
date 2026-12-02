<template>
  <!-- A Send screen refuses a destination that is one of this wallet's vaults while its deposit
       gate is closed (useDepositGuard.ts): why, and a way to the vault. -->
  <GNote tone="error" icon="mdi-cash-lock" role="alert" data-test="vault-deposit-blocked">
    <template v-if="block.reason === 'STORE_UNAVAILABLE'">{{ $t('gerovault.sendGuard.unavailable') }}</template>
    <!-- The release gate: this network takes no new funds from Gero builds for now. The way out stays open. -->
    <template v-else-if="block.reason === 'RELEASE_CLOSED'">
      <span data-test="vault-deposit-release-closed">{{ headline }}</span>
    </template>
    <!-- The release cap (GV-37): an exposure limit for Gero builds, said as such. -->
    <template v-else-if="block.reason === 'OVER_CAP' || block.reason === 'VALUE_UNKNOWN'">
      <span data-test="vault-deposit-cap">{{ headline }}</span>
      <span class="vault-deposit-note__caption">{{ $t('gerovault.release.exposureLimit') }}</span>
    </template>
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
.vault-deposit-note__caption {
  display: block;
  margin-top: var(--g-s-1);
  font-size: 12px;
  opacity: 0.85;
}
.vault-deposit-note__actions {
  margin-top: var(--g-s-1);
}
</style>
