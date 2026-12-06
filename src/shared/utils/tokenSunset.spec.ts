import { describe, it, expect } from 'vitest';
import { isWoundDown, parseTokenSunset, woundDownMessage } from './tokenSunset';

const row = { sunsetAt: '2026-12-31T23:59:00Z', notice: 'COTI is winding down DJED.', url: 'https://djed.xyz', woundDown: false };

describe('parseTokenSunset (issue 1780)', () => {
  it('reads the server\'s sunset', () => {
    expect(parseTokenSunset(row)).toEqual({ ...row, url: 'https://djed.xyz/' });
  });

  it('treats a missing, null or unusable sunset as no wind-down', () => {
    for (const raw of [undefined, null, 'x', {}, { ...row, sunsetAt: 'soon' }, { ...row, notice: '  ' }, { ...row, notice: 5 }]) {
      expect(parseTokenSunset(raw)).toBeNull();
    }
  });

  it('keeps only an https link, so a script or data URL never reaches the page', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'http://djed.xyz', 'not a url', 42, null]) {
      expect(parseTokenSunset({ ...row, url })?.url).toBeNull();
    }
  });

  it('caps the notice', () => {
    expect(parseTokenSunset({ ...row, notice: 'a'.repeat(2000) })?.notice).toHaveLength(500);
  });
});

describe('isWoundDown', () => {
  const sunset = parseTokenSunset(row);
  it('is over from the deadline, by the server\'s flag or the clock', () => {
    expect(isWoundDown(sunset, Date.parse('2026-12-31T23:58:59Z'))).toBe(false);
    expect(isWoundDown(sunset, Date.parse('2026-12-31T23:59:00Z'))).toBe(true);
    expect(isWoundDown(parseTokenSunset({ ...row, woundDown: true }), 0)).toBe(true);
    expect(isWoundDown(null)).toBe(false);
  });
});

describe('woundDownMessage', () => {
  it('gives the server\'s message only for TOKEN_WOUND_DOWN', () => {
    expect(woundDownMessage({ errorCode: 'TOKEN_WOUND_DOWN', message: 'Buying DJED is disabled.' })).toBe('Buying DJED is disabled.');
    expect(woundDownMessage({ errorCode: 'NO_ROUTE', message: 'x' })).toBeNull();
    expect(woundDownMessage({ errorCode: 'TOKEN_WOUND_DOWN' })).toBeNull();
    expect(woundDownMessage(undefined)).toBeNull();
  });
});
