// Chain accent palettes: a chain switch changes ONLY these slots.
// Surfaces, text tones and semantic colors live in tokens.css and never
// change per chain.
import type { ResolvedTheme } from '@/shared/appearance/appearance';

export type ChainKey = 'cardano' | 'bitcoin' | 'midnight' | 'solana';

/** A chain's colors on the light theme. The CTA keeps the chain's own gradient
 *  (and its on-grad text); only the flat accent and the gradient's UI parts
 *  (active nav indicator, chain dot, header hairline) get darker stops. */
export interface ChainAccentLight {
  /** Flat accent on light surfaces: AA-normal (4.5:1) on every one of them. */
  accent: string;
  /** UI-part gradient stops (--g-grad-ui-1/2): each at least 3:1 on every light surface. */
  gradient1: string;
  gradient2: string;
  /** On-gradient text in light. Omit to keep the chain's dark onGrad. */
  onGrad?: string;
}

export interface ChainAccent {
  /** Flat accent: links, icons, active tab text, focus ring */
  accent: string;
  /** Gradient stops: primary CTA, active nav indicator, chain dot, header hairline */
  gradient1: string;
  gradient2: string;
  /** Text/icon color ON the gradient CTA. Omit to inherit the global
   *  --g-on-grad (#06181B). Midnight overrides it to bright white because its
   *  CTA gradient is dark (black -> purple), not light. */
  onGrad?: string;
  /** Light-theme accent and UI gradient stops. Each entry keeps its dark fields
   *  first and `light` last: scripts/design/contrast.mjs parses both. */
  light: ChainAccentLight;
}

export const chainAccents: Record<ChainKey, ChainAccent> = {
  cardano: {
    accent: '#33C7DD', gradient1: '#00DFF3', gradient2: '#00FAD5',
    light: { accent: '#0B7285', gradient1: '#0891B2', gradient2: '#0D9488' },
  },
  bitcoin: {
    accent: '#F7931A', gradient1: '#F7931A', gradient2: '#FFB84D',
    light: { accent: '#A64B06', gradient1: '#C2410C', gradient2: '#B45309' },
  },
  // Midnight: black-and-white base with a moonlit-purple accent. Bright violet
  // for flat use (icons/links/active); a DARK black->purple gradient for CTAs
  // with BRIGHT WHITE text (onGrad) — never a light button with dark text.
  midnight: {
    accent: '#A78BFA', gradient1: '#2E1065', gradient2: '#7C3AED', onGrad: '#FFFFFF',
    light: { accent: '#6D28D9', gradient1: '#4C1D95', gradient2: '#7C3AED' },
  },
  // Solana: its purple -> green brand gradient, lightened at the purple end so the
  // default dark CTA text stays readable on both stops; flat accent is the brand green.
  solana: {
    accent: '#14F195', gradient1: '#C084FC', gradient2: '#14F195',
    light: { accent: '#047857', gradient1: '#9333EA', gradient2: '#059669' },
  },
};

/** Blockchain display-string -> ChainKey (walletStore.loggedWallet.chain values) */
export function chainKeyFor(chain: string | undefined | null): ChainKey {
  switch (chain) {
    case 'Bitcoin':
      return 'bitcoin';
    case 'Midnight':
      return 'midnight';
    case 'Solana':
      return 'solana';
    default:
      return 'cardano';
  }
}

const CHAIN_KEYS: readonly string[] = ['cardano', 'bitcoin', 'midnight', 'solana'];
const keyOf = (chain: ChainKey | string | undefined | null): ChainKey =>
  CHAIN_KEYS.includes(chain as string) ? (chain as ChainKey) : chainKeyFor(chain);

/** A chain's colors resolved for one theme. */
export interface ThemedAccent {
  /** --g-accent */
  accent: string;
  /** --g-grad-1/2: the CTA gradient, the chain's own in both themes */
  gradient1: string;
  gradient2: string;
  /** --g-grad-ui-1/2: the gradient's UI parts; equal to the CTA stops in dark */
  uiGradient1: string;
  uiGradient2: string;
  /** --g-on-grad override, undefined to inherit the token */
  onGrad: string | undefined;
}

/** The colors a chain shows in `theme`. Takes a ChainKey or a wallet chain name. */
export function accentFor(chain: ChainKey | string | undefined | null, theme: ResolvedTheme): ThemedAccent {
  const a = chainAccents[keyOf(chain)];
  if (theme === 'light') {
    return {
      accent: a.light.accent,
      gradient1: a.gradient1,
      gradient2: a.gradient2,
      uiGradient1: a.light.gradient1,
      uiGradient2: a.light.gradient2,
      onGrad: a.light.onGrad ?? a.onGrad,
    };
  }
  return {
    accent: a.accent,
    gradient1: a.gradient1,
    gradient2: a.gradient2,
    uiGradient1: a.gradient1,
    uiGradient2: a.gradient2,
    onGrad: a.onGrad,
  };
}

/** Canvas series need concrete colors, including when a chart requests a theme
 * different from the page. Match --g-perps-up and --g-error-bright. */
export function candleColorsFor(theme: ResolvedTheme) {
  const upColor = theme === 'light' ? '#12703F' : '#26FAB0';
  const downColor = theme === 'light' ? '#C4281C' : '#FF5252';
  return { upColor, downColor, wickUpColor: upColor, wickDownColor: downColor };
}

/** Keep indicator hues distinct on both chart backgrounds. */
export function indicatorColorsFor(theme: ResolvedTheme) {
  return theme === 'light'
    ? { sma: '#935B00', ema: '#8340AB', bands: '#557EAE', rsi: '#A320BA', macd: '#1F55C0', signal: '#B54A00' }
    : { sma: '#FFC107', ema: '#AB47BC', bands: '#1A6CA8', rsi: '#E040FB', macd: '#2196F3', signal: '#FF9800' };
}

/** Colors for the lightweight-charts price charts. Dark values are the ones the
 *  charts always drew; light swaps white ink for the light text tones. */
export interface ChartPalette {
  line: string;
  topFill: string;
  bottomFill: string;
  /** Chart-wide text (time axis) */
  text: string;
  /** Price-scale labels */
  scaleText: string;
  crosshair: string;
  labelBackground: string;
}

export function chartPaletteFor(chain: ChainKey | string | undefined | null, theme: ResolvedTheme): ChartPalette {
  const hex = accentFor(chain, theme).accent;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const fills = { line: hex, topFill: `rgba(${r}, ${g}, ${b}, 0.3)`, bottomFill: `rgba(${r}, ${g}, ${b}, 0)` };
  if (theme === 'light') {
    // --g-text-2 / --g-text-3 of the light block; ink hairline for the crosshair.
    return {
      ...fills,
      text: '#3C4955',
      scaleText: '#53606C',
      crosshair: 'rgba(15, 26, 36, 0.18)',
      labelBackground: 'rgba(15, 26, 36, 0.9)',
    };
  }
  return {
    ...fills,
    text: 'rgba(255, 255, 255, 0.5)',
    scaleText: 'rgba(255, 255, 255, 0.35)',
    crosshair: 'rgba(255, 255, 255, 0.15)',
    labelBackground: 'rgba(30, 34, 45, 0.9)',
  };
}

// ---- Legacy shape kept for the transition (consumers: useChainContext
// themeColors bindings). Values re-pointed to the accent system so every
// consumer converges on the same colors. Sweeps replace `themes.X.primary`
// reads with `var(--g-accent)`; delete this block when
// `rg "from '@/config/themes'"` shows only vuetify.ts + useChainAccent.ts remaining.
const legacy = (a: { accent: string; gradient1: string; gradient2: string }) => ({
  primary: a.accent,
  secondary: a.gradient2,
  accent: a.accent,
  light: a.gradient1,
  dark: a.accent,
  darker: a.accent,
  muted: a.accent,
  bright: a.gradient1,
  gradient1: a.gradient1,
  gradient2: a.gradient2,
});

export type LegacyPalette = ReturnType<typeof legacy>;

export const themes: Record<ChainKey, LegacyPalette> = {
  cardano: legacy(chainAccents.cardano),
  bitcoin: legacy(chainAccents.bitcoin),
  midnight: legacy(chainAccents.midnight),
  solana: legacy(chainAccents.solana),
};

/** The legacy palette for `theme`. Its slots are flat colors on surfaces, so in
 *  light they take the light accent and the UI gradient stops. */
export function legacyPaletteFor(chain: ChainKey | string | undefined | null, theme: ResolvedTheme): LegacyPalette {
  const key = keyOf(chain);
  return theme === 'light' ? legacy(chainAccents[key].light) : themes[key];
}
