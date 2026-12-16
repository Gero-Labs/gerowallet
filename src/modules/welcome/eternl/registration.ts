// A separate random WebAuthn user handle prevents collision with an existing
// Gero credential. The PRF input still uses the assigned DB wallet id.
import { arrayBufferToBase64 } from '@/shared/utils/security';
import { allowCredentialFor, readTransports } from '@/shared/utils/webauthn-prf';

type Device = { webAuthnCredentialId: string; webAuthnTransports?: AuthenticatorTransport[] | null };
const enc = new TextEncoder();
const challenge = () => crypto.getRandomValues(new Uint8Array(32));
function rp() {
  if (location.protocol !== 'chrome-extension:' || chrome.runtime.id !== location.hostname) throw Error();
  return chrome.runtime.id;
}
// Chrome scopes extension passkeys to the full serialized origin. Check the
// authenticator data on both ceremonies, without logging it or its hash.
export async function checkOrigin(bytes: ArrayBuffer) {
  const data = new Uint8Array(bytes);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode('chrome-extension://' + rp())));
  if (data.length < 37 || !hash.every((v, i) => v === data[i]) || (data[32] & 5) !== 5) throw Error();
}
export async function createImportPasskey(
  wallet: string,
  usb: boolean | null,
  gero: boolean,
  signal?: AbortSignal,
  label = 'Gero offline test only'
) {
  const credential = (await navigator.credentials.create({
    ...(signal && { signal }),
    publicKey: {
      challenge: challenge(),
      rp: { name: gero ? 'Gero Dashboard' : 'Gero offline test only', id: rp() },
      // Gero normally uses the numeric wallet ID for both the user handle and
      // the PRF salt. A new browser profile still shares Windows Hello. Never
      // register a numeric user handle under the real RP in this experiment.
      user: {
        id: enc.encode('gero-qa-' + crypto.randomUUID()),
        name: label,
        displayName: label,
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: {
        // Chrome must be able to find the Windows credential on a new launch.
        residentKey: usb === true ? 'preferred' : 'required',
        requireResidentKey: usb !== true,
        userVerification: 'required',
        ...(usb !== null && { authenticatorAttachment: usb ? 'cross-platform' : 'platform' }),
      },
      timeout: 60000,
      attestation: 'none',
      // Match the PRF input requested by Gero at registration. A later
      // get() must prove this result is available again before password entry.
      extensions: { credProps: true, prf: { eval: { first: enc.encode('gero-wallet-passkey-v1:' + wallet) } } },
    },
  })) as PublicKeyCredential;
  if (!credential) throw Error('Device unavailable');
  const extensions = credential.getClientExtensionResults();
  const prf = extensions.prf;
  const first = prf?.results?.first;
  const returned = first?.byteLength === 32;
  if (first) {
    const bytes = ArrayBuffer.isView(first)
      ? new Uint8Array(first.buffer, first.byteOffset, first.byteLength)
      : new Uint8Array(first);
    bytes.fill(0);
  }
  const registration = credential.response as AuthenticatorAttestationResponse;
  const device: Device = {
    webAuthnCredentialId: arrayBufferToBase64(credential.rawId),
    webAuthnTransports: readTransports(credential),
  };
  return {
    device,
    authData: registration.getAuthenticatorData(),
    enabled: prf?.enabled === true || returned,
    resident: extensions.credProps?.rk,
  };
}

export async function explicitPrf(
  device: Device,
  wallet: string,
  signal?: AbortSignal,
  // The isolated comparison varies this independently of the transport hints.
  explicitRoute = !!device.webAuthnTransports?.length
) {
  // A retry can omit transport hints. Keep the allow-list pinned to the
  // one enrolled credential and check its ID, RP hash and UV after get().
  // Chromium's default RP for an extension is its extension origin.
  const extensionId = rp();
  const credential = (await navigator.credentials.get({
    ...(signal && { signal }),
    publicKey: {
      challenge: challenge(),
      ...(explicitRoute && { rpId: extensionId }),
      userVerification: 'required',
      timeout: 60000,
      allowCredentials: [allowCredentialFor(device.webAuthnCredentialId, device.webAuthnTransports)],
      extensions: { prf: { eval: { first: enc.encode('gero-wallet-passkey-v1:' + wallet) } } },
    },
  })) as PublicKeyCredential;
  if (!credential) throw new Error('missing-credential');
  const result = credential.getClientExtensionResults().prf?.results?.first;
  if (!result) throw new Error('no-prf');
  const bytes = ArrayBuffer.isView(result)
    ? new Uint8Array(result.buffer, result.byteOffset, result.byteLength)
    : new Uint8Array(result);
  try {
    await checkOrigin((credential.response as AuthenticatorAssertionResponse).authenticatorData);
    if (arrayBufferToBase64(credential.rawId) !== device.webAuthnCredentialId || bytes.length !== 32)
      throw new Error('mismatch');
    return bytes.slice().buffer;
  } finally {
    bytes.fill(0);
  }
}
