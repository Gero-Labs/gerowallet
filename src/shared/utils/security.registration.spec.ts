// Settings > Wallet Lock & PassKey registers its passkey through registerWebAuthnCredential. Its
// WebAuthn user handle must be random: platform authenticators shared by every Chrome profile
// replace a stored passkey with the same RP and user handle, and wallet ids start at 1 everywhere.
import { describe, expect, it, vi } from 'vitest';
import { registerWebAuthnCredential } from './security';

describe('registerWebAuthnCredential', () => {
  it('gives every passkey a random user handle, never the wallet id', async () => {
    const create = vi.fn(async (_options: CredentialCreationOptions) => ({
      rawId: new Uint8Array(16).buffer,
      getClientExtensionResults: () => ({ prf: { enabled: true } }),
    }));
    vi.stubGlobal('window', { PublicKeyCredential: {}, location: { hostname: 'example.test' } });
    vi.stubGlobal('navigator', { credentials: { create } });
    try {
      await registerWebAuthnCredential('1', 'Wallet');
      await registerWebAuthnCredential('1', 'Wallet');
      const handles = create.mock.calls.map(([options]) => options.publicKey!.user.id as Uint8Array);
      expect(handles.map(h => h.byteLength)).toEqual([32, 32]);
      const hex = handles.map(h => Buffer.from(h).toString('hex'));
      expect(hex[0]).not.toBe(hex[1]);
      expect(hex).not.toContain(Buffer.from('1').toString('hex'));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
