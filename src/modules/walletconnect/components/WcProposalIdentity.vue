<template>
  <header class="wc-identity">
    <h2 ref="heading" tabindex="-1" data-sheet-focus class="wc-title">
      <span class="wc-logo" :style="{ '--wc-img': cssUrl(assets.walletConnectLogo) }" aria-hidden="true"></span>
      {{ $t('walletConnect.walletConnect') }}
    </h2>
    <div class="wc-peer">
      <img v-if="icon && !failed" :src="icon" alt="" referrerpolicy="no-referrer" @error="failed = true" />
      <div>
        <div class="wc-name t-heading"><bdi>{{ meta?.name || $t('common.unknown') }}</bdi></div>
        <div class="wc-domain" dir="ltr">
          <span>{{ host.slice(0, host.length - root.length) }}</span><strong>{{ root || $t('navigation.notAvailable') }}</strong>
          <img v-if="riskIcon" :src="riskIcon" :alt="$t('common.websiteRiskIcon')" />
        </div>
      </div>
    </div>
    <p v-if="suspicious" class="warning--text t-caption">{{ $t('dapp.suspiciousHostname') }}</p>
    <WcVerifyNotice compact :verification="verification" :class="{ 'wc-warning': verification.state !== 'verified' }" />
  </header>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { getDomain } from 'tldts';
import assets from '@/utils/assets';
import { cssUrl } from '@/shared/utils/cssUrl';
import WcVerifyNotice from '@/shared/components/WcVerifyNotice.vue';
import { readWcVerification } from '@/services/walletConnect/verifyContext';
import type { SessionProposal } from '@/services/walletConnect/proposalChains';

const props = defineProps<{ proposal: SessionProposal; riskIcon?: string }>();
const heading = ref<HTMLElement>();
const failed = ref(false);
const meta = computed(() => props.proposal.proposer?.metadata);
const verification = computed(() => readWcVerification(props.proposal.wcVerify) ?? { state: 'unverified' });
const icon = computed(() => {
  const src = meta.value?.icons?.[0];
  return typeof src === 'string' && src.startsWith('https://') ? src : '';
});
const host = computed(() => {
  try {
    const url = new URL(meta.value?.url || '');
    return ['https:', 'http:'].includes(url.protocol) ? url.hostname : '';
  } catch { return ''; }
});
const root = computed(() => getDomain(host.value) || host.value);
const suspicious = computed(() => host.value.split('.').some(label => label.startsWith('xn--')));
onMounted(() => heading.value?.focus({ preventScroll: true }));
</script>

<style scoped>
.wc-identity {
  display: grid;
  gap: var(--g-s-2);
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
.wc-title, .wc-peer {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
}
.wc-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}
/* The heading receives programmatic focus for context. It is not a control. */
.wc-title:focus-visible { outline: initial; }
.wc-logo {
  width: 22px;
  height: 22px;
  background-color: var(--g-accent);
  mask: var(--wc-img) no-repeat center / contain;
}
.wc-peer > img {
  width: 40px;
  height: 40px;
  border-radius: var(--g-r-card);
}
.wc-peer > div { min-width: 0; }
.wc-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.4;
}
.wc-domain {
  font-size: 14px;
  line-height: 1.4;
}
.wc-domain span { color: var(--g-text-2); }
.wc-domain img {
  width: 16px;
  height: 16px;
  vertical-align: middle;
  margin-left: var(--g-s-1);
}
.wc-warning {
  padding: var(--g-s-2);
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-warning-line);
  background: var(--g-warning-fill);
}
</style>
