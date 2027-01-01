<template>
  <!-- The image files are white, so light mode draws them as ink (baseline.css). -->
  <span class="g-ink-in-light">
    <v-btn
      v-for="link in links"
      :key="link.name"
      icon
      variant="text"
      size="x-small"
      :href="link.href"
      target="_blank"
      :aria-label="link.name === 'website' ? $t('staking.website') : link.name"
      :data-test="`pool-link-${link.name.toLowerCase()}`"
      @click.stop=""
    >
      <img v-if="link.image" class="pool-link-img" :src="link.image" :width="link.size" :height="link.size" alt="">
      <v-icon v-else :size="link.size">{{ link.icon }}</v-icon>
    </v-btn>
  </span>
</template>

<script setup lang="ts">
// A pool's website and social links, in the stake pool list and cards.
import { computed } from 'vue';
import assets from '@/utils/assets';
import { safeExternalHref } from '@/shared/utils/externalLink';

export type PoolSocial = {
  facebook_handle?: string;
  twitter_handle?: string;
  youtube_handle?: string;
  discord_handle?: string;
  telegram_handle?: string;
};

const props = defineProps<{ homepage?: string; social?: PoolSocial }>();

// Each file leaves a different margin around its drawing, so equal boxes look uneven.
// These sizes make every drawing about 13px wide.
const links = computed(() => {
  const { homepage, social } = props;
  return [
    // The pool's operator writes this link: only http(s) may reach the href.
    // OX Agent: [javascript-xss-prevention] drops javascript: and other unsafe schemes
    { name: 'website', href: safeExternalHref(homepage), icon: 'mdi-web', size: 16 },
    { name: 'Facebook', href: social?.facebook_handle && `https://www.facebook.com/${social.facebook_handle}`, icon: 'mdi-facebook', size: 16 },
    { name: 'X', href: social?.twitter_handle && `https://x.com/${social.twitter_handle}`, image: assets.xSvg, size: 14 },
    { name: 'YouTube', href: social?.youtube_handle && `https://youtube.com/${social.youtube_handle}`, icon: 'mdi-youtube', size: 17 },
    { name: 'Discord', href: social?.discord_handle && `https://discord.gg/${social.discord_handle}`, image: assets.discordSvg, size: 15 },
    { name: 'Telegram', href: social?.telegram_handle && `https://t.me/${social.telegram_handle}`, image: assets.telegramSvg, size: 15 },
  ].filter(link => !!link.href);
});
</script>

<style scoped>
/* An avatar would crop the wide Discord mark to a square. */
.pool-link-img {
  object-fit: contain;
}
</style>
