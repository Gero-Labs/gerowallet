/**
 * The injection keys of the vault store, the logged-in wallet and the funding verifier, and the
 * logged-in wallet as the vault screens read it. Apart from `context.ts` (which re-exports them)
 * because the wallet's own Send screens import the deposit guard (`useDepositGuard.ts`): this file
 * loads no vault library, so those screens load it only when a destination is a script address.
 */
import type { InjectionKey } from 'vue';
import { walletStore } from '@/stores/walletStore';
import { vaultNetworkOf, type VaultRecord, type VaultStore } from '@/modules/gerovault/contracts';
import type { VaultHolding } from '@/modules/gerovault/release/releaseCaps';
import type { DrillInputs } from '@/modules/gerovault/release/firstSpendDrill';
import type { StageReservation } from '@/modules/gerovault/release/stageVaultCount';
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

/** What the release cap (GV-37) reads: a vault's holdings on chain, and the ADA/USD price this wallet shows. */
export interface GerovaultCapInputs {
  held(record: Pick<VaultRecord, 'network' | 'paymentScriptHash' | 'stakeScriptHash'>): Promise<VaultHolding>;
  adaUsd(): number | null;
}

export const GEROVAULT_CAP_INPUTS: InjectionKey<GerovaultCapInputs> = Symbol('gerovault.capInputs');

/** What the first-spend drill (GV-21) reads of a vault: its drill state from its history, its holdings. A test hands in its own. */
export const GEROVAULT_DRILL_INPUTS: InjectionKey<DrillInputs> = Symbol('gerovault.drillInputs');

/** The release stage's vault count (`release/stageVaultCount.ts`): the place a never-used candidate takes as it is accepted. A test hands in its own. */
export const GEROVAULT_STAGE_RESERVATION: InjectionKey<StageReservation> = Symbol('gerovault.stageReservation');

/** The release gate (`release/releaseGate.ts`): whether a network is open to new value. A test hands in its own. */
export const GEROVAULT_NETWORK_GATE: InjectionKey<(network: unknown) => boolean> = Symbol('gerovault.networkGate');
