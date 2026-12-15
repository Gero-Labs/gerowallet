// Sets <html data-theme> before the first frame. Loaded as a plain, blocking,
// same-origin <script src="/boot/theme-boot.js"> at the top of <head> in every
// wallet UI page, so the theme is set before the stylesheets apply and before
// the deferred module entry runs. (appearanceBoot.ts writes the same value again
// once the module loads; appearance.ts keeps it in step afterwards.)
//
// Mirrors appearance.ts: the localStorage mirror 'gero.appearance.v1' holds
// 'dark' | 'light' | 'system'; anything else, or a storage error, is dark. Only
// 'dark' or 'light' is ever written. Held to resolveAppearance(parseAppearance())
// by src/shared/appearance/themeBoot.spec.ts. No inline script: the MV3 CSP
// allows only 'self'.
(function () {
  var theme = 'dark';
  try {
    var mode = window.localStorage.getItem('gero.appearance.v1');
    if (mode === 'light') {
      theme = 'light';
    } else if (
      mode === 'system' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: light)').matches === true
    ) {
      theme = 'light';
    }
  } catch (e) {
    theme = 'dark';
  }
  document.documentElement.setAttribute('data-theme', theme);
})();
