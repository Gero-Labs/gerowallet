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

  it('keeps a valid receipt policy and drops a malformed one or one equal to the proof policy', () => {
    const kept = validDappStakingDeployments([entry({ receiptPolicy: ` ${'D'.repeat(56)} ` })]);
    expect(kept[0].receiptPolicy).toBe('d'.repeat(56));
    expect(validDappStakingDeployments([entry()])[0]).not.toHaveProperty('receiptPolicy');
    expect(validDappStakingDeployments([entry({ receiptPolicy: 'd'.repeat(55) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ receiptPolicy: '' })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ receiptPolicy: P })])).toEqual([]);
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

  it('drops an entry with an empty or whitespace dApp name', () => {
    expect(validDappStakingDeployments([entry({ dappName: '' })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ dappName: '   ' })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ dappName: undefined as unknown as string })])).toEqual([]);
  });

  it('drops an entry with missing or malformed review evidence', () => {
    const evidence = entry().evidence;
    expect(validDappStakingDeployments([entry({ evidence: undefined as unknown as DappStakingDeployment['evidence'] })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ evidence: { ...evidence, stakingTx: '1'.repeat(63) } })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ evidence: { ...evidence, stakingTx: 'g'.repeat(64) } })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ evidence: { ...evidence, source: '  ' } })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ evidence: { ...evidence, reviewedAt: '' } })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ evidence: { ...evidence, reviewedAt: '9 Dec 2026' } })])).toEqual([]);
  });

  it('trims the dApp name', () => {
    expect(validDappStakingDeployments([entry({ dappName: ' FluidTokens ' })])[0].dappName).toBe('FluidTokens');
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

describe('validDappStakingDeployments: pools', () => {
  const pools = (over: Partial<NonNullable<DappStakingDeployment['pools']>> = {}): DappStakingDeployment['pools'] => ({
    configScriptHash: 'e'.repeat(56),
    poolNftPolicy: 'f'.repeat(56),
    poolNftNames: ['01'.repeat(32), 'ab'],
    ...over,
  });

  it('keeps an entry with well-formed pools, normalized', () => {
    const out = validDappStakingDeployments([entry({
      pools: pools({
        configScriptHash: ` ${'E'.repeat(56)} `,
        poolNftPolicy: 'F'.repeat(56),
        poolNftNames: [' AB ', 'ab', '01'.repeat(32)],
      }),
    })]);
    expect(out).toHaveLength(1);
    expect(out[0].pools).toEqual({
      configScriptHash: 'e'.repeat(56),
      poolNftPolicy: 'f'.repeat(56),
      poolNftNames: ['ab', '01'.repeat(32)],
    });
  });

  it('leaves an entry without pools without the field', () => {
    expect(validDappStakingDeployments([entry()])[0]).not.toHaveProperty('pools');
  });

  it('drops an entry whose config script hash or pool NFT policy is not 56 lowercase hex', () => {
    expect(validDappStakingDeployments([entry({ pools: pools({ configScriptHash: 'e'.repeat(55) }) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ pools: pools({ configScriptHash: '' }) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ pools: pools({ poolNftPolicy: 'g'.repeat(56) }) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ pools: pools({ poolNftPolicy: undefined as unknown as string }) })])).toEqual([]);
  });

  it('drops an entry whose pool NFT names are empty, odd-length, not hex or longer than 64', () => {
    expect(validDappStakingDeployments([entry({ pools: pools({ poolNftNames: [] }) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ pools: pools({ poolNftNames: ['abc'] }) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ pools: pools({ poolNftNames: ['zz'] }) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ pools: pools({ poolNftNames: [''] }) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ pools: pools({ poolNftNames: ['ab'.repeat(33)] }) })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ pools: pools({ poolNftNames: 'ab' as unknown as string[] }) })])).toEqual([]);
  });

  it('drops an entry whose pools is not an object', () => {
    expect(validDappStakingDeployments([entry({ pools: 'x' as unknown as DappStakingDeployment['pools'] })])).toEqual([]);
    expect(validDappStakingDeployments([entry({ pools: null as unknown as DappStakingDeployment['pools'] })])).toEqual([]);
  });
});

describe('shipped lists', () => {
  it('list only reviewed deployments: FluidTokens on mainnet, nothing on the testnets', () => {
    // Every shipped entry must survive validation as it stands (a malformed one would be dropped
    // silently and the feature would read as off).
    expect(validDappStakingDeployments(DAPP_STAKING_MAINNET)).toHaveLength(DAPP_STAKING_MAINNET.length);
    expect(DAPP_STAKING_MAINNET.map(d => d.id)).toEqual(['fluidtokens-fldt-v1']);
    const [fluid] = DAPP_STAKING_MAINNET;
    expect(fluid.scriptHash).toBe('feaa5db64fbf8e2ec9d9913af3ceac45139ae0ca608966412eadb4f1');
    expect(fluid.receiptPolicy).toBe('e1cc6498cdaa972c3dc7b374b6b7cc5e05fb0fe4955a4dd380e4ff0d');
    expect(fluid.pools?.poolNftNames).toHaveLength(64);
    expect(fluid.evidence.reviewedAt).toBe('2026-12-10');
    expect(DAPP_STAKING_PREPROD).toEqual([]);
    expect(DAPP_STAKING_PREVIEW).toEqual([]);
  });
});
