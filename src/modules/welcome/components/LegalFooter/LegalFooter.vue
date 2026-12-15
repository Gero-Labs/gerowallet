<template>
  <div class="footer-legal">
    <GButton
      tier="tertiary"
      compact
      :ripple="false"
      class="footer-btn"
      href="https://gerowallet.io/legal/privacy/"
      target="_blank"
    >
      {{ $t('navigation.privacyPolicy') }}
    </GButton>
    <v-divider vertical></v-divider>
    <GButton
      tier="tertiary"
      compact
      :ripple="false"
      class="footer-btn"
      href="https://gerowallet.io/legal/terms/"
      target="_blank"
    >
      {{ $t('navigation.termsOfService') }}
    </GButton>
    <v-divider vertical></v-divider>
    <GButton tier="tertiary" compact :ripple="false" class="footer-btn" data-test="footer-about" @click="openDialog('about')">
      {{ $t('about.title') }}
    </GButton>
    <v-divider vertical></v-divider>
    <GButton tier="tertiary" compact :ripple="false" class="footer-btn" @click="openDialog('news')">
      {{ $t('common.labelParens', { label: $t('help.welcome.whatsNew'), value: `v${version}` }) }}
    </GButton>

    <!-- Dialogs -->
    <ChangeLogDialog :isOpen="changeLogDialog" :initialTab="dialogTab" @close="changeLogDialog = false" :persistent="false" />
  </div>
</template>
<script setup lang="ts">
import { ref } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import ChangeLogDialog from '@/options/modules/navigation/dialogs/ChangeLogDialog.vue';

const changeLogDialog = ref(false);
const dialogTab = ref<'news' | 'about'>('news');

function openDialog(tab: 'news' | 'about') {
  dialogTab.value = tab;
  changeLogDialog.value = true;
}

//@ts-ignore
const version = ref<string>(APP_VERSION);
</script>
<style lang="css" scoped>
.footer-legal {
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  /* No scrim: the footer sits on the chain's background image as it is. The links stay
     readable through their own tone and edge below. */
  background: transparent;
  padding: 0 var(--g-s-5);
}

/* Legal links are quiet chrome, not accents: compact tertiary GButtons at caption
   size and weight, in the primary text tone so they stay readable on the image,
   through GButton's --g-btn-fg seam. */
.footer-legal :deep(.v-btn.g-btn.footer-btn) {
  --g-btn-fg: var(--g-text-1);
  font-size: 12px;
  font-weight: 400;
  /* A soft dark edge on the letters only (no band across the image) keeps them readable
     where they cross the background's brightest highlights. */
  text-shadow: 0 0 4px color-mix(in srgb, var(--g-canvas) 80%, transparent);
}
</style>
