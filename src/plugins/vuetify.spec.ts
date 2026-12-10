import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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

  it('has a light theme whose copied neutrals and semantics equal tokens.css', () => {
    // vuetify.ts repeats the light block's hex values; read the canonical file so
    // the two copies can never drift.
    const css = readFileSync(resolve(process.cwd(), 'src/shared/styles/tokens.css'), 'utf8');
    const block = css.match(/^:root\[data-theme='light'\]\s*\{([\s\S]*?)^\}/m)?.[1] ?? '';
    const tok = (name: string): string => {
      const m = block.match(new RegExp(`^\\s*--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`, 'm'));
      if (!m) throw new Error(`--${name} missing from the light block of tokens.css`);
      return m[1];
    };
    const light = vuetify.theme.themes.value['light'];
    expect(light.dark).toBe(false);
    expect(light.colors).toMatchObject({
      background: tok('g-canvas'),
      contentBackground: tok('g-canvas'),
      navigationDrawerBackground: tok('g-canvas'),
      surface: tok('g-surface'),
      appBarBackground: tok('g-surface'),
      cardBackground: tok('g-surface'),
      'surface-light': tok('g-raised'),
      raisedBackground: tok('g-raised'),
      overlayBackground: tok('g-overlay'),
      'surface-bright': tok('g-text-1'),
      textPrimary: tok('g-text-1'),
      textSecondary: tok('g-text-2'),
      textMuted: tok('g-text-3'),
      error: tok('g-error'),
      success: tok('g-success'),
      warning: tok('g-warning'),
      info: tok('g-info'),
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
