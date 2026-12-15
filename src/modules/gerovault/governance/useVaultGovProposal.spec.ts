// Proposing a vault governance action in place: build and review, this owner signs (the worker's
// witness file, verified here), the proposal goes to the room with that signature; without a room,
// or for a wallet that signs on a device, the spend page instead, the signature kept.
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { computed, defineComponent, h, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { WalletType } from '@/models/types';
import { GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_SPEND_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_PROPOSAL_CLIENT, ProposalClientError, type ProposalClient } from '@/modules/gerovault/proposals/proposalClient';
import { clearSpendSession, spendSession, spendSessionKey } from '@/modules/gerovault/spend/spendSession';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, testReader } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { UnsignedTxBundle, VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';
import { drepVault, ownerWitnessFile } from './__fixtures__/govFixture';

const sign = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/modules/gerovault/spend/signClient', () => ({ requestVaultWitnessFile: sign.request }));

import { useVaultGovProposal, type GovProposalSpend } from './useVaultGovProposal';
import { vaultHardwareList } from '@/modules/gerovault/__fixtures__/vaultHardwareList';

vi.mock('@/modules/gerovault/vaultHardware', async original =>
  (await import('@/modules/gerovault/__fixtures__/vaultHardwareList')).listedVaultHardware(original));

const TIP = 70_000_000;
const WALLET_ID = 7;
let owners: TestOwner[];
let record: VaultRecord;
let context: VaultSpendContext;
let reader: VaultChainReader;

beforeAll(async () => {
  ({ owners, record } = await drepVault());
  context = await spendContextOf(record);
  ({ reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 900_000_000n)])]));
});

beforeEach(() => {
  sign.request.mockReset();
  sign.request.mockImplementation(async (input: { bundle: UnsignedTxBundle }) => ownerWitnessFile(owners[0], context, input.bundle));
});
afterEach(() => clearSpendSession(spendSessionKey(WALLET_ID, context.vaultId)));

function spendOf(walletType: string = WalletType.Normal): GovProposalSpend {
  return {
    load: ref({ status: 'ready', record, context, reader, knownVaults: [] }),
    wallet: computed(() => ({ type: walletType, encryptedPrivateKey: 'x', chain: 'cardano', network: 'Preprod' })),
    walletId: computed(() => WALLET_ID),
    currentSlot: computed(() => TIP),
    protocolParameters: computed(() => ({ ...TEST_PARAMS, stakeKeyDeposit: 2_000_000 })),
  };
}

async function host(options: { walletType?: string; propose?: ProposalClient['propose'] } = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: { render: () => null } },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const propose = vi.fn(options.propose ?? (async () => ({ proposalId: 'ab'.repeat(16) }) as never));
  let gov!: ReturnType<typeof useVaultGovProposal>;
  const Host = defineComponent({ setup() { gov = useVaultGovProposal(spendOf(options.walletType)); return () => h('div'); } });
  mount(Host, { global: { plugins: [router], provide: { [GEROVAULT_PROPOSAL_CLIENT as symbol]: { propose } as unknown as ProposalClient } } });
  return { gov, router, propose };
}

const bodyOf = (bundle: UnsignedTxBundle) => Serialization.TransactionBody.fromCbor(HexBlob(bundle.bodyCbor)).toCore();

describe('a governance proposal made in place', () => {
  it('builds and reviews, signs with this owner’s keys, and proposes with that signature', async () => {
    const { gov, propose } = await host();
    expect(await gov.prepare({ kind: 'vote_delegate', drep: 'drep_always_abstain' }, 'Delegate the vault’s vote to Always abstain')).toBe(true);
    expect(gov.phase.value).toBe('ready');
    expect(gov.prepared.value?.review.status).toBe('ready');
    expect(bodyOf(gov.prepared.value!.bundle).certificates).toEqual([expect.objectContaining({ __typename: Cardano.CertificateType.VoteDelegation })]);

    // What the worker was handed, read when it was handed: the page wipes its copy afterwards.
    let handed: unknown;
    sign.request.mockImplementationOnce(async (input: { bundle: UnsignedTxBundle; privateKeyBytes?: number[] }) => {
      handed = { ...input, privateKeyBytes: [...(input.privateKeyBytes ?? [])] };
      return ownerWitnessFile(owners[0], context, input.bundle);
    });
    const bytes = new Uint8Array([1, 2, 3]);
    const detail = await gov.signAndPropose('right', bytes);
    expect(bytes.every(b => b === 0)).toBe(true);
    expect(handed).toMatchObject({ walletId: WALLET_ID, vaultId: context.vaultId, password: 'right', privateKeyBytes: [1, 2, 3] });
    expect((sign.request.mock.calls[0][0] as { privateKeyBytes: number[] }).privateKeyBytes.every(b => b === 0)).toBe(true);
    expect(detail).toEqual({ proposalId: 'ab'.repeat(16) });
    expect(gov.phase.value).toBe('proposed');
    const sent = propose.mock.calls[0];
    expect(sent[0]).toBe(WALLET_ID);
    expect(sent[2]).toMatchObject({ memo: 'Delegate the vault’s vote to Always abstain' });
    // The proposal carries this owner's witness file, the stake witness included.
    expect((sent[2].bundle as UnsignedTxBundle).txId).toBe(gov.prepared.value!.bundle.txId);
    expect(JSON.parse(sent[2].witnessFile as string).vkeyWitnesses).toHaveLength(2);
  });

  it('keeps the sheet when signing fails, and says why', async () => {
    const { gov, propose } = await host();
    await gov.prepare({ kind: 'drep_register', depositLovelace: 500_000_000n }, 'Register the vault as a DRep');
    expect(gov.prepared.value?.review.status).toBe('ready');
    sign.request.mockRejectedValueOnce(Object.assign(new Error('wrong'), { code: 'WRONG_PASSWORD' }));
    expect(await gov.signAndPropose('wrong')).toBeNull();
    expect(gov.phase.value).toBe('ready');
    expect(gov.error.value).toBeTruthy();
    expect(propose).not.toHaveBeenCalled();
  });

  it('opens the spend page with the signature kept when the vault has no room', async () => {
    const { gov, router } = await host({ propose: async () => { throw new ProposalClientError('NO_ROOM'); } });
    await gov.prepare({ kind: 'drep_retire', depositLovelace: 500_000_000n }, 'Retire the vault as a DRep');
    expect(await gov.signAndPropose('right')).toBeNull();
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(GEROVAULT_SPEND_ROUTE);
    expect(router.currentRoute.value.query).toEqual({ stake: 'drep_retire', pool: 'Retire the vault as a DRep' });
    expect(spendSession(spendSessionKey(WALLET_ID, context.vaultId))?.collection.signatures).toHaveLength(1);
  });

  it('sends a wallet that signs on a device to the spend page, and builds nothing it cannot', async () => {
    // A listed Ledger (GV-106), Keystone (GV-108) or Trezor (GV-107) signs here; a device the build
    // does not list goes to the spend page. A governance build a Trezor cannot sign is refused
    // before the device (`proposerCheck.spec.ts`).
    expect((await host({ walletType: WalletType.Ledger })).gov.signsHere.value).toBe(true);
    expect((await host({ walletType: WalletType.Keystone })).gov.signsHere.value).toBe(true);
    expect((await host({ walletType: WalletType.Trezor })).gov.signsHere.value).toBe(true);
    vaultHardwareList.types = ['Ledger'];
    onTestFinished(() => { vaultHardwareList.types = null; });
    const { gov } = await host({ walletType: WalletType.Trezor });
    expect(gov.signsHere.value).toBe(false);
    expect(await gov.prepare({ kind: 'vote', actionTxId: 'zz', actionIndex: 0, vote: 'yes' }, 'x')).toBe(false);
    expect(gov.error.value).toBeTruthy();
    expect(gov.phase.value).toBe('idle');
  });
});
