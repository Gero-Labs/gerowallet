<template>
  <!-- A Solana transaction's details from the dashboard, as Bitcoin's and Cardano's
       recent transactions open theirs: the History page's own details panel in a dialog. -->
  <BaseDialog
    size="lg"
    :isOpen="!!transactionInfo"
    @close="$emit('close')"
    :title="$t('transactions.transactionDetails')"
    :min-height="0"
  >
    <!-- v-card-text is the scroll region of a scrollable BaseDialog -->
    <v-card-text class="pa-0 pt-4">
      <SolanaTransactionDetails v-if="transactionInfo" :transaction-info="transactionInfo" />
    </v-card-text>
  </BaseDialog>
</template>

<script setup lang="ts">
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import SolanaTransactionDetails from '@/modules/transactions/components/SolanaTransactionDetails.vue';
import type { SolanaHistoryRow } from '@/chains/solana/solanaHistory';

defineProps<{
  transactionInfo: SolanaHistoryRow | null;
}>();

defineEmits(['close']);
</script>
