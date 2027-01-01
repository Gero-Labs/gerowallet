import Dexie from 'dexie';
import { Network, Theme, type Wallet } from '@/models/types';
import { getAllWallets, getDb, initializeImportedWallets } from '@/db/gero-db';
import { findDuplicateWallet } from '@/db/walletIdentity';
import networks from '@/utils/networks';
import { importWalletName } from '@/shared/utils/importWalletName';
import { hardwareIssue, matchDevice, type DeviceRead } from './hardware';
import { isHardwareWallet } from '@/shared/utils/walletAccount';
import { id, type Issue, type Entry } from '@/shared/utils/walletArchive';
import { networkAvailable } from '@/shared/utils/walletAvailability';
import { runArchiveTask } from '@/shared/utils/archiveTask';
import { verifyRestoreAccounts } from './verifyAccounts';
import { checkEternlRoot, passwordSeal, sealEternlRoot } from '../eternl/softwareSeal';
import { isSetupSpendingPassword } from '@/shared/utils/spendingPasswordRule';

/** How an Eternl software wallet is protected in Gero: a new spending password or a new PassKey. */
export type EternlProtection = { kind: 'password'; password: string } | { kind: 'passkey' };

function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid wallet archive or selection');
}

export interface RestoreChoice {
  index: number;
  name: string;
  chain: string;
  network: string;
  passkey: boolean;
  rebind: boolean;
  noPhrase: boolean;
  accounts: { name: string; index: number }[];
  issue?: Issue | 'repeated';
  hardware?: string;
  derivation?: number;
  expectedRoot?: string;
  /** An Eternl software wallet: unlocked with its Eternl spending password, then protected anew. */
  eternl?: boolean;
}

function conflict(rows: Wallet[], existing: Wallet[], databases: Set<string>): Issue | undefined {
  if (isHardwareWallet(rows[0])) {
    const issue = hardwareIssue(rows);
    if (issue) return issue;
  }
  const network = networks.resolveNetwork(rows[0].chain, rows[0].network);
  if (!network) return 'unsupported';
  // An archive supplies its own network, independent of the network in the picker.
  if (network.network === Network.MUSASHI || !networkAvailable(network)) return 'unavailable';
  if (rows.some(row => !!findDuplicateWallet(row, existing))) return 'duplicate';
  const root = rows[0];
  if (
    root.encryptionMethod === 'prf' &&
    (existing.some(w => w.id === root.id || w.parentWalletId === root.id) || databases.has('wallet-' + root.id))
  )
    return 'occupied';
  return undefined;
}

function suggestedName(name: string, names: Set<string>, fallback: string) {
  const base = importWalletName(name) ?? fallback;
  let next = base;
  for (let i = 2; names.has(next); i++) {
    const suffix = ' ' + i;
    next =
      base
        .slice(0, 40 - suffix.length)
        .replace(/[\uD800-\uDBFF]$/, '')
        .trimEnd() + suffix;
  }
  names.add(next);
  return next;
}

// Only this module's verified records reach the write boundary. IDs are
// allocated inside a single, add-only transaction across every selected chain.
// Nothing else read from the file is kept: a wallet left out (a device not
// reconnected now) needs the file again.
async function insertVerified(batch: Wallet[][], signal: AbortSignal, archivePasskeys: Set<number>) {
  const db = await getDb();
  const table = db.table<Wallet, number, Omit<Wallet, 'id'> & { id?: number }>('wallets');
  const inserted = await db.transaction('rw', table, async () => {
    const ids: number[] = [];
    signal.throwIfAborted();
    const existing = await table.toArray();
    const databases = new Set(await Dexie.waitFor(Dexie.getDatabaseNames()));
    const names = new Set(existing.filter(w => w.parentWalletId == null).map(w => w.name));
    const used = new Set<number>();
    for (const w of existing) {
      used.add(w.id);
      if (w.parentWalletId != null) used.add(w.parentWalletId);
    }
    // Imported wallets go to the top of the list: ranks below every existing one, in file order.
    const lowest = existing.reduce((low, w) => (Number.isFinite(w.order) ? Math.min(low, w.order!) : low), 0);
    let order = lowest - batch.reduce((count, rows) => count + rows.length, 0) - 1;
    let next = existing.reduce((last, w) => Math.max(last, w.id), 0);
    for (const rows of batch) {
      const root = rows[0];
      check(!conflict(rows, existing, databases) && !names.has(root.name));
      names.add(root.name);
      if (root.encryptionMethod === 'prf') {
        check(!used.has(root.id));
        used.add(root.id);
      }
      for (const row of rows) {
        check(!findDuplicateWallet(row, existing));
        existing.push(row);
      }
    }
    const allocate = () => {
      do {
        next++;
      } while (used.has(next) || archivePasskeys.has(next) || databases.has('wallet-' + next));
      return id(next);
    };

    for (const rows of batch) {
      const root = rows[0];
      const parent = root.encryptionMethod === 'prf' ? root.id : allocate();
      // The colour key wallet setup stores (`assets.resolveIcon` draws it), never an asset URL.
      const icon = networks.resolveIconColor(root.chain, root.network);
      for (const row of rows) {
        signal.throwIfAborted();
        const record = {
          ...row,
          id: row === root ? parent : allocate(),
          ...(row === root ? {} : { parentWalletId: parent }),
          encryptionMethod: root.encryptionMethod,
          order: ++order,
          icon,
          // Shown with a dot in the wallet list until the user points at it.
          newlyAdded: true,
          theme: Theme.GERO,
          passwordLastUpdate: new Date(),
        };
        ids.push(await table.add({ ...record, pendingWalletDefaults: true }));
      }
    }
    signal.throwIfAborted();
    return ids;
  });
  await initializeImportedWallets(inserted);
}

export async function beginWalletRestore(text: string, password: string, signal: AbortSignal, fallback = 'Gero') {
  signal.throwIfAborted();
  const entries = await runArchiveTask({ action: 'open', text, password }, signal);
  return prepareRestore(entries, signal, fallback);
}

async function prepareRestore(entries: Entry[], signal: AbortSignal, fallback: string) {
  signal.throwIfAborted();
  const existing: Wallet[] = Object.values(await getAllWallets());
  const databases = new Set(await Dexie.getDatabaseNames());
  signal.throwIfAborted();
  const names = new Set(existing.filter(w => w.parentWalletId == null).map(w => w.name));
  // Preserve original passkey IDs for future partial restores. Only allocate a
  // new one when another wallet or its local data already occupies that ID.
  const archivePasskeys = new Set(
    entries.filter(({ rows }) => rows[0].encryptionMethod === 'prf').map(({ rows }) => rows[0].id)
  );
  const reserved = new Set(entries.flatMap(({ rows }) => rows.map(row => row.id)));
  for (const wallet of existing) {
    reserved.add(wallet.id);
    if (wallet.parentWalletId != null) reserved.add(wallet.parentWalletId);
  }
  let next = existing.reduce((last, w) => Math.max(last, w.id), 0);
  const targets = new Map<number, number>();
  const seenDevices: Wallet[] = [];
  const choices: RestoreChoice[] = entries.map(({ rows, issue: initialIssue }, index) => {
    let issue: RestoreChoice['issue'] = initialIssue;
    const root = rows[0];
    const hardware = issue === 'hardware' && isHardwareWallet(root);
    if (hardware) issue = undefined;
    issue ??= conflict(rows, existing, databases);
    if (hardware && !issue) {
      if (rows.some(row => findDuplicateWallet(row, seenDevices))) issue = 'repeated';
      else seenDevices.push(...rows);
    }
    if (issue === 'occupied') {
      do {
        next++;
      } while (reserved.has(next) || databases.has('wallet-' + next));
      targets.set(index, id(next));
      reserved.add(next);
      issue = undefined;
    }
    if (!issue) root.name = suggestedName(root.name, names, fallback);
    return {
      index,
      issue,
      ...(hardware ? { hardware: root.type, derivation: root.trezorDerivationType, expectedRoot: root.publicKey } : {}),
      ...(entries[index].eternl ? { eternl: true } : {}),
      name: root.name || fallback + ' ' + (index + 1),
      chain: root.chain,
      network: root.network,
      passkey: root.encryptionMethod === 'prf',
      rebind: targets.has(index),
      noPhrase: root.recoverySource === 'eternl',
      accounts: rows
        .filter(w => w.accountIndex != null)
        .map(w => ({ name: w === root ? '' : w.name, index: w.accountIndex! })),
    };
  });
  const verified = new Map<number, Wallet[]>();
  // A PassKey made for an Eternl wallet binds its PRF input to the wallet id, so the id is
  // chosen before the PassKey exists and kept for that wallet (archivePasskeys keeps it free).
  const passkeyIds = new Map<number, number>();
  const reserveId = () => {
    do {
      next++;
    } while (reserved.has(next) || databases.has('wallet-' + next));
    reserved.add(next);
    archivePasskeys.add(next);
    return id(next);
  };
  const hardware = new Set(choices.filter(c => c.hardware && !c.issue).map(c => c.index));
  const allowed = new Set(choices.filter(w => !w.issue).map(w => w.index));
  let committing = false;
  return {
    choices,
    reconnect(index: number, device: DeviceRead) {
      signal.throwIfAborted();
      check(hardware.has(index) && !committing);
      verified.delete(index);
      verified.set(index, matchDevice(entries[index].rows, device));
    },
    async verify(index: number, originalPassword: string) {
      signal.throwIfAborted();
      check(allowed.has(index) && !hardware.has(index) && !entries[index].eternl && !committing);
      const rows = entries[index].rows;
      const result =
        rows[0].encryptionMethod === 'password'
          ? await runArchiveTask({ action: 'verify', rows, password: originalPassword }, signal)
          : await verifyRestoreAccounts(rows, originalPassword, signal, targets.get(index));
      const { publicKeys, xfp, replacement } = result;
      // A passkey the file did not locate: what its prompt revealed, so the next unlock goes straight there.
      const learned = 'learnedTransports' in result ? result.learnedTransports : undefined;
      signal.throwIfAborted();
      verified.set(
        index,
        rows.map((row, i) => ({
          ...row,
          publicKey: publicKeys[i],
          ...(xfp ? { xfp } : {}),
          ...(i === 0 ? replacement : {}),
          ...(i === 0 && learned ? { webAuthnTransports: learned } : {}),
        }))
      );
    },
    /**
     * Import an Eternl software wallet: its Eternl spending password opens the root key, which
     * must derive every account the backup lists, and the key is sealed under `protection`.
     * Throws `EternlUnlockError` for a wrong password or a key that does not match.
     */
    async importEternl(index: number, eternlPassword: string, protection: EternlProtection) {
      signal.throwIfAborted();
      const { rows, eternl } = entries[index];
      check(eternl && allowed.has(index) && !committing);
      const accounts = rows.map(row => ({ index: row.accountIndex!, publicKey: row.publicKey! }));
      if (protection.kind === 'password') {
        check(isSetupSpendingPassword(protection.password));
        const encryptedPrivateKey = await sealEternlRoot(eternl, accounts, eternlPassword, passwordSeal(protection.password));
        signal.throwIfAborted();
        verified.set(
          index,
          rows.map((row, i) => ({ ...row, encryptionMethod: 'password', ...(i === 0 ? { encryptedPrivateKey } : {}) }))
        );
        return;
      }
      // Check the Eternl password before the PassKey prompt: a wrong one leaves no unused PassKey.
      await checkEternlRoot(eternl, accounts, eternlPassword);
      signal.throwIfAborted();
      const walletId = passkeyIds.get(index) ?? reserveId();
      passkeyIds.set(index, walletId);
      const prf = await import('@/shared/utils/webauthn-prf');
      const { credentialId, prfEnabled, prfOutput, transports } = await prf.registerWebAuthnCredentialWithPrf(
        String(walletId),
        rows[0].name
      );
      if (!prfEnabled) throw new prf.PrfUnsupportedError();
      const output = prfOutput ?? (await prf.evaluatePrfForWallet(credentialId, String(walletId), transports ?? undefined));
      try {
        const seal = await prf.preparePrivateKeyEncryption(credentialId, String(walletId), output);
        const prfEncryptedPrivateKey = await sealEternlRoot(eternl, accounts, eternlPassword, seal);
        signal.throwIfAborted();
        verified.set(
          index,
          rows.map((row, i) => ({
            ...row,
            encryptionMethod: 'prf',
            ...(i === 0
              ? {
                  id: walletId,
                  prfEncryptedPrivateKey,
                  webAuthnCredentialId: credentialId,
                  ...(transports?.length ? { webAuthnTransports: transports } : {}),
                }
              : {}),
          }))
        );
      } finally {
        new Uint8Array(output).fill(0);
      }
    },
    async save(indices: number[]) {
      signal.throwIfAborted();
      check(!committing && indices.length && new Set(indices).size === indices.length);
      const batch = indices.map(index => {
        const rows = verified.get(index);
        check(rows);
        return rows;
      });
      committing = true;
      try {
        await insertVerified(batch, signal, archivePasskeys);
      } catch (error) {
        committing = false;
        throw error;
      }
    },
  };
}
