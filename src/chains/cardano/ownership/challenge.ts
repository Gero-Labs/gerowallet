export function localChallenge(): string {
  // The circuit commits to 58 bytes. 0xff is deliberately outside the Reclaim address
  // encoding. Even a copied proof cannot authorize payment to a Cardano address.
  const bytes = crypto.getRandomValues(new Uint8Array(58));
  bytes[0] = 0xff;
  bytes.set(new TextEncoder().encode('GeroWallet/local-check/v1'), 1);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
