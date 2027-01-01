import { KEY_BYTES, NONCE_BYTES, sealForRecipients, type SealRecipient } from '@/shared/gerovault/invite';

/**
 * Each call to random must hand over a fresh writable buffer. Keep the deterministic
 * sealing API pure and clear the keys owned by this service, including on failure.
 */
export function sealWithFreshKeys(
  kind: Parameters<typeof sealForRecipients>[0],
  setupId: Uint8Array,
  plaintext: Uint8Array,
  recipients: readonly SealRecipient[],
  random: (n: number) => Uint8Array,
) {
  const keys: Uint8Array[] = [];
  const freshKey = () => {
    const key = random(KEY_BYTES);
    keys.push(key);
    return key;
  };
  try {
    return sealForRecipients(kind, setupId, plaintext, recipients, {
      contentKey: freshKey(),
      nonce: random(NONCE_BYTES),
      wraps: recipients.map(() => ({ ephemeralSecret: freshKey(), nonce: random(NONCE_BYTES) })),
    });
  } finally {
    for (const key of keys) key.fill(0);
  }
}
