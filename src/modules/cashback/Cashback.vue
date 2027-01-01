<template>
  <div class="cashback-root">
    <EarnBackButton @back="router.push(EARN_HOME)" />
    <CashbackPortal />
  </div>
</template>
<script setup lang="ts">
import CashbackPortal from '@/modules/cashback/CashbackPortal.vue';
import EarnBackButton from '@/modules/earn/EarnBackButton.vue';
import { EARN_HOME } from '@/modules/earn/earnNav';
import { onActivated } from 'vue';
import { useRouter } from 'vue-router';
import { trackUsage } from '@/services/usageCounters/trackUsage';

const router = useRouter();

// A route page in the router's <keep-alive>: every visit is an activation, the first one included.
onActivated(() => trackUsage({ type: 'feature_open', subject: 'cashback_open' }));
</script>
<style scoped>
.cashback-root {
  /* ContentLayout is a natural-flow scroll page, so height:100% collapses to
     auto and the portal iframe clipped to ~480px, hiding the retailer grid.
     Pin to the viewport (minus app-bar + padding, matching MediaPlayer) so the
     flex child iframe gets a real height and the portal scrolls internally. */
  width: 100%;
  /* Definite height (not min-height) so the portal's height:100% resolves;
     with only min-height it fell back to auto and min-height:0 collapsed it. */
  height: calc(100vh - 80px);
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}
</style>
