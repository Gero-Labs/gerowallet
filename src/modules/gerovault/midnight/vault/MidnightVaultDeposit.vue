<template>
  <!-- Placeholder from the scaffolding: a deposit from this wallet, a contract call. This folder's screen replaces this file. -->
  <MidnightVaultPlaceholder icon="mdi-tray-arrow-down" :title="$t('vaults.deposit')" />
</template>

<script setup lang="ts">
import MidnightVaultPlaceholder from '../MidnightVaultPlaceholder.vue';

defineOptions({ name: 'MidnightVaultDeposit' });
</script>
