/**
 * Bid and ask colours of the Depth tab's chart (DepthChart). lightweight-charts draws on a canvas
 * and needs concrete colours, so the lines are read off the page: --g-perps-up for bids and
 * --g-error-bright for asks. In dark those are exactly the greens and reds the chart always drew;
 * in light they are the AA status colours the order book under the chart uses. Each area fades
 * from 30% to 2% of its line, as before.
 */

export interface DepthSideColors {
  lineColor: string;
  topColor: string;
  bottomColor: string;
}

export interface DepthSeriesColors {
  bid: DepthSideColors;
  ask: DepthSideColors;
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/i;

/** Red, green and blue of a '#rgb', '#rrggbb', 'rgb()' or 'rgba()' colour; null for anything else. */
export function rgbChannels(color: string): [number, number, number] | null {
  const value = color.trim();
  const hex = HEX.exec(value);
  if (hex) {
    const digits = hex[1].length === 3 ? hex[1].replace(/./g, d => d + d) : hex[1];
    return [0, 2, 4].map(i => parseInt(digits.slice(i, i + 2), 16)) as [number, number, number];
  }
  const rgb = RGB.exec(value);
  if (!rgb) return null;
  const channels = [rgb[1], rgb[2], rgb[3]].map(Number);
  return channels.every(c => c <= 255) ? (channels as [number, number, number]) : null;
}

/** One side of the chart: its line, and the area under it at 30% fading to 2% of that colour. */
export function depthSideColors(line: string): DepthSideColors {
  const rgb = rgbChannels(line);
  const fill = (alpha: number) => (rgb ? `rgba(${rgb.join(',')},${alpha})` : 'transparent');
  return { lineColor: line.trim(), topColor: fill(0.3), bottomColor: fill(0.02) };
}

/** Both sides, from the theme tokens in effect on `root` (the page's <html> by default). */
export function depthSeriesColors(root: Element = document.documentElement): DepthSeriesColors {
  const style = getComputedStyle(root);
  return {
    bid: depthSideColors(style.getPropertyValue('--g-perps-up')),
    ask: depthSideColors(style.getPropertyValue('--g-error-bright')),
  };
}
