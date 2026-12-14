<template>
  <div class="about-content">
    <div class="about-hero">
      <span class="about-chip g-num" data-test="about-version">{{ t('about.version', { version }) }}</span>
    </div>

    <section class="about-proofs" :aria-label="t('about.proof.label')">
      <component
        :is="proof.href ? 'a' : 'div'"
        v-for="proof in proofs"
        :key="proof.key"
        class="glass-panel about-proof"
        :href="proof.href"
        :target="proof.href ? '_blank' : undefined"
        :rel="proof.href ? 'noopener noreferrer' : undefined"
        :data-test="`about-proof-${proof.key}`"
      >
        <v-icon size="22" color="var(--g-accent)" aria-hidden="true">{{ proof.icon }}</v-icon>
        <h2 class="t-heading about-proof__title">{{ t(`about.proof.${proof.key}.title`) }}</h2>
        <p class="t-caption about-muted">{{ t(`about.proof.${proof.key}.body`) }}</p>
      </component>
    </section>

    <section class="glass-panel about-company" aria-labelledby="about-company-title">
      <p class="t-label about-muted">{{ t('about.company.label') }}</p>
      <h2 id="about-company-title" class="t-heading">{{ t('about.company.title') }}</h2>
      <p class="t-body about-muted">{{ t('about.company.body') }}</p>
      <ul class="about-awards" :aria-label="t('about.company.awards')">
        <li v-for="award in AWARDS" :key="award" class="about-award">
          <v-icon size="16" color="var(--g-accent)" aria-hidden="true">mdi-trophy-outline</v-icon>{{ t(`about.company.award.${award}`) }}
        </li>
      </ul>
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
  GERO_GITHUB_URL,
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

/** As gerowallet.io/about lists them. */
const AWARDS = ['berlin', 'masumi', 'draper'] as const;

interface Proof {
  key: 'custody' | 'openSource' | 'chains' | 'hardware';
  icon: string;
  href?: string;
}

const proofs: readonly Proof[] = [
  { key: 'custody', icon: 'mdi-lock-outline' },
  { key: 'openSource', icon: 'mdi-github', href: GERO_GITHUB_URL },
  { key: 'chains', icon: 'mdi-link-variant' },
  { key: 'hardware', icon: 'mdi-usb-flash-drive-outline' },
];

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

.about-proofs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: var(--g-s-3);
}

.about-proof {
  display: flex;
  flex-direction: column;
  gap: var(--g-s-1);
  padding: var(--g-s-4);
  border-radius: var(--g-r-card);
  color: inherit;
  text-decoration: none;
}

a.about-proof:hover {
  border-color: var(--g-hairline-3);
}

.about-proof__title {
  margin: var(--g-s-1) 0 0;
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

.about-awards {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: var(--g-s-2);
}

.about-award {
  display: inline-flex;
  align-items: center;
  gap: var(--g-s-1);
  border: 1px solid var(--g-hairline-2);
  border-radius: var(--g-r-pill);
  padding: var(--g-s-1) var(--g-s-3);
  font-size: 12px;
  color: var(--g-text-1);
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
