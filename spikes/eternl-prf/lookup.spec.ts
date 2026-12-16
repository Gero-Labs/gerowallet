import { afterEach, describe, expect, it, vi } from 'vitest';
import { explicitPrf } from '@/modules/welcome/eternl/registration';

const id = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const testCredential = btoa('public lookup fixture');
const scope = 'public-test';

afterEach(() => vi.unstubAllGlobals());

describe('offline lookup comparison', () => {
  it.each([
    ['browser defaults', false, false, false],
    ['transport hints only', true, false, false],
    ['explicit relying party only', false, true, true],
    ['both', true, true, true],
    ['unchanged default without hints', false, undefined, false],
    ['unchanged default with hints', true, undefined, true],
  ] as const)('%s', async (_, hints, explicit, expectId) => {
    // Stop at the WebAuthn boundary. No authenticator or wallet is accessed.
    const get = vi.fn(async (_options: CredentialRequestOptions) => {
      throw new Error('request captured');
    });
    vi.stubGlobal('location', { protocol: 'chrome-extension:', hostname: id });
    vi.stubGlobal('chrome', { runtime: { id } });
    vi.stubGlobal('navigator', { credentials: { get } });
    await expect(
      explicitPrf(
        {
          webAuthnCredentialId: testCredential,
          webAuthnTransports: hints ? ['internal'] : null,
        },
        scope,
        undefined,
        explicit
      )
    ).rejects.toThrow('request captured');

    expect(get).toHaveBeenCalledOnce();
    const request = get.mock.calls[0][0].publicKey!;
    if (expectId) expect(request.rpId).toBe(id);
    else expect(request).not.toHaveProperty('rpId');
    expect(request.allowCredentials).toHaveLength(1);
    const descriptor = request.allowCredentials![0];
    expect(descriptor.type).toBe('public-key');
    expect(new TextDecoder().decode(descriptor.id)).toBe('public lookup fixture');
    if (hints) expect(descriptor.transports).toEqual(['internal']);
    else expect(descriptor).not.toHaveProperty('transports');
    expect(request.userVerification).toBe('required');
    expect(request.challenge.byteLength).toBe(32);
    expect(request.extensions).toEqual({
      prf: { eval: { first: new TextEncoder().encode('gero-wallet-passkey-v1:' + scope) } },
    });
  });
});
