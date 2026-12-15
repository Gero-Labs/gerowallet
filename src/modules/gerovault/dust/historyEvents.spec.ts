// DUST policy events in a vault's History, read from the real preprod transactions of the
// script-credential experiment: its registration, its deregistration, and transactions that are
// neither.
import { describe, expect, it, vi } from 'vitest';
import { decodeVaultTransaction } from '@/shared/gerovault/decode';
import type { TxCborSource } from '@/shared/utils/provenInputs';
import { historicalBody, dustPolicyEventOf, mintsUnderValidator, readDustPolicyEvents, type PolicyEventVault } from './historyEvents';
import { mappingValidatorFor } from './mappingValidator';
import { deregisterDust, deregisterStake, mintCnight, registerDust, registerStakeLegacy } from './__fixtures__/experimentTxs';

const EXPERIMENT_STAKE_SCRIPT = 'a3e2f7f91b8ca992446efdb52a6ccf8c6650a3c7a74ee6f98d96b88d';
const EXPERIMENT_DUST = 'mn_dust_preprod1wwcff2ckd4n5hfj43055td8glwtzkhhf6z88xwf0rpftvgstr7zpx43mk3q';

const vault: PolicyEventVault = { network: 'preprod', stakeScriptHash: EXPERIMENT_STAKE_SCRIPT };
const ALL = [registerStakeLegacy, registerDust, mintCnight, deregisterDust, deregisterStake];

/** A source over the experiment's transactions, as the reader's `txCbor` answers. */
function chainSource(txs = ALL): TxCborSource & ReturnType<typeof vi.fn> {
  const byId = new Map(txs.map(tx => [tx.id, tx.cbor]));
  return vi.fn(async (hashes: string[]) => new Map(hashes.filter(h => byId.has(h)).map(h => [h, byId.get(h)!])));
}

async function summaryOf(cbor: string) {
  const validator = mappingValidatorFor('preprod')!;
  const decoded = await decodeVaultTransaction(historicalBody(cbor), { networkId: 0, inputSources: [chainSource()], plutusMintPolicies: [validator.scriptHash] });
  if (decoded.status !== 'decoded') throw new Error(`refused: ${JSON.stringify(decoded.refusals)}`);
  return decoded.summary;
}

describe('a DUST policy event from a decoded transaction', () => {
  it('reads the registration: the mapping token minted, the datum naming the vault, and its DUST address', async () => {
    expect(dustPolicyEventOf(await summaryOf(registerDust.cbor), vault)).toMatchObject({ kind: 'dust_registered', txId: registerDust.id, dustAddress: EXPERIMENT_DUST });
  });

  it('reads the deregistration from the registration it spends', async () => {
    expect(dustPolicyEventOf(await summaryOf(deregisterDust.cbor), vault)).toMatchObject({ kind: 'dust_deregistered', txId: deregisterDust.id, dustAddress: EXPERIMENT_DUST });
  });

  it('is nothing for another vault\'s stake credential', async () => {
    const other = { network: 'preprod', stakeScriptHash: 'ab'.repeat(28) } as const;
    expect(dustPolicyEventOf(await summaryOf(registerDust.cbor), other)).toBeNull();
    expect(dustPolicyEventOf(await summaryOf(deregisterDust.cbor), other)).toBeNull();
  });

  it('is nothing without the withdrawal from the vault\'s reward account', async () => {
    const summary = await summaryOf(registerDust.cbor);
    expect(dustPolicyEventOf({ ...summary, withdrawals: [] }, vault)).toBeNull();
  });

  it('is nothing on a network with no mapping validator', async () => {
    expect(dustPolicyEventOf(await summaryOf(registerDust.cbor), { ...vault, network: 'mainnet' })).toBeNull();
  });
});

describe('the History read', () => {
  it('names the registration and the deregistration, and nothing for the unrelated transactions', async () => {
    const source = chainSource();
    const events = await readDustPolicyEvents(ALL.map(tx => tx.id), vault, source);
    expect(events.get(registerDust.id)).toMatchObject({ kind: 'dust_registered', txId: registerDust.id, dustAddress: EXPERIMENT_DUST });
    expect(events.get(deregisterDust.id)).toMatchObject({ kind: 'dust_deregistered', txId: deregisterDust.id, dustAddress: EXPERIMENT_DUST });
    // A stake registration, a cNIGHT mint under another policy, a stake deregistration.
    expect(events.get(registerStakeLegacy.id)).toBeNull();
    expect(events.get(mintCnight.id)).toBeNull();
    expect(events.get(deregisterStake.id)).toBeNull();
  });

  it('decodes only the rows that mint under the validator; the others are read from their own bytes', async () => {
    const validator = mappingValidatorFor('preprod')!;
    expect(ALL.filter(tx => mintsUnderValidator(tx.cbor, validator)).map(tx => tx.id)).toEqual([registerDust.id, deregisterDust.id]);
    expect(mintsUnderValidator('not cbor', validator)).toBe(false);
    const source = chainSource();
    await readDustPolicyEvents([mintCnight.id, registerStakeLegacy.id], vault, source);
    // The history page in one call, and no inputs fetched for rows that are no candidate.
    expect(source).toHaveBeenCalledTimes(1);
  });

  it('leaves out a row whose bytes, or whose inputs, the source did not serve, so a later read tries again', async () => {
    const events = await readDustPolicyEvents([registerDust.id, deregisterDust.id], vault, chainSource([registerDust, mintCnight, deregisterDust]));
    // The registration's input (the stake registration's output) was not served: not proven yet.
    expect(events.has(registerDust.id)).toBe(false);
    // The deregistration spends the registration and takes collateral from the cNIGHT mint, both served.
    expect(events.get(deregisterDust.id)?.kind).toBe('dust_deregistered');
    const none = await readDustPolicyEvents([registerDust.id], vault, chainSource([]));
    expect(none.size).toBe(0);
  });

  it('never trusts bytes served under another hash', async () => {
    const lying: TxCborSource = async hashes => new Map(hashes.map(h => [h, h === deregisterStake.id ? registerDust.cbor : ALL.find(tx => tx.id === h)?.cbor ?? '']));
    const events = await readDustPolicyEvents([deregisterStake.id], vault, lying);
    expect(events.get(deregisterStake.id)).toBeNull();
  });

  it('reads nothing on a network with no mapping validator', async () => {
    const source = chainSource();
    expect((await readDustPolicyEvents([registerDust.id], { ...vault, network: 'mainnet' }, source)).size).toBe(0);
    expect(source).not.toHaveBeenCalled();
  });
});


it('keeps signed Plutus witnesses out of the approval path and ignores failed history', async () => {
  const validator = mappingValidatorFor('preprod')!;
  const result = await decodeVaultTransaction(registerDust.cbor, { networkId: 0, inputSources: [chainSource()], plutusMintPolicies: [validator.scriptHash] });
  expect(result.status).toBe('refused');
  const failed = { ...registerDust, cbor: registerDust.cbor.slice(0, -4) + 'f4f6' };
  const events = await readDustPolicyEvents([failed.id], vault, chainSource([registerStakeLegacy, failed]));
  expect(events.get(failed.id)).toBeNull();
});
