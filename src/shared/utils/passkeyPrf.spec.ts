import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ evaluate: vi.fn(), trackError: vi.fn() }));
vi.mock('@/shared/utils/webauthn-prf', () => ({ evaluatePrfForWallet: h.evaluate }));
vi.mock('@/services/usageCounters/trackError', () => ({ trackError: h.trackError }));

import { evaluateWalletPrf } from './passkeyPrf';
import webauthnPrfSource from './webauthn-prf.ts?raw';

const wallet = { id: 7, webAuthnCredentialId: 'cred' };

beforeEach(() => {
  h.evaluate.mockReset();
  h.trackError.mockReset();
});

describe('evaluateWalletPrf failure counter', () => {
  it('counts a failed PassKey by code only and rethrows the same error', async () => {
    const failure = new Error('PassKey PRF evaluation failed: no results');
    h.evaluate.mockRejectedValue(failure);
    await expect(evaluateWalletPrf(wallet)).rejects.toBe(failure);
    expect(h.trackError.mock.calls).toEqual([['passkey_failed']]);
  });

  // The exact text evaluatePrfForWallet throws for NotAllowedError / AbortError.
  it('does not count the owner cancelling the prompt', async () => {
    h.evaluate.mockRejectedValue(new Error('PassKey authentication was cancelled'));
    await expect(evaluateWalletPrf(wallet)).rejects.toThrow('cancelled');
    expect(h.trackError).not.toHaveBeenCalled();
  });

  it('matches the text evaluatePrfForWallet throws for a cancel', () => {
    expect(webauthnPrfSource).toContain("throw new PasskeyCancelledError('PassKey authentication was cancelled')");
  });

  it('counts nothing on success', async () => {
    const output = new ArrayBuffer(32);
    h.evaluate.mockResolvedValue(output);
    await expect(evaluateWalletPrf(wallet)).resolves.toBe(output);
    expect(h.trackError).not.toHaveBeenCalled();
  });
});
