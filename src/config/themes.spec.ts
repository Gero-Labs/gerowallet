// Each chain's wallets get their own accent; Solana's is its purple -> green brand.
import { describe, expect, it } from 'vitest';
import { accentFor, candleColorsFor, chainAccents, chainKeyFor, chartPaletteFor, indicatorColorsFor, legacyPaletteFor, themes, type ChainKey } from './themes';

const lin = (c: number) => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// Today's dark palette, pinned: the light theme must not move a single dark value.
const DARK: Record<ChainKey, { accent: string; gradient1: string; gradient2: string; onGrad?: string }> = {
  cardano: { accent: '#33C7DD', gradient1: '#00DFF3', gradient2: '#00FAD5' },
  bitcoin: { accent: '#F7931A', gradient1: '#F7931A', gradient2: '#FFB84D' },
  midnight: { accent: '#A78BFA', gradient1: '#2E1065', gradient2: '#7C3AED', onGrad: '#FFFFFF' },
  solana: { accent: '#14F195', gradient1: '#C084FC', gradient2: '#14F195' },
};
const CHAINS = Object.keys(DARK) as ChainKey[];

describe('chain accents', () => {
  it('maps each wallet chain to its own palette, Cardano for anything else', () => {
    expect(chainKeyFor('Solana')).toBe('solana');
    expect(chainKeyFor('Bitcoin')).toBe('bitcoin');
    expect(chainKeyFor('Midnight')).toBe('midnight');
    expect(chainKeyFor('Cardano')).toBe('cardano');
    expect(chainKeyFor(undefined)).toBe('cardano');
  });

  it('gives Solana the brand green and a purple -> green gradient', () => {
    expect(chainAccents.solana).toMatchObject({ accent: '#14F195', gradient1: '#C084FC', gradient2: '#14F195' });
    expect(themes.solana.primary).toBe('#14F195');
  });

  it('keeps every dark value exactly as it was', () => {
    for (const key of CHAINS) {
      const { light: _light, ...dark } = chainAccents[key];
      expect(dark).toEqual(DARK[key]);
    }
  });

  it('gives each chain its light accent', () => {
    expect(chainAccents.cardano.light.accent).toBe('#0B7285');
    expect(chainAccents.bitcoin.light.accent).toBe('#A64B06');
    expect(chainAccents.midnight.light.accent).toBe('#6D28D9');
    expect(chainAccents.solana.light.accent).toBe('#047857');
  });

  // Light canvas, surface, raised and overlay (tokens.css light block; the
  // contrast gate reads them from the file itself).
  const LIGHT_SURFACES = ['#FFFFFF', '#F6F8FA', '#EEF1F4', '#E8ECEF'];

  it('holds the light accent to 4.5:1 and the UI gradient stops to 3:1 on every light surface', () => {
    for (const key of CHAINS) {
      const { accent, gradient1, gradient2 } = chainAccents[key].light;
      for (const bg of LIGHT_SURFACES) {
        expect(contrast(accent, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(gradient1, bg)).toBeGreaterThanOrEqual(3);
        expect(contrast(gradient2, bg)).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe('accentFor', () => {
  it('answers the dark palette unchanged, with the UI gradient equal to the CTA gradient', () => {
    for (const key of CHAINS) {
      const d = DARK[key];
      expect(accentFor(key, 'dark')).toEqual({
        accent: d.accent,
        gradient1: d.gradient1,
        gradient2: d.gradient2,
        uiGradient1: d.gradient1,
        uiGradient2: d.gradient2,
        onGrad: d.onGrad,
      });
    }
  });

  it('keeps the CTA gradient in light and swaps the accent and the UI stops', () => {
    for (const key of CHAINS) {
      const a = accentFor(key, 'light');
      expect(a.gradient1).toBe(DARK[key].gradient1);
      expect(a.gradient2).toBe(DARK[key].gradient2);
      expect(a.accent).toBe(chainAccents[key].light.accent);
      expect(a.uiGradient1).toBe(chainAccents[key].light.gradient1);
      expect(a.uiGradient2).toBe(chainAccents[key].light.gradient2);
      expect(a.onGrad).toBe(DARK[key].onGrad);
    }
  });

  it('takes a wallet chain name as well as a key', () => {
    expect(accentFor('Bitcoin', 'light').accent).toBe('#A64B06');
    expect(accentFor(undefined, 'dark').accent).toBe('#33C7DD');
  });
});

describe('legacyPaletteFor', () => {
  it('is the legacy themes object in dark', () => {
    for (const key of CHAINS) expect(legacyPaletteFor(key, 'dark')).toEqual(themes[key]);
  });

  it('points every slot at the light accent or UI stops in light', () => {
    const p = legacyPaletteFor('cardano', 'light');
    expect(p.primary).toBe('#0B7285');
    expect(p.gradient1).toBe(chainAccents.cardano.light.gradient1);
    expect(p.secondary).toBe(chainAccents.cardano.light.gradient2);
  });
});

describe('Technical chart colors', () => {
  it.each(['dark', 'light'] as const)('keeps %s candles, wicks and indicator lines visible on the chart', theme => {
    const colors = candleColorsFor(theme);
    expect(colors.wickUpColor).toBe(colors.upColor);
    expect(colors.wickDownColor).toBe(colors.downColor);
    const surface = theme === 'light' ? '#F6F8FA' : '#0C0E12';
    for (const color of [colors.upColor, colors.downColor, ...Object.values(indicatorColorsFor(theme))]) {
      expect(contrast(color, surface)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('chartPaletteFor', () => {
  it('draws dark charts with exactly the colors they had', () => {
    expect(chartPaletteFor('Bitcoin', 'dark')).toEqual({
      line: '#F7931A',
      topFill: 'rgba(247, 147, 26, 0.3)',
      bottomFill: 'rgba(247, 147, 26, 0)',
      text: 'rgba(255, 255, 255, 0.5)',
      scaleText: 'rgba(255, 255, 255, 0.35)',
      crosshair: 'rgba(255, 255, 255, 0.15)',
      labelBackground: 'rgba(30, 34, 45, 0.9)',
    });
  });

  it('draws light charts in the light accent with ink text', () => {
    const p = chartPaletteFor('Bitcoin', 'light');
    expect(p.line).toBe('#A64B06');
    expect(p.topFill).toBe('rgba(166, 75, 6, 0.3)');
    expect(p.text).not.toContain('255, 255, 255');
    expect(p.scaleText).not.toContain('255, 255, 255');
    expect(p.crosshair).not.toContain('255, 255, 255');
  });
});
