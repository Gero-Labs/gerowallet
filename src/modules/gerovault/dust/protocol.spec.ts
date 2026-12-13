import { afterEach, describe, expect, it, vi } from 'vitest';
import { Serialization } from '@cardano-sdk/core';
import { PREPROD_V3_COST_MODEL_EPOCH_327, registerDust, registerStakeLegacy } from './__fixtures__/experimentTxs';
import { readDustProtocol, usesDustPolicy } from './protocol';

const row = { epoch_no: 327, collateral_percent: 150, cost_models: { PlutusV3: PREPROD_V3_COST_MODEL_EPOCH_327 } };
const body = (cbor: string) => Serialization.Transaction.fromCbor(Serialization.TxCBOR(cbor)).body().toCbor();

afterEach(() => { vi.unstubAllGlobals(); });

describe('DUST protocol parameters', () => {
  it('only needs a protocol read for a supported mapping mint or burn', async () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    expect(usesDustPolicy('preprod', body(registerDust.cbor))).toBe(true);
    expect(usesDustPolicy('preprod', body(registerStakeLegacy.cbor))).toBe(false);
    expect(usesDustPolicy('preprod', 'ff')).toBe(false);
    expect(usesDustPolicy('mainnet', body(registerDust.cbor))).toBe(false);
    expect(await readDustProtocol('mainnet')).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('reads the ordered V3 array and collateral percentage from the same preprod epoch', async () => {
    const request = vi.fn(async () => ({ ok: true, json: async () => [row] }));
    vi.stubGlobal('fetch', request);
    expect(await readDustProtocol('preprod')).toEqual({ collateralPercentage: 150, plutusV3CostModel: PREPROD_V3_COST_MODEL_EPOCH_327 });
    expect(request).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/preprod\.koios\.rest\/api\/v1\/epoch_params/), expect.objectContaining({ credentials: 'omit', cache: 'no-store' }));
  });

  it('never substitutes wallet defaults for an unavailable or unordered cost model', async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce({ ok: false });
    vi.stubGlobal('fetch', request);
    expect(await readDustProtocol('preprod')).toBeNull();
    expect(await readDustProtocol('preprod')).toBeNull();
    for (const bad of [{ ...row, cost_models: { PlutusV3: { x: 10 } } }, { ...row, collateral_percent: 0 }, { ...row, cost_models: { PlutusV3: [] } }]) {
      request.mockResolvedValueOnce({ ok: true, json: async () => [bad] });
      expect(await readDustProtocol('preprod')).toBeNull();
    }
  });
});
