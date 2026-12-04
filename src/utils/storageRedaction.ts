/**
 * Fields that must never be written to `chrome.storage.local`.
 *
 * Every content script can read and write that area: Gero's own, which runs in
 * every frame of every tab, and the third-party Bring SDK inside it. An encrypted
 * root key or recovery phrase stored there can be copied by code in any web page's
 * renderer and attacked offline; an unlock hash (a 4 to 6 digit PIN) falls in
 * minutes. The stores below keep these values in memory and hand them to the
 * extension's own pages over the store-sync port, which only those pages can open
 * (storeMessagingBg.ts). The copies they persist to chrome.storage.local, for a
 * page's first paint, go through the redactors here.
 *
 * The account key stays out of it as well (WALLET_RECORD_KEY_FIELDS). It is not a
 * secret, but nothing outside the extension needs it, and whoever holds it can list
 * every address of the account. A page's first paint takes it from the copy the
 * stores keep in the extension's private IndexedDB (privateStore.ts).
 *
 * Kept free of heavy imports: every store imports this module.
 */
import { SUBMIT_API_AUTH_CONFIG_KEY } from '@/shared/utils/submitApiConfig';

/** Wallet-record fields holding an encrypted secret or a secret-derived hash. */
export const WALLET_RECORD_SECRET_FIELDS = [
  'encryptedPrivateKey',
  'encryptedMnemonic',
  'prfEncryptedPrivateKey',
  'prfEncryptedMnemonic',
  'prfSpendingPassword',
  'mpcDeviceShare',
  'mpcDeviceShareNext',
] as const;

/**
 * Wallet-record fields holding an account-level public key. `publicKey` is the
 * account's extended public key on Cardano and Bitcoin, the account's addresses with
 * the Cardano account key beside them on Midnight, and the address on Solana. A
 * hardware wallet's record also has `keys`: the key the device exported, as public
 * key, chain code and path (or the Bitcoin xpub itself), which is the same extended
 * public key in another encoding. An extended public key derives every address of
 * the account, the ones never used included, so it links all of them for whoever
 * reads it.
 */
export const WALLET_RECORD_KEY_FIELDS = ['publicKey', 'keys'] as const;

/**
 * Per-wallet `config` rows (IndexedDB `wallet-{id}`) that hold a secret, an unlock
 * verifier or a credential. ConfigLoader never loads them into walletStore
 * (PRIVATE_CONFIG_KEYS in walletLoader.ts); their readers query the wallet DB.
 * Must include every key of CONFIG_SECRET_FIELDS (walletSecretFields.ts).
 */
export const SECRET_CONFIG_KEYS = [
  // Encrypted under the spending password (CONFIG_SECRET_FIELDS).
  'encryptedPinHash',
  'encryptedTotpSecret',
  'encryptedBackupCodes',
  'spo_encryptedColdKey',
  // Unlock verifiers: a short PIN or pattern hash is brute-forced offline in minutes.
  'pinHash',
  'encryptedPatternHash',
  'lockPasswordHash',
  // The spending password, encrypted with the PassKey PRF.
  'passKeyEncryptedSpendingPassword',
  // SPO node monitors, with each agent's bearer token.
  'spo_nodes',
] as const;

const WALLET_SECRET_SET: ReadonlySet<string> = new Set(WALLET_RECORD_SECRET_FIELDS);
/** Everything a wallet record loses on its way to chrome.storage.local. */
const WALLET_STORAGE_SET: ReadonlySet<string> = new Set([...WALLET_RECORD_SECRET_FIELDS, ...WALLET_RECORD_KEY_FIELDS]);
const CONFIG_SECRET_SET: ReadonlySet<string> = new Set([...SECRET_CONFIG_KEYS, SUBMIT_API_AUTH_CONFIG_KEY]);

function without<T>(value: T, drop: ReadonlySet<string>): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  if (!Object.keys(record).some((key) => drop.has(key))) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(record)) {
    if (!drop.has(key)) copy[key] = field;
  }
  return copy as T;
}

/**
 * `wallet` as chrome.storage.local may hold it: without its secret fields and without
 * its account key. The same object when it has neither.
 */
export function redactWalletRecord<T>(wallet: T): T {
  return without(wallet, WALLET_STORAGE_SET);
}

/** A wallet `config` map without its secret rows; the same object when it has none. */
export function redactWalletConfig<T>(config: T): T {
  return without(config, CONFIG_SECRET_SET);
}

/** A `{ [id]: wallet }` map with every wallet redacted. */
export function redactWalletRecords<T>(wallets: Record<string, T> | null | undefined): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [id, wallet] of Object.entries(wallets ?? {})) out[id] = redactWalletRecord(wallet);
  return out;
}

/**
 * `wallet` without its secret fields, account key kept: what a page needs to paint a
 * wallet before the port delivers the full record. For the extension's private
 * IndexedDB only, never for chrome.storage.local.
 */
export function stripWalletSecrets<T>(wallet: T): T {
  return without(wallet, WALLET_SECRET_SET);
}

/** A `{ [id]: wallet }` map with the secrets taken off every wallet (see stripWalletSecrets). */
export function stripWalletSecretsFromAll<T>(wallets: Record<string, T> | null | undefined): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [id, wallet] of Object.entries(wallets ?? {})) out[id] = stripWalletSecrets(wallet);
  return out;
}
