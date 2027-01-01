import { describe, it, expect } from 'vitest';
import { signRequestFailureKey } from './signRequestFailure';
import us from '@/plugins/i18n/us';

describe('signRequestFailureKey: the text for a remote signing request that got no approval', () => {
  it('names a request this browser could not send, so the other device is not blamed', () => {
    expect(signRequestFailureKey('needs_proof')).toBe('crossDevice.requestNeedsProof');
    expect(signRequestFailureKey('not_registered')).toBe('crossDevice.requestNotRegistered');
  });

  it('keeps the two texts there were before', () => {
    expect(signRequestFailureKey('expired')).toBe('crossDevice.requestExpired');
    expect(signRequestFailureKey('rejected by user')).toBe('crossDevice.requestRejected');
    expect(signRequestFailureKey(undefined)).toBe('crossDevice.requestRejected');
    // A wake that never brought the phone back still reads as rejected, as before.
    expect(signRequestFailureKey('wake_timeout')).toBe('crossDevice.requestRejected');
  });

  it('every key it can return has an English text', () => {
    const texts = us as Record<string, unknown>;
    for (const reason of ['needs_proof', 'not_registered', 'expired', 'other']) {
      expect(typeof texts[signRequestFailureKey(reason)], signRequestFailureKey(reason)).toBe('string');
    }
  });
});
