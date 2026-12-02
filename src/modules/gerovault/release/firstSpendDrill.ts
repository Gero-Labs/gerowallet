/**
 * The first-spend drill (GV-21, Decided 26 Nov 2026, amended): after every owner has accepted, and
 * until the vault has confirmed one spend signed by the threshold, the vault's ADA stays at most
 * 100 ADA, the wallet sends no native asset to it, its Receive screen and address are hidden, and
 * the drill deposit comes from an owner's own wallet. The spend can go back to the vault itself.
 * It proves the owners can spend before anything that matters is put in. Every vault network.
 *
 * The drill is over when the vault's own history holds a transaction that spent from it on the
 * owners' path: its witness set carries the vault's payment script (the ledger refuses a script
 * witness the transaction does not need, so only a spend from the vault carries it), and at least
 * the owners' threshold of their payment keys signed its id (a backup holder's claim does not
 * count). Read through `scanVaultHistory`, every transaction proven by its id. A spend whose payment
 * script came by reference input is not recognised: the drill then stays in force, never the
 * other way round. A history that cannot be read, or is longer than the scan reads, is `unknown`,
 * and a deposit is refused until it is known.
 *
 * What is held to it: the wallet's own Send (`useDepositGuard.ts`, the built transaction) and what
 * a vault pays into another vault of this wallet (`vaultSpendCap.ts`): a drill deposit comes from
 * an owner's own wallet, never from a vault. Like the release cap, this binds honest Gero builds:
 * anyone can still send to the vault's address. Pure apart from the chain reads it is handed.
 */
import { Serialization } from '@cardano-sdk/core';
import type { VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import type { VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { parseVaultPublicKeys, parseVaultScript, vaultKeyHashes } from '@/shared/gerovault';
import { vaultFacts } from '@/modules/gerovault/detail/vaultFacts';
import { ownerSignatureCount, scanVaultHistory, vaultOwnersOf, type VaultOwners } from '@/modules/gerovault/chain/historyScan';
import { paymentScriptHashOf } from '@/modules/gerovault/detail/scriptAddress';
import type { VaultHolding } from './releaseCaps';

/** The most ADA a vault holds before its first threshold-signed spend: 100 ADA. */
export const DRILL_MAX_LOVELACE = 100_000_000n;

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
 * device has the drill to read too. Each owner's stored key must give its stored hash. Throws when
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

/** Whether this wallet is one of the vault's owners: a drill deposit comes from an owner's own wallet. */
export function isOwnerWallet(record: Pick<VaultRecord, 'participants'>): boolean {
  return (record.participants ?? []).some(p => p.self && p.role === 'owner');
}

export type DrillRefusal =
  /** The drill state could not be read: refused until it is. */
  | 'DRILL_UNKNOWN'
  /** The sending wallet is not an owner (a backup holder): the drill deposit comes from an owner. */
  | 'DRILL_NOT_OWNER'
  /** A native asset to a vault in its drill. */
  | 'DRILL_ASSETS'
  /** More than 100 ADA at the vault after the send. */
  | 'DRILL_OVER'
  /** A vault paying into another vault that is in its drill. */
  | 'DRILL_FROM_VAULT';

export type DrillCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: DrillRefusal; readonly roomLovelace?: bigint };

/**
 * Whether adding `adding` to a vault that holds `held` (null: not read) keeps its drill. `from` is
 * who pays: the wallet's own Send (`owner` or not), or another vault.
 */
export function checkDrillDeposit(state: DrillState, held: VaultHolding | null, adding: VaultHolding, from: 'owner' | 'other_wallet' | 'vault'): DrillCheck {
  if (state.kind === 'done') return { ok: true };
  if (state.kind === 'unknown') return { ok: false, reason: 'DRILL_UNKNOWN' };
  if (from === 'vault') return { ok: false, reason: 'DRILL_FROM_VAULT' };
  if (from === 'other_wallet') return { ok: false, reason: 'DRILL_NOT_OWNER' };
  if (adding.assets > 0) return { ok: false, reason: 'DRILL_ASSETS' };
  if (!held) return { ok: false, reason: 'DRILL_UNKNOWN' };
  if (held.lovelace + adding.lovelace > DRILL_MAX_LOVELACE) {
    const room = DRILL_MAX_LOVELACE - held.lovelace;
    return { ok: false, reason: 'DRILL_OVER', roomLovelace: room > 0n ? room : 0n };
  }
  return { ok: true };
}

/** One output of a send, as the drill reads it: where it goes, its ADA and how many kinds of token. */
export interface DrillOutput {
  readonly address: string;
  readonly lovelace: bigint;
  readonly assets: number;
}

export type DrillGuardResult =
  | { readonly blocked: false }
  | {
    readonly blocked: true;
    readonly vaultId: string;
    /** The record's own name, raw: screens show it through `displayLabel`. */
    readonly vaultName: string | undefined;
    readonly reason: DrillRefusal;
    readonly roomLovelace?: bigint;
  };

/** What the drill needs of a vault: its state and its holdings, each read when first needed. */
export interface DrillInputs {
  state(record: VaultRecord): Promise<DrillState>;
  held(record: VaultRecord): Promise<VaultHolding>;
}

/**
 * The drill over a send's outputs: every output to one of `records` (this wallet's vaults on the
 * network), summed per vault. `from` is who pays; for the wallet's own Send it is decided per vault
 * (`isOwnerWallet`). The first refusal, in output order.
 */
export async function firstDrillDeposit(
  outputs: readonly DrillOutput[],
  records: readonly VaultRecord[],
  from: 'wallet' | 'vault',
  inputs: DrillInputs,
): Promise<DrillGuardResult> {
  const adding = new Map<VaultRecord, VaultHolding>();
  for (const output of outputs) {
    const hash = paymentScriptHashOf(output.address);
    if (hash === undefined) continue;
    const record = records.find(r => r.paymentScriptHash?.toLowerCase() === hash);
    if (!record) continue;
    const sum = adding.get(record) ?? { lovelace: 0n, assets: 0 };
    adding.set(record, { lovelace: sum.lovelace + output.lovelace, assets: sum.assets + output.assets });
  }
  for (const [record, add] of adding) {
    const state = await inputs.state(record).catch((): DrillState => ({ kind: 'unknown' }));
    if (state.kind === 'done') continue;
    const payer = from === 'vault' ? 'vault' : isOwnerWallet(record) ? 'owner' : 'other_wallet';
    const held = payer === 'owner' && state.kind === 'in_force' ? await inputs.held(record).catch(() => null) : null;
    const check = checkDrillDeposit(state, held, add, payer);
    if (!('reason' in check)) continue;
    const name = typeof record.name === 'string' && record.name.length > 0 ? record.name : undefined;
    return {
      blocked: true,
      vaultId: record.vaultId,
      vaultName: name,
      reason: check.reason,
      ...(check.roomLovelace !== undefined ? { roomLovelace: check.roomLovelace } : {}),
    };
  }
  return { blocked: false };
}
