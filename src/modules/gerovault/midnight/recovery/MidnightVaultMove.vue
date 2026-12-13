<template>
  <!-- Placeholder from the scaffolding: the checklist after a recovery and the guided move to a new vault. This folder's screen replaces this file. -->
  <MidnightVaultPlaceholder icon="mdi-swap-horizontal" :title="$t('gerovault.vault.title')" />
</template>

<script setup lang="ts">
import MidnightVaultPlaceholder from '../MidnightVaultPlaceholder.vue';

defineOptions({ name: 'MidnightVaultMove' });
</script>
