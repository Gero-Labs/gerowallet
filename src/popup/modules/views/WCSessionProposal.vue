<template>
  <PopupHeader :title="t('walletConnect.sessionProposal')" ref="popupHeader">
    <v-card-text class="d-flex flex-column pa-0 fill-height">
      <!-- DApp info -->
      <div class="d-flex align-center justify-center flex-column py-3">
        <v-avatar size="48" v-if="peerIcon">
          <v-img :src="peerIcon"  />
        </v-avatar>
        <v-icon v-else size="48" color="primary">mdi-link-variant</v-icon>
        <div class="text-h6 white--text mt-2">{{ peerName }}</div>
        <div class="caption grey--text">{{ peerUrl }}</div>
      </div>

      <v-divider class="mx-4" />

      <!-- Requested chains -->
      <div class="px-4 py-2">
        <div class="caption grey--text mb-1">{{ $t('walletConnect.requestedChains') }}</div>
        <v-chip
          v-for="chain in assessment.chains"
          :key="chain.id"
          size="small"
          variant="outlined"
          :color="chain.active ? 'primary' : chain.required ? 'error' : undefined"
          class="mr-1 mb-1"
          :data-test="`wc-chain-${chain.id}`"
        >
          {{ chain.active ? chain.label : $t('walletConnect.chainNotConnected', { chain: chain.label }) }}
        </v-chip>
        <div v-if="blockMessage" class="caption error--text mt-1" data-test="wc-block-reason">
          {{ $t(blockMessage.key, blockMessage.params) }}
        </div>
      </div>

      <!-- Consent -->
      <div class="px-4 py-2">
        <v-checkbox
          class="mt-0"
          color="var(--g-cyan-bright)"
          v-model="consent"
          hide-details
          :label="$t('navigation.viewAddressAndBalance')"
        />
      </div>
    </v-card-text>

    <v-card-actions class="justify-center py-2 px-4">
      <v-row>
        <v-col cols="6">
          <v-btn block variant="outlined" color="error" style="text-transform: capitalize;" @click="reject">
            {{ $t('walletConnect.reject') }}
          </v-btn>
        </v-col>
        <v-col cols="6">
          <v-btn block class="geroButton" :disabled="!consent || !assessment.canApprove" @click="approve" :loading="loading">
            {{ $t('walletConnect.approve') }}
          </v-btn>
        </v-col>
      </v-row>
    </v-card-actions>
  </PopupHeader>
</template>

<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import { computed, onMounted, ref, toRefs } from 'vue';
import PopupHeader from '@/popup/modules/components/PopupHeader.vue';
import { Messaging } from '@/chrome/messaging';
import { assessProposal, proposalBlockMessage, type ProposalNamespaces } from '@/services/walletConnect/proposalChains';
import { walletStore } from '@/stores/walletStore';
import { trackUsage } from '@/services/usageCounters/trackUsage';

const { t } = useTranslation();


const consent = ref(false);
const loading = ref(false);
const controller = ref<ReturnType<typeof Messaging.createInternalController> | null>(null);
interface SessionProposal {
  id: number;
  proposer?: { metadata?: { name?: string; url?: string; icons?: string[] } };
  requiredNamespaces?: ProposalNamespaces;
  optionalNamespaces?: ProposalNamespaces;
}
const proposalData = ref<SessionProposal | null>(null);
const { loggedWallet } = toRefs(walletStore);

const peerName = computed(() => proposalData.value?.proposer?.metadata?.name || 'Unknown dApp');
const peerUrl = computed(() => proposalData.value?.proposer?.metadata?.url || '');
const peerIcon = computed(() => proposalData.value?.proposer?.metadata?.icons?.[0] || '');

// One rule for every surface and the worker (proposalChains.ts): required chains must
// be the active wallet's, and one requested chain must be. Other chains show as not connected.
const assessment = computed(() => assessProposal(proposalData.value, loggedWallet.value));
const blockMessage = computed(() => (proposalData.value ? proposalBlockMessage(assessment.value) : null));

const reject = async () => {
  try {
    await controller.value.returnData({ data: { approved: false }, error: undefined });
  } catch (e) {
    console.warn('[WCSessionProposal] returnData failed on reject:', e);
  }
  window.close();
};

const approve = async () => {
  loading.value = true;
  try {
    await controller.value.returnData({ data: { approved: true, proposalId: proposalData.value?.id }, error: undefined });
    trackUsage({ type: 'feature_done', subject: 'walletconnect_pair' });
  } catch (e) {
    console.warn('[WCSessionProposal] returnData failed on approve:', e);
  }
  window.close();
};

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
  } catch (e) {
    console.error('[WCSessionProposal] Failed to get proposal data:', e);
  }
});
</script>
