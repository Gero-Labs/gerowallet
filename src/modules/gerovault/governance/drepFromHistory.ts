/**
 * The vault's DRep id when this device holds no DRep script for it: a restored vault (a recovery
 * package carries no DRep keys) or one whose owners never shared theirs here. The DRep script is
 * the owners' DRep keys, which nothing else on the device can derive, but registering it was a
 * vault transaction: its certificate is in the vault's own history.
 *
 * Every transaction is read by its id and kept only when its bytes hash to that id. A history
 * longer than the pages read is `unchecked`, never `none`. A read that fails throws.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { drepScriptId } from '@/shared/gerovault/drep';
import type { VaultChainReader } from '@/modules/gerovault/contracts';

/** `found`: the DRep a vault transaction registered; `none`: no registration in the whole history. */
export type HistoryDRep =
  | { readonly kind: 'found'; readonly drepId: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'unchecked' };

const PAGE_SIZE = 100;
/** Pages of the history read at most: 2,000 transactions. */
export const DREP_HISTORY_PAGES = 20;

export async function vaultDRepFromHistory(
  reader: Pick<VaultChainReader, 'history' | 'txCbor'>,
  address: string,
  maxPages = DREP_HISTORY_PAGES,
): Promise<HistoryDRep> {
  for (let page = 1; page <= maxPages; page++) {
    const entries = await reader.history(address, { page, pageSize: PAGE_SIZE });
    const ids = [...new Set(entries.map(entry => entry.txHash.toLowerCase()))];
    const served = ids.length > 0 ? await reader.txCbor(ids) : new Map<string, string>();
    for (const id of ids) {
      const cbor = served.get(id);
      if (typeof cbor !== 'string') throw new Error('A transaction of the vault could not be read');
      const tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor.toLowerCase()));
      if (String(tx.getId()).toLowerCase() !== id) throw new Error('A transaction of the vault is not the one asked for');
      for (const certificate of tx.toCore().body.certificates ?? []) {
        if (certificate.__typename === Cardano.CertificateType.RegisterDelegateRepresentative
          && certificate.dRepCredential.type === Cardano.CredentialType.ScriptHash) {
          return { kind: 'found', drepId: drepScriptId(String(certificate.dRepCredential.hash)) };
        }
      }
    }
    if (entries.length < PAGE_SIZE) return { kind: 'none' };
  }
  return { kind: 'unchecked' };
}
