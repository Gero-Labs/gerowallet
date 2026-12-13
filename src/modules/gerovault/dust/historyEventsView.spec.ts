// The DUST registration and deregistration as policy events in a vault's History: the list's
// rendering of an event, and the History tab reading events from the transactions themselves for
// the vault fixture's own stake credential.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, effectScope, h, shallowRef } from 'vue';
import { createMemoryHistory, createRouter, RouterView } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16, Hash32ByteBase16 } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import CopyButton from '@/shared/components/CopyButton.vue';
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
import { memoryStore, mockReader, vaultFixture, type VaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';
import { fundingTransaction, lovelaceOutput, type FundingTx } from '@/modules/gerovault/spend/__fixtures__/testVault';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import { dustAddressOf, encodeScriptMappingDatum, mappingValidatorFor } from './mappingValidator';
import * as proofs from '@/shared/utils/provenInputs';
import * as policyEvents from './historyEvents';
import { useVaultLedger } from '../history/useVaultLedger';
import { exportRows, geroCsv, geroJson, koinlyCsv } from '../history/ledgerExport';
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
    expect(rows[0].get('[data-test="vault-history-title"]').text()).toContain('DUST generation deregistered from');
    expect(eventOf(1).exists()).toBe(false);
    expect(rows[2].get('[data-test="vault-history-title"]').text()).toContain('DUST generation registered to');
    expect(eventOf(3).exists()).toBe(false);
    expect(eventOf(2).text()).toContain('gerovault.detail.history.policyEvent');
    expect(rows[2].get('[data-test="vault-history-dust-address"]').attributes('title')).toBe(DUST_ADDRESS);
    const address = rows[2].get('[data-test="vault-history-dust-address"]');
    expect(address.text()).toBe(DUST_ADDRESS.slice(0, 18) + '…' + DUST_ADDRESS.slice(-8));
    await rows[2].get('[data-test="vault-history-toggle"]').trigger('click');
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.get('.vault-history__dust').getComponent(CopyButton).props('value')).toBe(DUST_ADDRESS));
    // The page and the ledger share the same batched read.
    expect(vi.mocked(reader.txCbor).mock.calls[0][0]).toEqual(history.map(h => h.txHash));
  });

  it('shares the ledger cache across tabs and reads nothing again when History comes back', async () => {
    const { router, reader, wrapper } = await mountHistory([funding, register], [entry(register.id, 0)], 'policy');
    const initial = vi.mocked(reader.txCbor).mock.calls.length;
    await router.push(`/vaults/${f.id}/history`);
    await flushPromises();
    expect(wrapper.find('[data-test="vault-history-policy-event"]').exists()).toBe(true);
    const calls = vi.mocked(reader.txCbor).mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBe(initial);
    await router.push(`/vaults/${f.id}/policy`);
    await flushPromises();
    await router.push(`/vaults/${f.id}/history`);
    await flushPromises();
    expect(vi.mocked(reader.txCbor).mock.calls.length).toBe(calls);
    expect(wrapper.find('[data-test="vault-history-policy-event"]').exists()).toBe(true);
  });
});

it('exports verified policy events without treating the mapping token or locked ADA as payments', async () => {
  const scope = effectScope();
  const history = [entry(deregister.id, 0), entry(register.id, 1)];
  const reader = mockReader({ history, txCbor: new Map([funding, register, deregister].map(tx => [tx.id, tx.cbor])) });
  try {
    const ledger = scope.run(() => useVaultLedger(shallowRef(history), shallowRef(reader), shallowRef({
      vaultAddress: f.address, dustVault: { network: 'preprod', stakeScriptHash: f.vault.stake.hash },
    })))!;
    await flushPromises();
    const options = { memos: false, approvers: false };
    const rows = exportRows(history, ledger.entries.value, new Map(), 4_000_100, options, name => name);
    expect(rows.map(r => r.dustEvent?.kind)).toEqual(['dust_deregistered', 'dust_registered']);
    const csv = geroCsv(rows, f.id, options);
    const json = JSON.parse(geroJson(rows, { vaultId: f.id, network: 'preprod', tipHeight: 4_000_100, exportedAt: 1_800_000_000_000 }, options));
    const tax = koinlyCsv(rows, options, () => '');
    expect(csv).toContain('policy_event,dust_address,mapping_ada');
    expect(csv.trim().split('\r\n')).toHaveLength(3);
    expect(tax.trim().split('\r\n')).toHaveLength(3);
    for (const row of rows) {
      expect(row).toMatchObject({ reconciled: true, kind: 'moved', feeLovelace: FEE, lovelaceIn: 0n, lovelaceOut: 0n, tokensIn: [], tokensOut: [] });
      expect(csv).toContain([row.dustEvent!.kind, DUST_ADDRESS, '1.35334'].join(','));
      expect(json.rows).toContainEqual(expect.objectContaining({
        txHash: row.txHash, category: 'policy', policyEvent: row.dustEvent!.kind, dustAddress: DUST_ADDRESS, mappingLovelace: String(LOCKED),
      }));
    }
    expect(tax).toContain('DUST registered ' + DUST_ADDRESS);
    expect(tax).toContain('DUST deregistered ' + DUST_ADDRESS);
    expect(tax.match(/,cost,/g)).toHaveLength(2);
    expect(tax).not.toContain(validator.scriptHash);
    expect(tax).not.toContain('1.35334');
  } finally {
    scope.stop();
  }
});

it.each(['missing', 'failed'])('preserves ordinary ledger amounts and retries a %s policy read', async failure => {
  const history = shallowRef([entry(register.id, 0), entry(foreign.id, 1)]);
  const reader = mockReader({ history: history.value, txCbor: new Map([funding, register, foreign].map(tx => [tx.id, tx.cbor])) });
  const scope = effectScope();
  const readEvents = vi.spyOn(policyEvents, 'readDustPolicyEvents');
  if (failure === 'failed') readEvents.mockRejectedValueOnce(new Error('Unavailable'));
  else readEvents.mockResolvedValueOnce(new Map([[foreign.id, null]]));
  try {
    const ledger = scope.run(() => useVaultLedger(history, shallowRef(reader), shallowRef({
      vaultAddress: f.address, dustVault: { network: 'preprod', stakeScriptHash: f.vault.stake.hash },
    })))!;
    await flushPromises();
    expect(ledger.entries.value.get(register.id)?.fee).toBe(FEE);
    expect(ledger.entries.value.get(register.id)?.dustEvent).toBeUndefined();
    expect(ledger.entries.value.get(foreign.id)?.amount?.lovelace).toBe(LOCKED);
    history.value = [...history.value];
    await flushPromises();
    expect(ledger.entries.value.get(register.id)?.dustEvent?.kind).toBe('dust_registered');
    expect(ledger.entries.value.get(foreign.id)?.amount?.lovelace).toBe(LOCKED);
    if (failure === 'missing') expect(readEvents.mock.calls[1][0]).toEqual([register.id]);
  } finally {
    readEvents.mockRestore();
    scope.stop();
  }
});

it('keeps independently verified policy events and other rows when input proof processing throws', async () => {
  const history = shallowRef([entry(register.id, 0), entry(foreign.id, 1)]);
  const reader = mockReader({ history: history.value, txCbor: new Map([funding, register, foreign].map(tx => [tx.id, tx.cbor])) });
  const scope = effectScope();
  const original = proofs.proveOutputs;
  const prove = vi.spyOn(proofs, 'proveOutputs');
  const failedRef = funding.id + '#0';
  prove.mockImplementation(async (refs, sources) => {
    const wanted = [...refs];
    if (wanted.includes(failedRef)) throw new Error('Cannot decode an input');
    return original(wanted, sources);
  });
  try {
    const ledger = scope.run(() => useVaultLedger(history, shallowRef(reader), shallowRef({
      vaultAddress: f.address, dustVault: { network: 'preprod', stakeScriptHash: f.vault.stake.hash },
    })))!;
    await flushPromises();
    expect(ledger.entries.value.get(register.id)).toMatchObject({ kind: 'unknown', dustEvent: { kind: 'dust_registered' } });
    expect(ledger.entries.value.get(foreign.id)?.amount?.lovelace).toBe(LOCKED);
    const rows = exportRows(history.value, ledger.entries.value, new Map(), 4_000_100, { memos: false, approvers: false }, name => name);
    expect(rows.map(r => r.reconciled)).toEqual([false, true]);
    prove.mockImplementation(original);
    history.value = [...history.value];
    await flushPromises();
    expect(ledger.entries.value.get(register.id)).toMatchObject({ kind: 'moved', fee: FEE, dustEvent: { kind: 'dust_registered' } });
    expect(ledger.entries.value.get(foreign.id)?.amount?.lovelace).toBe(LOCKED);
  } finally {
    prove.mockRestore();
    scope.stop();
  }
});

it('uses cached parents during an outage and retries only the incomplete transaction', async () => {
  const history = shallowRef([entry(register.id, 0), entry(foreign.id, 1)]);
  const reader = mockReader({ history: history.value });
  const read = vi.mocked(reader.txCbor);
  read.mockResolvedValueOnce(new Map([[register.id, register.cbor], [foreign.id, foreign.cbor]]))
    .mockRejectedValue(new Error('Parent unavailable'));
  const scope = effectScope();
  try {
    const ledger = scope.run(() => useVaultLedger(history, shallowRef(reader), shallowRef({
      vaultAddress: f.address, dustVault: { network: 'preprod', stakeScriptHash: f.vault.stake.hash },
    })))!;
    await flushPromises();
    expect(ledger.entries.value.get(register.id)?.kind).toBe('unknown');
    expect(ledger.entries.value.get(foreign.id)?.amount?.lovelace).toBe(LOCKED);
    read.mockClear().mockResolvedValue(new Map([[register.id, register.cbor], [funding.id, funding.cbor]]));
    history.value = [...history.value];
    await flushPromises();
    expect(read).toHaveBeenCalledExactlyOnceWith([register.id]);
    expect(ledger.entries.value.get(register.id)?.dustEvent?.kind).toBe('dust_registered');
    expect(ledger.entries.value.get(foreign.id)?.amount?.lovelace).toBe(LOCKED);
  } finally {
    scope.stop();
  }
});
