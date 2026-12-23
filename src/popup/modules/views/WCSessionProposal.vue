<template>
  <PopupHeader
    :title="t('walletConnect.sessionProposal')"
    :show-website="false"
    :show-wallet="false"
    class="wc-popup pa-6"
    @keydown.esc.prevent="reject"
  >
    <template #identity="{ riskIcon }">
      <WcProposalIdentity v-if="proposalData" :proposal="proposalData" :risk-icon="riskIcon" class="wc-head" />
    </template>
    <div class="wc-body">
      <WcProposalDetails v-if="proposalData" :assessment="assessment" />
      <p v-else-if="failed" role="alert">{{ t('walletConnect.pairingFailed') }}</p>
      <v-progress-circular v-else indeterminate />
    </div>
    <WcProposalActions :can-approve="assessment.canApprove" :busy="loading" @reject="reject" @connect="approve" />
  </PopupHeader>
</template>

<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { computed, onMounted, ref, toRefs } from 'vue';
import PopupHeader from '@/popup/modules/components/PopupHeader.vue';
import { Messaging } from '@/chrome/messaging';
import { assessProposal, type SessionProposal } from '@/services/walletConnect/proposalChains';
import WcProposalIdentity from '@/modules/walletconnect/components/WcProposalIdentity.vue';
import WcProposalDetails from '@/modules/walletconnect/components/WcProposalDetails.vue';
import WcProposalActions from '@/modules/walletconnect/components/WcProposalActions.vue';
import { walletStore } from '@/stores/walletStore';
import { trackUsage } from '@/services/usageCounters/trackUsage';

const { t } = useTranslation();
const loading = ref(false);
const failed = ref(false);
const controller = ref<ReturnType<typeof Messaging.createInternalController> | null>(null);
const proposalData = ref<SessionProposal | null>(null);
const { loggedWallet } = toRefs(walletStore);
const assessment = computed(() => assessProposal(proposalData.value, loggedWallet.value));

async function answer(approved: boolean) {
  if (loading.value || (approved && !assessment.value.canApprove)) return;
  loading.value = true;
  try {
    await controller.value.returnData({
      data: approved ? { approved, proposalId: proposalData.value.id } : { approved },
      error: undefined,
    });
    if (approved) trackUsage({ type: 'feature_done', subject: 'walletconnect_pair' });
  } catch {
    console.warn('[WCSessionProposal] Unable to return decision');
  }
  window.close();
}

const reject = () => answer(false);
const approve = () => answer(true);

onMounted(async () => {
  trackUsage({ type: 'feature_open', subject: 'walletconnect_pair' });
  // This view is only ever opened inside a standalone popup window (see
  // onSessionProposal's focusOrCreatePopup call in background.ts, which
  // always targets index.html) — never inside the side panel, which renders
  // DAppOverlay.vue instead. It must always speak the popup port protocol.
  // It used to branch on the now-retired Prompt Display Mode setting
  // instead, which connected the wrong port name and hung forever, breaking
  // every WalletConnect session proposal on the (then-default) setting.
  controller.value = Messaging.createInternalController();

  // Get proposal data from background
  try {
    const data = await controller.value.requestData();
    const proposal = data?.data || data;
    if (!proposal || typeof proposal !== 'object' || !('id' in proposal) || typeof proposal.id !== 'number') {
      throw new Error('Invalid WalletConnect session proposal');
    }
    proposalData.value = proposal as SessionProposal;
  } catch {
    failed.value = true;
  }
});
</script>

<style scoped>
.wc-popup.v-card {
  height: 100dvh !important;
  gap: var(--g-s-5);
  overflow: hidden;
}
.wc-head {
  flex-shrink: 0;
  max-height: 52%;
  overflow: auto;
}
.wc-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
</style>
