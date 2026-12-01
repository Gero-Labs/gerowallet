/**
 * The generic signing path never produces a vault owner's signature.
 *
 * GeroVault vaults are CIP-1854 native-script multisigs. An owner's witness for one is approved on
 * the vault screen, which shows what the vault does. The generic signers (software: WalletBg.signTx;
 * hardware: ledger.txToLedger, trezor.signTransaction, createKeystoneSignRequest) serve dApp
 * approvals and every other screen, so they refuse to give that witness:
 *
 * 1. They never sign with a CIP-1854 key other than `m/1854'/1815'/<account>'/0/0`, the one
 *    multisig key Ledger and Trezor are asked for today. A key at index 1 or above (`0/i`), or any
 *    multisig stake key (`2/i`), is refused, whatever the transaction. Once a stored vault holds a
 *    wallet's own index 0 (knownVaults.ts, `ownIndexZero`), `m/1854'/1815'/0'/0/0` is that vault's
 *    key too, and is refused as well (`assertMultisigPathsAllowed`), whatever the transaction: its
 *    inputs cannot always be resolved here, so rule 2 alone could miss a spend.
 * 2. They never sign a transaction that touches a known vault (knownVaults.ts): an input whose UTxO
 *    sits at a vault's payment script, a withdrawal or certificate under a vault's stake script, a
 *    governance vote cast by one of a vault's scripts (as a DRep or a committee member), or a mint
 *    or burn under a policy that is one of a vault's scripts.
 *    Matched by credential, never by whole address, so a spend from the vault's payment script
 *    under another stake part is caught too. Paying to a vault touches nothing.
 *
 * A refusal refuses the whole request (VAULT_SIGN_REFUSAL_MESSAGE, which signRefusalText shows in
 * the user's language). No signer hands back a witness set with the vault witness left out: like
 * every other signing refusal here, nothing is signed.
 */
import { Cardano } from '@cardano-sdk/core';
import { VAULT_SIGN_REFUSAL_MESSAGE } from '@/chrome/config';
import { coin_type, HARDENED, purpose } from '@/models/types';
import { knownVaultScriptHashes, type KnownVaultScriptHashes } from '@/shared/utils/knownVaults';
import { paymentCredential, utxoAddress, utxoIndex, walletWitnessPlan, type KeySet } from '@/shared/utils/keyCreds';
import { debugLog } from '@/utils/debug';

/** A key path as a signer holds it: text (`m/1854'/1815'/0'/0/0`) or BIP32 numbers. */
export type SigningKeyPath = string | readonly number[];

type Utxos = ReadonlyArray<Cardano.Utxo> | null | undefined;

const MULTISIG_PURPOSE = HARDENED + purpose.multisig;
const CARDANO_COIN = HARDENED + coin_type.cardano;
const MAX_HARDENED = 0xffffffff;

/** One level of a text path as its BIP32 number, NaN for anything that is not one. */
const level = (part: string): number => {
  const match = /^(\d+)(')?$/.exec(part);
  if (!match) return Number.NaN;
  return Number(match[1]) + (match[2] ? HARDENED : 0);
};

const withoutRoot = (path: string): string => path.replace(/^m\//, '');

/**
 * The levels of a text path as the signers' own parsers split it, which are more forgiving than
 * `level`: an `m` root in either case, empty levels dropped (`m//1854'`), spaces around a level
 * (Keystone's parsePathString, Trezor Connect, resolver.parseDerivationPath).
 */
const tolerantParts = (path: string): string[] => {
  const parts = path.split('/').map(part => part.trim()).filter(part => part.length > 0);
  return parts[0]?.toLowerCase() === 'm' ? parts.slice(1) : parts;
};

/**
 * Every number one of those parsers could read a level as, the hardened mark aside: `parseInt`
 * in base 10 (`01854`, `1854x`), `parseInt` choosing the base itself (`0x73e`), and `Number`.
 */
const tolerantNumbers = (part: string): number[] => {
  const digits = part.replace(/'/g, '');
  return [parseInt(digits, 10), Number(digits), /^[+-]?0x/i.test(digits) ? parseInt(digits, 16) : Number.NaN];
};

/** The levels of a text path read forgivingly, base 10, hardened wherever a level carries a `'`. */
const tolerantLevels = (path: string): number[] =>
  tolerantParts(path).map(part => tolerantNumbers(part)[0] + (part.includes("'") ? HARDENED : 0));

/**
 * Whether a path is under CIP-1854, by the number of its first level. A text path is judged by
 * every reading a signer's parser could give that level, so no spelling a signer would derive
 * 1854 from (`m//1854'/...`, `m/01854'/...`, `M/1854'/...`) counts as another purpose here.
 */
const isMultisigPurpose = (path: SigningKeyPath): boolean => {
  if (typeof path !== 'string') return path[0] === MULTISIG_PURPOSE || path[0] === purpose.multisig;
  const [first] = tolerantParts(path);
  return first !== undefined && tolerantNumbers(first).includes(purpose.multisig);
};

/**
 * Rule 1: whether the generic signing path may sign with the key at `path`. Any key outside
 * CIP-1854 may (each signer's own checks decide those). Of CIP-1854 (purpose 1854, hardened or
 * not, so a malformed one is caught too) only the payment key 0 of an account may, and as text
 * only in its plain spelling: the purpose is read forgivingly, the permission strictly.
 */
export function isGenericSigningPath(path: SigningKeyPath): boolean {
  if (!isMultisigPurpose(path)) return true;
  const levels = typeof path === 'string' ? withoutRoot(path).split('/').map(level) : [...path];
  const [purposeLevel, coin, account, role, index] = levels;
  return levels.length === 5
    && purposeLevel === MULTISIG_PURPOSE
    && coin === CARDANO_COIN
    && Number.isInteger(account) && account >= HARDENED && account <= MAX_HARDENED
    && role === 0
    && index === 0;
}

/** Refuses (VAULT_SIGN_REFUSAL_MESSAGE) when any of `paths` is a key the generic signing path never signs with. */
export function assertGenericSigningPaths(paths: Iterable<SigningKeyPath | null | undefined>): void {
  for (const path of paths) {
    if (path === null || path === undefined || path === '') continue;
    if (!isGenericSigningPath(path)) {
      debugLog('Vault guard: refusing a CIP-1854 key that only the vault screen signs with');
      throw new Error(VAULT_SIGN_REFUSAL_MESSAGE);
    }
  }
}

/** Whether `path` is the CIP-1854 payment key 0 of account 0', the key a vault at index 0 uses. */
export function isVaultIndexZeroPath(path: SigningKeyPath): boolean {
  // A text path is read forgivingly, as a signer would derive from it. (Rule 1 already refuses
  // every spelling of a CIP-1854 key but the plain one; this does not rely on it.)
  const levels = typeof path === 'string' ? tolerantLevels(path) : [...path];
  return levels.length === 5
    && levels[0] === MULTISIG_PURPOSE
    && levels[1] === CARDANO_COIN
    && levels[2] === HARDENED
    && levels[3] === 0
    && levels[4] === 0;
}

function refuseIndexZero(paths: readonly (SigningKeyPath | null | undefined)[], vaults: KnownVaultScriptHashes): void {
  if (vaults.ownIndexZero === true && paths.some(path => path !== null && path !== undefined && path !== '' && isVaultIndexZeroPath(path))) {
    debugLog('Vault guard: refusing the 0/0 multisig key, which a stored vault holds');
    throw new Error(VAULT_SIGN_REFUSAL_MESSAGE);
  }
}

/**
 * Rule 1 for the multisig witness paths a hardware signer adds to its request on its own (Ledger and
 * Trezor ask for 0/0 in multisig mode): every path must pass rule 1, and 0/0 of account 0' is
 * refused while a stored vault holds it. Reads the known vaults only when that path is asked for.
 */
export async function assertMultisigPathsAllowed(paths: Iterable<SigningKeyPath | null | undefined>): Promise<void> {
  const list = [...paths];
  assertGenericSigningPaths(list);
  if (!list.some(path => path !== null && path !== undefined && path !== '' && isVaultIndexZeroPath(path))) return;
  refuseIndexZero(list, await knownVaultScriptHashes());
}

/** Whether an error is this guard's refusal, so a signer that wraps device errors passes it through as it is. */
export const isVaultSignRefusal = (error: unknown): error is Error =>
  error instanceof Error && error.message === VAULT_SIGN_REFUSAL_MESSAGE;

/** Every key path the shared plan (walletWitnessPlan) signs a transaction with: each signer follows that plan. */
export const plannedSigningPaths = (tx: Cardano.Tx, keys: KeySet, utxos: Utxos): string[] => {
  const plan = walletWitnessPlan(tx, keys, utxos);
  return [...plan.inputs.map(({ key }) => key?.path), ...plan.witnesses.map(({ key }) => key.path)]
    .filter((path): path is string => !!path);
};

const scriptHash = (credential: Cardano.Credential | undefined): string | undefined =>
  credential?.type === Cardano.CredentialType.ScriptHash ? credential.hash.toLowerCase() : undefined;

const rewardCredential = (account: string): Cardano.Credential | undefined => {
  try {
    return Cardano.Address.fromString(account)?.asReward()?.getPaymentCredential();
  } catch {
    return undefined;
  }
};

/** The credentials that witness a certificate: its stake credential, a DRep's, or a committee member's cold one. */
const certificateCredentials = (cert: Cardano.Certificate): Cardano.Credential[] => {
  const fields = cert as Partial<Record<'stakeCredential' | 'dRepCredential' | 'coldCredential', Cardano.Credential>>;
  return [fields.stakeCredential, fields.dRepCredential, fields.coldCredential]
    .filter((credential): credential is Cardano.Credential => !!credential);
};

const lowercase = (hashes: ReadonlySet<string>): ReadonlySet<string> => new Set([...hashes].map((hash) => hash.toLowerCase()));

/** The script hash a governance voter votes with: a DRep's or a committee member's script, else none. */
const voterScriptHash = (voter: Cardano.Voter | undefined): string | undefined => {
  const byName = voter?.__typename === Cardano.VoterType.dRepScriptHash || voter?.__typename === Cardano.VoterType.ccHotScriptHash;
  const hash = voter?.credential?.hash;
  return scriptHash(voter?.credential) ?? (byName && typeof hash === 'string' ? hash.toLowerCase() : undefined);
};

/**
 * The policy ids a transaction mints or burns under, lowercase, each once. The mint is a Map of
 * asset ids; one that crossed a message boundary as a plain object is read by its keys.
 */
const mintedPolicies = (mint: Cardano.TokenMap | undefined): string[] => {
  const assetIds: unknown[] = mint instanceof Map ? [...mint.keys()] : mint && typeof mint === 'object' ? Object.keys(mint) : [];
  return [...new Set(assetIds.map((assetId) => String(assetId).slice(0, 56).toLowerCase()))];
};

/**
 * Rule 2: what of a transaction touches a known vault.
 * - `spends:<txId>#<index>`: an input whose UTxO's payment credential is a vault's payment script,
 *   whatever stake part its address has. The UTxO is looked up in `utxos`, the list the signer was
 *   given; an input it does not hold is not resolved here.
 * - `withdraws:<reward account>`: a withdrawal whose credential is a vault's stake script.
 * - `certificate:<index>`: a certificate witnessed by a vault's stake script.
 * - `votes:<index>`: a voting procedure whose voter (a DRep or a committee member) is a script
 *   that is one of a vault's, payment or stake: either way the vault's owners would be signing.
 * - `mints:<policy id>`: tokens minted or burnt under a policy that is one of a vault's scripts.
 * An output paying to a vault touches nothing. With no vault known nothing is looked at.
 */
export function findVaultTouch(tx: Cardano.Tx, vaults: KnownVaultScriptHashes, utxos: Utxos): string[] {
  const payment = lowercase(vaults.payment);
  const stake = lowercase(vaults.stake);
  const hits: string[] = [];
  if (payment.size > 0) {
    const utxoOf = utxoIndex(utxos);
    for (const txIn of tx.body.inputs ?? []) {
      const utxo = utxoOf(txIn);
      const hash = utxo ? scriptHash(paymentCredential(utxoAddress(utxo))) : undefined;
      if (hash && payment.has(hash)) hits.push(`spends:${txIn.txId}#${txIn.index}`);
    }
  }
  if (stake.size > 0) {
    for (const { stakeAddress } of tx.body.withdrawals ?? []) {
      const hash = scriptHash(rewardCredential(stakeAddress));
      if (hash && stake.has(hash)) hits.push(`withdraws:${stakeAddress}`);
    }
    (tx.body.certificates ?? []).forEach((cert, index) => {
      const hashes = certificateCredentials(cert).map(scriptHash);
      if (hashes.some((hash) => !!hash && stake.has(hash))) hits.push(`certificate:${index}`);
    });
  }
  if (payment.size > 0 || stake.size > 0) {
    const isVaultScript = (hash: string | undefined): boolean => !!hash && (payment.has(hash) || stake.has(hash));
    const procedures = tx.body.votingProcedures;
    (Array.isArray(procedures) ? procedures : []).forEach((procedure, index) => {
      if (isVaultScript(voterScriptHash(procedure?.voter))) hits.push(`votes:${index}`);
    });
    for (const policy of mintedPolicies(tx.body.mint)) {
      if (isVaultScript(policy)) hits.push(`mints:${policy}`);
    }
  }
  return hits;
}

/**
 * Both rules, before a signer decrypts a key or asks a device for a witness: the keys the shared
 * plan signs `tx` with, then the known vaults. Throws VAULT_SIGN_REFUSAL_MESSAGE; a provider that
 * cannot read its store throws too, and that refuses as well.
 */
export async function assertNoVaultSignature(tx: Cardano.Tx, keys: KeySet, utxos: Utxos): Promise<void> {
  const paths = plannedSigningPaths(tx, keys, utxos);
  assertGenericSigningPaths(paths);
  const vaults = await knownVaultScriptHashes();
  refuseIndexZero(paths, vaults);
  const hits = findVaultTouch(tx, vaults, utxos);
  if (hits.length > 0) {
    debugLog('Vault guard: refusing a transaction that touches a known vault:', hits);
    throw new Error(VAULT_SIGN_REFUSAL_MESSAGE);
  }
}
