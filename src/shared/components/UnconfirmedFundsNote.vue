<template>
  <!-- Funds reported at the wallet's address that the wallet has not yet proven exist on chain
       (utxoProofGate.ts, issue 1515). They are left out of the balance and of every send until
       the transaction that created them is checked. -->
  <GNote v-if="funds.count > 0" tone="warning" icon="mdi-clock-outline" role="status" data-test="unconfirmed-funds-note">
    {{ $t(funds.units.length > 0 ? 'wallet.unconfirmedFunds.noteTokens' : 'wallet.unconfirmedFunds.note', { amount }) }}
  </GNote>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import GNote from '@/shared/components/GNote.vue';
import { walletStore, totalUnconfirmedLovelace } from '@/stores/walletStore';
import { formatAda } from '@/shared/utils/format';

const funds = computed(() => walletStore.unconfirmedFunds ?? { count: 0, lovelace: '0', units: [] });
const amount = computed(() => formatAda(totalUnconfirmedLovelace()));
</script>
