/**
 * The wallet loader can supply historical fee defaults while epoch_params is empty.
 * A Plutus script data hash commits to the ordered, current V3 cost model. Never
 * construct it from the fallback table, an unordered object, or a proposer hint.
 */
import { Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import type { VaultNetwork } from '@/shared/gerovault';
import { KOIOS_BASES } from '../chain/koiosChainReader';
import { mappingValidatorFor } from './mappingValidator';
import { MAX_COLLATERAL_PERCENTAGE } from './operations';
import { plutusV3CostModel } from './scriptData';

export interface DustProtocol {
  readonly collateralPercentage: number;
  readonly plutusV3CostModel: readonly number[];
}

/** No network dependency for a native spend, staking, governance or a backup claim. */
export function usesDustPolicy(network: VaultNetwork, bodyCbor: string): boolean {
  const validator = mappingValidatorFor(network);
  if (!validator) return false;
  try {
    const mint = Serialization.TransactionBody.fromCbor(HexBlob(bodyCbor)).mint();
    return !!mint && [...mint.keys()].some(unit => String(unit) === validator.scriptHash);
  } catch {
    return false; // The normal decoder refuses a malformed transaction.
  }
}

/** One public, network-specific read. No wallet identifiers are sent to the provider. */
export async function readDustProtocol(network: VaultNetwork): Promise<DustProtocol | null> {
  if (!mappingValidatorFor(network)) return null;
  try {
    const response = await fetch(KOIOS_BASES[network] + '/epoch_params?order=epoch_no.desc&limit=1&select=epoch_no,cost_models,collateral_percent', {
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || rows.length !== 1) return null;
    const row = rows[0];
    const percentage = row?.collateral_percent;
    const model = plutusV3CostModel(row?.cost_models);
    if (!Number.isSafeInteger(row?.epoch_no) || row.epoch_no < 0 || !model
      || !Number.isSafeInteger(percentage) || percentage <= 0 || percentage > MAX_COLLATERAL_PERCENTAGE) return null;
    return { collateralPercentage: percentage, plutusV3CostModel: model };
  } catch {
    return null;
  }
}
