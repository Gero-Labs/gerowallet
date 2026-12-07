<template>
  <BaseDialog
    is-open
    :title="t('settings.ownership.guide.title')"
    :subtitle="t('settings.ownership.title')"
    icon="mdi-book-open-page-variant-outline"
    :min-height="0"
    height="min(880px, calc(100dvh - 48px))"
    @close="emit('close')"
  >
    <v-card-text class="guide-body pt-3 px-5">
      <p class="t-body">{{ t('settings.ownership.guide.summary') }}</p>
      <div class="trust-note">
        <v-icon size="20" aria-hidden="true">mdi-shield-check-outline</v-icon>
        <div>
          <h3 class="t-body">{{ t('settings.ownership.guide.safety') }}</h3>
          <p class="t-body-sm">{{ t('settings.ownership.guide.scams') }}</p>
        </div>
      </div>
      <details v-for="item in sections" :key="item.key" :open="item.key === initialSection">
        <summary class="t-body">
          <v-icon size="19" aria-hidden="true">{{ item.icon }}</v-icon>
          {{ t('settings.ownership.guide.' + item.key) }}
          <v-icon class="arrow" size="18" aria-hidden="true">mdi-chevron-down</v-icon>
        </summary>
        <p v-for="paragraph in item.lines" :key="paragraph" class="t-body-sm">
          {{ t('settings.ownership.guide.' + paragraph) }}
        </p>
      </details>
      <div class="resources">
        <h3 class="t-body">{{ t('settings.ownership.guide.sources') }}</h3>
        <a
          v-for="source in sources"
          :key="source.key"
          :href="source.url"
          rel="noopener noreferrer"
          referrerpolicy="no-referrer"
          target="_blank"
          class="t-body-sm"
        >
          {{ t('settings.ownership.guide.' + source.key) }}
          <v-icon size="15" aria-hidden="true">mdi-open-in-new</v-icon>
        </a>
      </div>
      <div class="d-flex justify-end mt-4">
        <GButton class="proof-guide-close" @click="emit('close')">{{ t('common.close') }}</GButton>
      </div>
    </v-card-text>
  </BaseDialog>
</template>

<script setup lang="ts">
import { useTranslation } from '@/shared/composables/useTranslation';
import GButton from '@/shared/components/GButton/GButton.vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import { NATIVE_OWNERSHIP_ENABLED } from '@/chains/cardano/ownership/buildFlags';
import { GERO_PROVER_RELEASE_URL } from '@/chains/cardano/ownership/release';
import { CHROME_WEB_STORE_EXTENSION_ID } from '@/config/storeLinks';

withDefaults(defineProps<{ initialSection?: 'why' | 'data' | 'native' }>(), { initialSection: 'why' });
const emit = defineEmits<{ close: [] }>();
const { t } = useTranslation();
const installerMatches = globalThis.chrome?.runtime?.id === CHROME_WEB_STORE_EXTENSION_ID;
const nativeLines = installerMatches
  ? ['availability', 'requirements', 'risk', 'install', 'pairing']
  : ['idMismatch', 'risk'];
const sections = [
  { key: 'why', icon: 'mdi-lightbulb-outline', lines: ['example', 'future', 'today'] },
  { key: 'data', icon: 'mdi-download-outline', lines: ['files', 'storage'] },
  { key: 'privacy', icon: 'mdi-eye-outline', lines: ['authorize', 'device', 'requests'] },
  ...(NATIVE_OWNERSHIP_ENABLED
    ? [{ key: 'native', icon: 'mdi-chip', lines: nativeLines }]
    : []),
  { key: 'limits', icon: 'mdi-key-outline', lines: ['scope'] },
];

// Keep the entire guide readable offline. External pages open only on a user click.
const upstream = 'https://github.com/Anastasia-Labs/proof-tool/blob/b73a225fa0e1f717182709be02c7573edd87bcfa/';
const sources = [
  ...(import.meta.env['VITE_OWNERSHIP_GUIDE_PUBLISHED'] === 'true'
    ? [{ key: 'website', url: 'https://gerowallet.io/security/wallet-ownership-proof/' }] : []),
  ...(NATIVE_OWNERSHIP_ENABLED && installerMatches ? [{ key: 'prover', url: GERO_PROVER_RELEASE_URL }] : []),
  { key: 'system', url: upstream + 'docs/ownership-proof-system.md' },
  { key: 'manifest', url: upstream + 'apps/ownership-proof-web/public/proof-releases/proof-assets-ownership-v3-mainnet-8471106-6eff/assets/chunk-manifest.json' },
];
</script>

<style scoped>
.guide-body { text-align: left; color: var(--g-text-1); overflow-wrap: anywhere; }
.guide-body h3, summary { font-weight: 600; }
.trust-note { display: flex; gap: var(--g-s-3); margin: var(--g-s-4) 0; padding: var(--g-s-3); background: var(--g-raised); border-radius: var(--g-r-control); }
.trust-note > .v-icon, .resources a, summary > .v-icon:first-child { color: var(--g-accent); }
.trust-note p { margin: var(--g-s-1) 0 0; }
details { border-block-start: 1px solid var(--g-hairline-1); }
summary { display: flex; align-items: center; gap: var(--g-s-2); padding-block: var(--g-s-3); cursor: pointer; list-style: none; }
summary::-webkit-details-marker { display: none; }
.arrow { margin-inline-start: auto; }
details[open] .arrow { transform: rotate(180deg); }
details p { margin: 0 0 var(--g-s-3); }
.resources { display: grid; gap: var(--g-s-2); margin-block-start: var(--g-s-3); }
.resources a { text-underline-offset: 3px; width: fit-content; }
</style>
