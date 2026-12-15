import { effectScope, readonly, ref, watch } from 'vue';
import { geroStore } from '@/stores/geroStore';
import {
  applyTheme,
  currentTheme,
  parseAppearance,
  readAppearanceMirror,
  resolveAppearance,
  systemPrefersLight,
  writeAppearanceMirror,
  type AppearanceMode,
  type ResolvedTheme,
} from './appearance';

// Start from what the boot script already put on the page (dark when there is no
// DOM), so a first reader never sees a dark default on a light page.
const hasDom = typeof document !== 'undefined';
const modeRef = ref<AppearanceMode>(hasDom ? readAppearanceMirror() : 'dark');
const themeRef = ref<ResolvedTheme>(hasDom ? currentTheme() : 'dark');

export const appearanceMode = readonly(modeRef);
export const resolvedTheme = readonly(themeRef);

let started = false;

function apply(mode: AppearanceMode): void {
  const theme = resolveAppearance(mode, systemPrefersLight());
  modeRef.value = mode;
  themeRef.value = theme;
  applyTheme(theme);
  writeAppearanceMirror(mode);
}

/**
 * Keeps `data-theme` and the localStorage mirror in step with the stored
 * appearance (`geroStore.config.appearance`, delivered to every page by gero-db's
 * config live query) and, for 'system', with the OS colour scheme.
 *
 * Called once per page. The watcher lives in a DETACHED effectScope, as in
 * useChainAccent, so a caller unmounting never disposes it. Until gero-db has
 * answered (`appearance === undefined`) the theme the boot script set stays.
 */
export function startAppearanceSync(): void {
  if (started || typeof document === 'undefined') return;
  started = true;
  modeRef.value = readAppearanceMirror();
  themeRef.value = currentTheme();

  const scope = effectScope(true);
  scope.run(() => {
    watch(
      () => geroStore.config?.appearance,
      (stored) => {
        if (stored === undefined) return;
        apply(parseAppearance(stored));
      },
      { immediate: true },
    );
  });

  // Never removed: the listener lives as long as the page.
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
      const stored = geroStore.config?.appearance;
      if (stored === undefined) return;
      const mode = parseAppearance(stored);
      if (mode === 'system') apply(mode);
    });
  }
}
