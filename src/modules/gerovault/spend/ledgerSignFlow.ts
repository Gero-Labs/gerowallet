/**
 * The Ledger's own entry for a vault signature (GV-106, issue 1862), background side. The generic
 * Ledger signer (`ledger.txToLedger`) keeps refusing every vault key and every transaction that
 * touches a vault (`vaultSignGuard.ts`); a vault owner's Ledger signs through these three steps only,
 * for the one transaction the worker checked:
 *
 * 1. `prepareLedgerVaultSign`: the same checks as the software signer (`checkedSignRequest`: the
 *    vault read again, the bundle read again and held to the sheet), for a Ledger wallet. It answers
 *    the body, the vault index and the witness roles the transaction needs (payment `0/i`, plus stake
 *    `2/i` and DRep `3/i` when it acts on the vault's stake credential or as its DRep), and grants an
 *    allowance for that transaction id: worker memory, one per wallet, five minutes.
 * 2. `beginLedgerVaultSign`: the page asks right before the device call; this uses the allowance up.
 *    A second device call for the same id, or one for another id, is refused here.
 * 3. `finishLedgerVaultSign`: the device's witnesses. Each must be for a role the transaction needs,
 *    once, with a key that hashes to the one the vault record holds for this owner in that role, and
 *    must verify over the transaction id (`verifyOwnWitness`); then the witness file is made here.
 *
 * The page never decides what is signed: it relays the body the worker checked and the witnesses
 * the device returned. A Keystone (GV-108) and a Trezor (GV-107) sign through the same three steps,
 * under their own message types and allowances (`deps.walletType`). A Keystone's page shows the body
 * as a full sign request; a Trezor is never asked for a DRep witness: its firmware has no DRep
 * certificates and no votes (`trezor/trezorVaultRules.ts`).
 * Kept free of page-only imports: the background imports this file.
 */
import { Ed25519PublicKey, Ed25519PublicKeyHex, ready } from '@cardano-sdk/crypto';
import type { UnsignedTxBundle, VaultVkeyWitness, VaultWitnessFile } from '@/modules/gerovault/contracts';
import type { VaultNetwork } from '@/shared/gerovault';
import { WalletType } from '@/models/types';
import { isVaultKeyHardware } from '@/modules/gerovault/vaultHardware';
import { checkedSignRequest, SignVaultBundleError, type SignBundleWallet, type SignVaultBundleDeps } from './signBundleFlow';
import { drepWitnessNeeded, stakeWitnessNeeded } from './stakeWitness';
import type { VaultSpendContext } from './vaultSpendContext';
import { createWitnessFile, verifyOwnWitness } from './witnesses';
import { VaultSpendError } from './errors';

/** The owner's vault keys a transaction needs, in the order the witness file lists them. */
export type LedgerWitnessRole = 'payment' | 'stake' | 'drep';
const ROLES: readonly LedgerWitnessRole[] = ['payment', 'stake', 'drep'];

/** How long a checked transaction waits for the device, and then for its witnesses. */
export const LEDGER_VAULT_ALLOWANCE_TTL_MS = 5 * 60_000;

export interface LedgerVaultSignPlan {
  readonly txId: string;
  readonly bodyCbor: string;
  readonly network: VaultNetwork;
  readonly ownIndex: number;
  readonly roles: readonly LedgerWitnessRole[];
  /** The vault's own address (bech32): an output paying it is the change. */
  readonly vaultAddress: string;
  /** The key hash the vault record holds for this owner in each role: a Keystone request names them, and a Trezor's witnesses are matched by them. */
  readonly keyHashes: Readonly<Partial<Record<LedgerWitnessRole, string>>>;
}

interface Allowance {
  readonly walletId: number;
  readonly vaultId: string;
  readonly txId: string;
  readonly roles: readonly LedgerWitnessRole[];
  readonly keyHashes: Readonly<Partial<Record<LedgerWitnessRole, string>>>;
  readonly bundle: UnsignedTxBundle;
  readonly context: VaultSpendContext;
  state: 'granted' | 'signing';
  expiresAt: number;
}

/** The allowances of one worker: one per wallet, in memory only (a restart loses it: the page prepares again). */
export function createLedgerVaultAllowances() {
  const byWallet = new Map<number, Allowance>();
  const live = (walletId: number, now: number): Allowance | undefined => {
    const a = byWallet.get(walletId);
    if (a && now >= a.expiresAt) {
      byWallet.delete(walletId);
      return undefined;
    }
    return a;
  };
  return {
    grant(allowance: Omit<Allowance, 'state' | 'expiresAt'>, now: number): void {
      byWallet.set(allowance.walletId, { ...allowance, state: 'granted', expiresAt: now + LEDGER_VAULT_ALLOWANCE_TTL_MS });
    },
    /**
     * Uses the allowance up for one device call. False for anything but a granted, unused `txId`.
     * A device call that fails after this leaves the allowance `signing` until it expires; a retry
     * prepares again, and `grant` replaces it (one per wallet), so it never blocks the retry.
     */
    begin(walletId: number, vaultId: unknown, txId: unknown, now: number): boolean {
      const a = live(walletId, now);
      if (!a || a.state !== 'granted' || a.txId !== txId || a.vaultId !== vaultId) return false;
      a.state = 'signing';
      a.expiresAt = now + LEDGER_VAULT_ALLOWANCE_TTL_MS;
      return true;
    },
    /** The allowance a device call is running for, taken off: one set of witnesses per call. */
    take(walletId: number, vaultId: unknown, txId: unknown, now: number): Allowance | undefined {
      const a = live(walletId, now);
      if (!a || a.state !== 'signing' || a.txId !== txId || a.vaultId !== vaultId) return undefined;
      byWallet.delete(walletId);
      return a;
    },
  };
}

export type LedgerVaultAllowances = ReturnType<typeof createLedgerVaultAllowances>;

export interface LedgerVaultSignDeps extends Pick<SignVaultBundleDeps, 'getVault' | 'acceptedVaults' | 'currentSlot' | 'clockSlot' | 'now'> {
  wallet(): (SignBundleWallet & { readonly accountIndex?: number; readonly parentWalletId?: number }) | null | undefined;
  readonly allowances: LedgerVaultAllowances;
  /** The device these steps sign on: a Ledger unless said otherwise. */
  readonly walletType?: typeof WalletType.Ledger | typeof WalletType.Keystone | typeof WalletType.Trezor;
}

const fail = (code: ConstructorParameters<typeof SignVaultBundleError>[0], detail?: string): never => {
  throw new SignVaultBundleError(code, detail);
};

function ledgerWallet(input: { readonly walletId?: unknown }, deps: LedgerVaultSignDeps) {
  const wallet = deps.wallet();
  if (!wallet || typeof input?.walletId !== 'number' || wallet.id !== input.walletId) return fail('not-found');
  // Account #0 only: the vault keys belong to the device, as for every wallet (canHoldVaultKeys).
  // A device not listed for vault keys signs nothing here (`vaultHardware.ts`).
  if (wallet.type !== (deps.walletType ?? WalletType.Ledger) || !isVaultKeyHardware(wallet.type)) return fail('not-supported');
  if ((wallet.accountIndex ?? 0) !== 0 || wallet.parentWalletId != null) return fail('not-supported');
  return wallet;
}

/** Step 1: the checked transaction and what the device is to sign it with. Throws `SignVaultBundleError`. */
export async function prepareLedgerVaultSign(
  input: { readonly walletId?: unknown; readonly vaultId?: unknown; readonly bundle?: unknown },
  deps: LedgerVaultSignDeps,
): Promise<LedgerVaultSignPlan> {
  const wallet = ledgerWallet(input, deps);
  const { record, context, bundle } = await checkedSignRequest(wallet, input, deps);
  const roles: LedgerWitnessRole[] = ['payment'];
  if (stakeWitnessNeeded(bundle.bodyCbor, context)) roles.push('stake');
  if (drepWitnessNeeded(bundle.bodyCbor, context)) {
    // A Trezor cannot sign as the vault's DRep: no allowance, and the page says so (GV-107).
    if (wallet.type === WalletType.Trezor) return fail('not-supported', 'governance');
    if (!context.self.drepKeyHash) return fail('key-mismatch', 'This owner has no DRep key in the vault');
    roles.push('drep');
  }
  const keyHashes = { payment: context.self.credential, stake: context.self.stakeKeyHash, ...(context.self.drepKeyHash ? { drep: context.self.drepKeyHash } : {}) };
  deps.allowances.grant({
    walletId: wallet.id,
    vaultId: record.vaultId,
    txId: bundle.txId,
    roles,
    keyHashes,
    bundle,
    context,
  }, deps.now?.() ?? Date.now());
  return {
    txId: bundle.txId,
    bodyCbor: bundle.bodyCbor,
    network: record.network,
    ownIndex: context.ownIndex,
    roles,
    vaultAddress: context.baseAddress,
    keyHashes: Object.fromEntries(roles.map(role => [role, keyHashes[role]])),
  };
}

/** Step 2: right before the device call. Throws `not-authorized` unless `txId` was just prepared and not begun. */
export function beginLedgerVaultSign(input: { readonly walletId?: unknown; readonly vaultId?: unknown; readonly txId?: unknown }, deps: LedgerVaultSignDeps): { readonly begun: true } {
  const wallet = ledgerWallet(input, deps);
  if (!deps.allowances.begin(wallet.id, input.vaultId, input.txId, deps.now?.() ?? Date.now())) return fail('not-authorized');
  return { begun: true };
}

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

/** Step 3: the device's witnesses, checked against the record, as this owner's witness file. Throws `SignVaultBundleError`. */
export async function finishLedgerVaultSign(
  input: { readonly walletId?: unknown; readonly vaultId?: unknown; readonly txId?: unknown; readonly witnesses?: unknown },
  deps: LedgerVaultSignDeps,
): Promise<VaultWitnessFile> {
  const wallet = ledgerWallet(input, deps);
  const allowance = deps.allowances.take(wallet.id, input.vaultId, input.txId, deps.now?.() ?? Date.now());
  if (!allowance) return fail('not-authorized');
  if (!Array.isArray(input.witnesses)) return fail('key-mismatch', 'No witnesses');
  await ready();
  const byRole = new Map<LedgerWitnessRole, VaultVkeyWitness>();
  for (const w of input.witnesses as unknown[]) {
    const { role, vkey, signature } = (w ?? {}) as { role?: unknown; vkey?: unknown; signature?: unknown };
    if (typeof role !== 'string' || !allowance.roles.includes(role as LedgerWitnessRole) || byRole.has(role as LedgerWitnessRole)) {
      return fail('key-mismatch', 'A witness for a key that was not asked');
    }
    if (typeof vkey !== 'string' || !HEX64.test(vkey) || typeof signature !== 'string' || !HEX128.test(signature)) return fail('key-mismatch', 'Malformed witness');
    const hash = Ed25519PublicKey.fromHex(Ed25519PublicKeyHex(vkey)).hash().hex();
    if (hash !== allowance.keyHashes[role as LedgerWitnessRole]) return fail('key-mismatch', `The ${role} key is not this owner's`);
    byRole.set(role as LedgerWitnessRole, Object.freeze({ vkey, signature }));
  }
  if (allowance.roles.some(role => !byRole.has(role))) return fail('key-mismatch', 'A witness the transaction needs is missing');
  const witnesses = ROLES.filter(role => byRole.has(role)).map(role => byRole.get(role) as VaultVkeyWitness);
  try {
    await verifyOwnWitness(witnesses, allowance.bundle, allowance.context);
  } catch (error) {
    return fail('key-mismatch', error instanceof VaultSpendError ? error.detail : undefined);
  }
  return createWitnessFile(allowance.bundle, allowance.context.self, witnesses, deps.now?.() ?? Date.now());
}
