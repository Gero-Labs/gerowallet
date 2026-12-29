<template>
  <section class="wc-details">
    <dl v-if="loggedWallet" class="wc-wallet">
      <div>
        <dt>{{ $t('common.wallet') }}</dt>
        <dd>{{ walletDisplayName(loggedWallet, geroStore.wallets) }}</dd>
      </div>
      <div>
        <dt>{{ $t(assessment.canApprove ? 'walletConnect.connectOn' : 'walletConnect.currentNetwork') }}</dt>
        <dd :class="{ 'wc-active': assessment.canApprove }" :data-test="assessment.canApprove && active ? `wc-chain-${active.id}` : undefined">
          {{ active?.label || [loggedWallet.chain, loggedWallet.network].join(' ') }}
        </dd>
      </div>
    </dl>
    <p v-if="message" role="alert" class="wc-block" data-test="wc-block-reason">
      {{ $t(message.key, message.params) }}
    </p>
    <template v-else>
      <p>{{ $t(loggedWallet?.chain === Blockchain.BITCOIN ? 'walletConnect.bitcoinAccess' : 'walletConnect.cardanoAccess') }}</p>
      <p class="wc-note">{{ $t('walletConnect.signSeparately') }}</p>
    </template>
    <details v-if="assessment.missingCapabilities.length">
      <summary>{{ $t('walletConnect.missingFeatures') }}</summary>
      <code v-for="item in assessment.missingCapabilities" :key="item">{{ item }}</code>
    </details>
    <details v-if="networks.length" data-test="wc-network-details">
      <summary>
        {{ assessment.canApprove
          ? $t('walletConnect.notIncluded', { count: networks.length })
          : $t('walletConnect.requestedChains') }}
      </summary>
      <ul>
        <li v-for="network in networks" :key="network.id" :data-test="`wc-chain-${network.id}`">
          <span v-if="network.label !== network.id">{{ network.label }}</span>
          <span v-if="network.required" class="wc-note">{{ $t('walletConnect.required') }}</span>
          <code dir="ltr">{{ network.id }}</code>
        </li>
      </ul>
    </details>
  </section>
</template>

<script setup lang="ts">
import { computed, toRefs } from 'vue';
import { Blockchain } from '@/models/types';
import { walletStore } from '@/stores/walletStore';
import { geroStore } from '@/stores/geroStore';
import { walletDisplayName } from '@/shared/utils/walletAccount';
import { proposalBlockMessage, type ProposalAssessment } from '@/services/walletConnect/proposalChains';

const props = defineProps<{ assessment: ProposalAssessment }>();
const { loggedWallet } = toRefs(walletStore);
const message = computed(() => proposalBlockMessage(props.assessment));
const active = computed(() => props.assessment.chains.find(c => c.active));
const networks = computed(() => props.assessment.chains.filter(c => !props.assessment.canApprove || !c.active));
</script>

<style scoped>
.wc-details {
  color: var(--g-text-1);
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.wc-wallet {
  display: flex;
  justify-content: space-between;
  gap: var(--g-s-3);
  padding: var(--g-s-3) 0;
  border-block: 1px solid var(--g-hairline-2);
  margin-bottom: var(--g-s-3);
}
.wc-wallet div:last-child { text-align: end; }
.wc-wallet dd { margin: 0; font-weight: 600; }
.wc-active, summary::marker { color: var(--g-accent); }
.wc-note, .wc-wallet dt, summary, code {
  font-size: 13px;
  color: var(--g-text-2);
}
.wc-block { font-weight: 550; }
p { margin: 0 0 var(--g-s-1); }
summary { cursor: pointer; padding: var(--g-s-2) 0; }
ul { list-style: none; padding: 0; }
li {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-1) var(--g-s-2);
  align-items: baseline;
  border-top: 1px solid var(--g-hairline-1);
  padding: var(--g-s-2) 0;
}
code { display: block; font-family: var(--g-font-mono); }
li code { margin-inline-start: auto; }
</style>
