import connectLedgerSvgRaw from '@/assets/svg/connect_ledger.svg?raw';
import connectTrezorSvgRaw from '@/assets/svg/connect_trezor.svg?raw';

// The hardware "connect" art, as markup to draw inline. Its one teal (the cable
// and its plugs) becomes currentColor, so the page can paint it with the chain
// accent; everything else keeps its colors. Bundled files only, never outside input.
const CABLE_TEAL = /#2f9cac/gi;

export const connectLedgerArt = connectLedgerSvgRaw.replace(CABLE_TEAL, 'currentColor');
export const connectTrezorArt = connectTrezorSvgRaw.replace(CABLE_TEAL, 'currentColor');
