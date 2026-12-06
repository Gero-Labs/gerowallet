import { Blockchain, WalletType, type Wallet } from '@/models/types';

/** A UI hint. The worker also checks the stored account and its group's secrets record. */
export function isOwnershipWallet(wallet: Pick<Wallet, 'chain' | 'type' | 'encryptionMethod'> | null | undefined): boolean {
  return wallet?.chain === Blockchain.CARDANO && wallet.type === WalletType.Normal
    && (wallet.encryptionMethod === undefined || wallet.encryptionMethod === 'password' || wallet.encryptionMethod === 'prf');
}
