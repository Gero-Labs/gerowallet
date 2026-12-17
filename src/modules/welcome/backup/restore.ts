import Dexie from 'dexie';
import { Network, Theme, type Wallet } from '@/models/types';
import { getAllWallets, getDb, initializeImportedWallets } from '@/db/gero-db';
import { findDuplicateWallet } from '@/db/walletIdentity';
import networks from '@/utils/networks';
import assets from '@/utils/assets';
import { importWalletName } from '@/shared/utils/importWalletName';
import { hardwareIssue, matchDevice, pendingHardware, updateReminders, type DeviceRead } from './hardware';
import { isHardwareWallet } from '@/shared/utils/walletAccount';
import { id, type Issue, type Entry } from '@/shared/utils/walletArchive';
import { networkAvailable } from '@/shared/utils/walletAvailability';
import { runArchiveTask } from '@/shared/utils/archiveTask';
import { verifyRestoreAccounts } from './verifyAccounts';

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
  reminderId?: number;
  expectedRoot?: string;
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
async function insertVerified(
  batch: Wallet[][],
  signal: AbortSignal,
  archivePasskeys: Set<number>,
  deferred: Wallet[][],
  resumed: number[]
) {
  const db = await getDb();
  const table = db.table<Wallet, number, Omit<Wallet, 'id'> & { id?: number }>('wallets');
  const inserted = await db.transaction('rw', table, db.table('config'), async () => {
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
    let order = existing.reduce((last, w) => Math.max(last, w.order ?? 0), 0);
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
    for (const rows of deferred) check(!conflict(rows, existing, databases));
    if (deferred.length || batch.some(rows => isHardwareWallet(rows[0])))
      await updateReminders(db, batch, deferred, resumed);
    const allocate = () => {
      do {
        next++;
      } while (used.has(next) || archivePasskeys.has(next) || databases.has('wallet-' + next));
      return id(next);
    };

    for (const rows of batch) {
      const root = rows[0];
      const parent = root.encryptionMethod === 'prf' ? root.id : allocate();
      const iconKey = networks.resolveIconColor(root.chain, root.network);
      const icon = assets[(iconKey + 'Svg') as keyof typeof assets];
      for (const row of rows) {
        signal.throwIfAborted();
        const record = {
          ...row,
          id: row === root ? parent : allocate(),
          ...(row === root ? {} : { parentWalletId: parent }),
          encryptionMethod: root.encryptionMethod,
          order: ++order,
          icon: typeof icon === 'string' ? icon : '',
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

export async function beginPendingRestore(signal: AbortSignal, fallback = 'Gero') {
  return prepareRestore(await pendingHardware(), signal, fallback);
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
    if (issue === 'softwareOnly' && findDuplicateWallet(root, existing)) issue = 'duplicate';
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
      reminderId: entries[index].reminderId,
      ...(hardware ? { hardware: root.type, derivation: root.trezorDerivationType, expectedRoot: root.publicKey } : {}),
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
  const deferred = new Set<number>();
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
      deferred.delete(index);
    },
    later(index: number) {
      signal.throwIfAborted();
      check(hardware.has(index) && !committing);
      verified.delete(index);
      deferred.add(index);
    },
    async verify(index: number, originalPassword: string) {
      signal.throwIfAborted();
      check(allowed.has(index) && !hardware.has(index) && !committing);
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
    async save(indices: number[]) {
      signal.throwIfAborted();
      check(!committing && indices.length && new Set(indices).size === indices.length);
      const batch = indices
        .filter(i => !deferred.has(i))
        .map(index => {
          const rows = verified.get(index);
          check(rows);
          return rows;
        });
      committing = true;
      try {
        await insertVerified(
          batch,
          signal,
          archivePasskeys,
          indices.filter(i => deferred.has(i)).map(i => entries[i].rows),
          indices.flatMap(i => (entries[i].reminderId ? [entries[i].reminderId!] : []))
        );
      } catch (error) {
        committing = false;
        throw error;
      }
    },
  };
}
