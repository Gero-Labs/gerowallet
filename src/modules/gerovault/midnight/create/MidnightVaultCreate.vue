<template>
  <!-- Placeholder from the scaffolding: the create flow, with the verification ceremony and the deploy progress. This folder's screen replaces this file. -->
  <MidnightVaultPlaceholder icon="mdi-shield-plus-outline" :title="$t('gerovault.createVault')" />
</template>

<script setup lang="ts">
import MidnightVaultPlaceholder from '../MidnightVaultPlaceholder.vue';

defineOptions({ name: 'MidnightVaultCreate' });
</script>
