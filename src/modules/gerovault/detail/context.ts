/**
 * What the vault list, the vault screen and the recovery screens read from outside: the vault store,
 * the chain reader, the logged-in wallet and the wallet's own CIP-1854 role keys. Each comes from
 * Vue's provide/inject, so a test (or a later caller) hands in its own, and falls back to the
 * wallet's real one.
 */
import { inject, type InjectionKey } from 'vue';
import { vaultStore } from '@/db/vaultStore';
import { walletStore } from '@/stores/walletStore';
import { networkStore } from '@/stores/networkStore';
import { vaultNetworkOf, type VaultChainReader, type VaultStore } from '@/modules/gerovault/contracts';
import { createVaultChainReader } from '@/modules/gerovault/chain/vaultChainReader';
import type { VaultNetwork } from '@/shared/gerovault';
import { walletRoleKeysSource, type RoleKeysWallet, type VaultRoleKeysSource } from './roleKeys';
import { askAgain, type FundingVerifier, type VaultLinkingReader } from './verification';

// -------------------------------------------------------------------------------------------------
// The vault store

export const GEROVAULT_STORE: InjectionKey<VaultStore> = Symbol('gerovault.store');

export function useGerovaultStore(): VaultStore {
  return inject(GEROVAULT_STORE, null) ?? vaultStore;
}

// -------------------------------------------------------------------------------------------------
// The logged-in wallet

export interface GerovaultWallet {
  /** The per-wallet database id (`walletStore.loggedWallet.id`). */
  readonly walletId: number;
  /** The wallet's Cardano network as a vault network; undefined for any other. */
  readonly network: VaultNetwork | undefined;
}

export const GEROVAULT_WALLET: InjectionKey<() => GerovaultWallet | undefined> = Symbol('gerovault.wallet');

function loggedWallet(): GerovaultWallet | undefined {
  const wallet = walletStore.loggedWallet as { id?: unknown; network?: unknown } | null;
  if (!wallet || typeof wallet.id !== 'number' || !Number.isSafeInteger(wallet.id)) return undefined;
  return { walletId: wallet.id, network: vaultNetworkOf(wallet.network) };
}

/** A getter, so a computed that calls it follows a wallet switch. */
export function useGerovaultWallet(): () => GerovaultWallet | undefined {
  return inject(GEROVAULT_WALLET, null) ?? loggedWallet;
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
// The chain tick

/**
 * Something that changes with every new block: the balance and history of a vault on screen are
 * read again when it moves. The wallet's is the tip hash Gero Sync pushes to the pages; the vault's
 * own address is not in that subscription, so nothing else tells a page that a deposit landed.
 */
export type VaultChainTick = () => string | undefined;

export const GEROVAULT_CHAIN_TICK: InjectionKey<VaultChainTick> = Symbol('gerovault.chainTick');

const walletChainTick: VaultChainTick = () => {
  const tip = networkStore.tip as { hash?: unknown } | null;
  return typeof tip?.hash === 'string' ? tip.hash : undefined;
};

export function useVaultChainTick(): VaultChainTick {
  return inject(GEROVAULT_CHAIN_TICK, null) ?? walletChainTick;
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

export const GEROVAULT_FUNDING_VERIFIER: InjectionKey<FundingVerifier> = Symbol('gerovault.fundingVerifier');

/**
 * The wallet's own verifier: the background runs `fundingVerified(manifest, ack, records)` on the
 * stored vault of the logged-in wallet, with this device's acknowledgement made again there (it
 * keeps the wallet's account public key and device keys for that, `inviteService.fundingVerifiedFor`).
 * False on any doubt, an unanswered request included.
 */
export const walletFundingVerifier: FundingVerifier = async record => {
  const wallet = loggedWallet();
  if (!wallet) return false;
  try {
    // Loaded when first asked: the vault list needs none of the invitation client.
    const { inviteClient } = await import('@/modules/gerovault/invites/inviteClient');
    return (await askAgain(() => inviteClient.fundingVerified(wallet.walletId, record.vaultId))) === true;
  } catch {
    return false;
  }
};

export function useFundingVerifier(): FundingVerifier {
  return inject(GEROVAULT_FUNDING_VERIFIER, null) ?? walletFundingVerifier;
}

export const GEROVAULT_VAULT_LINKING: InjectionKey<VaultLinkingReader> = Symbol('gerovault.vaultLinking');

/** Where the owners' devices stand, as the background reads the stored vault. `none` when it cannot say. */
export const walletVaultLinking: VaultLinkingReader = async record => {
  const wallet = loggedWallet();
  if (!wallet) return 'none';
  try {
    const { inviteClient } = await import('@/modules/gerovault/invites/inviteClient');
    const answer = await askAgain(() => inviteClient.vaultLinking(wallet.walletId, record.vaultId));
    return answer === 'waiting' || answer === 'done' || answer === 'locked' ? answer : 'none';
  } catch {
    return 'none';
  }
};

export function useVaultLinking(): VaultLinkingReader {
  return inject(GEROVAULT_VAULT_LINKING, null) ?? walletVaultLinking;
}
