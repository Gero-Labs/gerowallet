import type Dexie from 'dexie';
import { bech32 } from 'bech32';
import { bitcoinAccountPath } from '@/chains/bitcoin/bitcoinPaths';
import { base58Decode } from '@/chains/solana/solanaBase58';
import { solanaAccountIndexOfPath } from '@/chains/solana/solanaHardwarePolicy';
import { Blockchain, WalletType, type Wallet } from '@/models/types';
import { getDb } from '@/db/gero-db';
import { isSameWalletKey } from '@/db/walletIdentity';
import { featureFlagsStore } from '@/stores/featureFlagsStore';
import { accountXpub, assertAccountIndices, isHardwareWallet, type AccountXpub } from '@/shared/utils/walletAccount';
import { parseWalletRecords, type Entry, type Issue } from '@/shared/utils/walletArchive';
import { networkAvailable } from '@/shared/utils/walletAvailability';
import { isTrezorDerivationType } from '@/shared/utils/trezorDerivation';
import networks from '@/utils/networks';

const pendingKey = 'gero.hardwareReconnect.v1';

export interface DeviceRead {
  publicKey: string;
  keys: AccountXpub['keys'];
  accounts?: AccountXpub[];
  btSupported: boolean;
  trezorDerivationType?: number;
  xfp?: string;
  firmwareVersion?: string;
}

function validKey(chain: string, key?: string) {
  if (!key) return false;
  if (chain === Blockchain.CARDANO) {
    const value = bech32.decode(key, 128);
    return value.prefix === 'xpub' && bech32.fromWords(value.words).length === 64;
  }
  if (chain === Blockchain.SOLANA) return key.length <= 44 && base58Decode(key).length === 32;
  return chain === Blockchain.BITCOIN && /^xpub[1-9A-HJ-NP-Za-km-z]{107}$/.test(key);
}

export function hardwareIssue(rows: Wallet[]): Issue | undefined {
  const root = rows[0];
  if (!root || !isHardwareWallet(root) || root.accountIndex !== 0) return 'hardware';
  const net = networks.resolveNetwork(root.chain, root.network);
  if (!net) return 'unsupported';
  if (!net.supportedHardware || !networkAvailable(net)) return 'unavailable';
  if (rows.length > 1 && !featureFlagsStore.isMultiAccountEnabled()) return 'unavailable';
  // The normal Bitcoin pairing screen reads the first native SegWit account.
  if (root.chain === Blockchain.BITCOIN && rows.length !== 1) return 'hardware';
  const addressType =
    root.chain === Blockchain.CARDANO ? 'shelley' : root.chain === Blockchain.BITCOIN ? 'segwit' : 'ed25519';
  try {
    assertAccountIndices(rows.map(row => row.accountIndex));
    const keys = new Set<string>();
    for (const row of rows) {
      if (
        row.type !== root.type ||
        row.chain !== root.chain ||
        row.network !== root.network ||
        (row.addressType && row.addressType !== addressType) ||
        !validKey(row.chain, row.publicKey)
      )
        return 'hardware';
      keys.add(row.chain === Blockchain.CARDANO ? row.publicKey!.toLowerCase() : row.publicKey!);
    }
    if (keys.size !== rows.length) return 'hardware';
  } catch {
    return 'hardware';
  }
  return undefined;
}

// The component always reads through the existing hardware pairing screen.
// File data supplies labels and expected identities, never device responses.
export function matchDevice(rows: Wallet[], device: DeviceRead): Wallet[] {
  const root = rows[0];
  const mismatch = () => {
    throw new Error('Hardware account mismatch');
  };
  if (hardwareIssue(rows) || !isSameWalletKey(root.chain, root.publicKey, device.publicKey)) return mismatch();
  const trezor = root.type === WalletType.Trezor && root.chain === Blockchain.CARDANO;
  if (
    trezor &&
    (!isTrezorDerivationType(device.trezorDerivationType) ||
      (root.trezorDerivationType != null && root.trezorDerivationType !== device.trezorDerivationType))
  )
    return mismatch();
  if (root.type === WalletType.Keystone && !device.xfp) return mismatch();
  const accounts =
    device.accounts ??
    (root.chain === Blockchain.BITCOIN ? [{ accountIndex: 0, publicKey: device.publicKey, keys: device.keys }] : []);
  if (accounts.length !== rows.length || (device.xfp && !/^[a-f0-9]{8}$/i.test(device.xfp))) return mismatch();
  return rows.map(row => {
    const match = accounts.find(a => a.accountIndex === row.accountIndex);
    if (!match || match.keys?.length !== 1 || !isSameWalletKey(row.chain, match.publicKey, row.publicKey))
      return mismatch();
    const [key] = match.keys;
    if (
      row.chain === Blockchain.SOLANA &&
      (solanaAccountIndexOfPath(key.path) !== row.accountIndex || key.publicKey !== match.publicKey)
    )
      return mismatch();
    if (row.chain === Blockchain.BITCOIN) {
      const path = key.path.startsWith('m/') ? key.path : 'm/' + key.path;
      if (
        path !== bitcoinAccountPath(row.network) ||
        (row.type !== WalletType.Keystone && key.publicKey !== match.publicKey)
      )
        return mismatch();
    }
    if (row.chain === Blockchain.CARDANO) {
      const account = accountXpub(key.publicKey, key.chainCode, key.path);
      if (account.accountIndex !== row.accountIndex || !isSameWalletKey(row.chain, account.publicKey, row.publicKey))
        return mismatch();
    }
    return {
      id: row.id,
      name: row.name,
      network: row.network,
      chain: row.chain,
      type: row.type,
      accountIndex: row.accountIndex,
      publicKey: match.publicKey,
      keys: match.keys.map(({ publicKey, chainCode, path }) => ({ publicKey, chainCode, path })),
      btSupported: !!device.btSupported,
      ...(row.addressType ? { addressType: row.addressType } : {}),
      ...(trezor ? { trezorDerivationType: device.trezorDerivationType } : {}),
      ...(device.xfp ? { xfp: device.xfp } : {}),
      ...(device.firmwareVersion ? { firmwareVersion: device.firmwareVersion } : {}),
    };
  });
}

// Reconnect reminders live outside the active wallet catalog. Serialize only
// the public fields required for a future device match and revalidate on read.
function reference(rows: Wallet[]) {
  const { id, name, chain, network, type } = rows[0];
  return {
    id,
    name,
    chain,
    network,
    type,
    kind: 'hardware',
    accounts: rows.map(({ id, name, accountIndex, publicKey, addressType, trezorDerivationType }) => ({
      id,
      name,
      accountIndex,
      publicKey,
      addressType,
      trezorDerivationType,
    })),
  };
}

interface Reminder {
  id?: number;
  key: string;
  value: ReturnType<typeof reference>;
}
const reminders = (db: Dexie) => db.table<Reminder, number>('config').where('key').equals(pendingKey);

export async function pendingHardware(): Promise<Entry[]> {
  const stored = await reminders(await getDb()).toArray();
  return stored.flatMap(({ value, id }) => {
    const [entry] = parseWalletRecords([value]);
    return entry.issue === 'hardware' ? [{ ...entry, reminderId: id }] : [];
  });
}

export async function forgetReminder(id: number) {
  const db = await getDb();
  await db
    .table<Reminder, number>('config')
    .where('id')
    .equals(id)
    .and(row => row.key === pendingKey)
    .delete();
}

export async function updateReminders(db: Dexie, added: Wallet[][], deferred: Wallet[][], resumed: number[]) {
  const table = db.table<Reminder, number>('config');
  const pending = await reminders(db).toArray();
  if (resumed.some(id => !pending.some(row => row.id === id))) throw new Error('Reminder changed');
  const seen: Wallet[] = [];
  for (const rows of [...added.filter(rows => isHardwareWallet(rows[0])), ...deferred]) {
    const root = rows[0];
    const same = (other: Pick<Wallet, 'chain' | 'network' | 'publicKey'>) =>
      other.chain === root.chain &&
      other.network === root.network &&
      isSameWalletKey(root.chain, root.publicKey, other.publicKey);
    if (hardwareIssue(rows) || seen.some(same)) throw new Error('Invalid hardware selection');
    seen.push(root);
    for (const { id, value } of pending) {
      const [entry] = parseWalletRecords([value]);
      if (id && entry.issue === 'hardware' && same(entry.rows[0])) await table.delete(id);
    }
  }
  for (const rows of deferred) await table.add({ key: pendingKey, value: reference(rows) });
}
