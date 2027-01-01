<template>
  <div v-if="pairingId" class="agent-unlock-banner" role="status">
    <v-icon size="16" class="mr-2" color="var(--g-cyan-icon)">mdi-robot-outline</v-icon>
    <div class="agent-unlock-text">
      <div class="t-body-sm agent-unlock-title">{{ $t('miniGero.agentUnlock.title', { id: pairingId }) }}</div>
      <div class="t-caption">{{ $t('miniGero.agentUnlock.body') }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * Shown when the worker opened this window for an AI assistant's `request_unlock`
 * (src/chrome/agentBridge/service.ts `openUnlock`). The only thing taken from the URL is the
 * pairing id, and only in its exact shape: the assistant puts no text in this window.
 */
const raw = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('agentUnlock') : null;
const pairingId = raw && /^[0-9a-f]{8}$/.test(raw) ? raw : null;
</script>

<style scoped>
.agent-unlock-banner {
  display: flex;
  align-items: flex-start;
  margin: var(--g-s-3) var(--g-s-4) 0;
  padding: var(--g-s-3);
  border-radius: var(--g-r-control);
  /* Solid like PendingRequestBanner beside it: a notice over the login form, read at a glance. */
  background: var(--g-raised);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-2);
}

.agent-unlock-text {
  flex: 1;
}

.agent-unlock-title {
  color: var(--g-text-1);
}
</style>
