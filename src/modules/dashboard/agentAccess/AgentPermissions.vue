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
    <!-- What the phone shows for such a request, in plain words, beside the tick that turns it on:
         in full when the owner's phone says it shows who asked, else as the plain request. -->
    <p v-if="scopes.includes('phone')" class="t-caption phone-help">
      {{ t(phoneShows ? 'agentWallet.proposals.phoneScopeHelpFull' : 'agentWallet.proposals.phoneScopeHelp') }}
    </p>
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
  /** Proposals are on (their flag) for the open wallet: the two permissions may be offered. */
  proposals?: boolean;
  /** A phone can be asked to approve for the open wallet (the worker checks again when it is given). */
  phone?: boolean;
  /** That phone shows a request in full: the whole address and which app asked. */
  phoneShows?: boolean;
}>();
defineEmits<{ change: [scope: keyof AgentScopes, on: boolean] }>();
const { t } = useTranslation();
const originalScopes = AGENT_SCOPE_KEYS.filter(key => !['trading', 'x402', 'propose', 'phone'].includes(key));
// Off the checkout's networks the x402 permission would read nothing, so it is not offered there.
// One that is already on stays listed: it can always be taken away.
// The same for proposals while their flag is off, and for the phone request, which does nothing
// without the permission to propose and needs a phone to ask: offered only beside it, with one.
const scopes = computed(() => (props.research ? AGENT_SCOPE_KEYS : originalScopes)
  .filter(scope => scope !== 'x402' || props.payments || props.pairing.scopes.x402)
  .filter(scope => scope !== 'propose' || props.proposals || props.pairing.scopes.propose)
  .filter(scope => scope !== 'phone' || (props.proposals && props.phone && props.pairing.scopes.propose) || props.pairing.scopes.phone));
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
.phone-help {
  grid-column: 1 / -1;
  margin: var(--g-s-1) 0 0;
  color: var(--g-text-2);
}
</style>
