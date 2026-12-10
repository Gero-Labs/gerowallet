<template>
  <!-- Everything below is issuer-written or engine-computed: text is rendered with interpolation
       only (never v-html), and links come from useTokenProfile's safeProfileLink. -->
  <div class="token-about" data-test="token-about">
    <section v-if="profile.label || profile.categories.length || profile.project" class="about-block">
      <span v-if="profile.project" class="about-project d-block mb-2" data-test="token-about-project">{{ profile.project }}</span>
      <div v-if="profile.label || profile.categories.length" class="about-chips">
        <span v-if="profile.label" class="about-chip" :title="$t('tokenInsights.aboutCategory')" data-test="token-about-label">
          {{ profile.label }}
        </span>
        <span v-for="category in profile.categories" :key="category" class="about-chip about-chip--quiet">{{ category }}</span>
      </div>
    </section>

    <section v-if="profile.description" class="about-block" data-test="token-about-description">
      <span class="text-caption text--secondary font-weight-medium d-block mb-1">{{ $t('common.description') }}</span>
      <p class="about-description" data-test="token-about-description-text">{{ expanded ? profile.description : preview }}</p>
      <v-btn
        v-if="collapsible"
        variant="text"
        size="x-small"
        class="px-1 mt-1"
        :aria-expanded="expanded ? 'true' : 'false'"
        data-test="token-about-more"
        @click="expanded = !expanded"
      >
        {{ expanded ? $t('tokenInsights.aboutShowLess') : $t('tokenInsights.aboutShowMore') }}
      </v-btn>
    </section>

    <section v-if="profile.links.length" class="about-block" data-test="token-about-links">
      <span class="text-caption text--secondary font-weight-medium d-block mb-1">{{ $t('tokenInsights.aboutLinks') }}</span>
      <ul class="about-links">
        <li v-for="link in profile.links" :key="link.href">
          <a
            class="about-link"
            :href="link.href"
            target="_blank"
            rel="noopener noreferrer"
            referrerpolicy="no-referrer"
            data-test="token-about-link"
          >
            <v-icon size="x-small" class="about-link-icon">{{ LINK_ICONS[link.kind] }}</v-icon>
            <span class="about-link-label">{{ linkLabel(link.kind) }}</span>
            <span class="about-link-host" data-test="token-about-link-host">{{ link.host }}</span>
            <v-icon size="x-small" class="about-link-icon">mdi-open-in-new</v-icon>
          </a>
        </li>
      </ul>
      <p class="about-note mt-2" data-test="token-about-caution">{{ $t('tokenInsights.aboutLinksCaution') }}</p>
    </section>

    <section v-if="facts.length" class="about-facts" data-test="token-about-facts">
      <div v-for="fact in facts" :key="fact.label" class="about-fact">
        <span class="about-fact-label">{{ fact.label }}</span>
        <span class="about-fact-value g-num" :title="fact.hint">{{ fact.value }}</span>
      </div>
    </section>

    <p v-if="withheld" class="about-note" data-test="token-about-withheld">{{ $t('tokenInsights.aboutUnverifiedWithheld') }}</p>
    <p v-if="sources" class="about-note" data-test="token-about-sources">{{ sources }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { formatCompact, formatInt } from '@/shared/utils/format';
import {
  descriptionPreview,
  DESCRIPTION_PREVIEW_CHARS,
  type ProfileLinkKind,
  type TokenProfile,
} from '@/modules/market/composables/useTokenProfile';

const props = defineProps<{
  /** Already filtered for the token's verification status (useTokenProfile). */
  profile: TokenProfile;
  /** Issuer-written fields were left out because the token is not verified. */
  withheld?: boolean;
  /** A USD amount in the drawer's selected currency, with its symbol. */
  formatUsd: (usd: number) => string;
}>();

const { t } = useTranslation();

const LINK_ICONS: Record<ProfileLinkKind, string> = {
  website: 'mdi-web',
  x: 'mdi-twitter',
  discord: 'mdi-discord',
  telegram: 'mdi-send',
  coinGecko: 'mdi-chart-line',
  coinMarketCap: 'mdi-chart-line',
};

/** Brand names stay as they are in every language; only "Website" is translated. */
function linkLabel(kind: ProfileLinkKind): string {
  switch (kind) {
    case 'x': return 'X';
    case 'discord': return 'Discord';
    case 'telegram': return 'Telegram';
    case 'coinGecko': return 'CoinGecko';
    case 'coinMarketCap': return 'CoinMarketCap';
    case 'website':
    default: return t('tokenInsights.aboutWebsite');
  }
}

const expanded = ref(false);
watch(() => props.profile.description, () => { expanded.value = false; });
const collapsible = computed(() => (props.profile.description?.length ?? 0) > DESCRIPTION_PREVIEW_CHARS);
const preview = computed(() => descriptionPreview(props.profile.description ?? ''));

interface Fact { label: string; value: string; hint?: string }

/** UTC calendar day, YYYY-MM-DD: the same in every locale. */
function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const facts = computed<Fact[]>(() => {
  const p = props.profile;
  const out: Fact[] = [];
  if (p.totalSupply !== null) out.push({ label: t('tokenInsights.aboutTotalSupply'), value: formatCompact(p.totalSupply) });
  if (p.circulatingSupply !== null) {
    out.push({ label: t('tokenInsights.aboutCirculatingSupply'), value: formatCompact(p.circulatingSupply) });
  }
  if (p.fdvUsd !== null) {
    out.push({ label: t('tokenInsights.aboutFdv'), value: props.formatUsd(p.fdvUsd), hint: t('tokenInsights.aboutFdvHint') });
  }
  if (p.holders !== null) out.push({ label: t('market.holders'), value: formatInt(p.holders) });
  if (p.trackedSince !== null) {
    out.push({ label: t('tokenInsights.aboutTrackedSince'), value: day(p.trackedSince), hint: t('tokenInsights.aboutTrackedSinceHint') });
  }
  return out;
});

/** Which lists the issuer-written fields came from; none when nothing issuer-written is shown. */
const sources = computed(() => {
  const p = props.profile;
  const names: string[] = [];
  if (p.description || p.links.some(link => link.source === 'registry')) names.push(t('tokenInsights.aboutSourceRegistry'));
  if (p.project || p.categories.length || p.links.some(link => link.source === 'tokenList')) {
    names.push(p.tokenListVerified ? t('tokenInsights.aboutSourceTokenListVerified') : t('tokenInsights.aboutSourceTokenList'));
  }
  return names.length ? t('tokenInsights.aboutSources', { sources: names.join(', ') }) : '';
});
</script>

<style scoped>
.token-about {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.about-block {
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
  padding: 12px;
}
.about-project {
  font-size: 13px;
  font-weight: 600;
  color: var(--g-text-1);
  overflow-wrap: anywhere;
}
.about-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.about-chip {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--g-r-control);
  border: 1px solid var(--g-hairline-2);
  color: var(--g-text-1);
}
.about-chip--quiet {
  font-weight: 500;
  color: var(--g-text-2);
}
/* Plain text only: newlines kept, long words (pasted URLs) wrapped, never linked. */
.about-description {
  margin: 0;
  font-size: 12px;
  color: var(--g-text-2);
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.about-links {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.about-link {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 0;
  font-size: 12px;
  color: var(--g-text-1);
  text-decoration: none;
}
.about-link:hover .about-link-label {
  text-decoration: underline;
}
.about-link-icon {
  color: var(--g-text-3);
}
.about-link-label {
  font-weight: 600;
  flex-shrink: 0;
}
/* The real hostname, never truncated from the left, so what the link opens is always readable. */
.about-link-host {
  font-family: var(--g-font-mono);
  color: var(--g-text-2);
  min-width: 0;
  overflow-wrap: anywhere;
  flex: 1;
}
.about-facts {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.about-fact {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 9px;
  border: 1px solid var(--g-hairline-1);
  border-radius: var(--g-r-control);
}
.about-fact-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--g-text-3);
}
.about-fact-value {
  font-size: 13px;
  font-weight: 600;
  color: var(--g-text-1);
}
.about-note {
  margin: 0;
  font-size: 11px;
  color: var(--g-text-3);
}
</style>
