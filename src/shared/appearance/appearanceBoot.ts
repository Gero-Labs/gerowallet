// Side-effect module: sets data-theme before Vue mounts so the first frame is right.
import { applyTheme, readAppearanceMirror, resolveAppearance, systemPrefersLight } from './appearance';

if (typeof document !== 'undefined') {
  applyTheme(resolveAppearance(readAppearanceMirror(), systemPrefersLight()));
}
