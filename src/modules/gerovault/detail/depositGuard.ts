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
 * Only the vault's own address takes a deposit (`OTHER_ADDRESS`): its script under another stake part
 * (or none) is the vault's money too, but no balance, cap, spend or claim reads it there, so the
 * funds would vanish from every vault screen.
 *
 * The release gate comes first (`RELEASE_CLOSED`): on a network closed to new value (mainnet while
 * `isVaultsMainnetEnabled` is off or unknown, `releaseGate.ts`) this wallet sends nothing to any
 * vault it stores there, verified or not. Spending from the vault is never part of this guard.
 *
 * Pure: the caller reads the records (`useDepositGuard.ts` does, from the vault store).
 */
import type { VaultNetwork } from '@/shared/gerovault';
import type { VaultRecord } from '@/modules/gerovault/contracts';
import { fundingState, noFundingVerifier, type FundingBlockReason, type FundingVerifier } from './verification';
import { paymentScriptHashOf, stakeScriptHashOf } from './scriptAddress';
import { checkVaultCap, releaseCapUsd, type VaultHolding } from '@/modules/gerovault/release/releaseCaps';

export { anyScriptAddress, paymentScriptHashOf } from './scriptAddress';

export type DepositGuardResult =
  | { readonly blocked: false }
  | {
    readonly blocked: true;
    readonly vaultId: string;
    /** The record's own name, raw: screens show it through `displayLabel`. */
    readonly vaultName: string | undefined;
    /**
     * `RELEASE_CLOSED`: the vault's network is closed to new value in this release.
     * `OTHER_ADDRESS`: the vault's script under another stake part, which the vault screens never read.
     */
    readonly reason: FundingBlockReason | 'RELEASE_CLOSED' | 'OTHER_ADDRESS';
  };

/** Whether a network is open to new value (the release gate). The guard's default is open: the caller decides. */
export type DepositNetworkGate = (network: VaultNetwork) => boolean;
const everyNetworkOpen: DepositNetworkGate = () => true;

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
  networkOpen: DepositNetworkGate = everyNetworkOpen,
): Promise<DepositGuardResult> {
  if (walletNetwork === undefined) return NOT_BLOCKED;
  const hash = paymentScriptHashOf(address);
  if (hash === undefined) return NOT_BLOCKED;
  for (const record of records) {
    if (record.network !== walletNetwork || record.paymentScriptHash?.toLowerCase() !== hash) continue;
    const name = typeof record.name === 'string' && record.name.length > 0 ? record.name : undefined;
    if (!networkOpen(record.network)) return { blocked: true, vaultId: record.vaultId, vaultName: name, reason: 'RELEASE_CLOSED' };
    if (stakeScriptHashOf(address) !== record.stakeScriptHash?.toLowerCase()) return { blocked: true, vaultId: record.vaultId, vaultName: name, reason: 'OTHER_ADDRESS' };
    const state = await fundingState(record, verifier);
    if (state.verified === false) {
      return { blocked: true, vaultId: record.vaultId, vaultName: name, reason: state.reason };
    }
  }
  return NOT_BLOCKED;
}

/** One output of a send, as the release cap reads it: where it goes, its ADA and how many kinds of token. */
export interface DepositOutput {
  readonly address: string;
  readonly lovelace: bigint;
  readonly assets: number;
}

export type CapGuardResult =
  | { readonly blocked: false; readonly unpricedAssets: number }
  | {
    readonly blocked: true;
    readonly vaultId: string;
    readonly vaultName: string | undefined;
    readonly reason: 'OVER_CAP' | 'VALUE_UNKNOWN';
    readonly capUsd: number;
    readonly afterUsd?: number;
    readonly roomUsd?: number;
  };

/**
 * The release cap (GV-37) over a send's outputs: every output to one of this wallet's vaults on a
 * capped network, summed per vault, against what the vault holds on chain at this wallet's ADA
 * price. A vault whose holdings or price cannot be read refuses (`VALUE_UNKNOWN`), never passes.
 * Tokens are not counted; how many go to capped vaults is answered for a warning.
 */
export async function firstCappedDeposit(
  outputs: readonly DepositOutput[],
  records: readonly VaultRecord[],
  walletNetwork: VaultNetwork | undefined,
  held: (record: VaultRecord) => Promise<VaultHolding>,
  adaUsd: number | null,
): Promise<CapGuardResult> {
  if (walletNetwork === undefined || releaseCapUsd(walletNetwork) === null) return { blocked: false, unpricedAssets: 0 };
  const adding = new Map<VaultRecord, { lovelace: bigint; assets: number }>();
  for (const output of outputs) {
    const hash = paymentScriptHashOf(output.address);
    if (hash === undefined) continue;
    const record = records.find(r => r.network === walletNetwork && r.paymentScriptHash?.toLowerCase() === hash);
    if (!record) continue;
    const sum = adding.get(record) ?? { lovelace: 0n, assets: 0 };
    adding.set(record, { lovelace: sum.lovelace + output.lovelace, assets: sum.assets + output.assets });
  }
  let unpricedAssets = 0;
  for (const [record, add] of adding) {
    const holding = await held(record).catch(() => null);
    const check = checkVaultCap(walletNetwork, holding, add, adaUsd);
    unpricedAssets += add.assets;
    if (!('reason' in check)) continue;
    const name = typeof record.name === 'string' && record.name.length > 0 ? record.name : undefined;
    return 'afterUsd' in check
      ? { blocked: true, vaultId: record.vaultId, vaultName: name, reason: 'OVER_CAP', capUsd: check.capUsd, afterUsd: check.afterUsd, roomUsd: check.roomUsd }
      : { blocked: true, vaultId: record.vaultId, vaultName: name, reason: 'VALUE_UNKNOWN', capUsd: check.capUsd };
  }
  return { blocked: false, unpricedAssets };
}

/** The first of the addresses this wallet may not send to, in order, or not blocked when there is none. */
export async function firstBlockedDeposit(
  addresses: Iterable<string | null | undefined>,
  records: readonly VaultRecord[],
  walletNetwork: VaultNetwork | undefined,
  verifier: FundingVerifier = noFundingVerifier,
  networkOpen: DepositNetworkGate = everyNetworkOpen,
): Promise<DepositGuardResult> {
  for (const address of addresses) {
    const result = await depositGuard(address, records, walletNetwork, verifier, networkOpen);
    if (result.blocked) return result;
  }
  return NOT_BLOCKED;
}
