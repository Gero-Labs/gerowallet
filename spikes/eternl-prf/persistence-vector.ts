// Isolated storage round trip only, on one pinned public Preview fixture.
// No WebAuthn ceremony. This public vector cannot protect any real data.
export {
  allowCredentialFor,
  readTransports,
  encryptPrivateKeyWithPrf,
  decryptPrivateKeyWithPrf,
  getPrfSupportMode,
} from '../../src/shared/utils/webauthn-prf';

const fixtureId = btoa('public storage round trip');

export async function evaluatePrfForWallet(id: string, walletId: string) {
  if (id !== fixtureId || walletId !== '1') throw Error('Unexpected fixture');
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode('public Preview test vector ' + walletId));
}
export async function registerWebAuthnCredentialWithPrf(walletId: string) {
  return {
    credentialId: fixtureId,
    prfEnabled: true,
    prfOutput: await evaluatePrfForWallet(fixtureId, walletId),
    transports: null,
  };
}
