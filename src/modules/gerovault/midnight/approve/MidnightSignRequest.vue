<template>
  <!-- Placeholder from the scaffolding: an owner opens a request file, reviews it on the approval sheet and signs. This folder's screen replaces this file. -->
  <MidnightVaultPlaceholder icon="mdi-file-sign" :title="$t('gerovault.spend.sheet.title')" />
</template>

<script setup lang="ts">
import MidnightVaultPlaceholder from '../MidnightVaultPlaceholder.vue';

defineOptions({ name: 'MidnightSignRequest' });
</script>
