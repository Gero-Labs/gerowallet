<template>
  <div class="about-content">
    <section class="glass-panel about-company" aria-labelledby="about-company-title">
      <div class="about-company__head">
        <div>
          <p class="t-label about-muted">{{ t('about.company.label') }}</p>
          <h2 id="about-company-title" class="t-heading">{{ t('about.company.title') }}</h2>
        </div>
        <div class="about-rate">
          <span class="t-caption about-muted">{{ t('ratingPrompt.title') }}</span>
          <GButton tier="primary" compact :href="CHROME_WEB_STORE_ABOUT_URL" target="_blank" rel="noopener noreferrer" data-test="about-rate">
            <v-icon start size="16" aria-hidden="true">mdi-star-outline</v-icon>{{ t('ratingPrompt.rate') }}
          </GButton>
        </div>
      </div>
      <div class="about-story">
        <p v-for="n in 4" :key="n" class="t-body about-muted">{{ t(`about.company.body${n}`) }}</p>
      </div>
    </section>

    <div class="about-aside">
      <section class="glass-panel about-card" aria-labelledby="about-community-title">
        <h2 id="about-community-title" class="t-label about-muted">{{ t('about.community.label') }}</h2>
        <div class="about-links">
          <GButton tier="secondary" compact :href="ADLABS_WEBSITE_URL" target="_blank" rel="noopener noreferrer" data-test="about-adlabs">
            <v-icon start size="16" aria-hidden="true">mdi-web</v-icon>{{ t('about.company.website') }}
          </GButton>
          <GButton tier="secondary" compact :href="ADLABS_LINKEDIN_URL" target="_blank" rel="noopener noreferrer" data-test="about-linkedin">
            <v-icon start size="16" aria-hidden="true">mdi-linkedin</v-icon>LinkedIn
          </GButton>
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
        <hr class="about-rule" />
        <nav class="about-footer" :aria-label="t('help.title')">
          <router-link to="/help" class="about-footer__link" data-test="about-help" @click="emit('navigate')">
            <v-icon size="16" aria-hidden="true">mdi-help-circle-outline</v-icon>{{ t('help.title') }}
          </router-link>
          <a :href="`mailto:${GERO_SUPPORT_EMAIL}`" class="about-footer__link" data-test="about-support">
            <v-icon size="16" aria-hidden="true">mdi-email-outline</v-icon>{{ GERO_SUPPORT_EMAIL }}
          </a>
          <a :href="GERO_TERMS_URL" target="_blank" rel="noopener noreferrer" class="about-footer__link">{{ t('navigation.termsOfService') }}</a>
          <a :href="GERO_PRIVACY_URL" target="_blank" rel="noopener noreferrer" class="about-footer__link">{{ t('navigation.privacyPolicy') }}</a>
          <span class="t-caption about-muted">{{ t('about.copyright', { year }) }}</span>
        </nav>
      </section>
      <a :href="ADLABS_WEBSITE_URL" target="_blank" rel="noopener noreferrer" class="about-logo" data-test="about-adlabs-logo">
        <img :src="adLabsLogo" alt="A.D. Labs" width="103" height="80" class="g-ink-in-light" />
      </a>
    </div>
  </div>
</template>

<script setup lang="ts">
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { CHROME_WEB_STORE_ABOUT_URL } from '@/config/storeLinks';
import assets from '@/utils/assets';
import adLabsLogo from '@/assets/svg/ad-labs_white.svg';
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

const year = new Date().getFullYear();


function brandMark(key: string): string {
  return (assets as unknown as Record<string, string>)[key] ?? '';
}
</script>

<style lang="scss" scoped>
/* Two columns where the dialog is wide, so the whole tab fits without scrolling:
   the story on the left, links, rating and legal on the right. */
.about-content {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(300px, 1fr);
  align-items: start;
  gap: var(--g-s-4);
}

@media (max-width: 1100px) {
  .about-content {
    grid-template-columns: minmax(0, 1fr);
  }
}

.about-aside {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
  min-width: 0;
}

.about-muted {
  color: var(--g-text-2);
  margin: 0;
}

.about-company,
.about-card {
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

.about-company__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--g-s-3);
  margin-bottom: var(--g-s-1);
}

.about-logo {
  align-self: center;
  display: block;
  padding: var(--g-s-3);
  opacity: 0.85;
  transition: opacity var(--g-dur-fast) ease;

  &:hover {
    opacity: 1;
  }

  img {
    display: block;
    height: 80px;
    width: auto;
  }
}

.about-rate {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  flex-shrink: 0;
}

.about-story {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}

.about-story p {
  margin: 0;
  line-height: 1.6;
}

.about-rule {
  width: 100%;
  border: 0;
  border-top: 1px solid var(--g-hairline-1);
  margin: 0;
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
  width: 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-2) var(--g-s-4);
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
