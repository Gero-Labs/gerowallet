<template>
  <!-- A CIP-45 peer names its own website and nothing attests it. Say so, so the name never
       reads like an origin the browser reported. Shown in the side panel and on the popup approvals. -->
  <div class="peer-named-site" role="alert" data-testid="peer-named-site">
    <v-icon size="13" class="mr-1" color="warning">mdi-shield-alert-outline</v-icon>
    <span class="text-caption warning--text">{{ $t('cip45.siteUnverified') }}</span>
  </div>
</template>

<style scoped lang="scss">
.peer-named-site {
  display: flex;
  align-items: flex-start;
  overflow-wrap: anywhere;
  text-align: left;
}
</style>
