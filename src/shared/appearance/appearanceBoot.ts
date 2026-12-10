// Side-effect module: sets data-theme before Vue mounts. The first frame is set earlier by the blocking head script src/boot/theme-boot.js; this second, idempotent write covers a page that lacks it (tests, the dev web harness).
import { applyTheme, readAppearanceMirror, resolveAppearance, systemPrefersLight } from './appearance';

if (typeof document !== 'undefined') {
  applyTheme(resolveAppearance(readAppearanceMirror(), systemPrefersLight()));
}
