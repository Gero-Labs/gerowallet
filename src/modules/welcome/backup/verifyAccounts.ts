import { Bip32PrivateKey, ready } from '@cardano-sdk/crypto';
import * as bip39 from 'bip39';
import { isSameWalletKey } from '@/db/walletIdentity';
import { Blockchain, type Wallet } from '@/models/types';
import { decryptPrivateKey, decrypt } from '@/shared/utils/crypto';
import { SecretPurpose } from '@/shared/utils/secretEnvelope';
import { deriveAccountXpubs, deriveAccountXpubsFromMnemonic } from '@/shared/utils/softwareAccounts';
import { MAX_ACCOUNTS_PER_EXPORT } from '@/shared/utils/walletAccount';
import {
  decryptPrivateKeyWithPrf,
  decryptMnemonicWithPrfOutput,
  encryptPrivateKeyWithPrf,
  encryptMnemonicWithPrf,
  evaluatePrfForWallet,
} from '@/shared/utils/webauthn-prf';
import { openSeedText } from '@/shared/utils/seedSecret';

// An authenticated JSON file proves only that its author knew the file
// password. Check the original wallet protection and derive all identities
// before trusting any of its account entries. Return only public data and
// authenticated ciphertext if a passkey wallet needed a new local ID, and where
// the passkey turned out to live when the file did not say.
export interface VerifiedAccounts {
  publicKeys: string[];
  xfp?: string;
  replacement?: { id: number; prfEncryptedPrivateKey: string; prfEncryptedMnemonic?: string };
  learnedTransports?: AuthenticatorTransport[];
}

export async function verifyRestoreAccounts(
  rows: Wallet[],
  password: string,
  signal: AbortSignal,
  targetId?: number
): Promise<VerifiedAccounts> {
  signal.throwIfAborted();
  const wallet = rows[0];
  const id = String(wallet.id);
  const credential = wallet.webAuthnCredentialId;
  let prf: ArrayBuffer | undefined;
  let targetPrf: ArrayBuffer | undefined;
  let key: Uint8Array | undefined;
  let phrase: string | undefined;
  let xfp: string | undefined;
  let learnedTransports: AuthenticatorTransport[] | undefined;
  try {
    if (wallet.encryptionMethod === 'prf' && credential && wallet.prfEncryptedPrivateKey) {
      // Tell the browser where the passkey lives, as every unlock does: without it, it offers a
      // picker that can end at "insert your security key" for a passkey that is not on one.
      // A file that does not say: what this prompt reveals is kept in memory and saved with the
      // new record (no local record exists yet to write it to).
      const transports = wallet.webAuthnTransports?.length ? wallet.webAuthnTransports : undefined;
      const learn = transports
        ? undefined
        : (found: AuthenticatorTransport[]) => {
            learnedTransports = found;
          };
      prf = await evaluatePrfForWallet(credential, id, transports, learn, signal);
      signal.throwIfAborted();
      if (targetId !== undefined) {
        // Confirm the same credential for both IDs before opening any records.
        targetPrf = await evaluatePrfForWallet(
          credential,
          String(targetId),
          transports ?? learnedTransports,
          undefined,
          signal
        );
        signal.throwIfAborted();
      }
      key = await decryptPrivateKeyWithPrf(wallet.prfEncryptedPrivateKey, credential, id, prf);
      if (wallet.prfEncryptedMnemonic) {
        phrase = await decryptMnemonicWithPrfOutput(wallet.prfEncryptedMnemonic, prf, credential, id);
      }
    } else if (wallet.encryptionMethod === 'password' && wallet.encryptedPrivateKey && password) {
      key = decryptPrivateKey(wallet.encryptedPrivateKey, password);
      if (wallet.encryptedMnemonic) phrase = decrypt(wallet.encryptedMnemonic, password, SecretPurpose.Mnemonic);
    } else throw new Error('Wallet verification required');
    signal.throwIfAborted();
    if (wallet.chain === Blockchain.CARDANO) await ready();
    if (phrase !== undefined) {
      // The sealed phrase carries a Bitcoin wallet's BIP-39 passphrase (seedSecret.ts);
      // it is kept whole for the re-encryption below.
      const seed = openSeedText(phrase);
      if (!bip39.validateMnemonic(seed.mnemonic)) throw new Error('Invalid recovery material');
      if (seed.passphrase && wallet.chain !== Blockchain.BITCOIN) throw new Error('Invalid recovery material');
      let expected: Uint8Array | undefined;
      try {
        if (wallet.chain === Blockchain.CARDANO) {
          expected = Bip32PrivateKey.fromBip39Entropy(Buffer.from(bip39.mnemonicToEntropy(seed.mnemonic), 'hex'), '').bytes();
        } else if (wallet.chain === Blockchain.BITCOIN) {
          const { deriveBitcoinRootKey, bitcoinMasterFingerprint } = await import('@/chains/bitcoin/bitcoinKeyManager');
          const root = deriveBitcoinRootKey(seed);
          xfp = bitcoinMasterFingerprint(root);
          expected = root.privateKey ?? undefined;
        } else {
          expected = bip39.mnemonicToSeedSync(seed.mnemonic);
        }
        if (!expected || expected.length !== key.length || expected.some((b, i) => b !== key![i])) {
          throw new Error('Inconsistent wallet');
        }
      } finally {
        expected?.fill(0);
      }
    }
    const cardanoRoot = wallet.chain === Blockchain.CARDANO ? Bip32PrivateKey.fromBytes(key) : undefined;
    if (!cardanoRoot && !phrase) throw new Error('Missing recovery material');
    const publicKeys: string[] = [];
    for (let start = 0; start < rows.length; start += MAX_ACCOUNTS_PER_EXPORT) {
      signal.throwIfAborted();
      const indices = rows.slice(start, start + MAX_ACCOUNTS_PER_EXPORT).map(row => row.accountIndex ?? 0);
      const derived = cardanoRoot
        ? await deriveAccountXpubs(cardanoRoot, indices)
        : await deriveAccountXpubsFromMnemonic(phrase!, indices, wallet);
      for (const account of derived) {
        const row = rows[publicKeys.length];
        if (
          account.accountIndex !== row.accountIndex ||
          !isSameWalletKey(wallet.chain, account.publicKey, row.publicKey)
        ) {
          throw new Error('Account does not match');
        }
        // Persist canonical, locally derived keys. For Midnight this also
        // discards any unverified address or extra field in the original JSON.
        publicKeys.push(account.publicKey);
      }
    }
    signal.throwIfAborted();
    if (publicKeys.length !== rows.length) throw new Error('Incomplete wallet');
    const learned = learnedTransports ? { learnedTransports } : {};
    if (targetId === undefined) return { publicKeys, xfp, ...learned };
    if (!targetPrf || !credential) throw new Error('Passkey verification required');
    const target = String(targetId);
    const replacement = {
      id: targetId,
      prfEncryptedPrivateKey: await encryptPrivateKeyWithPrf(key, credential, target, targetPrf),
      ...(phrase ? { prfEncryptedMnemonic: await encryptMnemonicWithPrf(phrase, credential, target, targetPrf) } : {}),
    };
    signal.throwIfAborted();
    return { publicKeys, xfp, replacement, ...learned };
  } finally {
    key?.fill(0);
    if (prf) new Uint8Array(prf).fill(0);
    if (targetPrf) new Uint8Array(targetPrf).fill(0);
    phrase = undefined;
  }
}
