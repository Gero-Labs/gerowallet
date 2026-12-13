// The DUST registration and deregistration as policy events in a vault's History: the list's
// rendering of an event, and the History tab reading events from the transactions themselves for
// the vault fixture's own stake credential.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16, Hash32ByteBase16 } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import CopyButton from '@/shared/components/CopyButton.vue';
import VaultHistoryList from '@/modules/gerovault/detail/components/VaultHistoryList.vue';
import GerovaultVault from '@/modules/gerovault/views/GerovaultVault.vue';
import GerovaultTabPanel from '@/modules/gerovault/views/GerovaultTabPanel.vue';
import {
  GEROVAULT_CREATE_ROUTE,
  GEROVAULT_OVERVIEW_ROUTE,
  GEROVAULT_SPEND_ROUTE,
  GEROVAULT_TAB_ROUTES,
  GEROVAULT_TABS,
  GEROVAULT_VAULT_ROUTE,
} from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_CHAIN_READER, GEROVAULT_STORE, GEROVAULT_WALLET } from '@/modules/gerovault/detail/context';
import { historyEntries, memoryStore, mockReader, vaultFixture, type VaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';
import { fundingTransaction, lovelaceOutput, type FundingTx } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import type { DustPolicyEvent } from './historyEvents';
import { dustAddressOf, encodeScriptMappingDatum, mappingValidatorFor } from './mappingValidator';
import { TEST_DUST_HEX } from './__fixtures__/dustVault';

enableAutoUnmount(afterEach);

const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const DUST_ADDRESS = dustAddressOf('preprod', TEST_DUST_HEX);
const validator = mappingValidatorFor('preprod')!;
const LOCKED = 1_353_340n;
const FEE = 400_000n;

const entry = (txHash: string, n: number): VaultHistoryEntry => ({ txHash, blockHeight: 4_000_000 - n, blockTime: 1_800_000_000 - n * 60 });

/**
 * A transaction shaped as the vault's DUST operations are, for a given stake credential: the
 * mapping token minted (or burned), a zero withdrawal from the vault's reward account, the
 * registration output with the datum (or the registration spent), change to the vault.
 */
function operationTx(options: {
  readonly stakeHash: string;
  readonly vaultAddress: string;
  readonly inputs: readonly Cardano.Utxo[];
  readonly burn?: boolean;
}): FundingTx {
  const reward = Cardano.RewardAccount(Cardano.RewardAddress.fromCredentials(Cardano.NetworkId.Testnet, {
    type: Cardano.CredentialType.ScriptHash,
    hash: Hash28ByteBase16(options.stakeHash),
  }).toAddress().toBech32());
  const inputLovelace = options.inputs.reduce((sum, [, out]) => sum + out.value.coins, 0n);
  const token = Cardano.AssetId(validator.scriptHash);
  const change = Serialization.TransactionOutput.fromCore(lovelaceOutput(options.vaultAddress, inputLovelace - FEE - (options.burn ? 0n : LOCKED)));
  const outputs = [change];
  if (!options.burn) {
    const registration = Serialization.TransactionOutput.fromCore({
      address: Cardano.PaymentAddress(validator.address),
      value: { coins: LOCKED, assets: new Map([[token, 1n]]) },
    });
    registration.setDatum(Serialization.Datum.newInlineData(Serialization.PlutusData.fromCbor(HexBlob(encodeScriptMappingDatum(options.stakeHash, TEST_DUST_HEX)))));
    outputs.unshift(registration);
  }
  const body = Serialization.TransactionBody.fromCore({
    inputs: options.inputs.map(([input]) => ({ txId: input.txId, index: input.index })),
    outputs: [],
    fee: FEE,
    withdrawals: [{ stakeAddress: reward, quantity: 0n }],
    mint: new Map([[token, options.burn ? -1n : 1n]]),
    scriptIntegrityHash: Hash32ByteBase16('ab'.repeat(32)),
  });
  body.setOutputs(outputs);
  const tx = new Serialization.Transaction(body, Serialization.TransactionWitnessSet.fromCore({ signatures: new Map() }));
  const id = String(tx.getId());
  const utxos = outputs.map((output, index): Cardano.Utxo => {
    const core = output.toCore();
    return [{ txId: Cardano.TransactionId(id), index, address: core.address }, core];
  });
  return { cbor: tx.toCbor(), id, utxos };
}

let f: VaultFixture;
let funding: FundingTx;
let register: FundingTx;
let deregister: FundingTx;
let foreign: FundingTx;

beforeAll(async () => {
  f = await vaultFixture();
  funding = fundingTransaction([lovelaceOutput(f.address, 10_000_000n), lovelaceOutput(f.address, 5_000_000n)]);
  register = operationTx({ stakeHash: f.vault.stake.hash, vaultAddress: f.address, inputs: [funding.utxos[0]] });
  deregister = operationTx({ stakeHash: f.vault.stake.hash, vaultAddress: f.address, inputs: [register.utxos[0], funding.utxos[1]], burn: true });
  // A registration naming another credential, paid from this vault: not this vault's event.
  foreign = operationTx({ stakeHash: 'cd'.repeat(28), vaultAddress: f.address, inputs: [register.utxos[1]] });
});

describe('the History list', () => {
  it('shows a policy event at zero value: the label, the DUST address shortened, a copy of it in full', () => {
    const [plain, registered, deregistered] = historyEntries(3);
    const policyEvents = new Map<string, DustPolicyEvent>([
      [registered.txHash, { kind: 'dust_registered', txId: registered.txHash, dustAddress: DUST_ADDRESS }],
      [deregistered.txHash, { kind: 'dust_deregistered', txId: deregistered.txHash, dustAddress: DUST_ADDRESS }],
    ]);
    const wrapper = mount(VaultHistoryList, {
      props: { state: 'ready', entries: [plain, registered, deregistered], more: false, loadingMore: false, network: 'preprod', policyEvents },
      global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
    });
    const rows = wrapper.findAll('[data-test="vault-history-row"]');
    expect(rows).toHaveLength(3);
    expect(rows[0].find('[data-test="vault-history-policy-event"]').exists()).toBe(false);
    const events = rows.slice(1).map(row => row.get('[data-test="vault-history-policy-event"]'));
    expect(events[0].text()).toContain('gerovault.detail.history.policyEvent');
    expect(events[0].text()).toContain('gerovault.detail.history.dustRegistered');
    expect(events[1].text()).toContain('gerovault.detail.history.dustDeregistered');
    const address = events[0].get('[data-test="vault-history-dust-address"]');
    expect(address.text()).not.toBe(DUST_ADDRESS);
    expect(address.text().startsWith(DUST_ADDRESS.slice(0, 18))).toBe(true);
    expect(address.text().endsWith(DUST_ADDRESS.slice(-8))).toBe(true);
    expect(address.attributes('title')).toBe(DUST_ADDRESS);
    expect(address.attributes('aria-hidden')).toBe('true');
    expect(events[0].get('.g-sr-only').text()).toBe(DUST_ADDRESS);
    expect(events[0].getComponent(CopyButton).props('value')).toBe(DUST_ADDRESS);
    // No amount on the event: it moves no value of its own.
    expect(events[0].text()).not.toMatch(/ADA|lovelace/);
    // Each row still names its transaction.
    expect(rows[1].text()).toContain(registered.txHash.slice(0, 4));
  });

  it('shows plain rows without the prop, as before', () => {
    const wrapper = mount(VaultHistoryList, {
      props: { state: 'ready', entries: historyEntries(2), more: false, loadingMore: false, network: 'preprod' },
      global: { plugins: [createTestVuetify()], config: { globalProperties: mockGlobalProperties({ $t }) } },
    });
    expect(wrapper.findAll('[data-test="vault-history-row"]')).toHaveLength(2);
    expect(wrapper.find('[data-test="vault-history-policy-event"]').exists()).toBe(false);
  });
});

describe('the History tab', () => {
  async function mountHistory(txs: readonly FundingTx[], history: VaultHistoryEntry[], tab: 'history' | 'policy' = 'history') {
    const blank = { render: () => null };
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{
        path: '/vaults',
        children: [
          { path: '', name: GEROVAULT_OVERVIEW_ROUTE, component: blank },
          { path: 'create', name: GEROVAULT_CREATE_ROUTE, component: blank },
          {
            path: ':vaultId',
            component: GerovaultVault,
            children: [
              { path: '', name: GEROVAULT_VAULT_ROUTE, component: blank },
              ...GEROVAULT_TABS.map(tab => ({ path: tab, name: GEROVAULT_TAB_ROUTES[tab], component: GerovaultTabPanel })),
            ],
          },
          { path: ':vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: blank },
        ],
      }],
    });
    const reader = mockReader({ history, txCbor: new Map(txs.map(tx => [tx.id, tx.cbor])) });
    await router.push(`/vaults/${f.id}/${tab}`);
    await router.isReady();
    const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
      attachTo: document.body,
      global: {
        plugins: [createTestVuetify(), router],
        config: { globalProperties: mockGlobalProperties({ $t }) },
        provide: {
          [GEROVAULT_STORE as symbol]: memoryStore([f.record]),
          [GEROVAULT_WALLET as symbol]: () => ({ walletId: 7, network: 'preprod' }),
          [GEROVAULT_CHAIN_READER as symbol]: () => reader,
        },
      },
    });
    await flushPromises();
    await flushPromises();
    return { wrapper, router, reader };
  }

  it('reads the registration and the deregistration of this vault\'s stake credential from the transactions', async () => {
    const history = [entry(deregister.id, 0), entry(foreign.id, 1), entry(register.id, 2), entry(funding.id, 3)];
    const { wrapper, reader } = await mountHistory([funding, register, deregister, foreign], history);
    const rows = wrapper.findAll('[data-test="vault-history-row"]');
    expect(rows).toHaveLength(4);
    const eventOf = (i: number) => rows[i].find('[data-test="vault-history-policy-event"]');
    expect(eventOf(0).text()).toContain('gerovault.detail.history.dustDeregistered');
    expect(eventOf(1).exists()).toBe(false);
    expect(eventOf(2).text()).toContain('gerovault.detail.history.dustRegistered');
    expect(eventOf(3).exists()).toBe(false);
    expect(eventOf(2).get('[data-test="vault-history-dust-address"]').attributes('title')).toBe(DUST_ADDRESS);
    // The page's transactions in one read first; then only the candidates' inputs.
    expect(vi.mocked(reader.txCbor).mock.calls[0][0]).toEqual(history.map(h => h.txHash));
  });

  it('reads no transaction while another tab is open, and none again when History comes back', async () => {
    const { router, reader, wrapper } = await mountHistory([funding, register], [entry(register.id, 0)], 'policy');
    expect(reader.txCbor).not.toHaveBeenCalled();
    await router.push(`/vaults/${f.id}/history`);
    await flushPromises();
    expect(wrapper.find('[data-test="vault-history-policy-event"]').exists()).toBe(true);
    const calls = vi.mocked(reader.txCbor).mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    await router.push(`/vaults/${f.id}/policy`);
    await flushPromises();
    await router.push(`/vaults/${f.id}/history`);
    await flushPromises();
    expect(vi.mocked(reader.txCbor).mock.calls.length).toBe(calls);
    expect(wrapper.find('[data-test="vault-history-policy-event"]').exists()).toBe(true);
  });
});
