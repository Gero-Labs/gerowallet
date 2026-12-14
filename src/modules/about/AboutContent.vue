<template>
  <div class="about-content">
    <div class="about-hero">
      <span class="about-chip g-num" data-test="about-version">{{ t('about.version', { version }) }}</span>
    </div>

    <section class="glass-panel about-company" aria-labelledby="about-company-title">
      <p class="t-label about-muted">{{ t('about.company.label') }}</p>
      <h2 id="about-company-title" class="t-heading">{{ t('about.company.title') }}</h2>
      <p class="t-body about-muted">{{ t('about.company.body') }}</p>
      <div class="about-links">
        <GButton tier="secondary" compact :href="ADLABS_WEBSITE_URL" target="_blank" rel="noopener noreferrer" data-test="about-adlabs">
          <v-icon start size="16" aria-hidden="true">mdi-web</v-icon>{{ t('about.company.website') }}
        </GButton>
        <GButton tier="secondary" compact :href="ADLABS_LINKEDIN_URL" target="_blank" rel="noopener noreferrer" data-test="about-linkedin">
          <v-icon start size="16" aria-hidden="true">mdi-linkedin</v-icon>LinkedIn
        </GButton>
      </div>
    </section>

    <div class="about-pair">
      <section class="glass-panel about-card" aria-labelledby="about-community-title">
        <h2 id="about-community-title" class="t-label about-muted">{{ t('about.community.label') }}</h2>
        <div class="about-links">
          <GButton
            v-for="link in COMMUNITY_LINKS"
            :key="link.name"
            tier="secondary"
            compact
            :href="link.href"
            target="_blank"
            rel="noopener noreferrer"
            :data-test="`about-community-${link.name}`"
          >
            <v-icon v-if="link.icon.startsWith('mdi-')" start size="16" aria-hidden="true">{{ link.icon }}</v-icon>
            <img v-else :src="brandMark(link.icon)" alt="" width="14" height="14" class="about-brand-mark g-ink-in-light" />
            {{ link.name }}
          </GButton>
        </div>
      </section>

      <section class="glass-panel about-card" aria-labelledby="about-rate-title">
        <h2 id="about-rate-title" class="t-label about-muted">{{ t('ratingPrompt.title') }}</h2>
        <p class="t-body about-muted">{{ t('ratingPrompt.body') }}</p>
        <GButton tier="primary" compact :href="CHROME_WEB_STORE_ABOUT_URL" target="_blank" rel="noopener noreferrer" data-test="about-rate">
          <v-icon start size="16" aria-hidden="true">mdi-star-outline</v-icon>{{ t('ratingPrompt.rate') }}
        </GButton>
      </section>
    </div>

    <footer class="glass-panel about-footer">
      <router-link to="/help" class="about-footer__link" data-test="about-help" @click="emit('navigate')">
        <v-icon size="16" aria-hidden="true">mdi-help-circle-outline</v-icon>{{ t('help.title') }}
      </router-link>
      <a :href="`mailto:${GERO_SUPPORT_EMAIL}`" class="about-footer__link" data-test="about-support">
        <v-icon size="16" aria-hidden="true">mdi-email-outline</v-icon>{{ GERO_SUPPORT_EMAIL }}
      </a>
      <a :href="GERO_TERMS_URL" target="_blank" rel="noopener noreferrer" class="about-footer__link">{{ t('navigation.termsOfService') }}</a>
      <a :href="GERO_PRIVACY_URL" target="_blank" rel="noopener noreferrer" class="about-footer__link">{{ t('navigation.privacyPolicy') }}</a>
      <span class="t-caption about-muted">{{ t('about.copyright', { year }) }}</span>
    </footer>
  </div>
</template>

<script setup lang="ts">
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { CHROME_WEB_STORE_ABOUT_URL } from '@/config/storeLinks';
import assets from '@/utils/assets';
import {
  ADLABS_LINKEDIN_URL,
  ADLABS_WEBSITE_URL,
  COMMUNITY_LINKS,
  GERO_PRIVACY_URL,
  GERO_SUPPORT_EMAIL,
  GERO_TERMS_URL,
} from './aboutLinks';

/** An in-app link was followed: the dialog around this content closes. */
const emit = defineEmits<{ navigate: [] }>();

const { t } = useTranslation();

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore APP_VERSION is defined by Vite at build time
const version: string = typeof APP_VERSION !== 'undefined' ? APP_VERSION : '';
const year = new Date().getFullYear();


function brandMark(key: string): string {
  return (assets as unknown as Record<string, string>)[key] ?? '';
}
</script>

<style lang="scss" scoped>
.about-content {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-4);
}

.about-muted {
  color: var(--g-text-2);
  margin: 0;
}

.about-hero {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--g-s-2);
}

.about-chip {
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
  padding: var(--g-s-1) var(--g-s-3);
  color: var(--g-text-2);
  font-size: 12px;
}

.about-company,
.about-card,
.about-footer {
  border-radius: var(--g-r-card);
  padding: var(--g-s-4) var(--g-s-5);
}

.about-company {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);

  h2 {
    margin: 0;
  }
}

.about-pair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: var(--g-s-3);
}

.about-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-3);

  h2 {
    margin: 0;
  }
}

.about-links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}

.about-brand-mark {
  margin-right: var(--g-s-2);
}

.about-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-3) var(--g-s-5);
}

.about-footer__link {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  color: var(--g-text-1);
  text-decoration: none;
  font-size: 13px;

  &:hover {
    color: var(--g-accent);
  }
}
</style>
