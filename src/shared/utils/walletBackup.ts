// A Gero profile archive preserves the original wallet protection.
import { sha256 } from '@noble/hashes/sha2.js';
import { Network, type Wallet } from '@/models/types';
import { toB64url } from './mpc/base64url';
import { parentWallet } from './walletAccount';
import { networkAvailable } from './walletAvailability';
import networks from '@/utils/networks';
import { encodeWalletRecords, parseWalletRecords, requireValid, walletBackupKind, type Kind } from './walletArchive';
import { knownTransports } from './webauthnTransports';
export { WALLET_BACKUP_FORMAT, WALLET_BACKUP_LIMIT, WALLET_BACKUP_MIN_PASSWORD, validBackupPassword, walletBackupKind } from './walletArchive';
const encoder = new TextEncoder();

export interface BackupChoice {
  id: number;
  name: string;
  network: string;
  chain: string;
  kind: Kind;
  needsOriginalRecovery?: boolean;
  unavailable?: boolean;
  noPhrase?: boolean;
  accounts: string[];
  revision: string;
}

// Never spread a database row. In particular, omit device shares, unlock
// verifiers, identity data, preferences and authentication state. Original
// record IDs matter for PRF derivation, even when the wallet has been renamed.
function record(root: Wallet, members: Wallet[]) {
  const kind = walletBackupKind(root);
  const protection =
    kind === 'passkey'
      ? {
          encryptionMethod: 'prf',
          webAuthnCredentialId: root.webAuthnCredentialId,
          // Where the passkey lives (this device, a phone, a security key): a restore replays it,
          // as every unlock does, so the browser asks for the right authenticator instead of
          // offering a picker that can lead to a security key the passkey is not on.
          webAuthnTransports: knownTransports(root.webAuthnTransports),
          prfEncryptedPrivateKey: root.prfEncryptedPrivateKey,
          prfEncryptedMnemonic: root.prfEncryptedMnemonic,
          requiresSpendingPassword: !!root.prfSpendingPassword,
        }
      : kind === 'password'
        ? {
            encryptionMethod: 'password',
            encryptedPrivateKey: root.encryptedPrivateKey,
            encryptedMnemonic: root.encryptedMnemonic,
          }
        : undefined;
  return {
    id: root.id,
    name: root.name,
    chain: root.chain,
    network: root.network,
    type: root.type,
    kind,
    recoverySource: root.recoverySource,
    protection,
    accounts: members.map(w => ({
      id: w.id,
      name: w.name,
      accountIndex: w.accountIndex ?? 0,
      publicKey: w.publicKey || undefined,
      addressType: w.addressType || undefined,
      watchAddress: w.watchAddress,
      baseAddress: w.baseAddress,
      stakeAddress: w.stakeAddress,
      trezorDerivationType: w.trezorDerivationType,
    })),
  };
}

function groups(wallets: Wallet[]) {
  const byId = new Map<number, Wallet[]>();
  for (const w of wallets) {
    requireValid(Number.isSafeInteger(w.id) && w.id >= 0 && !byId.has(w.id));
    byId.set(w.id, [w]);
  }
  for (const w of wallets) {
    const parent = parentWallet(w, wallets);
    if (parent) {
      byId.get(parent.id)!.push(w);
      byId.delete(w.id);
    }
  }
  return byId;
}

function snapshot([root, ...children]: Wallet[]) {
  children.sort((a, b) => (a.accountIndex ?? 0) - (b.accountIndex ?? 0) || a.id - b.id);
  const result = record(root, [root, ...children]);
  const [parsed] = parseWalletRecords([result]);
  if (parsed.issue === 'unsupported') {
    // Preserve the inventory without advertising an unusable signing backup.
    return { ...result, kind: 'reference' as const, protection: undefined };
  }
  return result;
}

function revision(item: ReturnType<typeof record>) {
  return toB64url(sha256(encoder.encode(JSON.stringify(item))));
}

/** The picker holds display data and a change token only, never ciphertext. */
export function listWalletBackups(wallets: Wallet[]): BackupChoice[] {
  const choices = Array.from(groups(wallets).values(), members => {
    const item = snapshot(members);
    const { id, name, chain, network, kind } = item;
    const accounts = item.accounts.slice(1).map(a => a.name);
    return {
      id,
      name,
      chain,
      network,
      kind,
      accounts,
      revision: revision(item),
      ...(!networkAvailable(networks.resolveNetwork(chain, network)) ? { unavailable: true } : {}),
      ...(item.recoverySource === 'eternl' ? { noPhrase: true } : {}),
      ...(item.protection?.requiresSpendingPassword ? { needsOriginalRecovery: true } : {}),
    };
  });
  return choices.sort(
    (a, b) =>
      Number(b.network === Network.MAINNET) - Number(a.network === Network.MAINNET) ||
      a.network.localeCompare(b.network) ||
      a.name.localeCompare(b.name) ||
      a.id - b.id
  );
}

/** Re-read the profile on confirmation. Reject changes to any selected group,
 * including added/removed linked accounts, rather than silently changing scope. */
export function prepareWalletRecords(wallets: Wallet[], selected: readonly BackupChoice[]) {
  requireValid(selected.length > 0);
  const byId = groups(wallets);
  const records = selected.map(choice => {
    const members = byId.get(choice.id);
    requireValid(members);
    byId.delete(choice.id);
    const item = snapshot(members);
    if (
      revision(item) !== choice.revision ||
      !!choice.unavailable === networkAvailable(networks.resolveNetwork(item.chain, item.network))
    )
      throw new Error('Backup selection changed');
    return item;
  });

  return records;
}
export function sealWalletBackup(wallets: Wallet[], selected: readonly BackupChoice[], password: string): string {
  return encodeWalletRecords(prepareWalletRecords(wallets, selected), password);
}
