import { describe, it, expect } from 'vitest';
import {
  validDappStakingDeployments,
  DAPP_STAKING_MAINNET,
  DAPP_STAKING_PREPROD,
  DAPP_STAKING_PREVIEW,
  type DappStakingDeployment,
} from './dappStakingDeployments';

const H = 'a'.repeat(56);
const P = 'b'.repeat(56);

const entry = (over: Partial<DappStakingDeployment> = {}): DappStakingDeployment => ({
  id: 'fluid',
  dappName: 'FluidTokens',
  scriptHash: H,
  stakedUnits: ['c'.repeat(56)],
  proofPolicy: P,
  evidence: { stakingTx: '1'.repeat(64), source: 'test', reviewedAt: '2026-12-09' },
  ...over,
});

describe('validDappStakingDeployments', () => {
  it('keeps a well-formed entry', () => {
    expect(validDappStakingDeployments([entry()])).toHaveLength(1);
  });

  it('drops a script hash that is not 56 lowercase hex', () => {
    expect(validDappStakingDeployments([entry({ scriptHash: 'a'.repeat(55) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ scriptHash: 'g'.repeat(56) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ scriptHash: 'a'.repeat(58) })])).toEqual([]);
  });

  it('drops a proof policy that is not 56 lowercase hex', () => {
    expect(validDappStakingDeployments([entry({ proofPolicy: 'b'.repeat(60) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ proofPolicy: '' })])).toEqual([]);
  });

  it('drops an entry with a staked unit shorter than a policy id or not hex', () => {
    expect(validDappStakingDeployments([entry({ stakedUnits: ['c'.repeat(55)] })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ stakedUnits: ['c'.repeat(56), 'zz'.repeat(30)] })])).toEqual([]);
  });

  it('accepts a unit with an asset name', () => {
    expect(validDappStakingDeployments([entry({ stakedUnits: ['c'.repeat(56) + '4655454c'] })])).toHaveLength(1);
  });

  it('keeps only the first of a repeated id', () => {
    const out = validDappStakingDeployments([entry(), entry({ scriptHash: 'd'.repeat(56) })]);
    expect(out).toHaveLength(1);
    expect(out[0].scriptHash).toBe(H);
  });

  it('lower-cases and trims valid entries', () => {
    const out = validDappStakingDeployments([
      entry({
        scriptHash: `  ${'A'.repeat(56)} `,
        proofPolicy: ` ${'B'.repeat(56)}`,
        stakedUnits: [` ${'C'.repeat(56)} `],
      }),
    ]);
    expect(out[0].scriptHash).toBe(H);
    expect(out[0].proofPolicy).toBe(P);
    expect(out[0].stakedUnits).toEqual(['c'.repeat(56)]);
  });
});

describe('shipped lists', () => {
  it('are empty until a deployment is reviewed', () => {
    expect(DAPP_STAKING_MAINNET).toEqual([]);
    expect(DAPP_STAKING_PREPROD).toEqual([]);
    expect(DAPP_STAKING_PREVIEW).toEqual([]);
  });
});
