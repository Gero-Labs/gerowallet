import { AxiosError, type AxiosRequestConfig } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const adapter = vi.hoisted(() => vi.fn());
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  const create = actual.default.create.bind(actual.default);
  actual.default.create = ((config?: AxiosRequestConfig) => create({ ...config, adapter })) as typeof actual.default.create;
  return actual;
});

import { Network } from '@/models/types';
import { DropsApiError, buildDropClaim, cosignDropClaim, getDropBalances } from './drops-api';

const POLICY = 'a'.repeat(56);
const TX = 'b'.repeat(64);
const STAKE = 'stake1uxyz';

const BALANCES = {
  projects: [
    {
      projectId: 7,
      name: 'Gero',
      policyId: POLICY,
      assetNameHex: '47455230',
      decimals: 6,
      total: '123456789012345678901234',
      epochs: [{ epoch: 500, amount: '100', expiresAfterEpoch: 600 }],
    },
  ],
  claimFeeLovelace: 1_000_000,
};

const BUILT = {
  claimId: 'c1',
  txCbor: '84a400',
  txHash: TX,
  estimatedFee: 200000,
  claimFeeLovelace: 1_000_000,
  feeAddress: 'addr1qfee',
  tokens: [{ policyId: POLICY, assetNameHex: '', amount: '5' }],
  requiredSigner: 'c'.repeat(56),
  ttlSlot: 12345,
};

function ok(data: unknown) {
  adapter.mockImplementation(async (config: AxiosRequestConfig) => ({ data, status: 200, statusText: '', headers: {}, config }));
}
function refuse(status: number, data: unknown) {
  adapter.mockImplementationOnce(async (config: AxiosRequestConfig) => {
    const response = { data, status, statusText: '', headers: {}, config };
    throw new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, config as never, {}, response as never);
  });
}
const code = async (p: Promise<unknown>) => {
  const e = await p.then(() => undefined, (err: unknown) => ({ caught: err }));
  expect(e?.caught).toBeInstanceOf(DropsApiError);
  return (e?.caught as DropsApiError).code;
};

describe('drops api', () => {
  beforeEach(() => adapter.mockReset());

  it('parses a full balances payload into bigints', async () => {
    ok(BALANCES);
    const r = await getDropBalances(STAKE, Network.MAINNET);
    expect(r.claimFeeLovelace).toBe(1_000_000);
    expect(r.projects[0]?.total).toBe(123456789012345678901234n);
    expect(r.projects[0]?.epochs[0]).toEqual({ epoch: 500, amount: 100n, expiresAfterEpoch: 600 });
    const cfg = adapter.mock.calls[0]![0] as AxiosRequestConfig;
    expect(cfg.url).toBe(`/api/drops/${STAKE}`);
    expect(cfg.params).toEqual({ network: 'cardano-mainnet' });
  });

  it.each([['-1'], ['1.5'], ['1e3'], [''], [' 1']])('rejects amount %j', async (bad) => {
    ok({ ...BALANCES, projects: [{ ...BALANCES.projects[0], total: bad }] });
    expect(await code(getDropBalances(STAKE, Network.MAINNET))).toBe('BAD_RESPONSE');
  });

  it('rejects a bad epoch amount, bad policy and bad decimals', async () => {
    const p = BALANCES.projects[0]!;
    for (const bad of [
      { ...p, epochs: [{ ...p.epochs[0], amount: -5 }] },
      { ...p, policyId: 'zz' },
      { ...p, decimals: 20 },
      { ...p, assetNameHex: 'abc' },
    ]) {
      ok({ ...BALANCES, projects: [bad] });
      expect(await code(getDropBalances(STAKE, Network.MAINNET))).toBe('BAD_RESPONSE');
    }
    ok({ projects: 'x', claimFeeLovelace: 1 });
    expect(await code(getDropBalances(STAKE, Network.MAINNET))).toBe('BAD_RESPONSE');
  });

  it('builds a claim and posts the request', async () => {
    ok(BUILT);
    const r = await buildDropClaim(
      { stakeAddress: STAKE, projectIds: [7], changeAddress: 'addr1q', feeInputs: [{ txHash: TX, outputIndex: 1 }] },
      Network.PREPROD,
    );
    expect(r.tokens[0]?.amount).toBe(5n);
    expect(r.ttlSlot).toBe(12345);
    const cfg = adapter.mock.calls[0]![0] as AxiosRequestConfig;
    expect(cfg.url).toBe('/api/drops/claim/build');
    expect(cfg.params).toEqual({ network: 'cardano-preprod' });
    expect(JSON.parse(cfg.data as string)).toEqual({
      stakeAddress: STAKE,
      projectIds: [7],
      changeAddress: 'addr1q',
      feeInputs: [{ txHash: TX, outputIndex: 1 }],
    });
  });

  it('rejects a built claim with a bad hash or token amount', async () => {
    ok({ ...BUILT, txHash: 'xx' });
    expect(await code(buildDropClaim({ stakeAddress: STAKE, projectIds: [7], changeAddress: 'a', feeInputs: [] }, Network.MAINNET))).toBe('BAD_RESPONSE');
    ok({ ...BUILT, tokens: [{ policyId: POLICY, assetNameHex: '', amount: '-1' }] });
    expect(await code(buildDropClaim({ stakeAddress: STAKE, projectIds: [7], changeAddress: 'a', feeInputs: [] }, Network.MAINNET))).toBe('BAD_RESPONSE');
  });

  it('accepts no fee address only when the quoted Gero fee is exactly 0', async () => {
    const req = { stakeAddress: STAKE, projectIds: [7], changeAddress: 'a', feeInputs: [] };
    ok({ ...BUILT, claimFeeLovelace: 0, feeAddress: null });
    const r = await buildDropClaim(req, Network.MAINNET);
    expect(r.claimFeeLovelace).toBe(0);
    expect(r.feeAddress).toBeNull();

    ok({ ...BUILT, claimFeeLovelace: 1_000_000, feeAddress: null });
    expect(await code(buildDropClaim(req, Network.MAINNET))).toBe('BAD_RESPONSE');
    ok({ ...BUILT, claimFeeLovelace: 1, feeAddress: null });
    expect(await code(buildDropClaim(req, Network.MAINNET))).toBe('BAD_RESPONSE');
    ok({ ...BUILT, claimFeeLovelace: 0, feeAddress: undefined });
    expect(await code(buildDropClaim(req, Network.MAINNET))).toBe('BAD_RESPONSE');
    ok({ ...BUILT, claimFeeLovelace: 1_000_000, feeAddress: '' });
    expect(await code(buildDropClaim(req, Network.MAINNET))).toBe('BAD_RESPONSE');
  });

  it('cosigns and returns the witness hex', async () => {
    ok({ witness: 'a10081' });
    expect(await cosignDropClaim('c1', '00', Network.MAINNET)).toBe('a10081');
    ok({ witness: 'zz' });
    expect(await code(cosignDropClaim('c1', '00', Network.MAINNET))).toBe('BAD_RESPONSE');
  });

  it('maps a 409 TREASURY_BUSY and never surfaces server text', async () => {
    refuse(409, { errorCode: 'TREASURY_BUSY', message: 'secret treasury detail addr1xyz' });
    const e = await getDropBalances(STAKE, Network.MAINNET).then(() => undefined, (x: unknown) => ({ caught: x }));
    const err = e?.caught as DropsApiError;
    expect(err.code).toBe('TREASURY_BUSY');
    expect(err.message).not.toContain('secret');
    expect(err.message).not.toContain('addr1');
  });

  it('maps 429 to RATE_LIMITED and unknown or missing codes to UNAVAILABLE', async () => {
    refuse(429, { error: 'rate_limit_exceeded' });
    expect(await code(getDropBalances(STAKE, Network.MAINNET))).toBe('RATE_LIMITED');
    refuse(422, { errorCode: 'WHATEVER' });
    expect(await code(getDropBalances(STAKE, Network.MAINNET))).toBe('UNAVAILABLE');
    refuse(500, 'boom');
    expect(await code(getDropBalances(STAKE, Network.MAINNET))).toBe('UNAVAILABLE');
    adapter.mockRejectedValueOnce(new Error('network down'));
    expect(await code(getDropBalances(STAKE, Network.MAINNET))).toBe('UNAVAILABLE');
  });

  it('refuses an unsupported network without a request', async () => {
    expect(await code(getDropBalances(STAKE, Network.TESTNET))).toBe('UNAVAILABLE');
    expect(adapter).not.toHaveBeenCalled();
  });
});
