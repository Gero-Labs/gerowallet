<template>
  <!-- Funds reported at the wallet's address whose own transaction contradicts the report: another
       value, other tokens or another address (utxoProofGate.ts, issue 1515). They are left out of
       the balance and of every send, and this says so. It is rare (a server gave a wrong answer),
       so it may take a line of the page. Funds that are only still being confirmed are NOT here:
       those stay in the balance, and ConfirmingFundsChip marks them. -->
  <GNote v-if="funds.count > 0" tone="warning" icon="mdi-alert-circle-outline" role="status" data-test="refused-funds-note">
    {{ $t(funds.units.length > 0 ? 'wallet.unconfirmedFunds.refusedTokens' : 'wallet.unconfirmedFunds.refused', { amount }) }}
  </GNote>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import GNote from '@/shared/components/GNote.vue';
import type { UnconfirmedFunds } from '@/chrome/utxoProofGate';
import { walletStore, totalUnconfirmedLovelace } from '@/stores/walletStore';
import { formatAda } from '@/shared/utils/format';

const NONE: UnconfirmedFunds = { count: 0, lovelace: '0', units: [] };
const funds = computed<UnconfirmedFunds>(() => walletStore.unconfirmedFunds ?? NONE);
const amount = computed(() => formatAda(totalUnconfirmedLovelace()));
</script>
