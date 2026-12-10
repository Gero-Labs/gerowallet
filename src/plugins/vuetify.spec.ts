import { describe, expect, it, vi } from 'vitest';

vi.mock('@/plugins/i18n', () => ({ default: { locale: 'us' }, getLocaleCode: () => 'en-US' }));

import vuetify, { updateVuetifyTheme } from './vuetify';

const colors = (name: 'dark' | 'light') => ({ ...vuetify.theme.themes.value[name].colors });

// Every dark color as it was before the light theme existed. Vuetify adds its own
// derived slots (on-*, *-darken-*), so only these keys are compared.
const DARK_STATIC = {
  success: '#47CD89',
  error: '#F97066',
  warning: '#FDB022',
  info: '#7AA7FF',
  background: '#000000',
  surface: '#0C0E12',
  'surface-bright': '#F7F8F9',
  'surface-light': '#12151B',
  contentBackground: '#000000',
  navigationDrawerBackground: '#000000',
  appBarBackground: '#0C0E12',
  cardBackground: '#0C0E12',
  raisedBackground: '#12151B',
  overlayBackground: '#1A1E26',
  textPrimary: '#F7F8F9',
  textSecondary: '#B8BCC4',
  textMuted: '#7A8088',
  geroTeal: '#00DFF3',
};
const DARK_CHAIN: Record<string, { primary: string; secondary: string; accent: string }> = {
  Cardano: { primary: '#33C7DD', secondary: '#00FAD5', accent: '#00DFF3' },
  Bitcoin: { primary: '#F7931A', secondary: '#FFB84D', accent: '#F7931A' },
  Midnight: { primary: '#A78BFA', secondary: '#7C3AED', accent: '#2E1065' },
  Solana: { primary: '#14F195', secondary: '#14F195', accent: '#C084FC' },
};

describe('vuetify themes', () => {
  it('keeps every dark color exactly as it was, for every chain', () => {
    for (const [chain, expected] of Object.entries(DARK_CHAIN)) {
      updateVuetifyTheme(chain, 'dark');
      expect(colors('dark')).toMatchObject({ ...DARK_STATIC, ...expected });
      expect(vuetify.theme.themes.value['dark'].dark).toBe(true);
    }
  });

  it('has a light theme built from the light tokens', () => {
    const light = vuetify.theme.themes.value['light'];
    expect(light.dark).toBe(false);
    expect(light.colors).toMatchObject({
      background: '#FFFFFF',
      surface: '#F6F8FA',
      'surface-light': '#EEF1F4',
      overlayBackground: '#E4E8EC',
      textPrimary: '#0F1A24',
      textSecondary: '#3C4955',
      textMuted: '#53606C',
      error: '#C4281C',
      success: '#12703F',
      warning: '#835600',
      info: '#1F55C0',
    });
  });

  it('writes the chain into both themes, the light accent into light', () => {
    updateVuetifyTheme('Bitcoin', 'dark');
    expect(colors('dark').primary).toBe('#F7931A');
    expect(colors('light').primary).toBe('#A64B06');
  });

  it('switches the active theme to the one given', async () => {
    updateVuetifyTheme('Cardano', 'light');
    await vi.waitFor(() => expect(vuetify.theme.global.name.value).toBe('light'));
    updateVuetifyTheme('Cardano', 'dark');
    await vi.waitFor(() => expect(vuetify.theme.global.name.value).toBe('dark'));
  });
});
