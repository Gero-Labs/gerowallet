<template>
  <!-- A CIP-45 peer names its own website and nothing attests it. This mark sits beside the name
       and says so on hover, focus or tap. Shown in the side panel and on the popup approvals. -->
  <span class="peer-named-site" data-testid="peer-named-site">
    <InfoTooltip
      :label="$t('signTx.risk.unverified')"
      :text="$t('cip45.siteUnverified')"
      icon="mdi-shield-alert-outline"
      color="warning"
      :max-width="300"
      open-on-tap
    />
  </span>
</template>

<script setup lang="ts">
import InfoTooltip from '@/shared/components/InfoTooltip.vue';
</script>

<style scoped>
.peer-named-site {
  display: inline-flex;
  vertical-align: middle;
}
</style>
