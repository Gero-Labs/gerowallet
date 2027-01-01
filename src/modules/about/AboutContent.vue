<template>
  <div class="about-content">
    <section class="glass-panel about-story" aria-labelledby="about-headline">
      <p class="t-label about-muted">{{ t('about.company.label') }}</p>
      <h2 id="about-headline" class="t-heading about-story__headline">{{ t('about.company.headline') }}</h2>
      <p class="t-body about-muted about-story__intro">{{ t('about.company.body1') }}</p>
      <div class="about-pillars">
        <div v-for="pillar in PILLARS" :key="pillar.key" class="about-pillar">
          <h3 class="about-pillar__title">
            <v-icon size="18" color="var(--g-accent)" aria-hidden="true">{{ pillar.icon }}</v-icon>{{ t(`about.pillar.${pillar.key}`) }}
          </h3>
          <p class="about-muted about-pillar__body">{{ t(`about.company.body${pillar.body}`) }}</p>
        </div>
      </div>
    </section>

    <aside class="glass-panel about-side">
      <div class="about-side__block">
        <h2 class="t-label about-muted">{{ t('about.community.label') }}</h2>
        <nav class="about-socials" :aria-label="t('about.community.label')">
          <v-tooltip v-for="link in socialLinks" :key="link.name" :text="link.name" location="top" content-class="custom-tooltip">
            <template #activator="{ props: tip }">
              <a
                v-bind="tip"
                :href="link.href"
                target="_blank"
                rel="noopener noreferrer"
                class="about-social"
                :aria-label="link.name"
                :data-test="link.test"
              >
                <v-icon v-if="link.icon.startsWith('mdi-')" size="18" aria-hidden="true">{{ link.icon }}</v-icon>
                <span v-else class="about-social__mark" :style="{ maskImage: cssUrl(brandMark(link.icon)) }" aria-hidden="true"></span>
              </a>
            </template>
          </v-tooltip>
        </nav>
      </div>

      <div class="about-side__block">
        <h2 class="t-label about-muted">{{ t('ratingPrompt.title') }}</h2>
        <GButton tier="primary" compact :href="CHROME_WEB_STORE_ABOUT_URL" target="_blank" rel="noopener noreferrer" class="about-rate" data-test="about-rate">
          <v-icon start size="16" aria-hidden="true">mdi-star-outline</v-icon>{{ t('ratingPrompt.rate') }}
        </GButton>
      </div>

      <nav class="about-side__block about-legal" :aria-label="t('help.title')">
        <router-link to="/help" class="about-legal__link" data-test="about-help" @click="emit('navigate')">
          <v-icon size="16" aria-hidden="true">mdi-help-circle-outline</v-icon>{{ t('help.title') }}
        </router-link>
        <a :href="`mailto:${GERO_SUPPORT_EMAIL}`" class="about-legal__link" data-test="about-support">
          <v-icon size="16" aria-hidden="true">mdi-email-outline</v-icon>{{ GERO_SUPPORT_EMAIL }}
        </a>
        <span class="about-legal__row">
          <a :href="GERO_TERMS_URL" target="_blank" rel="noopener noreferrer" class="about-legal__link">{{ t('navigation.termsOfService') }}</a>
          <a :href="GERO_PRIVACY_URL" target="_blank" rel="noopener noreferrer" class="about-legal__link">{{ t('navigation.privacyPolicy') }}</a>
        </span>
      </nav>

      <a :href="ADLABS_WEBSITE_URL" target="_blank" rel="noopener noreferrer" class="about-side__block about-brand" data-test="about-adlabs-logo">
        <img :src="adLabsLogo" alt="A.D. Labs" width="51" height="40" class="g-ink-in-light" />
        <span class="t-caption about-muted">{{ t('about.copyright', { year }) }}</span>
      </a>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import GButton from '@/shared/components/GButton/GButton.vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { CHROME_WEB_STORE_ABOUT_URL } from '@/config/storeLinks';
import { cssUrl } from '@/shared/utils/cssUrl';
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

/** The story's three pillars; each body is one of the about.company.body* messages. */
const PILLARS = [
  { key: 'security', icon: 'mdi-shield-lock-outline', body: 2 },
  { key: 'chains', icon: 'mdi-vector-link', body: 3 },
  { key: 'vision', icon: 'mdi-compass-outline', body: 4 },
] as const;

interface SocialLink {
  name: string;
  href: string;
  icon: string;
  test: string;
}

/** A.D. Labs' own links first, then Gero's community channels: one icon row. */
const socialLinks = computed<SocialLink[]>(() => [
  { name: t('about.company.website'), href: ADLABS_WEBSITE_URL, icon: 'mdi-web', test: 'about-adlabs' },
  { name: 'LinkedIn', href: ADLABS_LINKEDIN_URL, icon: 'mdi-linkedin', test: 'about-linkedin' },
  ...COMMUNITY_LINKS.map((link) => ({ ...link, test: `about-community-${link.name}` })),
]);

function brandMark(key: string): string {
  return (assets as unknown as Record<string, string>)[key] ?? '';
}
</script>

<style lang="scss" scoped>
/* Option A: the story with its three pillars on the left, one side card on the right
   (community, rating, help and legal, the A.D. Labs mark). */
.about-content {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 320px);
  align-items: stretch;
  gap: var(--g-s-3);
}

@media (max-width: 1100px) {
  .about-content {
    grid-template-columns: minmax(0, 1fr);
  }
}

.about-muted {
  color: var(--g-text-2);
  margin: 0;
}

.about-story,
.about-side {
  border-radius: var(--g-r-card);
  padding: var(--g-s-4);
}

.about-story {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
}

.about-story__headline {
  margin: 0;
}

.about-story__intro {
  line-height: 1.6;
  max-width: 80ch;
  margin-bottom: var(--g-s-4);
}

.about-pillars {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--g-s-5);
  margin-top: auto;
  padding-top: var(--g-s-4);
  border-top: 1px solid var(--g-hairline-1);
}

@media (max-width: 900px) {
  .about-pillars {
    grid-template-columns: minmax(0, 1fr);
  }
}

.about-pillar {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}

.about-pillar__title {
  display: flex;
  align-items: center;
  gap: var(--g-s-2);
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--g-text-1);
}

.about-pillar__body {
  font-size: 13px;
  line-height: 1.7;
}

.about-side {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.about-side__block {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--g-s-2);
  padding: var(--g-s-2) 0;

  & + & {
    border-top: 1px solid var(--g-hairline-1);
  }

  &:first-child {
    padding-top: 0;
  }

  h2 {
    margin: 0;
  }
}

.about-socials {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-1);
}

.about-social {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-1);
  /* The mdi icon is a font glyph, so the link's default underline is drawn under it. */
  text-decoration: none;
  transition: border-color var(--g-dur-fast) ease, color var(--g-dur-fast) ease;

  &:hover {
    border-color: var(--g-accent);
    color: var(--g-accent);
  }
}

/* The brand marks are white image files: masked, they take the link's colour like the mdi icons. */
.about-social__mark {
  width: 16px;
  height: 16px;
  background-color: currentColor;
  mask: no-repeat center / contain;
}

.about-legal__row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-1) var(--g-s-4);
}

.about-legal__link {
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

.about-brand {
  margin-top: auto;
  flex-direction: row;
  align-items: center;
  gap: var(--g-s-3);
  padding-bottom: 0;
  text-decoration: none;
  opacity: 0.85;
  transition: opacity var(--g-dur-fast) ease;

  &:hover {
    opacity: 1;
  }

  img {
    display: block;
    height: 40px;
    width: auto;
  }
}
</style>
