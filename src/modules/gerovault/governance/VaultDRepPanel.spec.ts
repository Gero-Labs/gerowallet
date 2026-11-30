// The vault as a DRep (GV-93, slice 3) mounted (text set in the script renders in English, template
// text as keys): register, update and retire proposals, and votes on open governance actions, each
// built into the spend session and opened on the spend page.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { computed, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Bip32PrivateKey } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import type { GovProposal } from '@/api/governance.types';
import { GEROVAULT_SPEND_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { clearSpendSession, spendSession, spendSessionKey } from '@/modules/gerovault/spend/spendSession';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, testOwner, testReader, testVaultRecord, type TestOwner } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { VaultChainReader, VaultRecord } from '@/modules/gerovault/contracts';

const TIP = 70_000_000;
const WALLET_ID = 7;
const DEPOSIT = 500_000_000;
const HARDENED = 0x80000000;
const TX = 'cd'.repeat(32);

const spend = vi.hoisted(() => ({ load: null as unknown }));
vi.mock('@/modules/gerovault/spend/useVaultSpend', () => ({
  useVaultSpend: () => ({
    load: spend.load,
    wallet: computed(() => ({ chain: 'cardano', network: 'preprod' })),
    walletId: computed(() => WALLET_ID),
    currentSlot: computed(() => TIP),
    protocolParameters: computed(() => ({ ...TEST_PARAMS, dRepDeposit: DEPOSIT })),
    reload: async () => undefined,
  }),
}));

import VaultDRepPanel from './VaultDRepPanel.vue';

enableAutoUnmount(afterEach);

let context: VaultSpendContext;
let record: VaultRecord;
let reader: VaultChainReader;

const drepKeyOf = (owner: TestOwner): string =>
  Bip32PrivateKey.fromBytes(owner.rootKey).derive([HARDENED + 1854, HARDENED + 1815, HARDENED + 0, 3, owner.index]).toRawKey().toPublic().hex();

beforeAll(async () => {
  const owners = [await testOwner(1), await testOwner(2), await testOwner(3)];
  const plain = await testVaultRecord(owners, 2, 0);
  record = { ...plain, drep: { keys: Object.fromEntries(owners.map(o => [o.credential, drepKeyOf(o)])) } };
  context = await spendContextOf(record);
  ({ reader } = testReader([fundingTransaction([lovelaceOutput(context.baseAddress, 900_000_000n)])]));
});

afterEach(() => clearSpendSession(spendSessionKey(WALLET_ID, context.vaultId)));

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);

const proposal = (over: Partial<GovProposal>): GovProposal => ({
  govActionId: `${TX}#0`, govActionIdCip129: 'gov_action1aaa', txHash: TX, index: 0, slot: null, type: 'InfoAction', status: 'active',
  deposit: null, returnAddress: null, anchorUrl: null, anchorHash: null, title: 'Fund the docs', submittedEpoch: 200, expiresEpoch: 206, ...over,
});

async function mountPanel(options: { record?: unknown; drep?: VaultRecord; actions?: readonly GovProposal[]; drepError?: boolean } = {}) {
  const held = options.drep ?? record;
  spend.load = ref({ status: 'ready', record: held, context: await spendContextOf(held), reader, knownVaults: [] });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: { render: () => null } },
      { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: { render: () => null } },
    ],
  });
  await router.push('/');
  const drepSource = vi.fn(async () => {
    if (options.drepError) throw new Error('offline');
    return options.record ?? null;
  });
  const actionsSource = vi.fn(async () => options.actions ?? []);
  const wrapper = mount(VaultDRepPanel, {
    props: { vaultId: context.vaultId, drepSource, actionsSource },
    global: { plugins: [createTestVuetify(), router], config: { globalProperties: mockGlobalProperties({ $t }) } },
  });
  await flushPromises();
  return { wrapper, router, drepSource, actionsSource };
}

const sessionBody = () => {
  const session = spendSession(spendSessionKey(WALLET_ID, context.vaultId));
  return session ? Serialization.TransactionBody.fromCbor(HexBlob(session.bundle.bodyCbor)).toCore() : undefined;
};

describe('the vault as a DRep', () => {
  it('shows nothing until every owner’s DRep key is in', async () => {
    const { wrapper, drepSource } = await mountPanel({ drep: { ...record, drep: undefined } });
    expect(wrapper.find('[data-test="vault-drep"]').exists()).toBe(false);
    expect(drepSource).not.toHaveBeenCalled();
  });

  it('proposes registering an unregistered vault, with the protocol’s deposit and no anchor', async () => {
    const { wrapper, router, drepSource } = await mountPanel({ record: null });
    expect(drepSource).toHaveBeenCalledWith(context.drep?.drepId);
    expect(wrapper.get('[data-test="vault-drep-id"]').text()).toBe(context.drep?.drepId);
    expect(wrapper.get('[data-test="vault-drep-status"]').text()).toBe('gerovault.drep.notRegistered');
    expect(wrapper.find('[data-test="vault-drep-actions"]').exists()).toBe(false);
    await wrapper.get('[data-test="vault-drep-register"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.name).toBe(GEROVAULT_SPEND_ROUTE);
    expect(router.currentRoute.value.query['stake']).toBe('drep_register');
    expect(sessionBody()?.certificates).toEqual([expect.objectContaining({
      __typename: Cardano.CertificateType.RegisterDelegateRepresentative,
      dRepCredential: { type: Cardano.CredentialType.ScriptHash, hash: context.drep?.hash },
      deposit: BigInt(DEPOSIT),
      anchor: null,
    })]);
  });

  it.each([
    ['only a link', 'https://example.org/drep.jsonld', '', 'gerovault.drep.anchorIncomplete'],
    ['an http link', 'http://example.org/drep.jsonld', 'ab'.repeat(32), 'gerovault.drep.anchorUrlInvalid'],
    ['a short hash', 'https://example.org/drep.jsonld', 'abc', 'gerovault.drep.anchorHashInvalid'],
  ])('refuses an anchor with %s before building anything', async (_, url, hash, message) => {
    const { wrapper, router } = await mountPanel({ record: null });
    await wrapper.get('[data-test="vault-drep-anchor-url"] input').setValue(url);
    await wrapper.get('[data-test="vault-drep-anchor-hash"] input').setValue(hash);
    await wrapper.get('[data-test="vault-drep-register"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain(message);
    expect(router.currentRoute.value.path).toBe('/');
    expect(sessionBody()).toBeUndefined();
  });

  it('proposes a new anchor for a registered vault', async () => {
    const { wrapper, router } = await mountPanel({ record: { registered: true } });
    expect(wrapper.get('[data-test="vault-drep-status"]').text()).toBe('gerovault.drep.registered');
    await wrapper.get('[data-test="vault-drep-anchor-url"] input').setValue('https://example.org/drep.jsonld');
    await wrapper.get('[data-test="vault-drep-anchor-hash"] input').setValue('ab'.repeat(32));
    await wrapper.get('[data-test="vault-drep-update"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query['stake']).toBe('drep_update');
    expect(sessionBody()?.certificates).toEqual([expect.objectContaining({
      __typename: Cardano.CertificateType.UpdateDelegateRepresentative,
      anchor: { url: 'https://example.org/drep.jsonld', dataHash: 'ab'.repeat(32) },
    })]);
  });

  it('proposes retiring a registered vault, refunding the deposit its record says was paid', async () => {
    const { wrapper } = await mountPanel({ record: { registered: true, deposit: '400000000' } });
    await wrapper.get('[data-test="vault-drep-retire"]').trigger('click');
    await flushPromises();
    expect(sessionBody()?.certificates).toEqual([expect.objectContaining({ __typename: Cardano.CertificateType.UnregisterDelegateRepresentative, deposit: 400_000_000n })]);
  });

  it('refunds the protocol\u2019s deposit when the record does not say what was paid', async () => {
    const { wrapper } = await mountPanel({ record: { registered: true } });
    await wrapper.get('[data-test="vault-drep-retire"]').trigger('click');
    await flushPromises();
    expect(sessionBody()?.certificates).toEqual([expect.objectContaining({ __typename: Cardano.CertificateType.UnregisterDelegateRepresentative, deposit: BigInt(DEPOSIT) })]);
  });

  it('lists the open actions, marks one the vault voted on, and proposes a vote as the vault’s DRep', async () => {
    const voted = proposal({ govActionId: `${'ef'.repeat(32)}#2`, txHash: 'ef'.repeat(32), index: 2, title: 'New constitution', type: 'NewConstitution' });
    const { wrapper, router, actionsSource } = await mountPanel({
      record: { registered: true, votes: [{ proposal_id: voted.govActionId, vote: 'Yes', block_time: 1 }] },
      actions: [proposal({}), voted, proposal({ govActionId: `${'aa'.repeat(32)}#0`, txHash: 'aa'.repeat(32), status: 'expired' })],
    });
    expect(actionsSource).toHaveBeenCalled();
    const rows = wrapper.findAll('[data-test^="vault-drep-action-"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('[data-test="vault-drep-voted"]').exists()).toBe(false);
    expect(rows[1].get('[data-test="vault-drep-voted"]').text()).toContain('gerovault.drep.voted');

    await rows[0].get('[data-test="vault-drep-vote-no"]').trigger('click');
    await rows[0].get('[data-test="vault-drep-propose-vote"]').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toEqual({ stake: 'vote', pool: 'No · Fund the docs' });
    expect(sessionBody()?.votingProcedures).toEqual([{
      voter: { __typename: Cardano.VoterType.dRepScriptHash, credential: { type: Cardano.CredentialType.ScriptHash, hash: context.drep?.hash } },
      votes: [{ actionId: { id: TX, actionIndex: 0 }, votingProcedure: { vote: Cardano.Vote.no, anchor: null } }],
    }]);
  });

  it('says when there is no open action, and when the record cannot be read', async () => {
    const empty = await mountPanel({ record: { registered: true }, actions: [] });
    expect(empty.wrapper.find('[data-test="vault-drep-actions-empty"]').exists()).toBe(true);
    const failed = await mountPanel({ drepError: true });
    expect(failed.wrapper.find('[data-test="vault-drep-error"]').exists()).toBe(true);
    expect(failed.wrapper.find('[data-test="vault-drep-register"]').exists()).toBe(false);
  });
});
