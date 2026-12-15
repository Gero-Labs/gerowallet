<template>
  <!-- "Wind-down" beside a token its issuer is ending (issue 1780); the tooltip carries the
       server's notice, so a holdings row says why without opening the token. -->
  <v-tooltip v-if="sunset" location="top" :open-delay="300" content-class="custom-tooltip">
    <template #activator="{ props: activatorProps }">
      <v-chip
        size="x-small"
        label
        class="token-sunset-badge flex-shrink-0"
        data-test="token-sunset-badge"
        v-bind="activatorProps"
      >
        {{ $t('tokenSunset.badge') }}
      </v-chip>
    </template>
    {{ sunset.notice }}
  </v-tooltip>
</template>

<script setup lang="ts">
import type { TokenSunset } from '@/shared/utils/tokenSunset';

defineProps<{ sunset?: TokenSunset | null }>();
</script>

<style scoped lang="scss">
.token-sunset-badge {
  height: 16px;
  margin-left: var(--g-s-1);
  padding: 0 5px;
  font-size: 10px;
  color: var(--g-warning);
  background: var(--g-warning-fill);
  border: 1px solid var(--g-warning-line);
}
</style>
