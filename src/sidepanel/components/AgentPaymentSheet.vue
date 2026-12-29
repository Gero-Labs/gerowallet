<template>
  <!-- A paired AI app's payment request, brought up where the owner approves on this computer:
       the same review and the same buttons as the Payments tab of the Agentic Wallet page. -->
  <!-- As tall as Gero Mini's sheets go, and no padding beyond the sheet's own: the review is to
       fit without a scroll bar on a small window too. -->
  <BottomSheet v-model="shown" :title="t('agentWallet.proposals.title')" height="92%">
    <div class="agent-payment-sheet" data-test="agent-payment-sheet">
      <AgentProposals v-if="shown && walletId !== null" compact :wallet-id="walletId" :now="now" :names="names" />
    </div>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import AgentProposals from '@/modules/dashboard/agentAccess/AgentProposals.vue';
import { useAgentRequests } from '@/shared/composables/useAgentRequests';
import { useTranslation } from '@/shared/composables/useTranslation';
import BottomSheet from './BottomSheet.vue';

const emit = defineEmits<{
  /** How many requests wait, for the bell. */
  (e: 'count', value: number): void;
}>();

const { t } = useTranslation();
const { walletId, waiting, justAnswered, failed, names, now } = useAgentRequests();
const shown = ref(false);
// A request that asks on this computer brings the sheet up once. Closed by the owner, it stays
// closed for that request (the bell's row opens it again); the next request brings it up again.
// One the worker put on the phone only (`phoneOnly`: the owner's "Ask me on" says so) is listed
// in the bell and brings nothing up, until the worker falls back to this computer for it.
const raised = new Set<string>();
// Gero Mini's own window, opened by the worker for a request (`?proposal=<id>`): it closes itself
// once nothing waits any more and the outcome has been shown. Only while the sheet is still up,
// though: an owner who put it away went on to something else in that window, and it is theirs.
// And never because the list could not be read (`failed`): that is no outcome, the request still
// waits, and it is brought up again when the list is back.
const ownWindow = typeof location !== 'undefined' && new URLSearchParams(location.search).has('proposal');
let hadRequest = false;

const anything = computed(() => waiting.value.length > 0 || justAnswered.value.length > 0);

watch(waiting, (list) => {
  emit('count', list.length);
  if (list.length) hadRequest = true;
  const fresh = list.filter(p => !raised.has(p.id) && !p.phoneOnly);
  for (const p of fresh) raised.add(p.id);
  if (fresh.length) shown.value = true;
}, { immediate: true });

watch(anything, (some) => {
  if (some) return;
  const wasShown = shown.value;
  shown.value = false;
  if (failed.value) {
    raised.clear();
    return;
  }
  if (ownWindow && hadRequest && wasShown) window.close();
});

// Gone with a lock or a logout: the bell must not keep a count nobody updates.
onBeforeUnmount(() => emit('count', 0));

/** The bell's row: the sheet again, for a request that still waits. */
function open() {
  if (anything.value) shown.value = true;
}
defineExpose({ open });
</script>

<style scoped>
/* As tall as the sheet's body at least, so the request inside can put its buttons at the bottom
   when the window has room to spare. */
.agent-payment-sheet {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}
</style>
