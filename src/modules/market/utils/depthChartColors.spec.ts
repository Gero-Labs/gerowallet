import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { depthSeriesColors, depthSideColors, rgbChannels } from './depthChartColors';

// The depth chart's bid and ask colours come from theme tokens. Dark must draw exactly what the
// chart drew before (the two literals below); light takes the status colours of the light block.
const tokens = readFileSync(join(__dirname, '../../../shared/styles/tokens.css'), 'utf8');
const block = (selector: string): string => {
  const at = tokens.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return tokens.slice(at, tokens.indexOf('\n}', at));
};
const valueIn = (text: string, name: string): string | undefined =>
  (text.match(new RegExp(`^\\s*${name}:\\s*([^;]+);`, 'm')) || [])[1]?.trim();

describe('depth chart colours', () => {
  it('reads tokens whose dark values are the literals the chart always drew', () => {
    const dark = block(':root');
    expect(valueIn(dark, '--g-perps-up')).toBe('#26FAB0');
    expect(valueIn(dark, '--g-error-bright')).toBe('#FF5252');
    // Light: the status colours the order book table under the chart uses.
    const light = block(":root[data-theme='light']");
    expect(valueIn(light, '--g-perps-up')).toBe('var(--g-success)');
    expect(valueIn(light, '--g-error-bright')).toBe('var(--g-error)');
  });

  it('draws dark exactly as before: the line, then 30% and 2% fills of it', () => {
    expect(depthSideColors('#26FAB0')).toEqual({
      lineColor: '#26FAB0', topColor: 'rgba(38,250,176,0.3)', bottomColor: 'rgba(38,250,176,0.02)',
    });
    expect(depthSideColors('#FF5252')).toEqual({
      lineColor: '#FF5252', topColor: 'rgba(255,82,82,0.3)', bottomColor: 'rgba(255,82,82,0.02)',
    });
  });

  it('fills the light lines with their own colour', () => {
    expect(depthSideColors(' #12703F')).toEqual({
      lineColor: '#12703F', topColor: 'rgba(18,112,63,0.3)', bottomColor: 'rgba(18,112,63,0.02)',
    });
  });

  it('parses short hex and rgb() tokens, and nothing else', () => {
    expect(rgbChannels('#fa0')).toEqual([255, 170, 0]);
    expect(rgbChannels('rgb(196, 40, 28)')).toEqual([196, 40, 28]);
    expect(rgbChannels('rgba(196,40,28,0.5)')).toEqual([196, 40, 28]);
    expect(rgbChannels('rgb(300, 0, 0)')).toBeNull();
    expect(rgbChannels('var(--g-success)')).toBeNull();
    expect(rgbChannels('')).toBeNull();
  });

  it('leaves the area clear when a token cannot be read', () => {
    expect(depthSideColors('')).toEqual({ lineColor: '', topColor: 'transparent', bottomColor: 'transparent' });
  });

  it('reads both sides from the element it is given', () => {
    const root = document.createElement('div');
    root.style.setProperty('--g-perps-up', '#12703F');
    root.style.setProperty('--g-error-bright', '#C4281C');
    document.body.appendChild(root);
    const colors = depthSeriesColors(root);
    expect(colors.bid.lineColor).toBe('#12703F');
    expect(colors.ask).toEqual({
      lineColor: '#C4281C', topColor: 'rgba(196,40,28,0.3)', bottomColor: 'rgba(196,40,28,0.02)',
    });
    root.remove();
  });
});
