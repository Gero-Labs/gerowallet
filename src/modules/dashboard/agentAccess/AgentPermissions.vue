<template>
  <div class="agent-access-scopes">
    <v-checkbox
      v-for="scope in (research ? AGENT_SCOPE_KEYS : originalScopes)"
      :key="scope"
      :model-value="pairing.scopes[scope]"
      :label="t(`settings.agentAccess.scope.${scope}`)"
      :disabled="busy || (!pairing.scopes[scope] && !canGrant)"
      color="primary"
      density="compact"
      hide-details
      @update:model-value="$emit('change', scope, $event === true)"
    />
  </div>
</template>

<script setup lang="ts">
import { AGENT_SCOPE_KEYS, type AgentScopes, type PairingView } from '@/chrome/agentBridge/pairings';
import { useTranslation } from '@/shared/composables/useTranslation';

defineProps<{ pairing: PairingView; busy: boolean; canGrant: boolean; research?: boolean }>();
defineEmits<{ change: [scope: keyof AgentScopes, on: boolean] }>();
const { t } = useTranslation();
const originalScopes = AGENT_SCOPE_KEYS.filter(key => key !== 'trading' && key !== 'x402');
</script>

<style scoped>
.agent-access-scopes {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(175px, 100%), 1fr));
  column-gap: var(--g-s-2);
}
.agent-access-scopes :deep(.v-label) {
  font-size: 13px;
  color: var(--g-text-1);
  opacity: 1;
}
.agent-access-scopes :deep(.v-selection-control) {
  min-height: 34px;
}
</style>
