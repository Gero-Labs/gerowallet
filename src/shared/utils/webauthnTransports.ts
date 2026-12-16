// Where a passkey lives, as WebAuthn names it. No imports: the backup archive, which runs in a
// worker, reads it too.

/** Every transport the DOM's AuthenticatorTransport type names. Anything else is dropped. */
const KNOWN_TRANSPORTS: readonly AuthenticatorTransport[] = ['usb', 'nfc', 'ble', 'hybrid', 'internal'];

/**
 * A stored or carried list of transports, cleaned: the known names only, each once. Undefined
 * when nothing usable is left, so the caller falls back to the browser's picker instead of
 * pointing it somewhere the passkey may not be.
 */
export function knownTransports(value: unknown): AuthenticatorTransport[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kept = KNOWN_TRANSPORTS.filter(transport => value.includes(transport));
  return kept.length ? kept : undefined;
}
