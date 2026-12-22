import Dexie from 'dexie';
import { configureCloneBoundary } from '@/db/cloneBoundary';
import { geroDBSchema, geroDBVersion, walletDBSchema, walletDBVersion } from '@/db/schema';
import * as bip39 from 'bip39';
import { Blockchain, CoinTypes, Currency, HARDENED, Wallet, WalletType, WalletTypePurpose } from '@/models/types';
import { bech32, bech32m } from 'bech32';
import { clearDbCache, getDb as getWalletDb } from '@/db/wallet-db';
import { deleteStoreCacheScope } from '@/utils/storeCache';
import { removeSilentPaymentData } from '@/chains/bitcoin/silentPaymentStorage';
import { removeBitcoinSendRecords } from '@/chains/bitcoin/sendRecordStorage';
import { removeAgentWalletRecords } from '@/chrome/agentBridge/walletRecords';
import { withoutViewingKey } from '@/chains/midnight/midnightRecordScrub';
import { previewMoveOf, RETIRED_STAGENET } from '@/chains/midnight/midnightPreviewMove';
import { sealKeySecret, sealTextSecret } from '@/shared/utils/secretWriters';
import { SecretPurpose } from '@/shared/utils/secretEnvelope';
import { isValidBip39Passphrase, sealableSeedText } from '@/shared/utils/seedSecret';
import { resolvePrivateKey } from '@/shared/utils/resolver';
import { debugLog } from '@/utils/debug';
import { Bip32Ed25519, Bip32PrivateKey, Bip32PublicKeyHex, SodiumBip32Ed25519 } from '@cardano-sdk/crypto';
import { findDuplicateWallet, WalletIdentitySource } from '@/db/walletIdentity';
// Static, not `await import()`: the background is one iife bundle, where an inlined
// dynamic-import namespace can be read before it is declared (scripts/check-bundle-tdz.mjs).
// The module is small and depends only on @noble.
import { deriveSolanaAddressFromMnemonic, solanaSeedFromMnemonic } from '@/chains/solana/solanaKeyManager';
import { assertAccountIndices, canAddAccounts, isHardwareWallet } from '@/shared/utils/walletAccount';

let cachedDb: Dexie | null = null;

export async function getDb() {
  if (cachedDb) {
    return cachedDb;
  }

  const db = configureCloneBoundary(new Dexie('GeroWalletDatabase'));

  // Upgrade
  db.version(10).stores({
    wallets: '++id, name, icon, type, theme, order, encryptedPrivateKey, publicKey, passwordLastUpdate, chain, network',
    config: '++id, key, value',
    provider: '++id, [name+chain+network], baseUrl, apiKey',
  }).upgrade(async (tx) => {
    console.log('Upgrading database schema to version 11...', tx);
    try {
      const oldWallets = await tx.table('conceptualWallet').toArray();
      const keys = await tx.table('key').toArray();
      const publicKeyMap: Map<number, string> = new Map();
      const encryptedPrivateKeyMap: Map<number, string> = new Map();
      for (const key of keys) {
        const id = key.conceptualWalletId;
        if (key.hash.includes('xpub')) {
          publicKeyMap.set(id, key.hash);
        } else if (key.isEncrypted) {
          encryptedPrivateKeyMap.set(id, key.hash)
        }
      }

      // Check if the old table exists. If so, we are upgrading from the old version.
      if (oldWallets) {
        console.log('Migrating data from old schema (v9.2) to new schema (v10)...');

        for (const oldWallet of oldWallets) {
          const walletId = oldWallet.conceptualWalletId;
          // Map fields from the old schema to the new one.
          // For example:
          const newWallet = {
            id: walletId,
            name: oldWallet.name,
            icon: oldWallet.color,  // Default or map using your own logic
            type: oldWallet.walletType || 'Normal',
            theme: 'gero',
            order: oldWallet.listOrder,
            encryptedPrivateKey: encryptedPrivateKeyMap.get(walletId),
            publicKey: publicKeyMap.get(walletId),
            passwordLastUpdate: new Date(),
            chain: 'Cardano',
            network: 'Mainnet',
          };

          // Add the new wallet into the new wallets table.
          await tx.table('wallets').add(newWallet);
        }
      }
    } catch (error) {
      console.error('Error migrating data from old schema to new schema:', error);
    }
  });

  // Version 14: Add PRF encryption support (optional fields for new wallets only)
  // No migration needed - all new fields are optional
  db.version(14).stores({
    wallets:
      '++id, name, icon, type, theme, order, encryptedPrivateKey, publicKey, passwordLastUpdate, chain, network, userId, encryptionMethod, webAuthnCredentialId',
    config: '++id, key, value',
    provider: '++id, [name+chain+network], baseUrl, apiKey',
  });

  // Version 15: Add addressType field for Bitcoin support
  db.version(15).stores(geroDBSchema).upgrade(async (tx) => {
    console.log('Upgrading GeroWalletDatabase to v15: Adding addressType field...');
    try {
      const wallets = await tx.table('wallets').toArray();

      for (const wallet of wallets) {
        let addressType: string;

        // Determine addressType based on chain
        if (wallet.chain === 'Cardano') {
          addressType = 'shelley';  // Cardano base addresses
        } else if (wallet.chain === 'Bitcoin') {
          addressType = 'segwit';   // Default Bitcoin address type (P2WPKH)
        } else {
          addressType = 'unknown';  // Fallback for future chains
        }

        // Update wallet record with new field
        await tx.table('wallets').update(wallet.id, { addressType });
      }

      console.log('✅ GeroWalletDatabase v15 migration complete');
    } catch (error) {
      console.error('❌ GeroWalletDatabase v15 migration failed:', error);
      throw error;
    }
  });

  // Version 16: Midnight preview → stagenet.
  // Nexus retired the `midnight-preview` slug on 2026-09-06, so a Midnight
  // wallet still stamped 'Preview' has no endpoint config and no Nexus route —
  // every call 400s. Stagenet replaced it. Schema is unchanged; this only
  // rewrites the `network` field, and ONLY on Midnight wallets — Cardano
  // preview is a different, still-live network that must not be touched.
  //
  // The wallet's keys are unaffected: addresses re-derive from the mnemonic at
  // login, and the Cardano twin address is byte-identical either way (both
  // resolve to testnet). The Midnight bech32m addresses do change HRP
  // (`mn_addr_preview…` → `mn_addr_stagenet…`), which is correct — they name a
  // different chain.
  //
  // Reversed by v18: Stagenet was retired in turn and Midnight Preview relaunched
  // as a new chain, so a profile upgrading from before v16 ends on Preview.
  db.version(16).stores(geroDBSchema).upgrade(async (tx) => {
    debugLog('Upgrading GeroWalletDatabase to v16: Midnight preview → stagenet...');
    try {
      const wallets = await tx.table('wallets').toArray();
      let migrated = 0;
      for (const wallet of wallets) {
        if (wallet.chain !== 'Midnight' || wallet.network !== 'Preview') continue;
        await tx.table('wallets').update(wallet.id, { network: 'Stagenet' });
        migrated += 1;
      }
      debugLog(`GeroWalletDatabase v16 migration complete (${migrated} Midnight wallet(s) moved to stagenet)`);
    } catch (error) {
      debugLog('GeroWalletDatabase v16 migration failed:', error);
      throw error;
    }
  });

  // Version 17: re-ask Midnight wallets for their recovery phrase backup (#1333).
  // Midnight creation hands gero-db a phrase generated in the page, and before
  // the fix every such wallet was stored as a restore, so it was marked backed
  // up without the user ever confirming the phrase. A created wallet and a
  // restored one leave identical records, so every Midnight wallet holding a
  // phrase from before this version is stamped; the stamp is consumed at login
  // by applyPendingBackupRecheck(), which lives here because the backup flag is
  // in the per-wallet database this transaction cannot reach. Wallets created
  // after this upgrade are never stamped: their flag is already right.
  db.version(17).stores(geroDBSchema).upgrade(async (tx) => {
    debugLog('Upgrading GeroWalletDatabase to v17: Midnight backup recheck...');
    try {
      const wallets = await tx.table('wallets').toArray();
      let stamped = 0;
      for (const wallet of wallets) {
        if (wallet.chain !== Blockchain.MIDNIGHT || !(wallet.encryptedMnemonic || wallet.prfEncryptedMnemonic)) continue;
        await tx.table('wallets').update(wallet.id, { backupRecheckPending: true });
        stamped += 1;
      }
      debugLog(`GeroWalletDatabase v17 migration complete (${stamped} Midnight wallet(s) to recheck)`);
    } catch (error) {
      debugLog('GeroWalletDatabase v17 migration failed:', error);
      throw error;
    }
  });

  // Version 18: Midnight Stagenet → Preview (issue 1453).
  // Stagenet is retired; Preview, relaunched as a new ledger 9 chain, replaced
  // it. Every Midnight Stagenet wallet moves to Preview: `network` becomes
  // Preview and the addresses in `publicKey` are re-encoded for it, which needs
  // no secret (midnightPreviewMove.ts). Cardano Preview wallets and every other
  // record are untouched. The record keeps `previewMovePending` until its next
  // login, which drops the old chain's local state (midnightPreviewMoveCleanup.ts):
  // that lives in other databases, which this transaction cannot reach. The same
  // move also runs after every open (moveStagenetWalletsToPreview below), so a
  // Stagenet record written after this upgrade is moved too.
  db.version(geroDBVersion).stores(geroDBSchema).upgrade(async (tx) => {
    debugLog('Upgrading GeroWalletDatabase to v18: Midnight Stagenet → Preview...');
    try {
      const moved = await moveStagenetRecords(tx.table('wallets'));
      debugLog(`GeroWalletDatabase v18 migration complete (${moved} Midnight wallet(s) moved to Preview)`);
    } catch (error) {
      debugLog('GeroWalletDatabase v18 migration failed:', error);
      throw error;
    }
  });

  await db.open().catch(err => {
    console.error(`Failed to open database: ${err.stack || err}`);
  });

  if (db.isOpen()) await moveStagenetWalletsToPreview(db);
  if (db.isOpen()) await dropHardwareReconnectReminders(db);
  if (db.isOpen()) await repairRestoredAvatars(db);

  cachedDb = db;
  return db;
}

/**
 * 2.8.3 kept a hardware wallet's "reconnect later" reminder in `config`: names, device, network
 * and public account keys taken from an imported backup file. From 2.8.4 nothing read from an
 * imported file is kept; reconnecting later means choosing the file again. Delete any reminder
 * an earlier version left, on every open. Best effort: a failure must not block the database.
 */
export const HARDWARE_RECONNECT_KEY = 'gero.hardwareReconnect.v1';
async function dropHardwareReconnectReminders(db: Dexie): Promise<void> {
  try {
    await db.table('config').where('key').equals(HARDWARE_RECONNECT_KEY).delete();
  } catch (error) {
    debugLog('Could not drop hardware reconnect reminders:', error);
  }
}

/**
 * 2.8.3's restore, and 2.8.4's import before it was fixed, stored a wallet's avatar as the extension
 * URL of its SVG (`chrome-extension://<id>/assets/blue.svg`) instead of the colour key wallet setup
 * stores (`blue`), so the wallet list drew the error image. Put the colour key back, on every open.
 * Best effort: a failure must not block the database.
 */
const RESTORED_AVATAR_URL = /^chrome-extension:\/\/[a-p]{32}\/assets\/(green|purple|pink|orange|yellow|blue|grey|solana-wallet)\.svg$/;
export function avatarKeyOf(icon: unknown): string | null {
  const match = typeof icon === 'string' ? RESTORED_AVATAR_URL.exec(icon) : null;
  if (!match) return null;
  return match[1] === 'solana-wallet' ? 'solana' : match[1];
}
async function repairRestoredAvatars(db: Dexie): Promise<void> {
  try {
    await db.table<Wallet>('wallets').filter(wallet => avatarKeyOf(wallet.icon) !== null).modify(wallet => {
      wallet.icon = avatarKeyOf(wallet.icon) ?? wallet.icon;
    });
  } catch (error) {
    debugLog('Could not repair restored wallet avatars:', error);
  }
}

/** Apply {@link previewMoveOf} to every Midnight Stagenet record of `wallets`. Returns how many moved. */
async function moveStagenetRecords(wallets: Dexie.Table): Promise<number> {
  const stagenet = (await wallets.toArray()).filter((wallet) => previewMoveOf(wallet) !== null);
  for (const wallet of stagenet) {
    const update = previewMoveOf(wallet);
    if (update) await wallets.update(wallet.id, { ...update });
  }
  return stagenet.length;
}

/**
 * The v18 move, run after every open: idempotent (a moved record is a Preview
 * one), and a no-op without a Stagenet record. Never throws: a failure leaves
 * the records for the next open, and the database stays usable.
 */
async function moveStagenetWalletsToPreview(db: Dexie): Promise<void> {
  try {
    const wallets = db.table('wallets');
    if (!(await wallets.where('network').equals(RETIRED_STAGENET).count())) return;
    const moved = await db.transaction('rw', wallets, () => moveStagenetRecords(wallets));
    if (moved) debugLog(`GeroWalletDatabase: ${moved} Midnight Stagenet wallet(s) moved to Preview`);
  } catch (error) {
    debugLog('GeroWalletDatabase: moving Stagenet wallets to Preview deferred:', error);
  }
}

export async function setConfiguration(key, value) {
  const db: Dexie = await getDb();
  const configuration = await db['config'].where({ key: key }).first();
  if (!configuration) {
    await db['config'].put({
      key: key,
      value: value
    });
  } else {
    configuration.value = value;
    await db['config'].put(configuration);
  }
}

/** The app-wide config value stored under `key`, or undefined when it was never written. */
export async function getConfiguration(key: string): Promise<unknown> {
  const db: Dexie = await getDb();
  const configuration = await db['config'].where({ key: key }).first();
  return configuration?.value;
}

export async function getLatestWalletByOrder() {
  const db: Dexie = await getDb();
  const orderArray = await db['wallets'].orderBy('order').reverse().limit(1).keys();
  if (Array.isArray(orderArray) && orderArray.length) {
    return orderArray[0];
  }
  return null;
}

/**
 * Get the next available wallet ID
 *
 * This is the single source of truth for wallet ID allocation.
 * Used for PRF wallets where the ID must be known before wallet creation
 * (needed for PRF salt generation during credential registration).
 *
 * @returns Promise<number> - Next available wallet ID
 * @throws Error if database is unavailable or operation fails
 */
export async function getNextWalletId(): Promise<number> {
  try {
    const db: Dexie = await getDb();
    const maxWallet = await db['wallets'].orderBy('id').last();
    return (maxWallet?.id || 0) + 1;
  } catch (error) {
    console.error('Failed to get next wallet ID:', error);
    throw new Error('Unable to access wallet database. Please check browser permissions and try again.');
  }
}

export async function getAllWallets() {
  const db: Dexie = await getDb();
  const wallets = await db['wallets'].toArray();
  const walletsMap = {};
  wallets.forEach((wallet: Wallet) => {
    walletsMap[wallet.id] = wallet;
  });
  return walletsMap;
}

/**
 * Consume a wallet's v17 backup-recheck stamp (see the v17 upgrade): a stamped
 * wallet stored as backed up goes back to "backup required", so the existing
 * reminder asks once for the phrase to be confirmed. The record is read from
 * the database, never from a request. The flag is reset before the stamp is
 * cleared, so an interrupted run only repeats at the next login, and a wallet
 * already pending backup just loses its stamp. Returns whether it was reset.
 */
export async function applyPendingBackupRecheck(walletId: number): Promise<boolean> {
  const db: Dexie = await getDb();
  const wallet: Wallet | undefined = await db['wallets'].get(walletId);
  if (!wallet?.backupRecheckPending) return false;
  const walletDb = await getWalletDb(walletId);
  if (!walletDb) return false;
  const config = walletDb.table('config');
  const reset = (await config.get('backup'))?.value === true;
  if (reset) await config.put({ key: 'backup', value: false });
  await db['wallets'].update(walletId, { backupRecheckPending: undefined });
  return reset;
}

// A failed settings write must never turn a committed batch into a failed
// import. Only the two importers and worker startup may resume pending work.
export async function initializeImportedWallets(ids?: readonly number[]): Promise<void> {
  try {
    const db = await getDb();
    const table = db.table<Wallet, number>('wallets');
    const rows = ids ? await table.bulkGet([...ids]) : await table.filter(w => !!w.pendingWalletDefaults).toArray();
    for (const wallet of rows) {
      if (wallet?.pendingWalletDefaults) await finishImportedSettings(db, wallet);
    }
  } catch {
    debugLog('Could not load pending wallet settings. Will retry on worker startup.');
  }
}

async function finishImportedSettings(db: Dexie, wallet: Wallet) {
  const table = db.table<Wallet, number>('wallets');
  try {
    const settings = await getWalletDb(wallet.id);
    if (!settings) throw new Error('Wallet settings unavailable');
    const config = settings.table('config');
    const defaults = initialWalletSettings(!!(wallet.encryptedMnemonic || wallet.prfEncryptedMnemonic), false);
    // Never replace preferences already written by another tab or a user.
    await settings.transaction('rw', config, async () => {
      for (const row of defaults) if (!(await config.get(row.key))) await config.add(row);
    });
    await db.transaction('rw', table, async () => {
      const current = await table.get(wallet.id);
      if (current?.pendingWalletDefaults && current.publicKey === wallet.publicKey) {
        await table.update(wallet.id, { pendingWalletDefaults: undefined });
      }
    });
  } catch {
    debugLog('Could not initialize imported wallet settings. Will retry on worker startup.');
  }
}

function initialWalletSettings(hasEncryptedMnemonic: boolean, isRestore: boolean) {
  const initialData = [
    { key: 'currency', value: Currency.USD.short },
    { key: 'txAutoSubmit', value: true },
    { key: 'tokenAllocationSort', value: { by: 'allocation', desc: true } },
    { key: 'hideScamTokens', value: false },
    { key: 'hideUnverifiedTokens', value: false },
    { key: 'stakingProView', value: false },
    { key: 'locale', value: 'us' },
  ];
  if (hasEncryptedMnemonic) initialData.push({ key: 'backup', value: isRestore });
  return initialData;
}

export async function createNewWalletDb(walletId: number|string, hasEncryptedMnemonic: boolean, isRestore: boolean = false) {
  const walletName = typeof walletId === 'number' ? `wallet-${walletId}` : walletId;
  const db = configureCloneBoundary(new Dexie(walletName));

  // For new wallets, just use the latest version
  // Migration paths are only needed when opening existing wallets (handled in wallet-db.ts getDb())
  db.version(walletDBVersion).stores(walletDBSchema)

  db.open().catch(err => {
    console.error(`Failed to open database: ${err.stack || err}`);
  });
  await db['config'].toArray().then(async rows => {
    if (rows.length === 0) {
      const initialData = initialWalletSettings(hasEncryptedMnemonic, isRestore);
      await db['config'].bulkAdd(initialData).catch(error => {
        console.error('Error adding initial data:', error);
      });
    }
  });
}

/**
 * Helper function to get default address type by chain
 */
function getDefaultAddressType(chain: string): string {
  switch (chain) {
    case Blockchain.BITCOIN:
      return 'segwit';  // P2WPKH (bc1q...)
    case Blockchain.CARDANO:
      return 'shelley';
    case Blockchain.MIDNIGHT:
      // Midnight derives 3 role-specific addresses (Zswap shielded, NightExternal
      // unshielded, Dust). The wallet manages all three; the addressType field
      // stores 'unshielded' as the default receive address category.
      return 'unshielded';
    case Blockchain.SOLANA:
      // One ed25519 key per account (m/44'/501'/n'/0'); its base58 public key is the address.
      return 'ed25519';
    default:
      return 'unknown';
  }
}

/**
 * Pre-derived Midnight bech32m addresses. Derived by the caller in an
 * SDK-aware context — see the Midnight branch of `createNewWallet`.
 */
export interface MidnightAddresses {
  unshielded: string;
  shielded: string;
  dust: string;
}

/**
 * Thrown when a wallet with the same identity (chain + network + derived public
 * key) is already stored. Carries the existing record so the UI can offer to
 * open it instead of creating a duplicate.
 */
export class DuplicateWalletError extends Error {
  readonly existingWallet: Wallet;

  constructor(existingWallet: Wallet) {
    super(`Wallet already exists: "${existingWallet.name}" (${existingWallet.chain} / ${existingWallet.network})`);
    this.name = 'DuplicateWalletError';
    this.existingWallet = existingWallet;
  }
}

/**
 * A BIP-39 passphrase is offered for Bitcoin wallets only: Gero derives Cardano,
 * Midnight and Solana keys from the phrase alone, so the same words there would be
 * another wallet than the user expects.
 */
function assertPassphraseChain(chain: string, passphrase: string): void {
  if (!isValidBip39Passphrase(passphrase)) throw new Error('Invalid BIP-39 passphrase');
  if (passphrase && chain !== Blockchain.BITCOIN) throw new Error('Only Bitcoin wallets take a BIP-39 passphrase');
}

/**
 * Derive the chain-specific public key that identifies a wallet.
 *
 * This is exactly the value `createNewWallet` persists as `wallet.publicKey`,
 * which is what makes it usable as a pre-flight duplicate check: derive it from
 * the entered seed phrase and look for a stored wallet carrying the same value
 * on the same chain and network.
 *
 * @param mnemonic - BIP39 mnemonic.
 * @param chain - Blockchain (see `Blockchain`).
 * @param network - Network (e.g. 'Mainnet', 'Preprod').
 * @param addressType - Address type; defaults per chain. Part of the Bitcoin
 *                      derivation path, so a legacy and a segwit restore of the
 *                      same seed are legitimately different wallets.
 * @param midnightAddresses - Pre-derived Midnight addresses. gero-db.ts cannot
 *                            derive these itself without dragging the Midnight
 *                            WASM into the background bundle, so callers pass
 *                            them in; without them the Midnight identity is
 *                            unknown and no duplicate can be detected.
 * @param passphrase - Bitcoin only: the BIP-39 passphrase, empty for none. The
 *                     same words with another passphrase are another wallet.
 */
export async function deriveWalletPublicKey(
  mnemonic: string,
  chain: string,
  network: string,
  addressType: string = getDefaultAddressType(chain),
  midnightAddresses?: MidnightAddresses,
  passphrase: string = '',
): Promise<string> {
  assertPassphraseChain(chain, passphrase);
  if (chain === Blockchain.BITCOIN) {
    const { deriveBitcoinAccountXpub } = await import('@/chains/bitcoin/bitcoinKeyManager');
    return deriveBitcoinAccountXpub({ mnemonic, passphrase }, network, addressType);
  }

  if (chain === Blockchain.SOLANA) {
    // Solana: account #0's address (base58 ed25519 public key at m/44'/501'/0'/0').
    return deriveSolanaAddressFromMnemonic(mnemonic, 0);
  }

  if (chain === Blockchain.MIDNIGHT) {
    // Never persist the zswap viewing key (PRIV-01): it decrypts every incoming
    // shielded note, and nothing reads it back.
    return JSON.stringify(midnightAddresses ? withoutViewingKey(midnightAddresses) : { unshielded: '', shielded: '', dust: '' });
  }

  // Cardano: the CIP-1852 account key.
  return derivePublicKeyFromMnemonic(mnemonic);
}

/**
 * Find a stored wallet with the same identity as `candidate`.
 *
 * Identity is (chain, network, derived public key) — never the wallet name. The
 * same seed restored on a different chain or network is NOT a duplicate.
 *
 * @returns The existing wallet, or null when the candidate is new.
 */
export async function findExistingWallet(candidate: WalletIdentitySource): Promise<Wallet | null> {
  const wallets = await getAllWallets();
  return findDuplicateWallet<Wallet>(candidate, wallets as Record<string, Wallet>);
}

/**
 * Create a new wallet with password or PRF encryption
 *
 * @param name - Wallet name
 * @param icon - Wallet icon
 * @param theme - Wallet theme
 * @param mnemonic - BIP39 mnemonic (24 words). If empty, generates new one
 * @param password - Spending password
 * @param chain - Blockchain (e.g., 'Cardano', 'Bitcoin')
 * @param network - Network (e.g., 'Mainnet', 'Preprod', 'Testnet')
 * @param addressType - Address type (e.g., 'segwit' for Bitcoin, 'shelley' for Cardano)
 * @param options - Optional PRF encryption options
 * @param options.usePrf - Use PRF encryption instead of password encryption
 * @param options.credentialId - WebAuthn credential ID (required if usePrf is true)
 * @param options.passwordUnlockEnabled - Whether password unlock is enabled (determines if spending password hash is stored)
 * @param options.backupMnemonic - Whether to encrypt mnemonic for backup (default: true)
 * @returns Promise<number> - Wallet ID
 */
export async function createNewWallet(
  name: string,
  icon: string,
  theme: string,
  mnemonic: string,
  password: string,
  chain: string,
  network: string,
  addressType: string = getDefaultAddressType(chain),
  options?: {
    usePrf?: boolean;
    credentialId?: string;
    passwordUnlockEnabled?: boolean;
    backupMnemonic?: boolean;
    prfOutput?: ArrayBuffer; // PRF output from registration (avoids second prompt)
    /**
     * Where the PassKey lives, as the authenticator reported at registration.
     * Stored so every later prompt can name the right authenticator instead of
     * offering the browser's full picker — see `allowCredentialFor`.
     */
    credentialTransports?: readonly AuthenticatorTransport[] | null;
    walletId?: number; // Pre-allocated wallet ID for PRF wallets (must match PRF salt)
    /**
     * For Midnight wallets only. Pre-derived bech32m addresses (3 role-specific
     * ones) computed by the caller in an SDK-aware context. gero-db does not
     * derive these itself — see the Midnight branch above for why.
     */
    midnightAddresses?: MidnightAddresses;
    /**
     * The caller generated `mnemonic` for this new wallet (to derive its other
     * accounts from the same phrase), so it is not a restore: the phrase still
     * needs backing up.
     */
    generatedMnemonic?: boolean;
    /**
     * Bitcoin only: the BIP-39 passphrase ("25th word"), empty or absent for none.
     * Every key of the wallet comes from the phrase with it, and it is sealed with
     * the phrase (seedSecret.ts), so it needs the phrase backup kept.
     */
    bip39Passphrase?: string;
  }
) {
  const passphrase = options?.bip39Passphrase ?? '';
  assertPassphraseChain(chain, passphrase);
  if (passphrase && options?.usePrf && options.backupMnemonic === false) {
    throw new Error('A wallet with a BIP-39 passphrase keeps its recovery phrase');
  }
  let isRestore = !options?.generatedMnemonic;
  if (!mnemonic) {
    isRestore = false;
    mnemonic = bip39.generateMnemonic(256);
  }

  // Derive keys based on chain. Holds one of three incompatible key shapes
  // depending on `chain` (Bitcoin HDKey / Midnight { privateKey } / Cardano
  // Bip32PrivateKey), disambiguated by the runtime `chain` guards at every read
  // site below — a static union would force a cast at each of those sites.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let rootKey: any;
  let publicKey: string;
  // A Bitcoin wallet's master key fingerprint, which PSBT inputs name it by (BIP174)
  let xfp: string | undefined;

  if (chain === Blockchain.BITCOIN) {
    // Bitcoin key derivation
    const { deriveBitcoinRootKey, bitcoinMasterFingerprint } = await import('@/chains/bitcoin/bitcoinKeyManager');
    rootKey = deriveBitcoinRootKey({ mnemonic, passphrase });
    xfp = bitcoinMasterFingerprint(rootKey);
  } else if (chain === Blockchain.MIDNIGHT) {
    // Midnight key derivation: BIP39 → 64-byte seed. The Midnight SDK
    // (HDWallet + UnshieldedAddress) is intentionally NOT imported here —
    // pulling `@midnightntwrk/wallet-sdk-*` into gero-db.ts would drag the
    // ~10MB ledger-v8 WASM + `effect` runtime into the background service
    // worker bundle. Instead, callers (CreateWallet.vue, RestoreWallet.vue)
    // pre-derive the bech32m addresses in the options context and pass them
    // via `options.midnightAddresses`; gero-db just serializes them onto the
    // wallet record under `publicKey`.
    const seed: Uint8Array = bip39.mnemonicToSeedSync(mnemonic);
    rootKey = { privateKey: seed };
  } else if (chain === Blockchain.SOLANA) {
    // Solana stores the 64-byte BIP-39 seed, like Midnight: every account's ed25519 key
    // (SLIP-0010, all levels hardened) derives from it, so added accounts need no phrase.
    rootKey = { privateKey: solanaSeedFromMnemonic(mnemonic) };
  } else {
    // Cardano key derivation (existing logic)
    rootKey = resolvePrivateKey(mnemonic);
  }

  // The stored public key comes from the same helper the restore flow uses for
  // its duplicate check, so the two can never drift out of sync.
  publicKey = await deriveWalletPublicKey(mnemonic, chain, network, addressType, options?.midnightAddresses, passphrase);
  // What is sealed as the recovery phrase: the phrase itself, or with the passphrase
  const sealedPhrase = sealableSeedText(mnemonic, passphrase);

  // Reject a restore of a seed that is already stored for this chain+network.
  // The restore UI checks first (and prompts); this is the last line of defence
  // so no code path can silently write a duplicate record.
  const duplicate = await findExistingWallet({ chain, network, publicKey });
  if (duplicate) {
    throw new DuplicateWalletError(duplicate);
  }

  const db: Dexie = await getDb();
  let order = await getLatestWalletByOrder();
  if (order == null) {
    order = 1;
  } else {
    order++;
  }

  // Determine if we're using PRF encryption
  const usePrf = options?.usePrf || false;

  if (usePrf) {
    // ============================================================================
    // PRF ENCRYPTION MODE (NEW WALLETS)
    // ============================================================================

    if (!options?.credentialId) {
      throw new Error('Credential ID is required for PRF encryption');
    }

    // Step 1: Get wallet ID (must be pre-allocated for PRF salt consistency)
    // The wallet ID MUST match the one used for PRF salt during credential registration
    let newWalletId: number;
    if (options.walletId !== undefined) {
      // Use pre-allocated ID (ensures PRF salt consistency)
      newWalletId = options.walletId;
    } else {
      // Fallback: Calculate ID (backward compatibility, but risky for race conditions)
      const maxWallet = await db['wallets'].orderBy('id').last();
      newWalletId = (maxWallet?.id || 0) + 1;
      console.warn('[PRF] ⚠️ Wallet ID not provided in options, calculating on-the-fly (potential race condition)');
    }

    // Import PRF encryption functions
    const {
      evaluatePrfForWallet,
      encryptPrivateKeyWithPrf,
      encryptMnemonicWithPrf,
      hashSpendingPassword
    } = await import('@/shared/utils/webauthn-prf');

    // Step 2: Evaluate PRF (only if not provided - avoids second PassKey prompt)
    let prfOutput: ArrayBuffer;
    if (options.prfOutput) {
      prfOutput = options.prfOutput;
    } else {
      prfOutput = await evaluatePrfForWallet(
        options.credentialId,
        newWalletId.toString(),
        options.credentialTransports,
      );
    }

    try {
      // Step 3: Encrypt private key using PRF output (no additional prompt)
      // Extract key bytes based on chain
      const keyBytes = (chain === Blockchain.BITCOIN || chain === Blockchain.MIDNIGHT || chain === Blockchain.SOLANA)
        ? rootKey.privateKey  // Bitcoin/Midnight/Solana: { privateKey: Uint8Array }
        : rootKey.bytes();    // Cardano: Bip32PrivateKey has bytes() method

      const prfEncryptedPrivateKey = await encryptPrivateKeyWithPrf(
        keyBytes,
        options.credentialId,
        newWalletId.toString(),
        prfOutput // Pass PRF output to avoid re-evaluation
      );

      // Step 4: Optionally encrypt mnemonic using same PRF output (no additional prompt)
      // Default to true unless explicitly disabled
      const shouldBackupMnemonic = options.backupMnemonic !== false;
      const prfEncryptedMnemonic = shouldBackupMnemonic
        ? await encryptMnemonicWithPrf(sealedPhrase, options.credentialId, newWalletId.toString(), prfOutput)
        : undefined;

      // Step 4: Optionally hash spending password if password unlock is enabled
      const prfSpendingPassword = options.passwordUnlockEnabled
        ? await hashSpendingPassword(password)
        : undefined;

      // Step 5: Insert wallet with pre-allocated ID
      // IndexedDB allows specifying the ID directly
      const walletData = {
        id: newWalletId,
        name,
        icon,
        type: WalletType.Normal,
        theme,
        order,
        publicKey,
        passwordLastUpdate: new Date(),
        chain,
        network,
        addressType,  // Version 15+: Address type
        ...(xfp && { xfp }),
        // PRF encryption fields (Version 14+)
        encryptionMethod: 'prf',
        prfEncryptedPrivateKey,
        prfEncryptedMnemonic,
        webAuthnCredentialId: options.credentialId,
        webAuthnTransports: options.credentialTransports?.length
          ? [...options.credentialTransports]
          : undefined,
        prfSpendingPassword
      };

      await db['wallets'].add(walletData);

      await createNewWalletDb(newWalletId, !!prfEncryptedMnemonic, isRestore);
      return newWalletId;
    } finally {
      // CRITICAL: Zero all ArrayBuffer references to prevent memory leaks
      // Zero the local prfOutput reference
      if (prfOutput) {
        new Uint8Array(prfOutput).fill(0);
      }

      // Also zero the passed-in prfOutput if it exists and is a different reference
      // (defensive programming - ensures caller's reference is also zeroed)
      if (options?.prfOutput && options.prfOutput !== prfOutput) {
        new Uint8Array(options.prfOutput).fill(0);
      }
    }

  } else {
    // ============================================================================
    // PASSWORD ENCRYPTION MODE (EXISTING WALLETS)
    // ============================================================================
    console.log('🔑 Password Encryption Branch Entered (usePrf was false)');

    const encryptedMnemonic: string = await sealTextSecret(sealedPhrase, password, SecretPurpose.Mnemonic);

    // Root key bytes per chain: Bitcoin/Midnight store the raw key bytes, Cardano
    // the 96-byte Bip32 key. One strong layer either way (the old crypto-ts outer
    // wrap is gone, see decryptPrivateKey), and gpw2 once the envelope flag is on.
    const keyBytes: Uint8Array = chain === Blockchain.BITCOIN || chain === Blockchain.MIDNIGHT || chain === Blockchain.SOLANA
      ? rootKey.privateKey
      : rootKey.bytes();
    const encryptedPrivateKey: string = await sealKeySecret(keyBytes, password, SecretPurpose.RootKey);

    const walletData = {
      name,
      icon,
      type: WalletType.Normal,
      theme,
      order,
      encryptedPrivateKey,
      encryptedMnemonic,
      publicKey,
      passwordLastUpdate: new Date(),
      chain,
      network,
      addressType,  // Version 15+: Address type
      ...(xfp && { xfp }),
      // Explicitly set encryptionMethod for clarity (optional for backward compatibility)
      encryptionMethod: 'password'
    };

    console.log('💾 Adding PASSWORD wallet to database with fields:', {
      encryptionMethod: walletData.encryptionMethod,
      hasEncryptedPrivateKey: !!walletData.encryptedPrivateKey,
      hasEncryptedMnemonic: !!walletData.encryptedMnemonic
    });

    const walletId = await db['wallets'].add(walletData);

    console.log('✅ Password wallet added to database successfully, ID:', walletId);

    await createNewWalletDb(walletId, !!encryptedMnemonic, isRestore);
    return walletId;
  }
}

/**
 * A Keystone reports its firmware version only in its pairing answer. Store it on every
 * Keystone record of that device (same master fingerprint), the accounts already paired
 * included, whether this pairing adds a record or is refused as a duplicate, so none keeps a
 * version from before an update. Only Keystone records are written. Best effort: a failed
 * write never stops a pairing or hides why one was refused. Takes effect from the next login,
 * a worker restart's included (walletManager reads it from the record).
 *
 * The master fingerprint names the seed, not the device. Two Keystones holding one seed share
 * its records (pairing the second is refused as a duplicate), so the version stored is the one
 * the device last paired with that seed reported, older or newer. Nothing a Keystone sends when
 * it signs names it, so the version can't be kept per device.
 */
async function refreshKeystoneFirmware(
  wallet: { type?: string; xfp?: string; firmwareVersion?: unknown },
  wallets: Record<string, Wallet>,
): Promise<void> {
  if (wallet.type !== WalletType.Keystone || !wallet.xfp || typeof wallet.firmwareVersion !== 'string') return;
  const version = wallet.firmwareVersion;
  const xfp = wallet.xfp.toLowerCase();
  try {
    const stale = Object.values(wallets as Record<string, Wallet & { xfp?: string }>)
      .filter((w) => w?.type === WalletType.Keystone && String(w.xfp ?? '').toLowerCase() === xfp && w.firmwareVersion !== version);
    if (stale.length === 0) return;
    const db: Dexie = await getDb();
    await Promise.all(stale.map((w) => db['wallets'].update(w.id, { firmwareVersion: version })));
  } catch (error) {
    debugLog('[gero-db] Could not refresh the Keystone firmware version:', error);
  }
}

export async function createNewHardwareWallet(wallet) {
  // Validate xfp format before creating wallet (for Keystone wallets)
  if (wallet.xfp) {
    if (!/^[0-9a-fA-F]{8}$/.test(wallet.xfp)) {
      throw new Error('Invalid xfp format. Expected 8 hexadecimal characters.');
    }
  }

  // Read once for the firmware refresh and the duplicate check.
  const wallets = (await getAllWallets()) as Record<string, Wallet>;
  await refreshKeystoneFirmware(wallet, wallets);

  // Pairing the same device again would otherwise store a second copy of the
  // account it already has. A watch wallet has no public key, so never matches.
  const duplicate = findDuplicateWallet<Wallet>(wallet, wallets);
  if (duplicate) {
    throw new DuplicateWalletError(duplicate);
  }

  const db: Dexie = await getDb();
  let order = await getLatestWalletByOrder();
  if (order == null) {
    order = 1;
  } else {
    order++;
  }
  const walletId = await db['wallets'].add({
    ...wallet,
    order: order,
    passwordLastUpdate: new Date(),
  });
  await createNewWalletDb(walletId, !!wallet.encryptedMnemonic);
  return walletId;
}

/**
 * Store an account added under a recovery-phrase, PassKey or Google wallet
 * (`parentId`, its account #0). The record holds the account's own xpub and
 * index but none of the wallet's secrets: they stay on account #0 and are read
 * from there (withGroupSecrets), so one password, PassKey or Google sign-in keeps
 * covering the whole wallet. A hardware wallet's accounts are paired instead.
 */
export async function createAccountWallet(
  parentId: number,
  account: { name: string; publicKey: string; accountIndex: number },
): Promise<Wallet> {
  const wallets: Record<number, Wallet> = await getAllWallets();
  const parent = wallets[parentId];
  if (!parent || parent.parentWalletId != null || isHardwareWallet(parent) || !canAddAccounts(parent)) {
    throw new Error('Accounts cannot be added to this wallet');
  }
  const [accountIndex] = assertAccountIndices([account.accountIndex]);
  if (accountIndex === 0) throw new Error('Account #0 is the wallet itself');
  const parentXfp = (parent as Wallet & { xfp?: string }).xfp;

  const record: Omit<Wallet, 'id'> & { theme?: string; passwordLastUpdate: Date } = {
    name: account.name,
    icon: parent.icon,
    theme: (parent as Wallet & { theme?: string }).theme,
    type: parent.type,
    chain: parent.chain,
    network: parent.network,
    addressType: parent.addressType,
    // Not a secret: lets each screen tell a PassKey or Google account apart
    // without looking up its account #0.
    encryptionMethod: parent.encryptionMethod,
    // The same phrase, so the same master key fingerprint (Bitcoin PSBTs name it).
    ...(parentXfp && { xfp: parentXfp }),
    publicKey: account.publicKey,
    accountIndex,
    parentWalletId: parent.id,
    passwordLastUpdate: new Date(),
  };
  const duplicate = findDuplicateWallet(record, Object.values(wallets));
  if (duplicate) throw new DuplicateWalletError(duplicate);

  const db: Dexie = await getDb();
  const order = ((await getLatestWalletByOrder()) ?? 0) + 1;
  const walletId = await db['wallets'].add({ ...record, order });
  // No recovery phrase is stored on the account, so no backup reminder of its own.
  await createNewWalletDb(walletId, false);
  return { ...record, id: walletId } as Wallet;
}

/**
 * Persist a Google "Sign in with Google" MPC wallet: type Google,
 * encryptionMethod 'mpc', keyed by the Google `sub` (userId) with the
 * account xpub (publicKey) and the AES-encrypted device share
 * (mpcDeviceShare, non-indexed). Mirrors createNewWallet's record shape.
 */
export async function createMpcGoogleWallet(params: {
  name: string;
  icon: string;
  theme: string;
  chain: string;
  network: string;
  userId: string;
  publicKey: string;
  encryptedDeviceShare: string;
  addressType?: string;
  webAuthnCredentialId?: string;
  mpcPrfSaltId?: string;
}): Promise<number> {
  const db: Dexie = await getDb();
  let order = await getLatestWalletByOrder();
  if (order == null) {
    order = 1;
  } else {
    order++;
  }

  const walletData = {
    name: params.name,
    icon: params.icon,
    type: WalletType.Google,
    theme: params.theme,
    order,
    publicKey: params.publicKey,
    passwordLastUpdate: new Date(),
    chain: params.chain,
    network: params.network,
    addressType: params.addressType ?? getDefaultAddressType(params.chain),
    encryptionMethod: 'mpc' as const,
    userId: params.userId,
    mpcDeviceShare: params.encryptedDeviceShare,
    webAuthnCredentialId: params.webAuthnCredentialId,
    mpcPrfSaltId: params.mpcPrfSaltId,
  };

  // A wallet already on this device is logged in to, never restored a second time
  // (onboarding offers only "Log in" for it): refuse the copy, like every other wallet.
  const wallets: Record<number, Wallet> = await getAllWallets();
  const duplicate = findDuplicateWallet(walletData, Object.values(wallets));
  if (duplicate) throw new DuplicateWalletError(duplicate);

  const walletId = await db['wallets'].add(walletData);
  await createNewWalletDb(walletId, false, false);
  return walletId as number;
}

/**
 * Find the MPC "Sign in with Google" wallet on THIS device for a given Google
 * account ON A SPECIFIC NETWORK. The match is scoped to `chain` + `network` (not
 * the account alone): the backend enrolls the login share per `(sub, chain, network)`,
 * so one Google account can legitimately hold an independent wallet on each network
 * (e.g. a Cardano mainnet wallet AND a Cardano preprod wallet). Onboarding uses this
 * to offer "log in" instead of "create" only when a wallet already exists for the
 * SAME account on the SAME network.
 *
 * @param userId - the Google `sub` (from the id token payload)
 * @param chain - the target chain (e.g. Blockchain.CARDANO)
 * @param network - the target network (e.g. 'mainnet' | 'preprod')
 * @returns the matching wallet record, or null when none exists for this account+network
 */
export async function findMpcGoogleWallet(
  userId: string,
  chain: string,
  network: string,
): Promise<Wallet | null> {
  const db: Dexie = await getDb();
  const candidates = await db['wallets'].where('userId').equals(userId).toArray();
  return (candidates as Wallet[]).find(
    (w) => w.type === WalletType.Google
      && w.encryptionMethod === 'mpc'
      && w.chain === chain
      && w.network === network,
  ) || null;
}

export async function deleteWallet(walletId: number|string) {
  const db: Dexie = await getDb();
  const walletName = typeof walletId === 'number' ? `wallet-${walletId}` : walletId;
  const numericWalletId = typeof walletId === 'number' ? walletId : parseInt(walletId);

  // Clear the cache before deleting
  clearDbCache(numericWalletId);

  await db['wallets'].delete(walletId)
  await Dexie.delete(walletName).catch(err => {
    console.error(`Failed to delete database '${walletName}': ${err.stack || err}`);
  });
  await deleteWalletLeftovers(numericWalletId);
}

/**
 * Wallet data kept outside the `wallets` row and the `wallet-{id}` database,
 * removed with the wallet so deleting it leaves nothing of it on this device:
 * the encrypted Strike API key (`strike_keys_{id}` in chrome.storage.local), the
 * wallet's cached display state (transactions, UTxOs, tokens) in the
 * `gero-store-cache` IndexedDB, a Bitcoin wallet's silent payment scan key
 * and found outputs and its send records in the private store, and the
 * assistant's pairings, logs, lock note and checkout records if the worker
 * missed the deletion message. Best effort: a failure here never blocks the
 * deletion that has already happened.
 */
async function deleteWalletLeftovers(walletId: number): Promise<void> {
  if (!Number.isFinite(walletId)) return;
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.remove(`strike_keys_${walletId}`).catch(() => undefined);
  }
  await deleteStoreCacheScope(String(walletId)).catch(() => undefined);
  await removeSilentPaymentData(walletId).catch(() => undefined);
  await removeBitcoinSendRecords(walletId).catch(() => undefined);
  await removeAgentWalletRecords(walletId).catch(() => undefined);
}

/**
 * Set wallet name in the database
 * @param walletId - The wallet ID
 * @param name - The new wallet name
 */
export async function setWalletName(walletId: number, name: string): Promise<void> {
  const db: Dexie = await getDb();
  await db['wallets'].update(walletId, { name });
}

/**
 * Record where this wallet's PassKey lives, once it is known.
 *
 * Written on registration for new wallets, and learned from a successful
 * ceremony for wallets created before it was captured. Replayed in
 * `allowCredentials` so the browser prompts for the right authenticator instead
 * of offering every route it supports.
 */
export async function setWalletWebAuthnTransports(
  walletId: number,
  transports: readonly AuthenticatorTransport[],
): Promise<void> {
  if (!transports.length) return;
  const db: Dexie = await getDb();
  await db['wallets'].update(walletId, { webAuthnTransports: [...transports] });
}

/**
 * Persist the (re-encrypted) device share for an MPC wallet.
 * @param walletId - The wallet ID
 * @param encryptedDeviceShare - AES-encrypted encoded device share
 */
export async function setMpcDeviceShare(walletId: number, encryptedDeviceShare: string): Promise<void> {
  const db: Dexie = await getDb();
  await db['wallets'].update(walletId, { mpcDeviceShare: encryptedDeviceShare });
}

/**
 * Stage the next device share during a crash-safe re-split.
 * Pass `undefined` to clear a stale staged share.
 * @param walletId - The wallet ID
 * @param encryptedDeviceShareNext - AES-encrypted next device share, or undefined to clear
 */
export async function setMpcDeviceShareNext(
  walletId: number,
  encryptedDeviceShareNext: string | undefined,
): Promise<void> {
  const db: Dexie = await getDb();
  await db['wallets'].update(walletId, { mpcDeviceShareNext: encryptedDeviceShareNext });
}

/**
 * Promote the staged next device share to the live device share and clear the staging slot.
 * Single atomic update (mpcDeviceShare := mpcDeviceShareNext, mpcDeviceShareNext := undefined).
 * @param walletId - The wallet ID
 */
export async function promoteMpcDeviceShareNext(walletId: number): Promise<void> {
  const db: Dexie = await getDb();
  const wallet = await db['wallets'].get(walletId);
  await db['wallets'].update(walletId, {
    mpcDeviceShare: wallet?.mpcDeviceShareNext,
    mpcDeviceShareNext: undefined,
  });
}

/**
 * Set wallet icon in the database
 * @param walletId - The wallet ID
 * @param icon - The new wallet icon
 */
export async function setWalletIcon(walletId: number, icon: string): Promise<void> {
  const db: Dexie = await getDb();
  await db['wallets'].update(walletId, { icon });
}

/**
 * Update private key and mnemonic in the database
 * @param walletId - The wallet ID
 * @param encryptedPrivateKey - The new encrypted private key
 * @param encryptedMnemonic - The new encrypted mnemonic (optional)
 */
export async function updatePrivateKeyAndMnemonic(
  walletId: number,
  encryptedPrivateKey: string,
  encryptedMnemonic?: string | null
): Promise<void> {
  const db: Dexie = await getDb();
  const updateData: { encryptedPrivateKey?: string, encryptedMnemonic?: string, passwordLastUpdate: Date } = {
    encryptedPrivateKey,
    passwordLastUpdate: new Date()
  };

  if (encryptedMnemonic !== undefined) {
    updateData.encryptedMnemonic = encryptedMnemonic;
  }

  await db['wallets'].update(walletId, updateData);
}

/**
 * Persist a re-encrypted private key WITHOUT bumping `passwordLastUpdate`.
 *
 * Used by the silent one-time upgrade of legacy (weak-outer-KDF) root-key blobs
 * on unlock. The password itself is unchanged, so the password-age timestamp must
 * not move — that distinguishes migration from a real spending-password change.
 */
export async function migrateEncryptedPrivateKey(
  walletId: number,
  encryptedPrivateKey: string
): Promise<void> {
  const db: Dexie = await getDb();
  await db['wallets'].update(walletId, { encryptedPrivateKey });
}

/**
 * Derive BIP32 public key (xpub) from mnemonic phrase
 * @param mnemonic - The mnemonic phrase
 * @returns The public key (xpub) in bech32 format
 */
export async function derivePublicKeyFromMnemonic(mnemonic: string): Promise<string> {
  const rootKey: Bip32PrivateKey = resolvePrivateKey(mnemonic);
  const accountIndex = 0;
  const bip32Ed25519: Bip32Ed25519 = await SodiumBip32Ed25519.create();
  const xpubHex: Bip32PublicKeyHex = bip32Ed25519.getBip32PublicKey(
    rootKey.derive([
      WalletTypePurpose.CIP1852,
      CoinTypes.CARDANO,
      HARDENED + accountIndex
    ]).hex()
  );
  let words: number[];
  try {
    words = bech32.toWords(Buffer.from(xpubHex, 'hex'));
  } catch (e) {
    words = bech32m.toWords(Buffer.from(xpubHex, 'hex'));
  }
  return bech32.encode('xpub', words, 120);
}
