/**
 * What the vault list, the vault screen and the recovery screens read from outside: the vault store,
 * the chain reader, the logged-in wallet and the wallet's own CIP-1854 role keys. Each comes from
 * Vue's provide/inject, so a test (or a later caller) hands in its own, and falls back to the
 * wallet's real one.
 */
import { inject, type InjectionKey } from 'vue';
import { vaultStore } from '@/db/vaultStore';
import { walletStore } from '@/stores/walletStore';
import type { VaultChainReader, VaultStore } from '@/modules/gerovault/contracts';
import { createVaultChainReader } from '@/modules/gerovault/chain/vaultChainReader';
import type { VaultNetwork } from '@/shared/gerovault';
import { walletRoleKeysSource, type RoleKeysWallet, type VaultRoleKeysSource } from './roleKeys';
import { noFundingVerifier, type FundingVerifier } from './verification';
import { GEROVAULT_FUNDING_VERIFIER, GEROVAULT_STORE, GEROVAULT_WALLET, loggedGerovaultWallet, type GerovaultWallet } from './contextKeys';

export { GEROVAULT_FUNDING_VERIFIER, GEROVAULT_STORE, GEROVAULT_WALLET } from './contextKeys';
export type { GerovaultWallet } from './contextKeys';

// -------------------------------------------------------------------------------------------------
// The vault store

export function useGerovaultStore(): VaultStore {
  return inject(GEROVAULT_STORE, null) ?? vaultStore;
}

// -------------------------------------------------------------------------------------------------
// The logged-in wallet

/** A getter, so a computed that calls it follows a wallet switch. */
export function useGerovaultWallet(): () => GerovaultWallet | undefined {
  return inject(GEROVAULT_WALLET, null) ?? loggedGerovaultWallet;
}

// -------------------------------------------------------------------------------------------------
// The chain reader

/** The reader for one vault network, or undefined when none is available. */
export type VaultChainReaderFactory = (network: VaultNetwork) => VaultChainReader | undefined;

export const GEROVAULT_CHAIN_READER: InjectionKey<VaultChainReaderFactory> = Symbol('gerovault.chainReader');

const readers = new Map<VaultNetwork, VaultChainReader>();

/** The wallet's own reader (`chain/vaultChainReader.ts`), one per network; undefined if it cannot be built. */
export const walletChainReader: VaultChainReaderFactory = network => {
  let reader = readers.get(network);
  if (!reader) {
    try {
      reader = createVaultChainReader(network);
    } catch {
      return undefined;
    }
    readers.set(network, reader);
  }
  return reader;
};

export function useVaultChainReaderFactory(): VaultChainReaderFactory {
  return inject(GEROVAULT_CHAIN_READER, null) ?? walletChainReader;
}

// -------------------------------------------------------------------------------------------------
// The wallet's own role keys

export { RoleKeysError, unavailableRoleKeysSource, walletRoleKeysSource } from './roleKeys';
export type { RoleKeysErrorCode, VaultRoleKeysSource } from './roleKeys';

export const GEROVAULT_ROLE_KEYS: InjectionKey<VaultRoleKeysSource> = Symbol('gerovault.roleKeys');

/** The logged-in wallet's own source (`walletRoleKeysSource`), reading the wallet at each call. */
const loggedWalletRoleKeys = walletRoleKeysSource(() => walletStore.loggedWallet as RoleKeysWallet | null);

export function useVaultRoleKeysSource(): VaultRoleKeysSource {
  return inject(GEROVAULT_ROLE_KEYS, null) ?? loggedWalletRoleKeys;
}

// -------------------------------------------------------------------------------------------------
// The funding gate

export function useFundingVerifier(): FundingVerifier {
  return inject(GEROVAULT_FUNDING_VERIFIER, null) ?? noFundingVerifier;
}
