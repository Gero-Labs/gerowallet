<template>
  <!-- Placeholder from the scaffolding: importing a vault by file or by contract address, and a restored package's review. This folder's screen replaces this file. -->
  <MidnightVaultPlaceholder icon="mdi-tray-arrow-down" :title="$t('gerovault.importPackage')" />
</template>

<script setup lang="ts">
import MidnightVaultPlaceholder from '../MidnightVaultPlaceholder.vue';

defineOptions({ name: 'MidnightVaultImport' });
</script>
