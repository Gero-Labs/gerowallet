import { Buffer } from 'buffer';
import { debugLog, debugWarn } from '@/utils/debug';
import { arrayBufferToBase64, base64ToArrayBuffer } from '@/shared/utils/security';

/**
 * TypeScript interfaces for WebAuthn PRF extension results
 */
interface PrfValues {
  first?: BufferSource;
  second?: BufferSource;
}

export interface PrfExtensionResults {
  enabled?: boolean;
  results?: PrfValues;
}

/**
 * Thrown when the browser/authenticator cannot create a PRF-capable PassKey —
 * either registration fails outright (e.g. Brave, older platform authenticators
 * that surface a "you may need a more recent device" WebAuthn error) or it
 * succeeds without enabling the PRF extension. Callers should treat this as
 * "PassKey wallets are unavailable here" and steer the user to a password
 * wallet, rather than showing the raw browser error. Distinct from a user
 * cancellation (NotAllowedError), which is not an error condition.
 */
export class PrfUnsupportedError extends Error {
  constructor(message = 'PassKey wallets are not supported in this browser or on this device') {
    super(message);
    this.name = 'PrfUnsupportedError';
  }
}

/** The user dismissed the browser's passkey creation prompt. The message keeps the word callers match. */
export class PasskeyCancelledError extends Error {
  constructor(message = 'PassKey registration was cancelled') {
    super(message);
    this.name = 'PasskeyCancelledError';
  }
}

/**
 * WebAuthn PRF (Pseudo-Random Function) Extension Utilities
 *
 * This module provides secure passkey-based password encryption using the WebAuthn PRF extension.
 * PRF allows deriving cryptographic secrets directly from authenticator hardware (TPM, Secure Enclave),
 * eliminating the need to store a master key in localStorage.
 *
 * Security Properties:
 * - No stored master key (PRF output derived on-demand from authenticator)
 * - Hardware-bound (PRF secret lives in authenticator, cannot be extracted)
 * - Credential-bound (each passkey has unique PRF secret)
 * - Non-extractable keys (WebCrypto CryptoKey objects with extractable=false)
 *
 * Browser Support (2026):
 * ✅ Chrome/Edge (Windows, macOS, Linux, Android)
 * (The extension targets Chromium browsers only.)
 *
 * References:
 * - https://github.com/w3c/webauthn/wiki/Explainer:-PRF-extension
 * - https://developers.yubico.com/WebAuthn/Concepts/PRF_Extension/
 */

/**
 * How PRF PassKeys are available in this browser.
 *
 * Memoized: on Windows the first getClientCapabilities() call can take
 * seconds while Chrome spins up the Windows Hello platform service, so the
 * result is cached and consumers can prefetch it early (see WalletOnboarding).
 * A determination is cached; a thrown error is not, so a transient failure
 * can be retried on the next call.
 *
 * - 'platform':     the platform authenticator (Touch ID / Windows Hello /
 *                   Google Password Manager) delivers PRF — best UX, default.
 * - 'security-key': only external CTAP2 authenticators (YubiKey and similar)
 *                   deliver PRF. Brave: its platform passkey provider creates
 *                   credentials with PRF disabled, but the Chromium FIDO stack
 *                   it keeps speaks hmac-secret to hardware keys (issue 987).
 * - 'none':         no PRF path at all — steer to a password wallet.
 */
export type PrfSupportMode = 'platform' | 'security-key' | 'none';

let prfModeCache: PrfSupportMode | null = null;
let prfModeInflight: Promise<PrfSupportMode> | null = null;

export function getPrfSupportMode(): Promise<PrfSupportMode> {
  if (prfModeCache !== null) return Promise.resolve(prfModeCache);
  if (!prfModeInflight) {
    prfModeInflight = detectPrfSupportMode()
      .then((mode) => {
        prfModeCache = mode;
        return mode;
      })
      .catch((error) => {
        console.error('[PRF] support check failed:', error);
        return 'none' as const;
      })
      .finally(() => {
        prfModeInflight = null;
      });
  }
  return prfModeInflight;
}

/** True when any PRF path exists ('platform' or 'security-key'). */
export function isPrfSupported(): Promise<boolean> {
  return getPrfSupportMode().then((mode) => mode !== 'none');
}

async function detectPrfSupportMode(): Promise<PrfSupportMode> {
  // Check if WebAuthn is available
  if (!window.PublicKeyCredential) {
    debugWarn('[PRF] WebAuthn not supported in this browser');
    return 'none';
  }

  // Brave lies: getClientCapabilities() reports `extension:prf: true`, but its
  // platform passkey provider then creates credentials with PRF disabled
  // (prf.enabled=false, no results) — a wallet that could never unlock, plus an
  // orphaned passkey in the OS store per attempt (#655-2). External security
  // keys still work through Chromium's FIDO stack, so report 'security-key'
  // instead of trusting the capability probe (issue 987).
  try {
    const braveNavigator = navigator as Navigator & { brave?: { isBrave?: () => Promise<boolean> } };
    if (await braveNavigator.brave?.isBrave?.()) {
      debugWarn('[PRF] ⚠️ Brave detected — PRF available via hardware security key only');
      return 'security-key';
    }
  } catch {
    // Detection failure ≠ Brave; fall through to the capability probe.
  }

  // Check if getClientCapabilities is available (Chrome 128+)
  if (typeof PublicKeyCredential.getClientCapabilities === 'function') {
    try {
      const caps = await PublicKeyCredential.getClientCapabilities();
      // Note: Property name is 'extension:prf', not 'prf'
      const supported = caps['extension:prf'] === true;

      if (supported) {
        debugLog('[PRF] ✅ PRF extension supported by browser');
      } else {
        debugWarn('[PRF] ❌ PRF extension not supported by browser');
      }

      return supported ? 'platform' : 'none';
    } catch (error) {
      // Rethrow instead of resolving 'none': getPrfSupportMode() only caches a
      // clean determination, so a transient failure here (e.g. the Windows
      // Hello service still spinning up) stays retryable instead of
      // permanently disabling PassKey for the whole session.
      console.error('[PRF] Error checking capabilities:', error);
      throw error;
    }
  }

  // Fallback for older browsers without getClientCapabilities
  debugWarn('[PRF] getClientCapabilities not available, assuming PRF unsupported');
  return 'none';
}

/**
 * Check if a specific WebAuthn credential has PRF enabled
 *
 * Attempts a dummy authentication with PRF extension to verify support.
 * This is necessary because not all authenticators support PRF (e.g., Windows Hello pre-2024).
 *
 * @param credentialId - Base64-encoded credential ID
 * @returns Promise<boolean> - true if credential supports PRF
 */
export async function isCredentialPrfEnabled(credentialId: string): Promise<boolean> {
  try {
    debugLog('[PRF] Checking if credential has PRF enabled:', credentialId.substring(0, 16) + '...');

    // Generate random challenge
    const challenge = crypto.getRandomValues(new Uint8Array(32));

    // Attempt authentication with PRF extension
    // Note: Don't restrict transports or rpId - let browser use same context as registration
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge,
        allowCredentials: [{
          id: base64ToArrayBuffer(credentialId),
          type: 'public-key'
          // Omit transports - let browser decide
        }],
        timeout: 60000,
        userVerification: 'required',
        // Omit rpId - defaults to current domain (same as registration)
        extensions: {
          prf: {
            eval: {
              first: new TextEncoder().encode('test-prf-support')
            }
          }
        }
      }
    }) as PublicKeyCredential;

    debugLog('[PRF] Authentication succeeded, checking extension results...');

    // Check PRF extension results with type safety
    const extensionResults = assertion.getClientExtensionResults();
    const prfResults = extensionResults?.prf as PrfExtensionResults | undefined;

    // Debug logging to understand what we're getting back
    debugLog('[PRF] Extension results:', {
      hasExtensions: !!extensionResults,
      hasPrf: !!prfResults,
      prfEnabled: prfResults?.enabled,
      hasResults: !!prfResults?.results,
      hasFirst: !!prfResults?.results?.first
    });

    // During authentication, the 'enabled' field may be undefined
    // The presence of results.first proves PRF is working
    const prfEnabled = !!prfResults?.results?.first;

    if (prfEnabled) {
      debugLog('[PRF] ✅ Credential has PRF enabled');
    } else {
      debugWarn('[PRF] ❌ Credential does not have PRF enabled');
      debugWarn('[PRF] Debug: enabled =', prfResults?.enabled, ', has results.first =', !!prfResults?.results?.first);
    }

    return prfEnabled;
  } catch (error) {
    // User cancelled or credential doesn't exist
    if ((error as Error).name === 'NotAllowedError' || (error as Error).name === 'AbortError') {
      debugLog('[PRF] User cancelled PRF check');
      return false;
    }

    console.error('[PRF] Credential PRF check failed:', error);
    return false;
  }
}

/**
 * Evaluate PRF for wallet-specific salt
 *
 * Performs WebAuthn authentication with PRF extension to derive a 32-byte secret
 * bound to the credential and wallet ID. Requires user verification (biometric/PIN).
 *
 * @param credentialId - Base64-encoded credential ID
 * @param walletId - Wallet ID to derive key for
 * @returns Promise<ArrayBuffer> - 32-byte PRF output
 * @throws Error if PRF evaluation fails or user cancels
 */
/**
 * The transports an authenticator reported at REGISTRATION, if it reported any.
 *
 * `getTransports()` is the authoritative answer to "where does this credential
 * live" — `["internal"]` for Windows Hello or Touch ID, `["usb"]` for a security
 * key, `["hybrid"]` for a phone. It exists only on a registration response; an
 * assertion cannot be asked.
 */
export function readTransports(credential: PublicKeyCredential): AuthenticatorTransport[] | null {
  const response = credential.response as AuthenticatorAttestationResponse & {
    getTransports?: () => string[];
  };
  if (typeof response?.getTransports !== 'function') return null;
  try {
    const transports = response.getTransports();
    return Array.isArray(transports) && transports.length
      ? (transports as AuthenticatorTransport[])
      : null;
  } catch {
    return null;
  }
}

/**
 * The `allowCredentials` entry for a stored credential.
 *
 * WHY THE TRANSPORTS MATTER, and why omitting them is not the neutral choice it
 * looks like: they tell the browser WHERE to look. Given `["internal"]`, Chrome
 * goes straight to Windows Hello. Given nothing, it cannot know the credential is
 * on this device, so it offers every route it supports — phone, security key,
 * this device — and the user has to find the right one in a list that mostly
 * does not apply to them. That was this file's behaviour, under the comment
 * "let the browser decide".
 *
 * NOTHING IS GUESSED. A wallet registered before transports were recorded has
 * none stored, and this returns an entry without them — the old picker, which is
 * inconvenient but always works. Asserting `["internal"]` for a credential that
 * actually lives on a security key would tell Chrome to search a device the key
 * is not on, and a PRF wallet has no password to fall back to.
 */
export function allowCredentialFor(
  credentialId: string,
  transports?: readonly AuthenticatorTransport[] | null,
): PublicKeyCredentialDescriptor {
  const descriptor: PublicKeyCredentialDescriptor = {
    id: base64ToArrayBuffer(credentialId),
    type: 'public-key',
  };
  if (transports?.length) descriptor.transports = [...transports];
  return descriptor;
}

// Registration and unlock must feed the same exact 32 bytes into the KDF.
// A provider can return a view into a larger buffer with unrelated data.
function takePrfOutput(result: BufferSource): ArrayBuffer {
  if (result instanceof ArrayBuffer) {
    if (result.byteLength !== 32) throw new Error('Invalid PRF output length');
    return result;
  }
  const bytes = new Uint8Array(result.buffer, result.byteOffset, result.byteLength);
  try {
    if (bytes.byteLength !== 32) throw new Error('Invalid PRF output length');
    return bytes.slice().buffer;
  } finally {
    bytes.fill(0);
  }
}

export async function evaluatePrfForWallet(
  credentialId: string,
  walletId: string,
  transports?: readonly AuthenticatorTransport[] | null,
  /**
   * Called when this ceremony REVEALED where the credential lives and nothing
   * was stored. Lets a wallet registered before transports were recorded learn
   * its own answer from the one prompt it had to show a picker for, so the next
   * one goes straight to the right authenticator.
   */
  onLearnedTransports?: (learned: AuthenticatorTransport[]) => void,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  debugLog('[PRF] Evaluating PRF for wallet:', walletId);

  // Generate random challenge
  const challenge = crypto.getRandomValues(new Uint8Array(32));

  // PRF salt format: "gero-wallet-passkey-v1:{walletId}"
  // Version identifier allows future key rotation if needed
  const salt = new TextEncoder().encode(`gero-wallet-passkey-v1:${walletId}`);

  try {
    // Authenticate with PRF extension
    // rpId still omitted on purpose — it defaults to the current domain, which is
    // the context registration used. The TRANSPORTS are passed when we know them:
    // see allowCredentialFor for why omitting them is what produced a phone /
    // security-key picker in front of a Windows Hello credential.
    const assertion = await navigator.credentials.get({
      ...(signal && { signal }),
      publicKey: {
        challenge,
        allowCredentials: [allowCredentialFor(credentialId, transports)],
        timeout: 60000,
        userVerification: 'required',
        extensions: {
          prf: {
            eval: {
              first: salt // Wallet-specific salt
            }
          }
        }
      }
    }) as PublicKeyCredential;

    // What the ceremony revealed, when we went in blind. `authenticatorAttachment`
    // is the only signal an assertion carries about WHERE the credential was, and
    // only the platform case is safe to act on: it maps to exactly one transport.
    // "cross-platform" could be usb, nfc, ble or hybrid, and narrowing it to the
    // wrong one would send the browser looking at a device the key is not on —
    // so that case learns nothing and keeps the picker.
    if (!transports?.length && onLearnedTransports) {
      const attachment = (assertion as PublicKeyCredential & { authenticatorAttachment?: string })
        .authenticatorAttachment;
      if (attachment === 'platform') {
        debugLog('[PRF] Credential is on this device; recording internal transport');
        onLearnedTransports(['internal']);
      }
    }

    // Extract PRF results with type safety
    const extensionResults = assertion.getClientExtensionResults();
    const prfResults = extensionResults?.prf as PrfExtensionResults | undefined;

    if (!prfResults?.results?.first) {
      throw new Error('PRF evaluation failed - no results returned from authenticator');
    }

    debugLog('[PRF] ✅ PRF evaluation successful (32 bytes)');
    return takePrfOutput(prfResults.results.first);
  } catch (error) {
    // User cancelled: typed, with the message callers match on.
    if ((error as Error).name === 'NotAllowedError' || (error as Error).name === 'AbortError') {
      debugLog('[PRF] User cancelled PRF evaluation');
      throw new PasskeyCancelledError('PassKey authentication was cancelled');
    }

    // Other errors
    console.error('[PRF] PRF evaluation failed:', error);
    throw new Error(`PassKey PRF evaluation failed: ${(error as Error).message}`);
  }
}

/**
 * Register a new WebAuthn credential with PRF extension AND evaluate PRF in one prompt
 *
 * This function combines credential registration and PRF evaluation into a single
 * PassKey prompt, improving UX by avoiding the double-prompt issue.
 *
 * @param walletId - Wallet ID to use for PRF salt generation
 * @param walletName - Wallet name for display
 * @returns Object with credential ID, PRF enabled status, and PRF output
 * @throws Error if registration fails or user cancels
 */
export async function registerWebAuthnCredentialWithPrf(
  walletId: string,
  walletName: string
): Promise<{
  credentialId: string;
  prfEnabled: boolean;
  prfOutput: ArrayBuffer | null;
  /**
   * Where this credential lives, as the authenticator reported it. Null when the
   * browser did not say — store it and the next prompt goes straight to the
   * right authenticator instead of offering a picker.
   */
  transports: AuthenticatorTransport[] | null;
}> {
  debugLog('[PRF] Registering credential with PRF evaluation for wallet:', walletId);

  // Check WebAuthn support
  if (!window.PublicKeyCredential) {
    throw new Error('WebAuthn is not supported in this browser');
  }

  try {
    // Generate random challenge
    const challenge = crypto.getRandomValues(new Uint8Array(32));

    // PRF salt format: "gero-wallet-passkey-v1:{walletId}"
    const salt = new TextEncoder().encode(`gero-wallet-passkey-v1:${walletId}`);

    // In 'security-key' mode (Brave) the platform provider would accept the
    // registration but silently drop PRF — pin cross-platform so the browser
    // only offers external authenticators that can actually deliver it (issue 987).
    const supportMode = await getPrfSupportMode();

    // Create credential options with PRF extension AND evaluation
    const publicKeyCredentialCreationOptions: PublicKeyCredentialCreationOptions = {
      challenge,
      rp: {
        name: 'Gero Dashboard',
        id: window.location.hostname
      },
      // A random user handle, never the wallet id. Platform authenticators (Windows Hello, Google
      // Password Manager) are shared by every Chrome profile on the machine or account, and they
      // REPLACE a stored passkey with the same RP and user handle. Wallet ids start at 1 in every
      // profile, so a wallet-id handle let a new passkey wallet in one profile evict another
      // profile's passkey. Nothing reads the handle back; the PRF input below stays bound to the
      // wallet id.
      user: {
        id: crypto.getRandomValues(new Uint8Array(32)),
        name: walletName,
        displayName: walletName
      },
      pubKeyCredParams: [
        {
          type: 'public-key',
          alg: -7 // ES256 (ECDSA with SHA-256)
        },
        {
          type: 'public-key',
          alg: -257 // RS256 (RSASSA-PKCS1-v1_5 with SHA-256)
        }
      ],
      authenticatorSelection: {
        authenticatorAttachment: supportMode === 'security-key' ? 'cross-platform' : 'platform',
        userVerification: 'required',
        requireResidentKey: false
      },
      timeout: 60000,
      attestation: 'none',
      // Enable PRF extension AND evaluate during registration (single prompt!)
      extensions: {
        prf: {
          eval: {
            first: salt // Evaluate PRF with wallet-specific salt during registration
          }
        }
      }
    };

    // Create the credential (single PassKey prompt)
    const credential = await navigator.credentials.create({
      publicKey: publicKeyCredentialCreationOptions
    }) as PublicKeyCredential;

    if (!credential) {
      throw new Error('Failed to create credential');
    }

    // Check if PRF was enabled and evaluated with type safety.
    // Accept either `enabled: true` OR a non-null result — some authenticators
    // return results without explicitly setting `enabled`.
    const extensionResults = credential.getClientExtensionResults();
    const prfResults = extensionResults?.prf as PrfExtensionResults | undefined;
    const prfEnabled = prfResults?.enabled === true || !!prfResults?.results?.first;

    debugLog('[PRF] Registration extension results:', {
      hasExtensions: !!extensionResults,
      hasPrf: !!prfResults,
      prfEnabled: prfResults?.enabled,
      hasResults: !!prfResults?.results,
      hasFirst: !!prfResults?.results?.first
    });

    // Extract PRF output if available
    let prfOutput: ArrayBuffer | null = null;
    if (prfEnabled && prfResults?.results?.first) {
      prfOutput = takePrfOutput(prfResults.results.first);
      debugLog('[PRF] ✅ PRF evaluation successful during registration (32 bytes)');
    } else {
      debugWarn('[PRF] ⚠️ PRF enabled but no evaluation results returned');
    }

    // Convert credential ID to base64
    const credentialId = arrayBufferToBase64(credential.rawId);

    return {
      credentialId,
      prfEnabled,
      prfOutput,
      // Recorded now because this is the only moment it can be: an assertion
      // response carries no transports.
      transports: readTransports(credential)
    };
  } catch (error) {
    const err = error as Error;
    console.error('[PRF] Registration error:', err);

    // Re-throw our own typed error unchanged (e.g. the !prfEnabled case below).
    if (err instanceof PrfUnsupportedError) {
      throw err;
    }

    // User cancelled the passkey prompt — not an error condition.
    if (err.name === 'NotAllowedError') {
      throw new PasskeyCancelledError();
    }

    // Browser/authenticator can't create a PRF PassKey (e.g. Brave, or an older
    // platform authenticator). Chromium reports this as NotSupportedError /
    // ConstraintError, or a message about needing a "more recent" or "different
    // kind of" device. Map it to a typed error so callers can steer the user to
    // a password wallet instead of surfacing the raw browser string.
    const msg = (err.message || '').toLowerCase();
    if (
      err.name === 'NotSupportedError' ||
      err.name === 'ConstraintError' ||
      msg.includes('more recent') ||
      msg.includes('different kind') ||
      msg.includes('not supported')
    ) {
      throw new PrfUnsupportedError();
    }

    // Other errors
    throw new Error(`PassKey registration failed: ${err.message}`);
  }
}

/**
 * Derive non-extractable AES-GCM key from PRF output using HKDF
 *
 * Uses HKDF (HMAC-based Key Derivation Function) to derive a wallet-specific
 * encryption key from the PRF output. The key is non-extractable, preventing
 * JavaScript from reading the raw key material.
 *
 * @param prfOutput - 32-byte PRF output from evaluatePrfForWallet()
 * @param walletId - Wallet ID (used in info parameter for domain separation)
 * @returns Promise<CryptoKey> - Non-extractable AES-GCM-256 key
 */
async function deriveEncryptionKeyFromPrf(
  prfOutput: ArrayBuffer,
  walletId: string
): Promise<CryptoKey> {
  // Import PRF output as HKDF base key (non-extractable)
  const baseKey = await crypto.subtle.importKey(
    'raw',
    prfOutput,
    'HKDF',
    false, // ❌ Non-extractable!
    ['deriveKey']
  );

  // Derive wallet-specific AES-GCM key using HKDF
  // Info parameter includes version identifier for future key rotation
  const encryptionKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      salt: new Uint8Array(), // Empty salt (PRF output already provides high entropy)
      hash: 'SHA-512',
      info: new TextEncoder().encode(`gero-wallet-password-encryption-v1:${walletId}`)
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false, // ❌ Non-extractable!
    ['encrypt', 'decrypt']
  );

  debugLog('[PRF] ✅ Derived non-extractable AES-GCM key');
  return encryptionKey;
}

/**
 * Encrypt spending password using PRF-derived key
 *
 * Flow:
 * 1. Evaluate PRF with wallet-specific salt (requires user authentication)
 * 2. Derive non-extractable AES-GCM key from PRF output
 * 3. Encrypt password with AES-GCM (credential ID as additional authenticated data)
 *
 * Format: iv (12 bytes) + ciphertext (variable)
 *
 * @param password - Spending password to encrypt
 * @param credentialId - Base64-encoded credential ID (bound to ciphertext via AAD)
 * @param walletId - Wallet ID for key derivation
 * @returns Promise<string> - Hex-encoded encrypted password
 * @throws Error if PRF evaluation fails or user cancels
 */
export async function encryptSpendingPasswordWithPrf(
  password: string,
  credentialId: string,
  walletId: string
): Promise<string> {
  debugLog('[PRF] Encrypting spending password for wallet:', walletId);

  // Step 1: Evaluate PRF (requires user authentication)
  const prfOutput = await evaluatePrfForWallet(credentialId, walletId);

  // Step 2: Derive non-extractable encryption key
  const encryptionKey = await deriveEncryptionKeyFromPrf(prfOutput, walletId);

  // Step 3: Generate random IV for AES-GCM
  const iv = crypto.getRandomValues(new Uint8Array(12));

  // Step 4: Encrypt password with AES-GCM
  // Additional authenticated data (AAD) binds ciphertext to credential ID
  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: new TextEncoder().encode(credentialId)
    },
    encryptionKey,
    new TextEncoder().encode(password)
  );

  // Format: iv (12B) + ciphertext
  const result = new Uint8Array(iv.length + encrypted.byteLength);
  result.set(iv);
  result.set(new Uint8Array(encrypted), iv.length);

  debugLog('[PRF] ✅ Password encrypted successfully');
  return Buffer.from(result).toString('hex');
}

/**
 * Decrypt spending password using PRF-derived key
 *
 * Flow:
 * 1. Parse encrypted password (extract IV and ciphertext)
 * 2. Evaluate PRF with wallet-specific salt (requires user authentication)
 * 3. Derive non-extractable AES-GCM key from PRF output
 * 4. Decrypt ciphertext with AES-GCM (verify credential ID via AAD)
 *
 * @param encryptedPassword - Hex-encoded encrypted password
 * @param credentialId - Base64-encoded credential ID (must match encryption)
 * @param walletId - Wallet ID for key derivation (must match encryption)
 * @param providedPrfOutput - PRF output evaluated by the caller (the background,
 *   which cannot run WebAuthn, checks a PassKey unlock this way)
 * @returns Promise<string> - Decrypted spending password
 * @throws Error if PRF evaluation fails, user cancels, or decryption fails
 */
export async function decryptSpendingPasswordWithPrf(
  encryptedPassword: string,
  credentialId: string,
  walletId: string,
  providedPrfOutput?: ArrayBuffer,
): Promise<string> {
  debugLog('[PRF] Decrypting spending password for wallet:', walletId);

  // Step 1: Parse encrypted data
  const encryptedBytes = Buffer.from(encryptedPassword, 'hex');

  // Extract IV and ciphertext
  const iv = encryptedBytes.subarray(0, 12);
  const ciphertext = encryptedBytes.subarray(12);

  // Step 2: Evaluate PRF (requires user authentication), unless the caller already did
  const prfOutput = providedPrfOutput || await evaluatePrfForWallet(credentialId, walletId);

  // Step 3: Derive non-extractable encryption key (same derivation as encryption)
  const encryptionKey = await deriveEncryptionKeyFromPrf(prfOutput, walletId);

  try {
    // Step 4: Decrypt password with AES-GCM
    // AAD verification ensures ciphertext was encrypted with same credential ID
    const decrypted = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: new TextEncoder().encode(credentialId)
      },
      encryptionKey,
      ciphertext
    );

    debugLog('[PRF] ✅ Password decrypted successfully');
    return new TextDecoder().decode(decrypted);
  } catch (error) {
    console.error('[PRF] Decryption failed:', error);
    throw new Error('Failed to decrypt passkey password - credential may have been re-registered');
  }
}

// ---------------------------------------------------------------------------
// PassKey unlock verifier
// ---------------------------------------------------------------------------

const UNLOCK_VERIFIER_PLAINTEXT = 'gero-passkey-unlock-v1';

async function deriveUnlockVerifierKey(prfOutput: ArrayBuffer, walletId: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      salt: new Uint8Array(),
      hash: 'SHA-512',
      // Its own info string: this key never decrypts a secret, and no secret's key opens this.
      info: new TextEncoder().encode(`gero-wallet-unlock-verifier-v1:${walletId}`),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Seal the PassKey unlock verifier of a wallet that is not itself a PRF wallet
 * (PRF wallets are verified by opening their own PRF-encrypted key). The page
 * creates it when PassKey unlock is switched on, from that PassKey's PRF output;
 * the background later checks a PassKey unlock by opening it with the PRF output
 * the page sends (`openPassKeyUnlockVerifier`). It holds no secret.
 *
 * Format: iv (12B) + AES-GCM ciphertext, hex; the credential ID is the AAD.
 */
export async function sealPassKeyUnlockVerifier(
  prfOutput: ArrayBuffer,
  credentialId: string,
  walletId: string,
): Promise<string> {
  const key = await deriveUnlockVerifierKey(prfOutput, walletId);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(credentialId) },
    key,
    new TextEncoder().encode(UNLOCK_VERIFIER_PLAINTEXT),
  );
  const out = new Uint8Array(iv.length + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), iv.length);
  return Buffer.from(out).toString('hex');
}

/** Whether `prfOutput` opens the verifier sealed for this credential and wallet. Never throws. */
export async function openPassKeyUnlockVerifier(
  verifierHex: string,
  prfOutput: ArrayBuffer,
  credentialId: string,
  walletId: string,
): Promise<boolean> {
  try {
    const bytes = Buffer.from(verifierHex, 'hex');
    if (bytes.length <= 12) return false;
    const key = await deriveUnlockVerifierKey(prfOutput, walletId);
    const opened = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: new TextEncoder().encode(credentialId) },
      key,
      bytes.subarray(12),
    );
    return new TextDecoder().decode(opened) === UNLOCK_VERIFIER_PLAINTEXT;
  } catch {
    return false;
  }
}

/**
 * Encrypt private key bytes using PRF-derived key
 *
 * Similar to password encryption but designed for larger binary data (96 bytes for BIP32 keys).
 * Uses same HKDF derivation but with different info parameter for domain separation.
 *
 * @param privateKeyBytes - Private key bytes (typically 96 bytes: 64-byte key + 32-byte chain code)
 * @param credentialId - Base64-encoded credential ID
 * @param walletId - Wallet ID for key derivation
 * @param providedPrfOutput - Optional pre-evaluated PRF output (avoids re-authentication)
 * @returns Promise<string> - Hex-encoded encrypted private key
 * @throws Error if PRF evaluation fails or user cancels
 */
export async function encryptPrivateKeyWithPrf(
  privateKeyBytes: Uint8Array,
  credentialId: string,
  walletId: string,
  providedPrfOutput?: ArrayBuffer
): Promise<string> {
  debugLog('[PRF] Encrypting private key for wallet:', walletId);

  // Step 1: Evaluate PRF (requires user authentication) - OR use provided PRF output
  const prfOutput = providedPrfOutput || await evaluatePrfForWallet(credentialId, walletId);

  const seal = await preparePrivateKeyEncryption(credentialId, walletId, prfOutput);
  return seal(privateKeyBytes);
}

// The import wizard can verify its passkey before prompting for a spending
// password. Keep only a non-extractable, encrypt-only key between these steps.
export async function preparePrivateKeyEncryption(
  credentialId: string,
  walletId: string,
  prfOutput: ArrayBuffer
): Promise<(bytes: Uint8Array) => Promise<string>> {
  if (prfOutput.byteLength !== 32) throw new Error('Invalid PRF length');
  const baseKey = await crypto.subtle.importKey(
    'raw',
    prfOutput,
    'HKDF',
    false, // Non-extractable
    ['deriveKey']
  );

  const encryptionKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      salt: new Uint8Array(),
      hash: 'SHA-512',
      info: new TextEncoder().encode(`gero-wallet-privatekey-encryption-v1:${walletId}`)
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false, // Non-extractable
    ['encrypt']
  );

  return (bytes: Uint8Array) => sealPrivateKey(bytes, credentialId, encryptionKey);
}

async function sealPrivateKey(
  privateKeyBytes: Uint8Array,
  credentialId: string,
  encryptionKey: CryptoKey,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));

  // Step 4: Encrypt private key with AES-GCM
  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: new TextEncoder().encode(credentialId)
    },
    encryptionKey,
    privateKeyBytes as Uint8Array<ArrayBuffer>
  );

  // Format: iv (12B) + ciphertext
  const result = new Uint8Array(iv.length + encrypted.byteLength);
  result.set(iv);
  result.set(new Uint8Array(encrypted), iv.length);

  debugLog('[PRF] ✅ Private key encrypted successfully');
  return Buffer.from(result).toString('hex');
}

/**
 * Decrypt private key bytes using PRF-derived key
 *
 * @param encryptedPrivateKey - Hex-encoded encrypted private key
 * @param credentialId - Base64-encoded credential ID (must match encryption)
 * @param walletId - Wallet ID for key derivation (must match encryption)
 * @returns Promise<Uint8Array> - Decrypted private key bytes
 * @throws Error if PRF evaluation fails, user cancels, or decryption fails
 */
export async function decryptPrivateKeyWithPrf(
  encryptedPrivateKey: string,
  credentialId: string,
  walletId: string,
  providedPrfOutput?: ArrayBuffer,
): Promise<Uint8Array> {
  debugLog('[PRF] Decrypting private key for wallet:', walletId);

  // Step 1: Parse encrypted data
  const encryptedBytes = Buffer.from(encryptedPrivateKey, 'hex');

  // Extract IV and ciphertext
  const iv = encryptedBytes.subarray(0, 12);
  const ciphertext = encryptedBytes.subarray(12);

  // Step 2: Evaluate PRF (requires user authentication), or reuse a pre-
  // evaluated PRF from the caller. Re-use lets a single user gesture cover
  // multiple decryptions — e.g. PassKeyAuthButton emitting the raw PRF
  // alongside the decrypted Cardano private key so a Midnight-side handler
  // can also decrypt the mnemonic without prompting again.
  const prfOutput = providedPrfOutput || await evaluatePrfForWallet(credentialId, walletId);

  // Step 3: Derive non-extractable encryption key (same derivation as encryption)
  const baseKey = await crypto.subtle.importKey(
    'raw',
    prfOutput,
    'HKDF',
    false,
    ['deriveKey']
  );

  const encryptionKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      salt: new Uint8Array(),
      hash: 'SHA-512',
      info: new TextEncoder().encode(`gero-wallet-privatekey-encryption-v1:${walletId}`)
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  try {
    // Step 4: Decrypt private key with AES-GCM
    const decrypted = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: new TextEncoder().encode(credentialId)
      },
      encryptionKey,
      ciphertext
    );

    debugLog('[PRF] ✅ Private key decrypted successfully');
    return new Uint8Array(decrypted);
  } catch (error) {
    console.error('[PRF] Private key decryption failed:', error);
    throw new Error('Failed to decrypt private key - credential may have been re-registered');
  }
}

/**
 * Encrypt mnemonic phrase using PRF-derived key
 *
 * @param mnemonic - BIP39 mnemonic phrase (24 words)
 * @param credentialId - Base64-encoded credential ID
 * @param walletId - Wallet ID for key derivation
 * @param providedPrfOutput - Optional pre-evaluated PRF output (avoids re-authentication)
 * @returns Promise<string> - Hex-encoded encrypted mnemonic
 * @throws Error if PRF evaluation fails or user cancels
 */
export async function encryptMnemonicWithPrf(
  mnemonic: string,
  credentialId: string,
  walletId: string,
  providedPrfOutput?: ArrayBuffer
): Promise<string> {
  debugLog('[PRF] Encrypting mnemonic for wallet:', walletId);

  // Step 1: Evaluate PRF (requires user authentication) - OR use provided PRF output
  const prfOutput = providedPrfOutput || await evaluatePrfForWallet(credentialId, walletId);

  // Step 2: Derive non-extractable encryption key (different info for domain separation)
  const baseKey = await crypto.subtle.importKey(
    'raw',
    prfOutput,
    'HKDF',
    false,
    ['deriveKey']
  );

  const encryptionKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      salt: new Uint8Array(),
      hash: 'SHA-512',
      info: new TextEncoder().encode(`gero-wallet-mnemonic-encryption-v1:${walletId}`)
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  // Step 3: Generate random IV for AES-GCM
  const iv = crypto.getRandomValues(new Uint8Array(12));

  // Step 4: Encrypt mnemonic with AES-GCM
  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: new TextEncoder().encode(credentialId)
    },
    encryptionKey,
    new TextEncoder().encode(mnemonic)
  );

  // Format: iv (12B) + ciphertext
  const result = new Uint8Array(iv.length + encrypted.byteLength);
  result.set(iv);
  result.set(new Uint8Array(encrypted), iv.length);

  debugLog('[PRF] ✅ Mnemonic encrypted successfully');
  return Buffer.from(result).toString('hex');
}

/**
 * Decrypt mnemonic phrase using PRF-derived key
 *
 * @param encryptedMnemonic - Hex-encoded encrypted mnemonic
 * @param credentialId - Base64-encoded credential ID (must match encryption)
 * @param walletId - Wallet ID for key derivation (must match encryption)
 * @returns Promise<string> - Decrypted BIP39 mnemonic phrase
 * @throws Error if PRF evaluation fails, user cancels, or decryption fails
 */
export async function decryptMnemonicWithPrf(
  encryptedMnemonic: string,
  credentialId: string,
  walletId: string
): Promise<string> {
  debugLog('[PRF] Decrypting mnemonic for wallet:', walletId);

  // Step 1: Parse encrypted data
  const encryptedBytes = Buffer.from(encryptedMnemonic, 'hex');

  // Extract IV and ciphertext
  const iv = encryptedBytes.subarray(0, 12);
  const ciphertext = encryptedBytes.subarray(12);

  // Step 2: Evaluate PRF (requires user authentication)
  const prfOutput = await evaluatePrfForWallet(credentialId, walletId);

  // Step 3: Derive non-extractable encryption key (same derivation as encryption)
  const baseKey = await crypto.subtle.importKey(
    'raw',
    prfOutput,
    'HKDF',
    false,
    ['deriveKey']
  );

  const encryptionKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      salt: new Uint8Array(),
      hash: 'SHA-512',
      info: new TextEncoder().encode(`gero-wallet-mnemonic-encryption-v1:${walletId}`)
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  try {
    // Step 4: Decrypt mnemonic with AES-GCM
    const decrypted = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: new TextEncoder().encode(credentialId)
      },
      encryptionKey,
      ciphertext
    );

    debugLog('[PRF] ✅ Mnemonic decrypted successfully');
    return new TextDecoder().decode(decrypted);
  } catch (error) {
    console.error('[PRF] Mnemonic decryption failed:', error);
    throw new Error('Failed to decrypt mnemonic - credential may have been re-registered');
  }
}

/**
 * Decrypt mnemonic using a pre-evaluated PRF output (no WebAuthn call).
 *
 * Use this when the raw PRF output has already been obtained in the frontend
 * and needs to be used in the background to decrypt the mnemonic.
 *
 * @param encryptedMnemonic - Hex-encoded encrypted mnemonic
 * @param prfOutput - Raw PRF output bytes from evaluatePrfForWallet
 * @param credentialId - Base64-encoded credential ID (must match encryption)
 * @param walletId - Wallet ID for key derivation (must match encryption)
 * @returns Promise<string> - Decrypted BIP39 mnemonic phrase
 */
export async function decryptMnemonicWithPrfOutput(
  encryptedMnemonic: string,
  prfOutput: ArrayBuffer | Uint8Array,
  credentialId: string,
  walletId: string
): Promise<string> {
  debugLog('[PRF] Decrypting mnemonic with provided PRF output for wallet:', walletId);

  const encryptedBytes = Buffer.from(encryptedMnemonic, 'hex');
  const iv = encryptedBytes.subarray(0, 12);
  const ciphertext = encryptedBytes.subarray(12);

  const buffer = prfOutput instanceof Uint8Array
    ? prfOutput.buffer.slice(prfOutput.byteOffset, prfOutput.byteOffset + prfOutput.byteLength)
    : prfOutput;

  const baseKey = await crypto.subtle.importKey('raw', buffer as ArrayBuffer, 'HKDF', false, ['deriveKey']);

  const encryptionKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      salt: new Uint8Array(),
      hash: 'SHA-512',
      info: new TextEncoder().encode(`gero-wallet-mnemonic-encryption-v1:${walletId}`)
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  try {
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(credentialId) },
      encryptionKey,
      ciphertext
    );
    debugLog('[PRF] ✅ Mnemonic decrypted with PRF output successfully');
    return new TextDecoder().decode(decrypted);
  } catch (error) {
    console.error('[PRF] Mnemonic decryption with PRF output failed:', error);
    throw new Error('Failed to decrypt mnemonic - PRF output may not match the one used for encryption');
  }
}

/**
 * Hash spending password using PBKDF2-HMAC-SHA512
 *
 * Used for PRF wallets when "Password Unlock" method is enabled in LockSettings.
 * The hash is stored in the wallet's prfSpendingPassword field and verified
 * before allowing sensitive operations.
 *
 * Security Parameters:
 * - PBKDF2-HMAC-SHA512
 * - 310,000 iterations (OWASP 2023 recommendation)
 * - 32-byte random salt
 * - 32-byte derived key
 *
 * Format: salt (32B) + hash (32B) = 64 bytes total (128 hex chars)
 *
 * @param password - Spending password to hash
 * @returns string - Hex-encoded salt + hash (128 hex characters)
 */
export async function hashSpendingPassword(password: string): Promise<string> {
  debugLog('[PRF] Hashing spending password');

  // Import PBKDF2 from @noble/hashes
  const { pbkdf2 } = await import('@noble/hashes/pbkdf2');
  const { sha512 } = await import('@noble/hashes/sha2');

  // Generate random 32-byte salt
  const salt = crypto.getRandomValues(new Uint8Array(32));

  // Convert password to bytes
  const passwordBytes = new TextEncoder().encode(password);

  // Derive key using PBKDF2-HMAC-SHA512
  // 310,000 iterations (OWASP 2023 recommendation for PBKDF2-HMAC-SHA512)
  const hash = pbkdf2(sha512, passwordBytes, salt, {
    c: 310000,  // iterations
    dkLen: 32   // derived key length
  });

  // Combine salt + hash
  const combined = new Uint8Array(salt.length + hash.length);
  combined.set(salt);
  combined.set(hash, salt.length);

  debugLog('[PRF] ✅ Spending password hashed successfully');
  return Buffer.from(combined).toString('hex');
}

/**
 * Verify spending password against stored hash
 *
 * Uses constant-time comparison to prevent timing attacks.
 *
 * @param password - Password to verify
 * @param hashedPassword - Hex-encoded salt + hash from hashSpendingPassword()
 * @returns boolean - true if password matches, false otherwise
 */
export async function verifySpendingPassword(
  password: string,
  hashedPassword: string
): Promise<boolean> {
  debugLog('[PRF] Verifying spending password');

  try {
    // Import PBKDF2 from @noble/hashes
    const { pbkdf2 } = await import('@noble/hashes/pbkdf2');
    const { sha512 } = await import('@noble/hashes/sha2');

    // Parse stored hash
    const combined = Buffer.from(hashedPassword, 'hex');
    const salt = combined.subarray(0, 32);
    const storedHash = combined.subarray(32);

    // Convert password to bytes
    const passwordBytes = new TextEncoder().encode(password);

    // Derive key using same parameters
    const computedHash = pbkdf2(sha512, passwordBytes, salt, {
      c: 310000,
      dkLen: 32
    });

    // Constant-time comparison to prevent timing attacks
    let isMatch = storedHash.length === computedHash.length;
    for (let i = 0; i < storedHash.length; i++) {
      isMatch = isMatch && (storedHash[i] === computedHash[i]);
    }

    debugLog('[PRF] ✅ Spending password verification:', isMatch ? 'MATCH' : 'NO MATCH');
    return isMatch;
  } catch (error) {
    console.error('[PRF] Spending password verification failed:', error);
    return false;
  }
}
