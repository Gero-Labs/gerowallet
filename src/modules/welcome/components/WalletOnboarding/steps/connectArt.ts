import connectLedgerSvgRaw from '@/assets/svg/connect_ledger.svg?raw';
import connectTrezorSvgRaw from '@/assets/svg/connect_trezor.svg?raw';
import connectKeystoneSvgRaw from '@/assets/svg/connect_keystone.svg?raw';

// The hardware "connect" art, as markup to draw inline. Its one teal (the cable
// and its plugs) becomes currentColor, so the page can paint it with the chain
// accent; everything else keeps its colors. Bundled files only, never outside input.
const CABLE_TEAL = /#2f9cac/gi;

export const connectLedgerArt = connectLedgerSvgRaw.replace(CABLE_TEAL, 'currentColor');
export const connectTrezorArt = connectTrezorSvgRaw.replace(CABLE_TEAL, 'currentColor');

// The Keystone art styles itself with a <style> block on generic class names (cls-1 …) and
// carries generic ids (Layer_1, clippath). Inline, both are the whole page's, so they get
// names of their own.
export const connectKeystoneArt = connectKeystoneSvgRaw
  .replace(/\bcls-(\d+)\b/g, 'connect-keystone-art-$1')
  .replace(/\bid="Layer_1"\s*/, '')
  .replace(/\bclippath\b/g, 'connect-keystone-art-clip')
  .replace(CABLE_TEAL, 'currentColor');
