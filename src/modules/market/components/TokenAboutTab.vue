<template>
  <!-- Everything below is issuer-written or engine-computed: text is rendered with interpolation
       only (never v-html), and links come from useTokenProfile's safeProfileLink. -->
  <div class="token-about" data-test="token-about">
    <section v-if="shown.label || shown.categories.length || shown.project" class="about-block">
      <span v-if="shown.project" class="about-project d-block mb-2" data-test="token-about-project">{{ shown.project }}</span>
      <div v-if="shown.label || shown.categories.length" class="about-chips">
        <span v-if="shown.label" class="about-chip" :title="$t('tokenInsights.aboutCategory')" data-test="token-about-label">
          {{ shown.label }}
        </span>
        <span v-for="category in shown.categories" :key="category" class="about-chip about-chip--quiet">{{ category }}</span>
      </div>
    </section>

    <section v-if="shown.description" class="about-block" data-test="token-about-description">
      <span class="text-caption text--secondary font-weight-medium d-block mb-1">{{ $t('common.description') }}</span>
      <p class="about-description" data-test="token-about-description-text">{{ expanded ? shown.description : preview }}</p>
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

    <section v-if="shown.links.length" class="about-block" data-test="token-about-links">
      <span class="text-caption text--secondary font-weight-medium d-block mb-1">{{ $t('tokenInsights.aboutLinks') }}</span>
      <ul class="about-links">
        <li v-for="link in shown.links" :key="link.href">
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

    <!-- Headlines from the project's own channels (useTokenNews): titles are plain text, each link
         passed safeProfileLink and points at the hostname shown beside it, or for an X post at
         x.com under the handle shown beside it. -->
    <section v-if="newsItems.length" class="about-block" data-test="token-about-news">
      <span class="text-caption text--secondary font-weight-medium d-block mb-1">{{ $t('announce.kind.news') }}</span>
      <p class="about-note mb-2" data-test="token-about-news-note">{{ $t('tokenInsights.aboutNewsNote') }}</p>
      <ul class="about-links">
        <li v-for="item in newsItems" :key="item.href">
          <a
            class="about-news"
            :href="item.href"
            target="_blank"
            rel="noopener noreferrer"
            referrerpolicy="no-referrer"
            data-test="token-about-news-link"
          >
            <span
              class="about-news-title"
              :class="{ 'about-news-title--post': item.author }"
              :title="item.author ? item.title : undefined"
              data-test="token-about-news-title"
            >{{ item.title }}</span>
            <span class="about-news-meta" data-test="token-about-news-meta">
              <!-- A post: the venue, then the account handle the link was checked against. -->
              <template v-if="item.author">
                <span class="about-link-label" data-test="token-about-news-venue">X</span>
                <span class="about-link-host" data-test="token-about-news-author">{{ item.author }}</span>
              </template>
              <span v-else class="about-link-host" data-test="token-about-news-host">{{ item.host }}</span>
              <span
                v-if="item.publishedAt !== null"
                :title="day(item.publishedAt)"
                data-test="token-about-news-date"
              >{{ formatRelativeTime(item.publishedAt) }}</span>
              <v-icon size="x-small" class="about-link-icon">mdi-open-in-new</v-icon>
            </span>
          </a>
        </li>
      </ul>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useTranslation } from '@/shared/composables/useTranslation';
import { formatCompact, formatInt } from '@/shared/utils/format';
import { formatRelativeTime } from '@/shared/utils/relativeTime';
import {
  descriptionPreview,
  DESCRIPTION_PREVIEW_CHARS,
  type ProfileLinkKind,
  type TokenProfile,
} from '@/modules/market/composables/useTokenProfile';
import type { TokenNewsEntry } from '@/modules/market/composables/useTokenNews';

const props = defineProps<{
  /**
   * Already filtered for the token's verification status (useTokenProfile); null when only news
   * is available for the token.
   */
  profile: TokenProfile | null;
  /** Issuer-written fields were left out because the token is not verified. */
  withheld?: boolean;
  /** Checked headlines (useTokenNews); none hides the News section. */
  news?: TokenNewsEntry[];
  /** A USD amount in the drawer's selected currency, with its symbol. */
  formatUsd: (usd: number) => string;
}>();

const { t } = useTranslation();

const EMPTY_PROFILE: TokenProfile = {
  label: null, categories: [], project: null, description: null, links: [], tokenListVerified: false,
  totalSupply: null, circulatingSupply: null, fdvUsd: null, holders: null, trackedSince: null,
};
const shown = computed(() => props.profile ?? EMPTY_PROFILE);
const newsItems = computed(() => props.news ?? []);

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
watch(() => shown.value.description, () => { expanded.value = false; });
const collapsible = computed(() => (shown.value.description?.length ?? 0) > DESCRIPTION_PREVIEW_CHARS);
const preview = computed(() => descriptionPreview(shown.value.description ?? ''));

interface Fact { label: string; value: string; hint?: string }

/** UTC calendar day, YYYY-MM-DD: the same in every locale. */
function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

const facts = computed<Fact[]>(() => {
  const p = shown.value;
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
  const p = shown.value;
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
/* A headline: plain text, wrapped; the hostname (or, for an X post, "X" and the handle) and date
   under it. An article title is never truncated; a post's text is held to three lines, in full on hover. */
.about-news {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 3px 0;
  color: var(--g-text-1);
  text-decoration: none;
}
.about-news:hover .about-news-title {
  text-decoration: underline;
}
.about-news-title {
  font-size: 12px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.about-news-title--post {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  overflow: hidden;
}
.about-news-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--g-text-3);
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
