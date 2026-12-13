<template>
  <!-- Placeholder from the scaffolding: guardian mode: the vaults this seed guards, its slot and check-ins. This folder's screen replaces this file. -->
  <MidnightVaultPlaceholder icon="mdi-shield-account-outline" :title="$t('gerovault.title')" />
</template>

<script setup lang="ts">
import MidnightVaultPlaceholder from '../MidnightVaultPlaceholder.vue';

defineOptions({ name: 'MidnightGuardianHome' });
</script>
