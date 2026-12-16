// Keep the offline derivation dependency separate from transaction and transport code.
import { createKeystore } from 'midnight-v9-unshielded-wallet/v2';

export function ledger9Keystore(secret: Uint8Array, network: string) {
  return createKeystore({ kind: 'schnorr', secret }, network);
}
