import { Cardano } from '@cardano-sdk/core';
import { Ed25519PublicKey, type Ed25519PublicKeyHex } from '@cardano-sdk/crypto';

/** The wallet's own key hashes: every payment key the worker derives, and the stake key. */
export interface OwnKeyHashes {
  payment: ReadonlySet<string>;
  stake: string | null;
}

function paymentKeyHash(address: string): string | null {
  try {
    const parsed = Cardano.Address.fromString(address);
    const credential = parsed?.asBase()?.getPaymentCredential() ?? parsed?.asEnterprise()?.getPaymentCredential();
    return credential?.type === Cardano.CredentialType.KeyHash ? credential.hash : null;
  } catch {
    return null;
  }
}

/**
 * Whether a transaction the wallet just submitted belongs in its own history as a pending row.
 *
 * A pending row stays until Gero Sync pushes the same transaction for this wallet, and Gero Sync
 * pushes only transactions at the wallet's addresses or stake key. A transaction that is not the
 * wallet's (a GeroVault proposal signed with an owner's CIP-1854 key, a dApp's transaction for
 * someone else) would stay "pending" forever.
 *
 * True when one of the wallet's keys witnessed it (every spend of the wallet's coins does: a
 * spendable UTxO sits under one of its payment keys, so the rows `pendingSpends` relies on are
 * kept, and so does a stake or vote certificate of the wallet) or when it pays one of the
 * wallet's addresses (Gero Sync pushes it as incoming).
 */
export function submittedTxConcernsWallet(tx: Cardano.Tx, own: OwnKeyHashes): boolean {
  for (const vkey of tx.witness?.signatures?.keys() ?? []) {
    let hash: string;
    try {
      hash = Ed25519PublicKey.fromHex(vkey as Ed25519PublicKeyHex).hash().hex();
    } catch {
      continue;
    }
    if (own.payment.has(hash) || hash === own.stake) return true;
  }
  for (const output of tx.body?.outputs ?? []) {
    const hash = paymentKeyHash(output.address);
    if (hash !== null && own.payment.has(hash)) return true;
  }
  return false;
}
