/**
 * The deposit guard of the wallet's own Send (spec 6.1, outside the vault screens): while a stored
 * vault's funding gate is closed, this wallet does not send funds to that vault's address.
 *
 * An address is a vault's when its payment credential is the script hash of a vault the logged
 * wallet stores, on the wallet's network, with any stake part (base, enterprise or pointer). The
 * authority is `fundingState()`: a candidate, a vault with no manifest and one this device has
 * not verified all block. An address that matches no stored vault is never blocked: the wallet
 * knows nothing about other people's vaults.
 *
 * Pure: the caller reads the records (`useDepositGuard.ts` does, from the vault store).
 */
import type { VaultNetwork } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { fundingState, noFundingVerifier, type FundingBlockReason, type FundingVerifier } from './verification';
import { paymentScriptHashOf } from './scriptAddress';

export { anyScriptAddress, paymentScriptHashOf } from './scriptAddress';

export type DepositGuardResult =
  | { readonly blocked: false }
  | {
    readonly blocked: true;
    readonly vaultId: string;
    /** The record's own name, raw: screens show it through `displayLabel`. */
    readonly vaultName: string | undefined;
    readonly reason: FundingBlockReason;
  };

export const NOT_BLOCKED: DepositGuardResult = Object.freeze({ blocked: false });

/**
 * Whether this wallet may send to `address`. `walletNetwork` is the logged wallet's vault network
 * (`vaultNetworkOf`); without one (another chain, an unknown network) nothing matches.
 */
export async function depositGuard(
  address: string | null | undefined,
  records: readonly VaultRecord[],
  walletNetwork: VaultNetwork | undefined,
  verifier: FundingVerifier = noFundingVerifier,
): Promise<DepositGuardResult> {
  if (walletNetwork === undefined) return NOT_BLOCKED;
  const hash = paymentScriptHashOf(address);
  if (hash === undefined) return NOT_BLOCKED;
  for (const record of records) {
    if (record.network !== walletNetwork || record.paymentScriptHash?.toLowerCase() !== hash) continue;
    const state = await fundingState(record, verifier);
    if (state.verified === false) {
      const name = typeof record.name === 'string' && record.name.length > 0 ? record.name : undefined;
      return { blocked: true, vaultId: record.vaultId, vaultName: name, reason: state.reason };
    }
  }
  return NOT_BLOCKED;
}

/** The first of the addresses this wallet may not send to, in order, or not blocked when there is none. */
export async function firstBlockedDeposit(
  addresses: Iterable<string | null | undefined>,
  records: readonly VaultRecord[],
  walletNetwork: VaultNetwork | undefined,
  verifier: FundingVerifier = noFundingVerifier,
): Promise<DepositGuardResult> {
  for (const address of addresses) {
    const result = await depositGuard(address, records, walletNetwork, verifier);
    if (result.blocked) return result;
  }
  return NOT_BLOCKED;
}
