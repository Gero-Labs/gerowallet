// @vitest-environment node
// The built updates applied by ledger 9 itself (`LedgerState.apply`, proofs not checked, signatures
// checked): a split deployment completed, a key re-inserted by the owners' committee, a committee
// handover, and the ledger's own refusals of a replay and of too few signatures.
import * as ledger from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';
import { MIDNIGHT_VAULT_BUILDS, MIDNIGHT_VAULT_CIRCUITS, loadMidnightVaultVerifierKeys } from '@/chains/midnight/vault/build';
import type { MidnightOwnerSetBody } from '@/modules/gerovault/midnight/contracts';
import { signUpgrade, upgradeKeyPairFromChildKey } from '@/shared/gerovault/midnight/keys';
import {
  buildMidnightCommitteeHandover,
  buildMidnightCompletionUpdate,
  buildMidnightMaintenanceUpdate,
  signedMidnightMaintenanceUpdate,
  type MidnightBuiltMaintenance,
} from './maintenanceUpdate';

const BUILD = MIDNIGHT_VAULT_BUILDS.test;
const NOW = new Date(1_800_000_000_000);
const secret = (fill: number) => new Uint8Array(32).fill(fill);
const DEPLOYER = upgradeKeyPairFromChildKey(secret(0x11));
const OWNERS = [1, 2, 3].map(fill => upgradeKeyPairFromChildKey(secret(fill)));
const NEXT = [4, 5].map(fill => upgradeKeyPairFromChildKey(secret(fill)));

const strict = new ledger.WellFormedStrictness();
strict.enforceBalancing = false;
strict.verifyNativeProofs = false;
strict.verifyContractProofs = false;
strict.enforceLimits = false;
strict.verifySignatures = true;
const block = { secondsSinceEpoch: BigInt(NOW.getTime() / 1000), secondsSinceEpochErr: 30, parentBlockHash: '00'.repeat(32), lastBlockTime: BigInt(NOW.getTime() / 1000) - 6n };

/** Applies one intent; the verdict as `success`, `partialSuccess: <error>` or `refused: <error>`. */
function apply(state: ledger.LedgerState, intent: ledger.UnprovenIntent): [ledger.LedgerState, string] {
  const tx = ledger.Transaction.fromParts('preprod', undefined, undefined, intent).eraseProofs();
  let verified: ledger.VerifiedTransaction;
  try {
    verified = tx.wellFormed(state, strict, NOW);
  } catch (error) {
    return [state, `refused: ${String(error)}`];
  }
  const [next, result] = state.apply(verified, new ledger.TransactionContext(state, block));
  return [next, result.type === 'success' ? 'success' : `${result.type}: ${result.error ?? ''}`];
}

const intentOf = (update: ledger.MaintenanceUpdate) => ledger.Intent.new(new Date(NOW.getTime() + 600_000)).addMaintenanceUpdate(update);

function ownerSet(keys: readonly { publicKey: string }[], threshold: number): MidnightOwnerSetBody {
  const slots = keys.map((key, i) => ({ approvalKey: (i + 1).toString(16).padStart(2, '0').repeat(64), upgradeKey: key.publicKey }));
  return { owners: [...slots, ...Array.from({ length: 5 - slots.length }, () => null)], threshold };
}

/** A split deployment of the test build: every circuit but the deferred ones, the deployer's committee at threshold 1. */
async function deployed(): Promise<{ state: ledger.LedgerState; address: string }> {
  const keys = await loadMidnightVaultVerifierKeys(BUILD.buildId);
  const contract = new ledger.ContractState();
  for (const circuit of MIDNIGHT_VAULT_CIRCUITS.filter(c => !BUILD.deferred.includes(c))) {
    const operation = new ledger.ContractOperation();
    operation.verifierKey = keys[circuit];
    contract.setOperation(circuit, operation);
  }
  contract.maintenanceAuthority = new ledger.ContractMaintenanceAuthority([{ tag: 'schnorr', value: DEPLOYER.publicKey }], 1, 0n);
  const deploy = new ledger.ContractDeploy(contract);
  const [state, verdict] = apply(ledger.LedgerState.blank('preprod'), ledger.Intent.new(new Date(NOW.getTime() + 600_000)).addDeploy(deploy));
  expect(verdict).toBe('success');
  return { state, address: deploy.address };
}

const sign = (pair: { secretKey: Uint8Array; publicKey: string }, built: MidnightBuiltMaintenance) => ({ key: pair.publicKey, signature: signUpgrade(pair.secretKey, built.dataToSign) });
const committeeOf = (state: ledger.LedgerState, address: string) => {
  const authority = state.index(address)!.maintenanceAuthority;
  return { keys: authority.committee.map(k => k.value), threshold: authority.threshold, counter: authority.counter.toString() };
};

describe('ledger 9 applies the built updates', () => {
  it('completes a split deployment, then the owners re-insert a key, then hand the committee over', async () => {
    let { state, address } = await deployed();
    expect(state.index(address)!.operations()).toHaveLength(MIDNIGHT_VAULT_CIRCUITS.length - BUILD.deferred.length);
    let verdict: string;

    // Completion: signed by the deployer, the interim committee.
    const completion = await buildMidnightCompletionUpdate({ network: 'preprod', contract: address, counter: '0', build: BUILD.buildId, owners: ownerSet(OWNERS, 2) });
    expect(completion.contract).toBe(address);
    [state, verdict] = apply(state, intentOf(signedMidnightMaintenanceUpdate(completion.update, 'preprod', committeeOf(state, address), [sign(DEPLOYER, completion)])));
    expect(verdict).toBe('success');
    expect([...state.index(address)!.operations()].sort()).toEqual([...MIDNIGHT_VAULT_CIRCUITS].sort());
    // The counter the update named, plus one; the owners' upgrade keys in slot order at the owner threshold.
    expect(committeeOf(state, address)).toEqual({ keys: OWNERS.map(o => o.publicKey), threshold: 2, counter: '1' });

    // A maintenance request: remove and re-insert the pinned key of `execute`, signed by two owners.
    const rekey = await buildMidnightMaintenanceUpdate({ network: 'preprod', contract: address, counter: '1', build: BUILD.buildId, removals: ['execute'], inserts: ['execute'] });
    const signedRekey = signedMidnightMaintenanceUpdate(rekey.update, 'preprod', committeeOf(state, address), [sign(OWNERS[2], rekey), sign(OWNERS[0], rekey)]);
    [state, verdict] = apply(state, intentOf(signedRekey));
    expect(verdict).toBe('success');
    expect(committeeOf(state, address).counter).toBe('2');
    const [, replay] = apply(state, intentOf(signedRekey));
    expect(replay).toMatch(/counter/);

    // The handover of an owner change: the next owners' committee, at the next counter.
    const handover = await buildMidnightCommitteeHandover({ network: 'preprod', contract: address, counter: '2', owners: ownerSet(NEXT, 2) });
    [state, verdict] = apply(state, intentOf(signedMidnightMaintenanceUpdate(handover.update, 'preprod', committeeOf(state, address), [sign(OWNERS[1], handover), sign(OWNERS[2], handover)])));
    expect(verdict).toBe('success');
    expect(committeeOf(state, address)).toEqual({ keys: NEXT.map(o => o.publicKey), threshold: 2, counter: '3' });
  });

  it('refuses a stale counter, and an update short of the threshold the ledger itself checks', async () => {
    const { state, address } = await deployed();
    const completion = await buildMidnightCompletionUpdate({ network: 'preprod', contract: address, counter: '0', build: BUILD.buildId, owners: ownerSet(OWNERS, 2) });
    const [completed, verdict] = apply(state, intentOf(signedMidnightMaintenanceUpdate(completion.update, 'preprod', committeeOf(state, address), [sign(DEPLOYER, completion)])));
    expect(verdict).toBe('success');

    // Built at the old counter: the ledger refuses it as a replay.
    const stale = await buildMidnightCommitteeHandover({ network: 'preprod', contract: address, counter: '0', owners: ownerSet(NEXT, 1) });
    const staleSigned = signedMidnightMaintenanceUpdate(stale.update, 'preprod', { ...committeeOf(completed, address), counter: '0' }, [sign(OWNERS[0], stale), sign(OWNERS[1], stale)]);
    expect(apply(completed, intentOf(staleSigned))[1]).toMatch(/counter/);

    // One owner's signature, attached by hand past this module's own threshold check.
    const handover = await buildMidnightCommitteeHandover({ network: 'preprod', contract: address, counter: '1', owners: ownerSet(NEXT, 1) });
    const one = signedMidnightMaintenanceUpdate(handover.update, 'preprod', { ...committeeOf(completed, address), threshold: 1 }, [sign(OWNERS[0], handover)]);
    expect(apply(completed, intentOf(one))[1]).toMatch(/^refused: .*threshold/);
  });
});
