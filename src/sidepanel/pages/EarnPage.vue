<template>
  <div class="mini-page earn-page">
    <EarnHub @open="(tab) => openFullDashboard(`#${EARN_HOME}?tab=${tab}`, true)" @navigate="navigate" @withdraw="openFullDashboard('#/staking', true)" />
  </div>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router';
import EarnHub from '@/modules/earn/EarnHub.vue';
import { EARN_HOME } from '@/modules/earn/earnNav';
import { openFullDashboard } from '@/shared/utils/openFullDashboard';

/** The dashboard's Earn hub. Staking has a page in the panel; everything else, a withdrawal's signing included, opens in the dashboard. */
defineOptions({ name: 'MiniEarnPage' });
const router = useRouter();

function navigate(path: string): void {
  if (path === '/staking') void router.push(path);
  else void openFullDashboard(`#${path}`, true);
}
</script>

<style lang="scss" scoped>
.earn-page {
  padding: var(--g-s-3);
}
</style>
