// The vault's governance proposals waiting for signatures, read from their bundles' bodies (never a memo).
import { beforeAll, describe, expect, it } from 'vitest';
import { buildVaultStake, type VaultStakeAction } from '@/modules/gerovault/spend/buildStake';
import { buildVaultSpend, vaultUtxos } from '@/modules/gerovault/spend/buildSpend';
import { createUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testReader } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { UnsignedTxBundle, VaultChainReader } from '@/modules/gerovault/contracts';
import type { ProposalDetail, ProposalView } from '@/modules/gerovault/proposals/proposalClient';
import { drepVault } from './__fixtures__/govFixture';
import { govIntentsOf, pendingGovProposals, pendingVoteOn } from './govProposals';

const TIP = 70_000_000;
const ACTION = 'cd'.repeat(32);
let context: VaultSpendContext;
let reader: VaultChainReader;
let txCbor: VaultChainReader['txCbor'];

beforeAll(async () => {
  const { record } = await drepVault();
  context = await spendContextOf(record);
  ({ reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 900_000_000n)])]));
  txCbor = reader.txCbor;
});

async function stakeBundle(action: VaultStakeAction): Promise<UnsignedTxBundle> {
  const utxos = vaultUtxos(await reader.utxos(context.baseAddress), context);
  const built = await buildVaultStake({ context, utxos, action, protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(1) });
  return createUnsignedBundle(context, built, txCbor);
}

async function spendBundle(): Promise<UnsignedTxBundle> {
  const utxos = vaultUtxos(await reader.utxos(context.baseAddress), context);
  const built = await buildVaultSpend({ context, utxos, recipients: [{ address: payeeAddress(), lovelace: 5_000_000n }], protocolParameters: TEST_PARAMS, currentSlot: TIP, random: seededRandom(2) });
  return createUnsignedBundle(context, built, txCbor);
}

const view = (proposalId: string, over: Partial<ProposalView> = {}): ProposalView => ({
  vaultId: context.vaultId, proposalId, status: 'open', memo: 'a memo', proposedHere: true, signed: [context.owners[0]], rejects: [],
  cancelled: false, submitted: false, submittedHere: false, chunks: { have: 1, of: 1 }, unsent: 0, uploadFailed: false, createdAt: 1, updatedAt: 1, ...over,
});

describe('what a body does for the vault’s governance', () => {
  it('names a vote with its action and choice, and each governance certificate', async () => {
    expect(govIntentsOf((await stakeBundle({ kind: 'vote', actionTxId: ACTION, actionIndex: 2, vote: 'no' })).bodyCbor)).toEqual([{ kind: 'vote', actionId: `${ACTION}#2`, vote: 'no' }]);
    expect(govIntentsOf((await stakeBundle({ kind: 'vote_delegate', drep: 'drep_always_abstain' })).bodyCbor)).toEqual([{ kind: 'vote_delegate' }]);
    expect(govIntentsOf((await stakeBundle({ kind: 'drep_register', depositLovelace: 500_000_000n })).bodyCbor)).toEqual([{ kind: 'drep_register' }]);
    expect(govIntentsOf((await stakeBundle({ kind: 'drep_update' })).bodyCbor)).toEqual([{ kind: 'drep_update' }]);
    expect(govIntentsOf((await stakeBundle({ kind: 'drep_retire', depositLovelace: 500_000_000n })).bodyCbor)).toEqual([{ kind: 'drep_retire' }]);
  });

  it('names nothing for a payment, or for bytes that are not a body', async () => {
    expect(govIntentsOf((await spendBundle()).bodyCbor)).toEqual([]);
    expect(govIntentsOf('zz')).toEqual([]);
  });
});

describe('the governance proposals waiting for signatures', () => {
  it('keeps only waiting governance proposals that read, with their signatures', async () => {
    const vote = await stakeBundle({ kind: 'vote', actionTxId: ACTION, actionIndex: 0, vote: 'abstain' });
    const pay = await spendBundle();
    const texts: Record<string, string | undefined> = { a: signingFileText(vote), b: signingFileText(pay), c: signingFileText(vote), d: undefined, e: 'not a bundle' };
    const detail = async (id: string) => ({ bundleText: texts[id] }) as unknown as ProposalDetail;
    const pending = await pendingGovProposals(
      [view('a', { signed: [context.owners[0], context.owners[1], 'not an owner'] }), view('b'), view('c', { submitted: true }), view('d'), view('e'), view('f', { status: 'incomplete' })],
      context.owners,
      detail,
    );
    expect(pending.map(p => p.proposalId)).toEqual(['a']);
    expect(pending[0]).toMatchObject({ signed: 2, intents: [{ kind: 'vote', actionId: `${ACTION}#0`, vote: 'abstain' }] });
    expect(pendingVoteOn(pending, `${ACTION.toUpperCase()}#0`)).toMatchObject({ vote: 'abstain', proposal: { proposalId: 'a' } });
    expect(pendingVoteOn(pending, `${ACTION}#1`)).toBeNull();
  });
});
