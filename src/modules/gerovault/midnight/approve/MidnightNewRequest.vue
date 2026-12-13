<template>
  <!-- Placeholder from the scaffolding: a new request, payout first, then control changes. This folder's screen replaces this file. -->
  <MidnightVaultPlaceholder icon="mdi-file-document-edit-outline" :title="$t('gerovault.tabs.proposals')" />
</template>

<script setup lang="ts">
import MidnightVaultPlaceholder from '../MidnightVaultPlaceholder.vue';

defineOptions({ name: 'MidnightNewRequest' });
</script>
