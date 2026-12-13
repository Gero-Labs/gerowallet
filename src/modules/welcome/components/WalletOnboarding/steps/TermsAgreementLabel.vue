<template>
  <span class="t-body">
    <i18n-t keypath="welcome.agreeToTermsLink" scope="global">
      <template #terms>
        <!-- A real link inside the label opens the terms without toggling consent. -->
        <a class="terms-link" href="https://gerowallet.io/legal/terms/" target="_blank" rel="noopener" @click.stop>{{ $t('navigation.termsOfService') }}</a>
      </template>
    </i18n-t>
  </span>
</template>

<style scoped>
.terms-link {
  color: var(--g-accent);
  text-underline-offset: 2px;
}

.terms-link:hover {
  text-decoration-thickness: 2px;
}
</style>
