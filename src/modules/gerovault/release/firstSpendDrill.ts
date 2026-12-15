/**
 * The recommended first test of a vault (GV-21, amended 8 Dec 2026): has the vault already sent one
 * transaction signed by its owners? Until it has, the vault page suggests a small test: put a little
 * in, then make a small request back out, so every owner knows they can sign before larger amounts
 * go in. It is only a suggestion: deposits are not limited and the address is always shown.
 *
 * The test is done when the vault's own history holds a transaction that spent from it on the
 * owners' path: its witness set carries the vault's payment script (the ledger refuses a script
 * witness the transaction does not need, so only a spend from the vault carries it), and at least
 * the owners' threshold of their payment keys signed its id (a backup holder's claim does not
 * count). Read through `scanVaultHistory`, every transaction proven by its id. A spend whose payment
 * script came by reference input is not recognised, so the suggestion stays up. A history that
 * cannot be read, or is longer than the scan reads, is `unknown`, and nothing is suggested.
 */
import { Serialization } from '@cardano-sdk/core';
import type { VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { parseVaultPublicKeys, parseVaultScript, vaultKeyHashes } from '@/shared/gerovault';
import { vaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import { ownerSignatureCount, scanVaultHistory, vaultOwnersOf, type VaultOwners } from '@/modules/gerovault/chain/historyScan';

/** `done`: the vault spent once on the owners' path (`txId`); `in_force`: not yet; `unknown`: not read. */
export type DrillState =
  | { readonly kind: 'done'; readonly txId: string }
  | { readonly kind: 'in_force' }
  | { readonly kind: 'unknown' };

/** What recognises a vault's own spend: its payment script hash and its owners. */
export interface DrillVault extends VaultOwners {
  readonly paymentScriptHash: string;
}

export function drillVaultOf(context: Pick<VaultSpendContext, 'template' | 'participants' | 'paymentScriptHash'>): DrillVault {
  return { ...vaultOwnersOf(context), paymentScriptHash: context.paymentScriptHash.toLowerCase() };
}

/** Whether `tx` spent from the vault on the owners' path. */
async function ownersSpend(tx: Serialization.Transaction, id: string, vault: DrillVault): Promise<boolean> {
  const scripts = tx.toCore().witness.scripts ?? [];
  const carriesPaymentScript = scripts.some(script => String(Serialization.Script.fromCore(script).hash()).toLowerCase() === vault.paymentScriptHash);
  return carriesPaymentScript && await ownerSignatureCount(tx, id, vault) >= vault.threshold;
}

/** The drill state of the vault at `address`, from its own history. Never throws: a failed read is `unknown`. */
export async function vaultDrillState(
  reader: Pick<VaultChainReader, 'history' | 'txCbor'>,
  address: string,
  vault: DrillVault,
  maxPages?: number,
): Promise<DrillState> {
  try {
    const scan = await scanVaultHistory(reader, address, async (tx, id) => (await ownersSpend(tx, id, vault) ? id : undefined), maxPages);
    if (scan.kind === 'found') return { kind: 'done', txId: scan.value };
    return scan.kind === 'none' ? { kind: 'in_force' } : { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}

/**
 * What recognises a stored vault's own spend, and its address, from the record's scripts and keys
 * alone. Not through a spend context: that needs this wallet to be an owner, and a backup holder's
 * device reads the test too. Each owner's stored key must give its stored hash. Throws when
 * the record does not read.
 */
export async function drillTargetOf(record: VaultRecord): Promise<{ readonly address: string; readonly vault: DrillVault }> {
  const facts = vaultFacts(record);
  if (!facts) throw new Error('The vault scripts do not read');
  const parsed = parseVaultScript(facts.payment.script);
  const ownerPaymentKeys: string[] = [];
  for (const owner of parsed.owners) {
    const stored = record.participants.find(p => p.role === 'owner' && p.credential === String(owner));
    if (!stored) throw new Error('An owner of the script is not in the record');
    const keys = parseVaultPublicKeys(stored.vaultKeys);
    if ((await vaultKeyHashes(keys)).payment !== stored.credential) throw new Error('An owner key does not give its stored hash');
    ownerPaymentKeys.push(keys.payment);
  }
  return {
    address: String(facts.addresses.base),
    vault: { ownerPaymentKeys, threshold: parsed.threshold, paymentScriptHash: String(facts.payment.hash).toLowerCase() },
  };
}

/** The drill state of a stored vault through `reader`, owner or backup holder. Never throws: a record that does not read is `unknown`. */
export async function recordDrillState(record: VaultRecord, reader: Pick<VaultChainReader, 'history' | 'txCbor'>): Promise<DrillState> {
  try {
    const { address, vault } = await drillTargetOf(record);
    return await vaultDrillState(reader, address, vault);
  } catch {
    return { kind: 'unknown' };
  }
}

/** What the vault screens read of a vault's first test: its state, from the vault's own history. A test hands in its own. */
export interface DrillInputs {
  state(record: VaultRecord): Promise<DrillState>;
}
