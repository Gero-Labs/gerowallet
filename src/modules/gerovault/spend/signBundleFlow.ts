/**
 * Background side of `GEROVAULT_SIGN_VAULT_BUNDLE`: this wallet's own signature on a vault spend,
 * made where the root key is, so no extension page ever holds it.
 *
 * In order:
 * 1. the spending password, checked under the wallet's back-off (`verifySpendingPassword`);
 * 2. the vault, read again from this wallet's own store, accepted, on a network the slice opens and
 *    the wallet's own, and this wallet one of its owners;
 * 3. the bundle, parsed again as a file would be, and held to the same sheet the screen showed
 *    (`reviewBundle`), against the worker's own chain tip and the wallet's other accepted vaults;
 * 4. the key at the record's own index, `m/1854'/1815'/0'/0/i`, which must hash to the credential
 *    the record holds for this wallet;
 * 5. for a stake or DUST operation (the sheet's own reading of the body, never the page's word),
 *    also the stake key at `m/1854'/1815'/0'/2/i`, which must hash to the record's stake key for
 *    this wallet and be in the stake script; and when the operation's collateral is this wallet's
 *    own first address, that address's CIP-1852 payment key (`signCollateralWithRootKey`);
 * 6. signatures over the transaction id only, after which the opened root key bytes are
 *    overwritten.
 *
 * Only the `VaultWitnessFile` goes back. Never log `input`: it holds the spending password.
 * Kept free of page-only imports: the background imports this file.
 */
import {
  SIGNING_FILE_VERSION,
  SLICE_NETWORKS,
  UNSIGNED_BUNDLE_TYPE,
  vaultNetworkOf,
  type VaultRecord,
  type VaultWitnessFile,
} from '@/modules/gerovault/contracts';
import { backupPathOpensAtMs, ROLE, type VaultNetwork } from '@/shared/gerovault';
import { witnessPlanOf } from '@/modules/gerovault/dust/operations';
import { parseUnsignedBundle, checkBundleForVault, signingFileText } from './bundle';
import { VaultSpendError } from './errors';
import { knownVaultsOf, reviewBundle } from './review';
import {
  accountFirstAddress,
  signCollateralWithRootKey,
  signerSupport,
  signVaultRoleWithRootKey,
  signWithRootKey,
  type SignerWallet,
} from './signer';
import { spendContextOf } from './vaultSpendContext';
import { createWitnessFile, verifyOwnWitness } from './witnesses';

/**
 * - `not-found`: no logged-in wallet, another wallet than the request names, or no such vault.
 * - `not-supported`: a wallet that cannot sign a vault spend here (hardware, PassKey, Google, watch).
 * - `wrong-password`: the spending password was refused, or did not open the stored key.
 * - `not-accepted`: a candidate vault is never signed for.
 * - `network-closed`: the vault is on a network the slice keeps closed, or not on the wallet's own.
 * - `vault-invalid`: the stored record does not give the scripts and keys it claims.
 * - `not-owner`: this wallet holds no owner key of the vault.
 * - `bundle-invalid`: the bundle is malformed, or for another vault or network.
 * - `bundle-refused`: the sheet refuses it (`detail` lists the refusal codes).
 * - `key-mismatch`: the key at the record's index is not the one the vault holds for this wallet.
 * A back-off wait is the background's own error (`UnlockThrottledError`), passed through unchanged.
 */
export type SignVaultBundleErrorCode =
  | 'not-found'
  | 'not-supported'
  | 'wrong-password'
  | 'not-accepted'
  | 'network-closed'
  | 'vault-invalid'
  | 'not-owner'
  | 'bundle-invalid'
  | 'bundle-refused'
  | 'key-mismatch';

export class SignVaultBundleError extends Error {
  readonly code: SignVaultBundleErrorCode;
  readonly detail?: string;

  constructor(code: SignVaultBundleErrorCode, detail?: string) {
    super(`Could not sign the vault transaction: ${code}`);
    this.name = 'SignVaultBundleError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

const fail = (code: SignVaultBundleErrorCode, detail?: string): never => {
  throw new SignVaultBundleError(code, detail);
};

const HEX32 = /^[0-9a-f]{64}$/;

/**
 * `publicKey` and `accountIndex`: the wallet's CIP-1852 account public key (bech32) and account,
 * read only to sign for collateral at its first address.
 */
export type SignBundleWallet = SignerWallet & {
  readonly id: number;
  readonly network?: unknown;
  readonly publicKey?: unknown;
  readonly accountIndex?: unknown;
};

/** How far a stored tip may sit from the network's clock and still count as this network's. */
export const TIP_CLOCK_TOLERANCE_MS = 24 * 3600 * 1000;

/**
 * `slot` as the current slot of `network`, or null when it cannot be: a tip whose slot, read on this
 * network's clock, lies more than a day away from `nowMs` belongs to another network (or is long
 * stale). Shelley slots last one second on every vault network.
 */
export function slotOnNetwork(network: VaultNetwork, slot: unknown, nowMs: number): number | null {
  if (typeof slot !== 'number' || !Number.isSafeInteger(slot) || slot < 0) return null;
  const at = backupPathOpensAtMs(network, slot);
  return at !== undefined && Math.abs(at - nowMs) <= TIP_CLOCK_TOLERANCE_MS ? slot : null;
}

export interface SignVaultBundleDeps {
  /** The wallet the background has logged in, or null. */
  wallet(): SignBundleWallet | null | undefined;
  /** The wallet's own check, counted toward its back-off; throws while a wait runs. */
  verifyPassword(password: string): Promise<boolean>;
  /** The single reader for a stored root key (`decryptPrivateKey`); throws on a wrong password. */
  decryptRootKey(encryptedPrivateKey: string, password: string): Uint8Array;
  getVault(walletId: number, vaultId: string): Promise<VaultRecord | undefined>;
  /** The wallet's accepted vaults on `network`, for the sheet's "moves to vault X". */
  acceptedVaults(walletId: number, network: VaultNetwork): Promise<readonly VaultRecord[]>;
  /** The worker's chain tip slot on `network`, or null when it has none for that network (`slotOnNetwork`). */
  currentSlot(network: VaultNetwork): number | null;
  /** The worker's own collateral percentage of the protocol, for a DUST operation's collateral bound. */
  collateralPercentage?(network: VaultNetwork): number | null;
  /** The worker's own Plutus V3 cost model, for a DUST operation's script data hash. */
  plutusV3CostModel?(network: VaultNetwork): readonly number[] | null;
  /** Whether this device built `txId` for this wallet (`builtOperations.ts`). */
  builtHere?(walletId: number, txId: string): Promise<boolean>;
  now?(): number;
}

function asSpendFailure(error: unknown): never {
  if (error instanceof VaultSpendError) {
    if (error.code === 'NOT_AN_OWNER') return fail('not-owner');
    if (error.code === 'KEY_MISMATCH') return fail('key-mismatch');
    if (error.code === 'BUNDLE_INVALID' || error.code === 'BUNDLE_OTHER_VAULT') return fail('bundle-invalid', error.detail);
    if (error.code === 'WITNESS_INVALID') return fail('key-mismatch', error.detail);
  }
  return fail('vault-invalid');
}

export async function signVaultBundleFlow(
  input: { readonly walletId?: unknown; readonly vaultId?: unknown; readonly bundle?: unknown; readonly password?: unknown },
  deps: SignVaultBundleDeps,
): Promise<VaultWitnessFile> {
  const wallet = deps.wallet();
  if (!wallet || typeof input?.walletId !== 'number' || wallet.id !== input.walletId) return fail('not-found');
  if (signerSupport(wallet) !== 'software' || !wallet.encryptedPrivateKey) return fail('not-supported');
  const password = input.password;
  if (typeof password !== 'string' || !password) return fail('wrong-password');
  if (!(await deps.verifyPassword(password))) return fail('wrong-password');

  const vaultId = input.vaultId;
  if (typeof vaultId !== 'string' || !HEX32.test(vaultId)) return fail('not-found');
  const record = await deps.getVault(wallet.id, vaultId);
  if (!record) return fail('not-found');
  if (record.status !== 'accepted') return fail('not-accepted');
  if (!SLICE_NETWORKS.includes(record.network) || vaultNetworkOf(wallet.network) !== record.network) return fail('network-closed');
  const context = await spendContextOf(record).catch(asSpendFailure);

  // The bundle as a file would be read, never as the page shaped it.
  const raw = input.bundle as { type?: unknown; version?: unknown } | null | undefined;
  if (!raw || typeof raw !== 'object' || raw.type !== UNSIGNED_BUNDLE_TYPE || raw.version !== SIGNING_FILE_VERSION) return fail('bundle-invalid', 'shape');
  let bundle: ReturnType<typeof parseUnsignedBundle>;
  try {
    bundle = parseUnsignedBundle(signingFileText(raw));
    checkBundleForVault(bundle, context);
  } catch (error) {
    return asSpendFailure(error);
  }
  // Everything the sheet checks a DUST operation's collateral and scripts against is this worker's
  // own: its protocol parameters, this wallet's first address, and whether this device built it.
  const collateralPercentage = deps.collateralPercentage?.(record.network) ?? null;
  const costModel = deps.plutusV3CostModel?.(record.network) ?? null;
  const ownFirstAddress = await accountFirstAddress(wallet.publicKey, record.network);
  const builtHere = deps.builtHere ? await deps.builtHere(wallet.id, bundle.txId).catch(() => false) : false;
  const review = await reviewBundle(bundle, context, {
    currentSlot: deps.currentSlot(record.network),
    knownVaults: knownVaultsOf(await deps.acceptedVaults(wallet.id, record.network), record.vaultId),
    ...(collateralPercentage !== null ? { collateralPercentage } : {}),
    ...(costModel !== null ? { plutusV3CostModel: costModel } : {}),
    ...(ownFirstAddress ? { ownCollateralAddressHex: ownFirstAddress.hex } : {}),
    builtHere,
  });
  if (review.status !== 'ready') return fail('bundle-refused', review.refusals.map(refusal => refusal.code).join(','));
  const plan = witnessPlanOf(review.operation, context);
  if (plan.stake && !context.stakeOwners.includes(context.self.stakeKeyHash)) return fail('not-owner');
  // Collateral is signed for only when it is this wallet's own first address, the whole address,
  // and only on the device that built the transaction (the sheet refused any other).
  const operation = review.operation;
  const collateralInput = operation && (operation.kind === 'dust_register' || operation.kind === 'dust_deregister') ? operation.collateral.inputs[0] : undefined;
  const ownCollateral = builtHere && !!ownFirstAddress && collateralInput?.output.address.hex === ownFirstAddress.hex;
  const accountIndex = wallet.accountIndex ?? 0;

  let rootKey: Uint8Array | undefined;
  try {
    let opened: Uint8Array;
    try {
      opened = deps.decryptRootKey(wallet.encryptedPrivateKey, password);
    } catch {
      return fail('wrong-password');
    }
    rootKey = Uint8Array.from(opened);
    opened.fill(0);
    const witnesses = [await signWithRootKey(rootKey, context.ownIndex, context.self.credential, bundle.txId).catch(asSpendFailure)];
    if (plan.stake) {
      witnesses.push(await signVaultRoleWithRootKey(rootKey, ROLE.STAKE, context.ownIndex, context.self.stakeKeyHash, bundle.txId).catch(asSpendFailure));
    }
    if (ownCollateral && plan.collateralPayer !== null && typeof wallet.publicKey === 'string' && typeof accountIndex === 'number') {
      witnesses.push(await signCollateralWithRootKey(rootKey, accountIndex, wallet.publicKey, plan.collateralPayer, bundle.txId).catch(asSpendFailure));
    }
    await verifyOwnWitness(witnesses, bundle, context, plan).catch(asSpendFailure);
    return createWitnessFile(bundle, context.self, witnesses, deps.now?.() ?? Date.now());
  } finally {
    rootKey?.fill(0);
  }
}
