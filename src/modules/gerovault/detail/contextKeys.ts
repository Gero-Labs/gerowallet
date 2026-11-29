/**
 * The injection keys of the vault store, the logged-in wallet and the funding verifier, and the
 * logged-in wallet as the vault screens read it. Apart from `context.ts` (which re-exports them)
 * because the wallet's own Send screens import the deposit guard (`useDepositGuard.ts`): this file
 * loads no vault library, so those screens load it only when a destination is a script address.
 */
import type { InjectionKey } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { vaultNetworkOf, type VaultStore } from '@/modules/gerovault/contracts';
import type { VaultNetwork } from '@/shared/gerovault';
import type { FundingVerifier } from './verification';

export const GEROVAULT_STORE: InjectionKey<VaultStore> = Symbol('gerovault.store');

export interface GerovaultWallet {
  /** The per-wallet database id (`walletStore.loggedWallet.id`). */
  readonly walletId: number;
  /** The wallet's Cardano network as a vault network; undefined for any other. */
  readonly network: VaultNetwork | undefined;
}

export const GEROVAULT_WALLET: InjectionKey<() => GerovaultWallet | undefined> = Symbol('gerovault.wallet');

/** The logged-in wallet, read at each call. */
export function loggedGerovaultWallet(): GerovaultWallet | undefined {
  const wallet = walletStore.loggedWallet as { id?: unknown; network?: unknown } | null;
  if (!wallet || typeof wallet.id !== 'number' || !Number.isSafeInteger(wallet.id)) return undefined;
  return { walletId: wallet.id, network: vaultNetworkOf(wallet.network) };
}

export const GEROVAULT_FUNDING_VERIFIER: InjectionKey<FundingVerifier> = Symbol('gerovault.fundingVerifier');
