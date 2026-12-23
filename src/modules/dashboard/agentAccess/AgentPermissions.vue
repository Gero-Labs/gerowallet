<template>
  <div class="agent-access-scopes">
    <v-checkbox
      v-for="scope in scopes"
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
import { computed } from 'vue';
import { AGENT_SCOPE_KEYS, type AgentScopes, type PairingView } from '@/chrome/agentBridge/pairings';
import { useTranslation } from '@/shared/composables/useTranslation';

const props = defineProps<{
  pairing: PairingView;
  busy: boolean;
  canGrant: boolean;
  research?: boolean;
  /** The open wallet is on a network the registry names an x402 network for. */
  payments?: boolean;
}>();
defineEmits<{ change: [scope: keyof AgentScopes, on: boolean] }>();
const { t } = useTranslation();
const originalScopes = AGENT_SCOPE_KEYS.filter(key => key !== 'trading' && key !== 'x402');
// Off the checkout's networks the x402 permission would read nothing, so it is not offered there.
// One that is already on stays listed: it can always be taken away.
const scopes = computed(() => (props.research ? AGENT_SCOPE_KEYS : originalScopes)
  .filter(scope => scope !== 'x402' || props.payments || props.pairing.scopes.x402));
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
