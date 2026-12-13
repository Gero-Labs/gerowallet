/**
 * Background side of `GEROVAULT_SIGN_VAULT_BUNDLE`: this wallet's own signature on a vault spend,
 * made where the root key is, so no extension page ever holds it.
 *
 * In order:
 * 1. the spending password, checked under the wallet's back-off (`verifySpendingPassword`); for a
 *    PassKey (PRF) wallet instead the root key bytes its PassKey opened in the page (96 bytes, or
 *    the request is refused), and the spending password too when the wallet set one;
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
 * Only the `VaultWitnessFile` goes back. Never log `input`: it holds the spending password or the
 * root key bytes. Those bytes are overwritten here on every path, the request's own copy too.
 * Kept free of page-only imports: the background imports this file.
 */
import {
  SIGNING_FILE_VERSION,
  isVaultNetwork,
  UNSIGNED_BUNDLE_TYPE,
  vaultNetworkOf,
  type UnsignedTxBundle,
  type VaultRecord,
  type VaultWitnessFile,
} from '@/modules/gerovault/contracts';
import { backupPathOpensAtMs, backupPathSlotAt, DREP_ROLE, ROLE, type VaultNetwork } from '@/shared/gerovault';
import { parseUnsignedBundle, checkBundleForVault, signingFileText } from './bundle';
import { VaultSpendError } from './errors';
import { knownVaultsOf, reviewBundle } from './review';
import { accountFirstAddress, signCollateralWithRootKey, signerSupport, signWithRootKey, type SignerWallet } from './signer';
import { backupSpendContextOf, spendContextOf, type VaultSpendContext } from './vaultSpendContext';
import { drepWitnessNeeded, stakeWitnessNeeded } from './stakeWitness';
import { witnessPlanOf } from '@/modules/gerovault/dust/operations';
import { createWitnessFile, verifyOwnWitness } from './witnesses';

/**
 * - `not-found`: no logged-in wallet, another wallet than the request names, or no such vault.
 * - `not-supported`: a wallet that cannot sign a vault spend here (hardware, Google, watch), or a
 *   PassKey wallet's request that carries no root key bytes.
 * - `wrong-password`: the spending password was refused, or did not open the stored key; for a
 *   PassKey wallet, bytes that are not a root key, or a missing spending password where the wallet
 *   set one (`detail: 'password-required'`).
 * - `not-accepted`: a candidate vault is never signed for.
 * - `network-closed`: the vault is on a network this build has no vaults on, or not on the wallet's own.
 * - `vault-invalid`: the stored record does not give the scripts and keys it claims.
 * - `not-owner`: this wallet holds no owner key of the vault.
 * - `bundle-invalid`: the bundle is malformed, or for another vault or network.
 * - `bundle-refused`: the sheet refuses it (`detail` lists the refusal codes).
 * - `key-mismatch`: the key at the record's index is not the one the vault holds for this wallet.
 * - `not-authorized`: a Ledger step for a transaction the worker did not prepare, or already used (`ledgerSignFlow.ts`).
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
  | 'key-mismatch'
  | 'not-authorized';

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
  readonly accountIndex?: number;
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
  /**
   * The slot `network`'s clock reads now (`backupPathSlotAt`), for a backup holder's claim: it needs
   * no Gero service, so no synced tip either (GV-71). Default: this device's clock.
   */
  clockSlot?(network: VaultNetwork): number | null;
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

/** A Bip32 root key: 96 bytes. */
export const ROOT_KEY_BYTES = 96;

/** The root key bytes a page handed over (a byte array, as a message carries them), or undefined for anything else. */
function readRootKeyBytes(value: unknown): Uint8Array | undefined {
  if (value instanceof Uint8Array) return value.length === ROOT_KEY_BYTES ? Uint8Array.from(value) : undefined;
  if (!Array.isArray(value) || value.length !== ROOT_KEY_BYTES) return undefined;
  if (!value.every(b => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255)) return undefined;
  return Uint8Array.from(value as number[]);
}

/** Overwrites what the request carried: the worker keeps no copy of a root key past the request. */
function wipeHanded(value: unknown): void {
  if (value instanceof Uint8Array) value.fill(0);
  else if (Array.isArray(value)) value.fill(0);
}

/**
 * Steps 2 and 3 of a vault signature, the same for every signer (the software one here, the Ledger
 * entry in `ledgerSignFlow.ts`): the vault read again from this wallet's own store, accepted (or a
 * backup holder's candidate), on its own network, and the bundle read again as a file and held to
 * the sheet the screen showed. Throws `SignVaultBundleError`.
 */
export async function checkedSignRequest(
  wallet: SignBundleWallet,
  input: { readonly vaultId?: unknown; readonly bundle?: unknown },
  deps: Pick<SignVaultBundleDeps, 'getVault' | 'acceptedVaults' | 'currentSlot' | 'clockSlot' | 'now' | 'collateralPercentage' | 'plutusV3CostModel' | 'builtHere'>,
): Promise<{ readonly record: VaultRecord; readonly context: VaultSpendContext; readonly bundle: UnsignedTxBundle; readonly plan: ReturnType<typeof witnessPlanOf>; readonly ownCollateral: boolean }> {
  const vaultId = input.vaultId;
  if (typeof vaultId !== 'string' || !HEX32.test(vaultId)) return fail('not-found');
  const record = await deps.getVault(wallet.id, vaultId);
  if (!record) return fail('not-found');
  // A backup holder signs a claim on the dated backup path (GV-71), from a restored candidate too:
  // the review then holds the transaction to the date, and no Gero service is read.
  const backupPath = record.participants.some(p => p.self === true && p.role === 'backupHolder');
  if (!backupPath && record.status !== 'accepted') return fail('not-accepted');
  if (backupPath && record.status !== 'accepted' && record.status !== 'candidate') return fail('not-accepted');
  // Never a release flag: signing is the way out of a vault this wallet already holds.
  if (!isVaultNetwork(record.network) || vaultNetworkOf(wallet.network) !== record.network) return fail('network-closed');
  const context = await (backupPath ? backupSpendContextOf(record) : spendContextOf(record)).catch(asSpendFailure);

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
  const clock = (network: VaultNetwork) => backupPathSlotAt(network, deps.now?.() ?? Date.now()) ?? null;
  // Everything the sheet checks a DUST operation's collateral and scripts against is this worker's
  // own: its protocol parameters, this wallet's first address, and whether this device built it.
  const collateralPercentage = deps.collateralPercentage?.(record.network) ?? null;
  const costModel = deps.plutusV3CostModel?.(record.network) ?? null;
  const ownFirstAddress = await accountFirstAddress(wallet.publicKey, record.network);
  const builtHere = deps.builtHere ? await deps.builtHere(wallet.id, bundle.txId).catch(() => false) : false;
  const review = await reviewBundle(bundle, context, {
    currentSlot: backupPath ? (deps.clockSlot ?? clock)(record.network) : deps.currentSlot(record.network),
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
  if (plan.plutus && (backupPath || signerSupport(wallet) !== 'software')) return fail('not-supported');
  return { record, context, bundle, plan, ownCollateral };
}

export async function signVaultBundleFlow(
  input: { readonly walletId?: unknown; readonly vaultId?: unknown; readonly bundle?: unknown; readonly password?: unknown; readonly privateKeyBytes?: unknown },
  deps: SignVaultBundleDeps,
): Promise<VaultWitnessFile> {
  let rootKey: Uint8Array | undefined;
  try {
    const wallet = deps.wallet();
    if (!wallet || typeof input?.walletId !== 'number' || wallet.id !== input.walletId) return fail('not-found');
    const support = signerSupport(wallet);
    const password = input.password;
    if (support === 'passkey') {
      // A PassKey wallet's root key was opened by its PassKey in the page (WebAuthn cannot run here),
      // as for an ordinary send. A request without it is not one this wallet can sign.
      if (input.privateKeyBytes === undefined || input.privateKeyBytes === null) return fail('not-supported');
      rootKey = readRootKeyBytes(input.privateKeyBytes);
      if (!rootKey) return fail('wrong-password');
      // The same check `WalletBg.decryptRootPrivateKey` makes: a PassKey wallet that also set a
      // spending password proves both.
      if (wallet.prfSpendingPassword) {
        if (typeof password !== 'string' || !password) return fail('wrong-password', 'password-required');
        if (!(await deps.verifyPassword(password))) return fail('wrong-password');
      }
    } else {
      if (support !== 'software' || !wallet.encryptedPrivateKey) return fail('not-supported');
      if (typeof password !== 'string' || !password) return fail('wrong-password');
      if (!(await deps.verifyPassword(password))) return fail('wrong-password');
    }

    const { context, bundle, plan, ownCollateral } = await checkedSignRequest(wallet, input, deps);

    if (!rootKey) {
      let opened: Uint8Array;
      try {
        opened = deps.decryptRootKey(wallet.encryptedPrivateKey as string, password as string);
      } catch {
        return fail('wrong-password');
      }
      rootKey = Uint8Array.from(opened);
      opened.fill(0);
    }
    // The key at the record's index must be the vault's: a root key that is not this wallet's ends here.
    const witness = await signWithRootKey(rootKey, context.ownIndex, context.self.credential, bundle.txId).catch(asSpendFailure);
    // A transaction acting on the vault's stake credential: the stake key at the same index signs too.
    const witnesses = [witness];
    if (stakeWitnessNeeded(bundle.bodyCbor, context)) {
      witnesses.push(await signWithRootKey(rootKey, context.ownIndex, context.self.stakeKeyHash, bundle.txId, ROLE.STAKE).catch(asSpendFailure));
    }
    // Acting as the vault's DRep (GV-93): the DRep key (role 3) at the same index signs too.
    if (drepWitnessNeeded(bundle.bodyCbor, context)) {
      if (!context.self.drepKeyHash) asSpendFailure(new VaultSpendError('KEY_MISMATCH', 'This owner has no DRep key in the vault'));
      witnesses.push(await signWithRootKey(rootKey, context.ownIndex, context.self.drepKeyHash as string, bundle.txId, DREP_ROLE).catch(asSpendFailure));
    }
    const accountIndex = wallet.accountIndex ?? 0;
    if (ownCollateral && plan.collateralPayer !== null && typeof wallet.publicKey === 'string' && typeof accountIndex === 'number') {
      witnesses.push(await signCollateralWithRootKey(rootKey, accountIndex, wallet.publicKey, plan.collateralPayer, bundle.txId).catch(asSpendFailure));
    }
    await verifyOwnWitness(witnesses, bundle, context, plan).catch(asSpendFailure);
    return createWitnessFile(bundle, context.self, witnesses, deps.now?.() ?? Date.now());
  } finally {
    // On every path: the worker's own copy, and the bytes the request carried.
    rootKey?.fill(0);
    wipeHanded(input?.privateKeyBytes);
  }
}
