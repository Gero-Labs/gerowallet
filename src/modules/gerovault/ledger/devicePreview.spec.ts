// What the sheet lists for a Ledger signature: every output with each token by fingerprint and
// quantity, the fee, every certificate, withdrawal and vote, and a line for anything else the device
// shows; the vault's change is marked.
import { describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { devicePreview } from './devicePreview';
import { payeeAddress } from '@/modules/gerovault/spend/__fixtures__/testVault';

const POLICY = Cardano.PolicyId('ab'.repeat(28));
const NAME = Cardano.AssetName('474552');
const ASSET = Cardano.AssetId.fromParts(POLICY, NAME);
const SCRIPT_STAKE: Cardano.Credential = { type: Cardano.CredentialType.ScriptHash, hash: Hash28ByteBase16('cd'.repeat(28)) };
const DREP_KEY: Cardano.Credential = { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16('ef'.repeat(28)) };
const POOL = Cardano.PoolId.fromKeyHash('12'.repeat(28) as never);
const REWARD = Cardano.RewardAccount.fromCredential(SCRIPT_STAKE, Cardano.NetworkId.Testnet);
const INPUT = { txId: Cardano.TransactionId('34'.repeat(32)), index: 0 };

function cbor(body: Partial<Cardano.TxBody>): string {
  return Serialization.TransactionBody.fromCore({ inputs: [INPUT], outputs: [], fee: 200_000n, ...body } as Cardano.TxBody).toCbor();
}

const VAULT = payeeAddress('b2');
const PATHS = [[0x80000000 + 1854, 0x80000000 + 1815, 0x80000000, 0, 3]];

describe('what the Ledger will show', () => {
  it('lists each token of an output by fingerprint and quantity, and marks the change', () => {
    const preview = devicePreview({
      vaultAddress: VAULT,
      paths: PATHS,
      bodyCbor: cbor({
        outputs: [
          { address: Cardano.PaymentAddress(payeeAddress()), value: { coins: 2_000_000n, assets: new Map([[ASSET, 42n]]) } },
          { address: Cardano.PaymentAddress(VAULT), value: { coins: 7_500_000n } },
        ],
      }),
    });
    expect(preview.outputs).toHaveLength(2);
    // The Ledger names a token by fingerprint, the Keystone by policy id and asset name (GV-108).
    expect(preview.outputs[0].tokens).toEqual([{ fingerprint: Cardano.AssetFingerprint.fromParts(POLICY, NAME), id: `${POLICY}#${NAME}`, quantity: '42' }]);
    expect(preview.outputs[0].tokens[0].fingerprint).toMatch(/^asset1/);
    expect(preview.outputs[0].change).toBe(false);
    expect(preview.outputs[1]).toMatchObject({ change: true, tokens: [] });
    expect(preview.fee).toBeTruthy();
    expect(preview.paths).toBe(PATHS);
    expect(preview).toMatchObject({ certificates: [], withdrawals: [], votes: [], more: false, validFrom: false });
    expect(preview).not.toHaveProperty('ttl');
    expect(preview).not.toHaveProperty('validityStart');
  });

  it('lists every certificate with its pool, DRep and deposit', () => {
    const preview = devicePreview({
      vaultAddress: VAULT,
      paths: PATHS,
      bodyCbor: cbor({
        certificates: [
          { __typename: Cardano.CertificateType.Registration, stakeCredential: SCRIPT_STAKE, deposit: 2_000_000n },
          { __typename: Cardano.CertificateType.StakeVoteDelegation, stakeCredential: SCRIPT_STAKE, poolId: POOL, dRep: DREP_KEY },
          { __typename: Cardano.CertificateType.VoteDelegation, stakeCredential: SCRIPT_STAKE, dRep: { __typename: 'AlwaysAbstain' } },
          { __typename: Cardano.CertificateType.VoteDelegation, stakeCredential: SCRIPT_STAKE, dRep: { __typename: 'AlwaysNoConfidence' } },
          { __typename: Cardano.CertificateType.RegisterDelegateRepresentative, dRepCredential: SCRIPT_STAKE, deposit: 500_000_000n, anchor: null },
          { __typename: Cardano.CertificateType.StakeDeregistration, stakeCredential: SCRIPT_STAKE },
        ] as Cardano.Certificate[],
      }),
    });
    const [register, both, abstain, noConfidence, drep, deregister] = preview.certificates;
    expect(register).toMatchObject({ kind: 'stakeRegister', deposit: expect.any(String) });
    expect(both).toEqual({ kind: 'stakeVoteDelegate', pool: POOL, drep: { id: Cardano.DRepID.cip105FromCredential(DREP_KEY) } });
    expect(both.drep?.id).toMatch(/^drep1/);
    expect(abstain).toEqual({ kind: 'voteDelegate', drep: { fixed: 'abstain' } });
    expect(noConfidence).toEqual({ kind: 'voteDelegate', drep: { fixed: 'noConfidence' } });
    expect(drep).toMatchObject({ kind: 'drepRegister', deposit: expect.any(String) });
    expect(deregister).toEqual({ kind: 'stakeDeregister' });
  });

  it('lists withdrawals and votes, and flags what it does not list', () => {
    const preview = devicePreview({
      vaultAddress: VAULT,
      paths: PATHS,
      bodyCbor: cbor({
        withdrawals: [{ stakeAddress: REWARD, quantity: 3_000_000n }],
        votingProcedures: [{
          voter: { __typename: Cardano.VoterType.dRepScriptHash, credential: SCRIPT_STAKE },
          votes: [{ actionId: { id: Cardano.TransactionId('56'.repeat(32)), actionIndex: 1 }, votingProcedure: { vote: Cardano.Vote.no, anchor: null } }],
        }] as Cardano.VotingProcedures,
        mint: new Map([[ASSET, 1n]]),
        validityInterval: { invalidBefore: Cardano.Slot(1000), invalidHereafter: Cardano.Slot(2500) },
      }),
    });
    expect(preview.withdrawals).toEqual([{ account: REWARD, ada: expect.any(String) }]);
    expect(preview.votes).toEqual([{ action: `${'56'.repeat(32)}#1`, vote: 'no' }]);
    expect(preview.more).toBe(true);
    expect(preview.validFrom).toBe(true);
    // The Keystone shows both bounds as slot numbers.
    expect(preview).toMatchObject({ validityStart: '1000', ttl: '2500' });
  });
});
