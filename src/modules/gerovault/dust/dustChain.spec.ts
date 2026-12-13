import { describe, expect, it, vi } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { confirmNoDustRegistration, freshStakeChainState, nexusScriptEvaluator, readStakeAccount, readVaultRegistrations } from './dustChain';
import { nexusRow, registrationFunding, stakedValidatorAddress, definiteMappingDatum } from './__fixtures__/dustVault';
import { lovelaceOutput, fundingTransaction } from '@/modules/gerovault/spend/__fixtures__/testVault';

describe('the Nexus evaluator', () => {
  it('reads each redeemer the node measured, in either field style, on the vault\'s network', async () => {
    const post = vi.fn(async () => ({ data: [
      { redeemerTag: 'spend', index: 0, exUnits: { mem: 79_118, steps: 26_357_885 } },
      { redeemer_tag: 'mint', index: 0, ex_units: { memory: 44_921, cpu: 17_920_479 } },
    ] }));
    const evaluate = nexusScriptEvaluator('preprod', { post } as never);
    expect(await evaluate('84a0a0f5f6')).toEqual([
      { purpose: 'spend', index: 0, memory: 79_118, steps: 26_357_885 },
      { purpose: 'mint', index: 0, memory: 44_921, steps: 17_920_479 },
    ]);
    expect(post).toHaveBeenCalledWith('/api/transactions/evaluate', { cbor: '84a0a0f5f6' }, { params: { network: 'cardano-preprod' } });
  });

  it('throws on an answer it cannot read, so the builder refuses', async () => {
    await expect(nexusScriptEvaluator('preprod', { post: async () => ({ data: { error: 'no' } }) } as never)('00')).rejects.toThrow();
    await expect(nexusScriptEvaluator('preprod', { post: async () => ({ data: [{ redeemerTag: 'mint' }] }) } as never)('00')).rejects.toThrow();
    await expect(nexusScriptEvaluator('preprod', { post: async () => { throw new Error('400'); } } as never)('00')).rejects.toThrow();
  });
});

describe('the stake account read', () => {
  it('reads registration, rewards and deposit, and an unknown address as not registered', async () => {
    const get = vi.fn(async () => ({ data: { registered: true, withdrawable_amount: '1234', deposit: '2000000' } }));
    expect(await readStakeAccount('preprod', 'stake_test1x', { get } as never)).toEqual({ registered: true, rewards: 1234n, deposit: 2_000_000n });
    const missing = Object.assign(new Error('404'), { isAxiosError: true, response: { status: 404 } });
    expect(await readStakeAccount('preprod', 'stake_test1x', { get: async () => { throw missing; } } as never)).toEqual({ registered: false, rewards: 0n });
    expect(await readStakeAccount('preprod', 'stake_test1x', { get: async () => ({ data: {} }) } as never)).toEqual({ registered: null, rewards: 0n });
  });
});

const STAKE = 'a3e2f7f91b8ca992446efdb52a6ccf8c6650a3c7a74ee6f98d96b88d';
const CONTEXT = { network: 'preprod' as const, stakeScriptHash: STAKE, rewardAccount: 'stake_test17z379alerwx2nyjydm7m22nve7xxv59rc7n5aehe3ktt3rg5vmmzw' };

/** A Nexus stand-in answering the credential read with `rows` and the account read with `account`. */
function nexus(rows: unknown[], account: Record<string, unknown> = { registered: true }) {
  const get = vi.fn(async (url: string) => (url.startsWith('/api/account/') ? { data: account } : { data: rows }));
  return { get };
}
const quiet = async () => ({ cardanoRewardAddress: CONTEXT.rewardAccount, dustAddress: null, registered: false });

describe('reading a credential\'s registrations', () => {
  it('takes every UTxO under the validator\'s payment credential, uncached, at any address shape and in any encoding', async () => {
    const plain = registrationFunding(STAKE, undefined, undefined, 81);
    const staked = registrationFunding(STAKE, undefined, 1_500_000n, 82, { address: stakedValidatorAddress(), datumCbor: definiteMappingDatum(STAKE) });
    const others = registrationFunding('bb'.repeat(28), undefined, undefined, 83);
    const http = nexus([...plain.utxos, ...staked.utxos, ...others.utxos].map(nexusRow));
    const found = await readVaultRegistrations(CONTEXT, http as never);
    expect(found.map(([input]) => String(input.txId)).sort()).toEqual([plain.id, staked.id].sort());
    expect(http.get).toHaveBeenCalledWith('/api/addresses/cred/7e69087d98fac5869eac14e13dfb6f98228c41e638aa2a59d1f85e9c/utxos', expect.objectContaining({ params: expect.objectContaining({ network: 'cardano-preprod', page: 1 }) }));
  });

  it('ignores a row whose payment credential is not the validator', async () => {
    const elsewhere = fundingTransaction([lovelaceOutput('addr_test1wplxjzranravtp574s2wz00md7vz9rzpucu252je68u9a8qzjheng', 2_000_000n)], 84);
    const stray = { ...nexusRow(registrationFunding(STAKE, undefined, undefined, 85).utxos[0]), address: 'addr_test1qq8ac7qqy0vtulyl7wntmsxc6wex80gvcyjy33qffrhm7sh927ysx5sftuw0dlft05dz3c7revpf7jx0xnlcjz3g69mqkt5dmn' };
    expect(await readVaultRegistrations(CONTEXT, nexus([...elsewhere.utxos.map(nexusRow), stray]) as never)).toEqual([]);
  });
});

describe('checking again right before a registration is built or sent', () => {
  it('passes when neither the chain nor Midnight knows a registration', async () => {
    await expect(confirmNoDustRegistration(CONTEXT, { http: nexus([]) as never, generation: quiet as never })).resolves.toBeUndefined();
  });

  it('refuses when the chain or Midnight knows one', async () => {
    const existing = registrationFunding(STAKE, undefined, undefined, 86);
    await expect(confirmNoDustRegistration(CONTEXT, { http: nexus(existing.utxos.map(nexusRow)) as never, generation: quiet as never }))
      .rejects.toMatchObject({ code: 'DUST_ALREADY_REGISTERED' });
    const registered = async () => ({ cardanoRewardAddress: CONTEXT.rewardAccount, dustAddress: 'mn_dust_preprod1x', registered: true });
    await expect(confirmNoDustRegistration(CONTEXT, { http: nexus([]) as never, generation: registered as never }))
      .rejects.toMatchObject({ code: 'DUST_ALREADY_REGISTERED' });
  });

  it('fails closed when either read fails', async () => {
    const down = { get: async () => { throw new Error('503'); } };
    await expect(confirmNoDustRegistration(CONTEXT, { http: down as never, generation: quiet as never })).rejects.toMatchObject({ code: 'CHAIN_STATE_UNAVAILABLE' });
    await expect(confirmNoDustRegistration(CONTEXT, { http: nexus([]) as never, generation: (async () => { throw new Error('indexer'); }) as never }))
      .rejects.toMatchObject({ code: 'CHAIN_STATE_UNAVAILABLE' });
    await expect(freshStakeChainState(CONTEXT, { http: down as never })).rejects.toMatchObject({ code: 'CHAIN_STATE_UNAVAILABLE' });
  });

  it('reads the stake account and the registrations together', async () => {
    const existing = registrationFunding(STAKE, undefined, undefined, 87);
    const state = await freshStakeChainState(CONTEXT, { http: nexus(existing.utxos.map(nexusRow), { registered: true, withdrawable_amount: '5' }) as never });
    expect(state.stakeRegistered).toBe(true);
    expect(state.rewards).toBe(5n);
    expect(state.registrations).toHaveLength(1);
    expect(Cardano.AssetId(String([...state.registrations[0][1].value.assets!.keys()][0]))).toBeDefined();
  });
});
