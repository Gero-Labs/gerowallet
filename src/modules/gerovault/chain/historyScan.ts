/**
 * Reading a vault's own history for a fact the device does not keep: its DRep registration
 * (`governance/drepFromHistory.ts`), its first threshold-signed spend (`release/firstSpendDrill.ts`).
 *
 * Every transaction is read by its id and kept only when its bytes hash to that id, so the provider
 * cannot hand in a different transaction; it can still leave one out, which is why a fact found here
 * is checked against the owners' signatures over that id.
 *
 * Paging follows the rows the provider served, not the transactions they name: one transaction is
 * one row per input or output the address has in it, so a full page can name fewer than a page of
 * transactions. A history longer than the pages read is `unchecked`, never `none`. A read that
 * fails throws.
 */
import { Serialization } from '@cardano-sdk/core';
import { verifyEd25519 } from '@/shared/gerovault';
import type { VaultChainReader } from '@/modules/gerovault/contracts';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';

/** The owners' branch of a vault: each owner's raw payment key and the owners' threshold. */
export interface VaultOwners {
  /** Each owner's raw Ed25519 payment public key, 32 bytes of hex. */
  readonly ownerPaymentKeys: readonly string[];
  readonly threshold: number;
}

/** The owners' branch of a vault's spend context, whichever path the context signs on. */
export function vaultOwnersOf(context: Pick<VaultSpendContext, 'template' | 'participants'>): VaultOwners {
  const owners = new Set(context.template.owners.map(String));
  return {
    ownerPaymentKeys: context.participants.filter(p => owners.has(p.credential)).map(p => p.paymentKey),
    threshold: context.template.threshold,
  };
}

export type HistoryScan<T> =
  | { readonly kind: 'found'; readonly value: T }
  | { readonly kind: 'none' }
  | { readonly kind: 'unchecked' };

const PAGE_SIZE = 100;
/** Pages of the history read at most: 2,000 rows. */
export const HISTORY_SCAN_PAGES = 20;

export const hexBytes = (hex: string): Uint8Array => Uint8Array.from((hex.match(/../g) ?? []).map(byte => parseInt(byte, 16)));

/** How many distinct owners' payment keys signed transaction `id`, each signature checked over the id. */
export async function ownerSignatureCount(tx: Serialization.Transaction, id: string, owners: VaultOwners): Promise<number> {
  const keys = new Set(owners.ownerPaymentKeys.map(key => key.toLowerCase()));
  const message = hexBytes(id);
  let signed = 0;
  for (const [vkey, signature] of tx.toCore().witness.signatures ?? new Map()) {
    const key = String(vkey).toLowerCase();
    if (!keys.has(key)) continue;
    keys.delete(key);
    if (await verifyEd25519(hexBytes(key), hexBytes(String(signature)), message)) signed++;
  }
  return signed;
}

/**
 * The newest transaction of `address`'s history for which `visit` answers something, newest first.
 * `visit` sees each transaction once, proven by its id.
 */
export async function scanVaultHistory<T>(
  reader: Pick<VaultChainReader, 'history' | 'txCbor'>,
  address: string,
  visit: (tx: Serialization.Transaction, id: string) => Promise<T | undefined>,
  maxPages = HISTORY_SCAN_PAGES,
): Promise<HistoryScan<T>> {
  const read = new Set<string>();
  for (let page = 1; page <= maxPages; page++) {
    let rows = -1;
    const entries = await reader.history(address, { page, pageSize: PAGE_SIZE, onPage: served => { rows = served; } });
    // A reader that does not report its rows: its transactions are the rows.
    if (rows < 0) rows = entries.length;
    const ids = [...new Set(entries.map(entry => entry.txHash.toLowerCase()))].filter(id => !read.has(id));
    const served = ids.length > 0 ? await reader.txCbor(ids) : new Map<string, string>();
    for (const id of ids) {
      const cbor = served.get(id);
      if (typeof cbor !== 'string') throw new Error('A transaction of the vault could not be read');
      const tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor.toLowerCase()));
      if (String(tx.getId()).toLowerCase() !== id) throw new Error('A transaction of the vault is not the one asked for');
      read.add(id);
      const value = await visit(tx, id);
      if (value !== undefined) return { kind: 'found', value };
    }
    if (rows < PAGE_SIZE) return { kind: 'none' };
  }
  return { kind: 'unchecked' };
}
