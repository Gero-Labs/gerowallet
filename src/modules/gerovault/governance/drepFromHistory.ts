/**
 * The vault's DRep id when this device holds no DRep script for it: a restored vault (a recovery
 * package carries no DRep keys) or one whose owners never shared theirs here. The DRep script is
 * the owners' DRep keys, which nothing else on the device can derive, but registering it was a
 * vault transaction: its certificate is in the vault's own history.
 *
 * Every transaction is read by its id and kept only when its bytes hash to that id. A registration
 * counts only when it is the vault's own (`ownedByVault`): at least `threshold` of the owners'
 * payment keys signed that transaction, and the registered credential is a script in its witness
 * set of the vault's DRep shape (`threshold` of one key per owner). Anyone can put a DRep
 * registration in a transaction that pays the vault; only the owners can sign one that spends it.
 *
 * Paging follows the rows the provider served, not the transactions they name: one transaction is
 * one row per input or output the address has in it, so a full page can name fewer than a page of
 * transactions. A history longer than the pages read is `unchecked`, never `none`. A read that
 * fails throws.
 */
import { Cardano, Serialization } from '@cardano-sdk/core';
import { drepScriptId } from '@/shared/gerovault/drep';
import { verifyEd25519 } from '@/shared/gerovault';
import type { VaultChainReader } from '@/modules/gerovault/contracts';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';

/** `found`: the DRep a vault transaction registered; `none`: no registration in the whole history. */
export type HistoryDRep =
  | { readonly kind: 'found'; readonly drepId: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'unchecked' };

/** The vault a registration must belong to: its owners' raw payment keys and their threshold. */
export interface HistoryDRepVault {
  /** Each owner's raw Ed25519 payment public key, 32 bytes of hex. */
  readonly ownerPaymentKeys: readonly string[];
  readonly threshold: number;
}

/** The owners' branch of a vault's spend context: its owners' payment keys and threshold, whichever path the context signs on. */
export function historyDRepVault(context: Pick<VaultSpendContext, 'template' | 'participants'>): HistoryDRepVault {
  const owners = new Set(context.template.owners.map(String));
  return {
    ownerPaymentKeys: context.participants.filter(p => owners.has(p.credential)).map(p => p.paymentKey),
    threshold: context.template.threshold,
  };
}

const PAGE_SIZE = 100;
/** Pages of the history read at most: 2,000 rows. */
export const DREP_HISTORY_PAGES = 20;

const hexBytes = (hex: string): Uint8Array => Uint8Array.from((hex.match(/../g) ?? []).map(byte => parseInt(byte, 16)));

/** Whether `script` is a vault DRep script: `threshold` of exactly one plain key per owner. */
function vaultDRepShape(script: Cardano.NativeScript, vault: HistoryDRepVault): boolean {
  return script.kind === Cardano.NativeScriptKind.RequireNOf
    && script.required === vault.threshold
    && script.scripts.length === vault.ownerPaymentKeys.length
    && script.scripts.every(s => s.kind === Cardano.NativeScriptKind.RequireSignature);
}

/** The vault DRep this transaction registered, when at least `threshold` owners signed it. */
async function ownedByVault(tx: Serialization.Transaction, id: string, vault: HistoryDRepVault): Promise<string | undefined> {
  const core = tx.toCore();
  const registered = (core.body.certificates ?? []).flatMap(certificate => (
    certificate.__typename === Cardano.CertificateType.RegisterDelegateRepresentative
      && certificate.dRepCredential.type === Cardano.CredentialType.ScriptHash
      ? [String(certificate.dRepCredential.hash).toLowerCase()]
      : []
  ));
  if (registered.length === 0) return undefined;
  const owners = new Set(vault.ownerPaymentKeys.map(key => key.toLowerCase()));
  const message = hexBytes(id);
  let signed = 0;
  for (const [vkey, signature] of core.witness.signatures ?? new Map()) {
    const key = String(vkey).toLowerCase();
    if (!owners.has(key)) continue;
    owners.delete(key);
    if (await verifyEd25519(hexBytes(key), hexBytes(String(signature)), message)) signed++;
  }
  if (signed < vault.threshold) return undefined;
  const shaped = new Set((core.witness.scripts ?? [])
    .filter((script): script is Cardano.NativeScript => script.__type === Cardano.ScriptType.Native && vaultDRepShape(script, vault))
    .map(script => String(Serialization.NativeScript.fromCore(script).hash()).toLowerCase()));
  return registered.find(hash => shaped.has(hash));
}

export async function vaultDRepFromHistory(
  reader: Pick<VaultChainReader, 'history' | 'txCbor'>,
  address: string,
  vault: HistoryDRepVault,
  maxPages = DREP_HISTORY_PAGES,
): Promise<HistoryDRep> {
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
      const hash = await ownedByVault(tx, id, vault);
      if (hash) return { kind: 'found', drepId: drepScriptId(hash) };
    }
    if (rows < PAGE_SIZE) return { kind: 'none' };
  }
  return { kind: 'unchecked' };
}
