<template>
  <div class="about-content">
    <section class="glass-panel about-hero" aria-labelledby="about-headline">
      <div class="about-hero__text">
        <p class="t-label about-muted">{{ t('about.company.label') }}</p>
        <h2 id="about-headline" class="t-title about-hero__headline">{{ t('about.company.headline') }}</h2>
        <p class="t-body about-muted about-hero__body">{{ t('about.company.body1') }}</p>
      </div>
      <a :href="ADLABS_WEBSITE_URL" target="_blank" rel="noopener noreferrer" class="about-logo" data-test="about-adlabs-logo">
        <img :src="adLabsLogo" alt="A.D. Labs" width="103" height="80" class="g-ink-in-light" />
      </a>
    </section>

    <div class="about-pillars">
      <section v-for="pillar in PILLARS" :key="pillar.key" class="glass-panel about-pillar" :aria-labelledby="`about-pillar-${pillar.key}`">
        <v-icon size="24" color="var(--g-accent)" aria-hidden="true">{{ pillar.icon }}</v-icon>
        <h3 :id="`about-pillar-${pillar.key}`" class="t-heading">{{ t(`about.pillar.${pillar.key}`) }}</h3>
        <p class="t-body about-muted">{{ t(`about.company.body${pillar.body}`) }}</p>
      </section>
    </div>

    <div class="glass-panel about-bar">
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
              <img v-else :src="brandMark(link.icon)" alt="" width="16" height="16" class="g-ink-in-light" />
            </a>
          </template>
        </v-tooltip>
      </nav>

      <nav class="about-legal" :aria-label="t('help.title')">
        <router-link to="/help" class="about-legal__link" data-test="about-help" @click="emit('navigate')">{{ t('help.title') }}</router-link>
        <a :href="`mailto:${GERO_SUPPORT_EMAIL}`" class="about-legal__link" data-test="about-support">{{ GERO_SUPPORT_EMAIL }}</a>
        <a :href="GERO_TERMS_URL" target="_blank" rel="noopener noreferrer" class="about-legal__link">{{ t('navigation.termsOfService') }}</a>
        <a :href="GERO_PRIVACY_URL" target="_blank" rel="noopener noreferrer" class="about-legal__link">{{ t('navigation.privacyPolicy') }}</a>
        <span class="t-caption about-muted">{{ t('about.copyright', { year }) }}</span>
      </nav>

      <GButton tier="primary" compact :href="CHROME_WEB_STORE_ABOUT_URL" target="_blank" rel="noopener noreferrer" class="about-rate" data-test="about-rate">
        <v-icon start size="16" aria-hidden="true">mdi-star-outline</v-icon>{{ t('ratingPrompt.rate') }}
      </GButton>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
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
.about-content {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-3);
}

.about-muted {
  color: var(--g-text-2);
  margin: 0;
}

.about-hero,
.about-pillar,
.about-bar {
  border-radius: var(--g-r-card);
}

.about-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--g-s-5);
  padding: var(--g-s-5);
}

.about-hero__text {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  min-width: 0;
  max-width: 80ch;
}

.about-hero__headline {
  margin: 0;
}

.about-hero__body {
  line-height: 1.6;
}

.about-logo {
  flex-shrink: 0;
  display: block;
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

.about-pillars {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--g-s-3);
}

.about-pillar {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-2);
  padding: var(--g-s-4);

  h3 {
    margin: 0;
  }

  p {
    line-height: 1.6;
  }
}

.about-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-3) var(--g-s-5);
  padding: var(--g-s-3) var(--g-s-4);
}

.about-socials {
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}

.about-social {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--g-r-pill);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-1);
  transition: border-color var(--g-dur-fast) ease, color var(--g-dur-fast) ease;

  &:hover {
    border-color: var(--g-accent);
    color: var(--g-accent);
  }
}

.about-legal {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--g-s-1) var(--g-s-4);
}

.about-legal__link {
  color: var(--g-text-1);
  text-decoration: none;
  font-size: 13px;

  &:hover {
    color: var(--g-accent);
  }
}

.about-rate {
  margin-left: auto;
}
</style>
