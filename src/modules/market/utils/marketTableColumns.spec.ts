import { describe, expect, it } from 'vitest';
import { marketColumnAvailable } from './marketTableColumns';

const none = { rsiReady: false, flowsReady: false };
const both = { rsiReady: true, flowsReady: true };

describe('marketColumnAvailable', () => {
  it('hides API-backed columns until their route is ready', () => {
    expect(marketColumnAvailable('rsi1h', false, none)).toBe(false);
    expect(marketColumnAvailable('netFlowAda24h', false, none)).toBe(false);
    expect(marketColumnAvailable('rsi1h', false, { rsiReady: true, flowsReady: false })).toBe(true);
    expect(marketColumnAvailable('netFlowAda24h', false, { rsiReady: true, flowsReady: false })).toBe(false);
    expect(marketColumnAvailable('netFlowAda24h', false, { rsiReady: false, flowsReady: true })).toBe(true);
  });

  it('keeps market-only columns out of the holdings view', () => {
    expect(marketColumnAvailable('organicShare24h', true, both)).toBe(false);
    expect(marketColumnAvailable('rsi1h', true, both)).toBe(false);
    expect(marketColumnAvailable('netFlowAda24h', true, both)).toBe(false);
    expect(marketColumnAvailable('organicShare24h', false, none)).toBe(true);
  });

  it('leaves every other column to the user', () => {
    expect(marketColumnAvailable('mcap', true, none)).toBe(true);
    expect(marketColumnAvailable('change7d', false, none)).toBe(true);
  });
});
