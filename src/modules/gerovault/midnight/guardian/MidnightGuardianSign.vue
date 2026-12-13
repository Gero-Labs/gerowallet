<template>
  <!-- Placeholder from the scaffolding: a guardian reviews a recovery request, confirms its code and signs. This folder's screen replaces this file. -->
  <MidnightVaultPlaceholder icon="mdi-file-sign" :title="$t('gerovault.spend.sheet.title')" />
</template>

<script setup lang="ts">
import MidnightVaultPlaceholder from '../MidnightVaultPlaceholder.vue';

defineOptions({ name: 'MidnightGuardianSign' });
</script>
