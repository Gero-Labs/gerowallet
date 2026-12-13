/**
 * What a page brings to the approval sheet of a DUST operation, from this device only: the
 * protocol's collateral percentage and Plutus V3 cost model, this wallet's own first address, and
 * whether this device built the transaction. The background worker gives the same from its own
 * state (`background.ts`).
 */
import type { VaultNetwork } from '@/shared/gerovault';
import { accountFirstAddress } from '@/modules/gerovault/spend/signer';
import type { ReviewOptions } from '@/modules/gerovault/spend/review';
import { wasBuiltHere } from './builtOperations';
import { readDustProtocol, usesDustPolicy } from './protocol';

export type DeviceSheetOptions = Pick<ReviewOptions, 'collateralPercentage' | 'plutusV3CostModel' | 'ownCollateralAddressHex' | 'builtHere'>;

export async function deviceSheetOptions(
  input: { readonly network: VaultNetwork; readonly walletId: number | null; readonly accountPublicKey: unknown; readonly txId: string; readonly bodyCbor: string },
): Promise<DeviceSheetOptions> {
  if (!usesDustPolicy(input.network, input.bodyCbor)) return {};
  const protocol = await readDustProtocol(input.network);
  const own = await accountFirstAddress(input.accountPublicKey, input.network);
  const builtHere = input.walletId !== null ? await wasBuiltHere(input.walletId, input.txId) : false;
  return {
    ...protocol,
    ...(own ? { ownCollateralAddressHex: own.hex } : {}),
    builtHere,
  };
}
