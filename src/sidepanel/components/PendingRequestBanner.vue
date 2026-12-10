<template>
  <div v-if="pendingCount > 0" class="pending-request-banner" role="status">
    <v-icon size="16" class="mr-2" color="var(--g-cyan-icon)">mdi-connection</v-icon>
    <span class="banner-text">
      {{ domain
        ? $t('miniGero.pendingRequestBanner', { domain })
        : $t('miniGero.pendingRequestBannerNoDomain') }}
    </span>
    <span v-if="pendingCount > 1" class="banner-count">
      {{ $t('miniGero.pendingRequestCount', { count: pendingCount }, pendingCount) }}
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { hub } from '../services/dappRequestHub';

const pendingCount = computed(
  () => (hub.currentRequest.value ? 1 : 0) + hub.requestQueue.value.length
);

const domain = computed(() => {
  const payload = hub.currentRequest.value?.payload as { website?: string } | undefined;
  const website = payload?.website;
  if (!website) return '';
  try {
    return new URL(website).hostname;
  } catch {
    return String(website);
  }
});
</script>

<style scoped>
.pending-request-banner {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 12px 16px 0;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--g-raised);
  border: 1px solid var(--g-tint-10);
  font-size: 13px;
  color: var(--g-text-2);
}
.banner-text { flex: 1; }
.banner-count { color: var(--g-text-3); font-size: 12px; }
</style>
