/**
 * Every outside address the About page links to. Fixed https URLs, reviewed here,
 * so no link on the page is built from data.
 */
export const GERO_WEBSITE_URL = 'https://www.gerowallet.io/';
export const GERO_GITHUB_URL = 'https://github.com/Gero-Labs/gerowallet';
export const GERO_SUPPORT_EMAIL = 'support@gerowallet.io';
export const GERO_TERMS_URL = 'https://gerowallet.io/legal/terms/';
export const GERO_PRIVACY_URL = 'https://gerowallet.io/legal/privacy/';
export const ADLABS_WEBSITE_URL = 'https://adlabs.dev/';
export const ADLABS_LINKEDIN_URL = 'https://www.linkedin.com/company/a-d-labs-software';

export interface CommunityLink {
  /** Brand name, shown as is in every language. */
  name: string;
  href: string;
  /** An mdi icon, or one of the bundled brand marks (`assets` key). */
  icon: string;
}

export const COMMUNITY_LINKS: readonly CommunityLink[] = [
  { name: 'X', href: 'https://twitter.com/GeroWallet', icon: 'xSvg' },
  { name: 'Discord', href: 'https://discord.gg/CK9RADpAcZ', icon: 'discordSvg' },
  { name: 'Telegram', href: 'https://t.me/GeroWallet', icon: 'telegramSvg' },
  { name: 'Instagram', href: 'https://www.instagram.com/gerowallet.io/', icon: 'mdi-instagram' },
  { name: 'YouTube', href: 'https://www.youtube.com/@Gerowallet', icon: 'mdi-youtube' },
  { name: 'GitHub', href: GERO_GITHUB_URL, icon: 'mdi-github' },
];
