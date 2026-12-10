export type AppearanceMode = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

/** localStorage mirror of the stored mode, read synchronously by src/boot/theme-boot.js before the first frame. */
export const APPEARANCE_MIRROR_KEY = 'gero.appearance.v1';

const MODES: readonly AppearanceMode[] = ['dark', 'light', 'system'];

export function parseAppearance(value: unknown): AppearanceMode {
  return MODES.includes(value as AppearanceMode) ? (value as AppearanceMode) : 'dark';
}

export function resolveAppearance(mode: AppearanceMode, prefersLight: boolean): ResolvedTheme {
  if (mode === 'system') return prefersLight ? 'light' : 'dark';
  return mode;
}

function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

export function readAppearanceMirror(storage: Storage | undefined = defaultStorage()): AppearanceMode {
  try {
    return parseAppearance(storage?.getItem(APPEARANCE_MIRROR_KEY));
  } catch {
    return 'dark';
  }
}

export function writeAppearanceMirror(
  mode: AppearanceMode,
  storage: Storage | undefined = defaultStorage(),
): void {
  try {
    storage?.setItem(APPEARANCE_MIRROR_KEY, mode);
  } catch {
    // Quota or security errors: the mirror only speeds up first paint.
  }
}

export function systemPrefersLight(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: light)').matches;
}

function defaultRoot(): HTMLElement {
  return document.documentElement;
}

export function applyTheme(theme: ResolvedTheme, root: HTMLElement = defaultRoot()): void {
  if (root.dataset['theme'] === theme) return;
  root.dataset['theme'] = theme;
}

export function currentTheme(root: HTMLElement = defaultRoot()): ResolvedTheme {
  return root.dataset['theme'] === 'light' ? 'light' : 'dark';
}
