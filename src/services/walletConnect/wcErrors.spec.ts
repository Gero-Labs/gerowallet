import { describe, expect, it } from 'vitest';
import { WC_ERROR, WcError, classifyPairFailure, pairErrorKey, wcErrorCode } from './wcErrors';

describe('wcErrors', () => {
  it('keeps a WcError code through wcErrorCode', () => {
    expect(wcErrorCode(new WcError(WC_ERROR.NO_PROJECT_ID))).toBe('WC_NO_PROJECT_ID');
    expect(wcErrorCode(new WcError(WC_ERROR.INIT_FAILED))).toBe('WC_INIT_FAILED');
  });

  it('never passes on the text of any other error', () => {
    const leaky = new Error('pair() uri: wc:abc@2?relay-protocol=irn&symKey=deadbeef projectId=1234');
    expect(wcErrorCode(leaky)).toBe('WC_PAIR_FAILED');
    expect(wcErrorCode('wc:abc@2?symKey=deadbeef')).toBe('WC_PAIR_FAILED');
    expect(wcErrorCode(undefined)).toBe('WC_PAIR_FAILED');
  });

  it('classifies the SDK pair failures a user can act on', () => {
    expect(classifyPairFailure(new Error('Pairing already exists: abc. Please try again with a new connection URI.'))).toBe('WC_PAIR_USED');
    expect(classifyPairFailure(new Error('Expired. pair() URI has expired: 123'))).toBe('WC_PAIR_EXPIRED');
    expect(classifyPairFailure(new Error('Missing or invalid. pair() uri: wc:secret'))).toBe('WC_PAIR_FAILED');
    expect(classifyPairFailure(null)).toBe('WC_PAIR_FAILED');
  });

  it('maps every code, and the lock refusal, to an i18n key', () => {
    expect(pairErrorKey('locked')).toBe('walletConnect.unlockToPair');
    expect(pairErrorKey('WC_DISABLED')).toBe('walletConnect.error.disabled');
    expect(pairErrorKey('WC_NO_PROJECT_ID')).toBe('walletConnect.error.noProjectId');
    expect(pairErrorKey('WC_INIT_FAILED')).toBe('walletConnect.error.initFailed');
    expect(pairErrorKey('WC_PAIR_EXPIRED')).toBe('walletConnect.error.uriExpired');
    expect(pairErrorKey('WC_PAIR_USED')).toBe('walletConnect.error.uriUsed');
    expect(pairErrorKey('WC_PAIR_FAILED')).toBe('walletConnect.pairingFailed');
  });

  it('shows the generic failure for anything it does not know', () => {
    expect(pairErrorKey('Some raw SDK text with wc:secret')).toBe('walletConnect.pairingFailed');
    expect(pairErrorKey(undefined)).toBe('walletConnect.pairingFailed');
  });
});
