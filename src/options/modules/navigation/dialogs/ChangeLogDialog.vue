<template>
  <BaseDialog
    :isOpen="isOpen"
    @close="$emit('close')"
    :title="activeTab === 0 ? t('navigation.whatsNew') : t('about.title')"
    :subtitle="activeTab === 0 ? t('navigation.whatsNewSubtitle') : t('about.tagline')"
    :loading="loading"
    :width="1120"
    min-height="min(820px, 88vh)"
    height="min(820px, 88vh)"
    scrollable
    :persistent="persistent"
    :icon="activeTab === 0 ? 'mdi-lightning-bolt' : 'mdi-information-outline'"
  >
    <v-card-title class="pt-0 changelog-tabs-row">
      <v-tabs v-model="activeTab" bg-color="transparent" color="primary">
        <v-tab data-test="changelog-tab-news">{{ t('navigation.whatsNew') }}</v-tab>
        <v-tab data-test="changelog-tab-about">{{ t('about.title') }}</v-tab>
      </v-tabs>
      <span v-if="appVersion" class="changelog-version g-num" data-test="about-version">{{ t('about.version', { version: appVersion }) }}</span>
    </v-card-title>
    <v-card-text class="px-0 pb-0" style="z-index: 1;">
      <v-window class="transparent" v-model="activeTab">
        <v-window-item :transition="false">
          <v-card-text class="px-3 justify-center text-center pb-0">
            <v-timeline align="start" density="compact" class="changelog-timeline pt-0 mt-4">
              <v-timeline-item size="small" color="#00DFF3" v-for="(release, index) in releases" :key="index">
                <v-card class="transparent" flat style="background-image: linear-gradient(90deg, rgba(153, 153, 153, 0.05) 0%, rgba(163.62, 238.55, 255, 0.05) 100%); border-radius: 24px; ">
                  <v-card-text class="text-left">
                    <v-expansion-panels :model-value="index === 0 ? 0 : -1" flat>
                      <v-expansion-panel class="transparent" flat>
                        <v-expansion-panel-title class="pa-0">
                          <v-list-item lines="two">
                            <div class="g-list-content">
                              <v-list-item-title>
                                <strong>{{release.name}}</strong>
                              </v-list-item-title>
                              <v-list-item-subtitle>
                                <v-tooltip location="top"  content-class="custom-tooltip">
                                  <template v-slot:activator="{ props: activatorProps }">
                                <span
                                  v-bind="activatorProps"

                                >
                                  {{ time.format(new Date(release.publishedAt)) }}
                                </span>
                                  </template>
                                  <span>{{ new Date(release.publishedAt).toLocaleString() }}</span>
                                </v-tooltip>
                              </v-list-item-subtitle>
                            </div>
                          </v-list-item>
                          <v-card-title class="py-0"></v-card-title>
                        </v-expansion-panel-title>
                        <v-expansion-panel-text>
                          <!-- eslint-disable-next-line vue/no-v-html — renderReleaseNotes() escapes all input before rendering -->
                          <div class="g-prose" v-html="renderReleaseNotes(release.body)"></div>
                        </v-expansion-panel-text>
                      </v-expansion-panel>
                    </v-expansion-panels>
                  </v-card-text>
                </v-card>
              </v-timeline-item>
            </v-timeline>
          </v-card-text>
        </v-window-item>
        <v-window-item :transition="false">
          <AboutContent class="px-4 pb-4" @navigate="$emit('close')" />
        </v-window-item>
      </v-window>
    </v-card-text>
  </BaseDialog>
</template>
<script setup lang="ts">
import { ref, onMounted, watch, type PropType } from 'vue';
import BaseDialog from '@/shared/dialogs/BaseDialog.vue';
import time from '@/plugins/time';
import cryptoApi from '@/api/crypto-api';
import AboutContent from '@/modules/about/AboutContent.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { renderMarkdown } from '@/shared/utils/renderMarkdown';

// Release notes come from our own GitHub releases (backend
// /api/github/releases). renderMarkdown escapes everything before rendering
// its markdown subset, so a compromised or crafted release body cannot put
// markup or script into the options page. Images stay literal text.
function renderReleaseNotes(body?: string): string {
  if (!body) return '';
  return renderMarkdown(body, { emphasis: true });
}

const props = defineProps({
  isOpen: {
    type: Boolean,
    default: false,
  },
  persistent: {
    type: Boolean,
    default: true,
  },
  /** 'about' opens the dialog on the About tab instead of the release notes. */
  initialTab: {
    type: String as PropType<'news' | 'about'>,
    default: 'news',
  },
});

defineEmits(['close']);
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore APP_VERSION is defined by Vite at build time
const appVersion: string = typeof APP_VERSION !== 'undefined' ? APP_VERSION : '';
const activeTab = ref(props.initialTab === 'about' ? 1 : 0);
watch(() => [props.isOpen, props.initialTab] as const, ([open, tab]) => {
  if (open) activeTab.value = tab === 'about' ? 1 : 0;
});
const { t } = useTranslation()
const loading = ref(false);
const releases = ref<Release[]>([]);

interface Release {
  body?: string,
  htmlUrl?: string,
  name?: string,
  publishedAt?: string,
  tagName?: string
}

onMounted(async () => {
  loading.value = true;
  try {
    const res = await cryptoApi.fetchReleases(0);
    if (res.status === 200) {
      let list: Release[] = res.data.content;
      list.sort((a: Release, b: Release) => {
        const dateA = new Date(a.publishedAt || 0).getTime();
        const dateB = new Date(b.publishedAt || 0).getTime();
        return dateB - dateA; // Sort descending (newest first)
      });
      releases.value = list;
    }
  } catch (e) {
    console.log(e);
  }
  loading.value = false;
});
</script>
<style>
/* html-prefixed: Vuetify's .v-card-title { display: block } is emitted after this sheet. */
html .v-card-title.changelog-tabs-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-3);
}

.changelog-tabs-row > .v-tabs {
  flex: 0 1 auto;
  min-width: 0;
}

.changelog-version {
  flex-shrink: 0;
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
  padding: var(--g-s-1) var(--g-s-3);
  color: var(--g-text-2);
  font-size: 12px;
}

/* Release notes fill the dialog: each card takes the whole timeline column, and the notes
   use the card's width instead of the 72ch reading cap of .g-prose. */
.changelog-timeline.v-timeline--vertical.v-timeline--density-compact {
  grid-template-columns: 0 min-content minmax(0, 1fr);
}

.changelog-timeline.v-timeline--vertical.v-timeline.v-timeline--side-end > .v-timeline-item > .v-timeline-item__body {
  justify-self: stretch;
}

.changelog-timeline .g-prose {
  max-width: none;
}

.theme--dark.v-timeline .v-timeline-item__dot {
  border-radius: 28px;
  background-color: rgb(16, 61, 65);
  width: 24px;
  height: 24px;
}

.v-timeline-item__dot--small .v-timeline-item__inner-dot {
  border-radius: 28px;
  background-color: #00dff3!important;
  width: 8px!important;
  height: 8px!important;
  margin: 8px auto auto!important;

}
</style>
