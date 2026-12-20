import { Blockchain, Network, Theme, WalletType, type Wallet } from '@/models/types';
import { importAccountName, importWalletName } from '@/shared/utils/importWalletName';
import { assertAccountIndices } from '@/shared/utils/walletAccount';
import { DuplicateWalletError, getDb, initializeImportedWallets } from './gero-db';
import { findDuplicateWallet } from './walletIdentity';

export interface ProtectedImport {
  id: number;
  name: string;
  network: string;
  icon: string;
  accounts: { index: number; publicKey: string }[];
  webAuthnCredentialId: string;
  webAuthnTransports?: AuthenticatorTransport[] | null;
  prfEncryptedPrivateKey: string;
}

// The caller has checked every account against the root and reopened the
// ciphertext with a fresh assertion. This boundary accepts only the sealed
// record and public fields. Never call createNewWallet with a missing phrase.
function validateImport(candidate: ProtectedImport) {
  const { id, network, icon, webAuthnCredentialId, prfEncryptedPrivateKey } = candidate;
  const name = importWalletName(candidate.name);
  const accounts = candidate.accounts.map(({ index, publicKey }) => ({ index, publicKey }));
  const transports = candidate.webAuthnTransports?.slice();
  const indices = assertAccountIndices(accounts.map(account => account.index));
  if (
    !name ||
    !Number.isSafeInteger(id) ||
    id < 1 ||
    indices[0] !== 0 ||
    ![Network.MAINNET, Network.PREVIEW, Network.PREPROD].some(n => n === network) ||
    !webAuthnCredentialId ||
    !/^[a-f0-9]{248}$/.test(prfEncryptedPrivateKey) ||
    accounts.some(a => !a.publicKey.startsWith('xpub1')) ||
    new Set(accounts.map(a => a.publicKey.toLowerCase())).size !== accounts.length
  ) {
    throw new Error('Invalid protected wallet');
  }
  return { id, name, network, icon, accounts, webAuthnCredentialId, transports, prfEncryptedPrivateKey };
}

export function insertCardanoImport(candidate: ProtectedImport, signal?: AbortSignal) {
  return insertCardanoImports([candidate], signal);
}

export async function insertCardanoImports(
  candidates: readonly ProtectedImport[],
  signal?: AbortSignal
): Promise<number[]> {
  if (!candidates.length || candidates.length > 100) throw new Error('Invalid import size');
  const batch = candidates.map(validateImport);
  const parents = new Set(batch.map(w => w.id));
  const names = new Set(batch.map(w => w.name));
  const identities = batch.flatMap(w => w.accounts.map(a => a.publicKey.toLowerCase()));
  if (
    parents.size !== batch.length ||
    names.size !== batch.length ||
    new Set(identities).size !== identities.length ||
    batch.some(w => w.network !== batch[0].network || w.webAuthnCredentialId !== batch[0].webAuthnCredentialId)
  ) {
    throw new Error('Inconsistent import or duplicate wallet');
  }

  const db = await getDb();
  const table = db.table<Wallet, number, Omit<Wallet, 'id'> & { id?: number }>('wallets');
  const inserted = await db.transaction('rw', table, async () => {
    signal?.throwIfAborted();
    const existing = await table.toArray();
    const chain = Blockchain.CARDANO;
    for (const { network, accounts } of batch) {
      for (const { publicKey } of accounts) {
        const duplicate = findDuplicateWallet({ chain, network, publicKey }, existing);
        if (duplicate) throw new DuplicateWalletError(duplicate);
      }
    }
    if (existing.some(w => !w.parentWalletId && names.has(w.name))) throw new Error('Wallet name already in use');
    // The same NEW credential protects this batch. Each parent id selects a
    // distinct PRF input. Never renumber after checking or reuse an existing one.
    if (existing.some(w => parents.has(w.id) || w.webAuthnCredentialId === batch[0].webAuthnCredentialId)) {
      throw new Error('Wallet or passkey already in use');
    }
    let order = existing.reduce((last, w) => Math.max(last, w.order ?? 0), 0);
    const ids: number[] = [];
    const children: Omit<Wallet, 'id'>[] = [];
    // Reserve every explicit parent id before auto-incrementing any child id.
    for (const {
      id,
      name,
      network,
      icon,
      accounts,
      webAuthnCredentialId,
      transports,
      prfEncryptedPrivateKey,
    } of batch) {
      for (const { index, publicKey } of accounts) {
        const row = {
          name: importAccountName(name, index),
          chain,
          network,
          icon,
          theme: Theme.GERO,
          type: WalletType.Normal,
          addressType: 'shelley' as const,
          encryptionMethod: 'prf' as const,
          publicKey,
          accountIndex: index,
          order: ++order,
          pendingWalletDefaults: true,
          passwordLastUpdate: new Date(),
        };
        if (index === 0) {
          ids.push(
            await table.add({
              ...row,
              id,
              recoverySource: 'eternl',
              webAuthnCredentialId,
              ...(transports?.length ? { webAuthnTransports: transports } : {}),
              prfEncryptedPrivateKey,
            })
          );
        } else children.push({ ...row, parentWalletId: id });
      }
    }
    for (const child of children) ids.push(await table.add(child));
    signal?.throwIfAborted();
    return ids;
  });
  await initializeImportedWallets(inserted);
  return inserted;
}
