// Pure helpers for the Bring Cashback Portal postMessage bridge.
// Shapes follow the internal Bring Cashback portal migration design.

import { reservedSigningDomain } from '@/shared/utils/reservedSigningDomains';

export type PortalInboundAction = 'LOGIN' | 'SIGN_MESSAGE' | 'POPUP_CLOSED';

/**
 * Upper bound on a claim challenge. Bring's `claim-initiate` returns a short
 * human-readable line; anything larger is not a claim and is refused before it
 * reaches the signing prompt.
 */
export const MAX_SIGN_MESSAGE_LENGTH = 2048;

/**
 * The only origins the Cashback Portal may be loaded from. Reviewed constants,
 * not backend config: the portal URL arrives from gero-backend, and whatever
 * origin it names becomes the one allowed to ask the payment key for a
 * signature. A backend that could choose that origin could choose who asks.
 * Add a host here (in a reviewed change) if Bring moves or adds a portal.
 */
export const BRING_PORTAL_ORIGINS: readonly string[] = [
  'https://portal.bringweb3.io',
  // Bring's new domain (bringweb3.io -> bring.network, December 2026). Its
  // `/domains` response lists both in `originAllowlist`.
  'https://portal.bring.network',
];

/**
 * The bootstrap's portal URL when it points at a pinned portal origin over
 * https, otherwise null (the portal is then not loaded at all).
 */
export function pinnedPortalUrl(url: unknown): string | null {
  if (typeof url !== 'string' || !url) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
  return BRING_PORTAL_ORIGINS.includes(parsed.origin) ? parsed.href : null;
}

/**
 * A portal message is trusted only when it comes from the exact portal origin
 * and is tagged `from: 'bringweb3'` with an action. Never widen this.
 */
export function isTrustedPortalMessage(event: MessageEvent, portalOrigin: string): boolean {
  if (!portalOrigin || event.origin !== portalOrigin) return false;
  const data = event.data as { from?: unknown; action?: unknown } | null | undefined;
  return !!data && data.from === 'bringweb3' && typeof data.action === 'string' && data.action.length > 0;
}

/**
 * The challenge of a `SIGN_MESSAGE` request, or null when the message carries
 * none the wallet should sign: not a string, empty, oversized, containing
 * control characters or bidi overrides / isolates (a challenge is one
 * printable line; anything else could hide or reorder text in the approval
 * prompt), or one of Gero's own protocol subjects.
 */
export function signRequestMessage(data: unknown): string | null {
  const message = (data as { messageToSign?: unknown } | null | undefined)?.messageToSign;
  if (typeof message !== 'string') return null;
  if (message.length === 0 || message.length > MAX_SIGN_MESSAGE_LENGTH) return null;
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/.test(message)) return null;
  if (reservedSigningDomain(message)) return null;
  return message;
}

/** CIP-30 signData payload: the UTF-8 bytes of the challenge, hex encoded. */
export function signPayloadHex(message: string): string {
  return Array.from(new TextEncoder().encode(message), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function sessionUpdateMessage(token: string) {
  return { to: 'bringweb3' as const, action: 'SESSION_UPDATE' as const, token };
}

export function signatureMessage(signature: string, key: string, message: string) {
  return { to: 'bringweb3' as const, action: 'SIGNATURE' as const, signature, key, message };
}

export function abortSignMessage() {
  return { to: 'bringweb3' as const, action: 'ABORT_SIGN_MESSAGE' as const };
}
