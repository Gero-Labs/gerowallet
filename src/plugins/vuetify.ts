import { watch } from 'vue';
import { createVuetify } from 'vuetify';
import * as directives from 'vuetify/directives';
import { aliases, mdi } from 'vuetify/iconsets/mdi';
import { en, de, es, ja } from 'vuetify/locale';
import i18n, { getLocaleCode } from '@/plugins/i18n';
import { localeLanguage } from '@/plugins/i18n.config';
import { accentFor } from '@/config/themes';
import { DRAWER_MOBILE_BREAKPOINT } from '@/modules/navigation/drawerSize';
import { currentTheme, type ResolvedTheme } from '@/shared/appearance/appearance';

// Existing Gero neutral tokens, shared by legacy and native Vuetify slots.
const raisedBackground = '#12151B';
const textPrimary = '#F7F8F9';

// Light neutrals: the `:root[data-theme='light']` block of tokens.css.
const light = {
  canvas: '#FFFFFF',
  surface: '#F6F8FA',
  raised: '#EEF1F4',
  overlay: '#E8ECEF',
  text1: '#0F1A24',
  text2: '#3C4955',
  text3: '#53606C',
};

const darkChain = accentFor('cardano', 'dark');
const lightChain = accentFor('cardano', 'light');

const pageTheme = (): ResolvedTheme => (typeof document === 'undefined' ? 'dark' : currentTheme());

// Single color source. `dark` is the wallet's original palette; `light` mirrors
// the light token block. useChainAccent picks the active one from the
// appearance setting through updateVuetifyTheme.
const vuetify = createVuetify({
  directives,
  // Preserve the wallet's existing responsive layout at the Router/Vuetify cutover.
  display: { mobileBreakpoint: DRAWER_MOBILE_BREAKPOINT, thresholds: { xs: 0, sm: 600, md: 960, lg: 1280, xl: 1920, xxl: 2560 } },
  // Keyed by `localeLanguage()`. A language missing here shows Vuetify's own text in English.
  locale: { locale: 'en', fallback: 'en', messages: { en, de, es, ja } },
  icons: { defaultSet: 'mdi', aliases, sets: { mdi } },
  defaults: {
    VBtn: { variant: 'elevated' },
    VChip: { variant: 'flat' },
    VTabs: { color: 'primary' },
    VTextField: { variant: 'filled', color: 'primary' },
    VTextarea: { color: 'primary' },
    VSelect: { variant: 'filled', color: 'primary' },
    VAutocomplete: { color: 'primary' },
    VCombobox: { color: 'primary' },
    VSwitch: { color: 'primary' },
  },
  theme: {
    // The boot script set data-theme before this module ran, so first paint
    // already uses the right Vuetify palette.
    defaultTheme: pageTheme(),
    themes: {
      dark: {
        dark: true,
        colors: {
        primary: darkChain.accent,
        secondary: darkChain.uiGradient2,
        accent: darkChain.uiGradient1,
        success: '#47CD89',
        error: '#F97066',
        warning: '#FDB022',
        info: '#7AA7FF',
        background: '#000000',
        surface: '#0C0E12',
        // Native controls otherwise inherit Vuetify's lavender thumb and grey surfaces.
        'surface-bright': textPrimary,
        'surface-light': raisedBackground,
        contentBackground: '#000000',
        navigationDrawerBackground: '#000000',
        appBarBackground: '#0C0E12',
        cardBackground: '#0C0E12',
        raisedBackground,
        overlayBackground: '#1A1E26',
        textPrimary,
        textSecondary: '#B8BCC4',
        textMuted: '#7A8088',
        // legacy alias, still referenced as a color name in a few files
        geroTeal: '#00DFF3',
        },
      },
      light: {
        dark: false,
        colors: {
          primary: lightChain.accent,
          secondary: lightChain.uiGradient2,
          accent: lightChain.uiGradient1,
          success: '#12703F',
          error: '#C4281C',
          warning: '#835600',
          info: '#1F55C0',
          background: light.canvas,
          surface: light.surface,
          'surface-bright': light.text1,
          'surface-light': light.raised,
          contentBackground: light.canvas,
          navigationDrawerBackground: light.canvas,
          appBarBackground: light.surface,
          cardBackground: light.surface,
          raisedBackground: light.raised,
          overlayBackground: light.overlay,
          textPrimary: light.text1,
          textSecondary: light.text2,
          textMuted: light.text3,
          geroTeal: lightChain.uiGradient1,
        },
      },
    },
  },
});

/** Re-point Vuetify's accent slots on a wallet-chain change, in both themes,
 *  and make `theme` the active one (default: the page's data-theme). Typed;
 *  a wrong string can no longer silently reset to Cardano. */
export const updateVuetifyTheme = (chain: string, theme: ResolvedTheme = pageTheme()) => {
  for (const name of ['dark', 'light'] as const) {
    const a = accentFor(chain, name);
    const colors = vuetify.theme.themes.value[name].colors;
    colors['primary'] = a.accent;
    colors['secondary'] = a.uiGradient2;
    colors['accent'] = a.uiGradient1;
  }
  if (vuetify.theme.global.name.value !== theme) void vuetify.theme.change(theme);
};

// Vuetify translation keys are language subtags; document language uses the
// full regional tag for screen readers, browser formatting and, for Japanese,
// the font and line-breaking rules in baseline.css.
watch(() => i18n.locale, (locale: string) => {
  const tag = getLocaleCode(locale);
  vuetify.locale.current.value = localeLanguage(locale);
  if (typeof document !== 'undefined') document.documentElement.lang = tag;
}, { immediate: true });

export default vuetify;
