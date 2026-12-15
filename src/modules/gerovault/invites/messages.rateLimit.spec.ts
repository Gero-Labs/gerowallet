// gero-sync allows 3 invitations a day from one device to one address; its 429 then says to retry in
// hours (live, 29 Nov: "Wait a few minutes" was wrong). A long wait names when it lifts and points at a
// link or QR; a short one keeps the plain line.
import { describe, expect, it } from 'vitest';
import { LONG_WAIT_MS, RATE_LIMITED_LATER_KEY, inviteProblemKey, inviteProblemMessage } from './messages';

const NOW = Date.UTC(2026, 10, 29, 6, 0, 0);

describe('inviteProblemMessage', () => {
  it('names the time a daily limit lifts', () => {
    const line = inviteProblemMessage({ code: 'RATE_LIMITED', details: { retryAfterMs: 3 * 3_600_000 } }, NOW);
    expect(line.key).toBe(RATE_LIMITED_LATER_KEY);
    expect(line.params?.['time']).toBe(new Date(NOW + 3 * 3_600_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  });

  it('keeps the plain line for a short wait, or none given', () => {
    expect(inviteProblemMessage({ code: 'RATE_LIMITED', details: { retryAfterMs: LONG_WAIT_MS - 1 } }, NOW)).toEqual({ key: inviteProblemKey('RATE_LIMITED') });
    expect(inviteProblemMessage({ code: 'RATE_LIMITED' }, NOW)).toEqual({ key: inviteProblemKey('RATE_LIMITED') });
  });

  it('leaves every other code to its own key', () => {
    expect(inviteProblemMessage({ code: 'EXPIRED', details: { retryAfterMs: 9e9 } }, NOW)).toEqual({ key: inviteProblemKey('EXPIRED') });
  });
});
