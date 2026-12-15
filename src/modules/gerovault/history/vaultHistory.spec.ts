// The vault's History as a ledger: what each transaction did, worked out on this device from the
// transaction itself and the transactions that created its inputs; the words of a row for each
// direction; the names of the vault and of this wallet as counterparties; the link to the proposal a
// transaction came from; the details of a row; the Last activity tile; "Your sync" as an icon; and a
// vault header whose controls stay where they are when Details turns on.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, nextTick, ref } from 'vue';
import { createMemoryHistory, createRouter, RouterView, type RouteLocationNormalized } from 'vue-router';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { messageData } from '@/shared/utils/cip20Cbor';
import { createTestVuetify } from '@test/helpers/vuetify';
import { mockGlobalProperties } from '@test/helpers/globalProperties';
import { I18nTStub } from '@test/helpers/i18nT';
import { formatLovelaceAsAda2 } from '@/shared/utils/format';
import { outputRef, type OutputRef } from '@/shared/utils/provenInputs';
import { displayLabel } from '@/shared/gerovault';
import { walletStore } from '@/stores/walletStore';
import type { VaultChainReader, VaultHistoryEntry } from '@/modules/gerovault/contracts';
import GerovaultVault from '@/modules/gerovault/views/GerovaultVault.vue';
import GerovaultTabPanel from '@/modules/gerovault/views/GerovaultTabPanel.vue';
import { GEROVAULT_OVERVIEW_ROUTE, GEROVAULT_PROPOSAL_ROUTE, GEROVAULT_SPEND_ROUTE, GEROVAULT_TAB_ROUTES, GEROVAULT_TABS, GEROVAULT_VAULT_ROUTE } from '@/modules/gerovault/gerovaultRoutes';
import { GEROVAULT_CHAIN_READER, GEROVAULT_CHAIN_TICK, GEROVAULT_STORE, GEROVAULT_WALLET } from '@/modules/gerovault/detail/context';
import { memoryStore, vaultFixture, type VaultFixture } from '@/modules/gerovault/detail/__fixtures__/vaultFixtures';
import VaultHistoryList from '@/modules/gerovault/detail/components/VaultHistoryList.vue';
import TxFlowDiagram from '@/shared/components/TxFlowDiagram.vue';
import VaultLastActivityTile from '@/modules/gerovault/detail/components/VaultLastActivityTile.vue';
import VaultSyncIcon from '@/modules/gerovault/detail/components/VaultSyncIcon.vue';
import { GEROVAULT_PROPOSAL_CLIENT } from '@/modules/gerovault/proposals/proposalClient';
import { shortAddress } from '@/modules/gerovault/proposals/proposalDisplay';
import { payeeAddress } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { agoLine, historyRow, lastActivity, lastActivityText, type HistoryProposal } from './historyDisplay';
import { inputRefsOf, ledgerEntry, stakeKeyHashOf, sumValues, type LedgerEntry } from './ledger';

enableAutoUnmount(afterEach);

// Token names and pictures are a network lookup; the rows fall back to the name in the unit itself.
vi.mock('@/modules/gerovault/assets/vaultAssetMeta', async () => {
  const { ref } = await import('vue');
  return { useVaultAssetMeta: () => ({ meta: ref(new Map()), resolving: ref(false) }) };
});

/** Keys, with their parameters, so a test can see what a string was given. */
const $t = (key: string, params?: Record<string, unknown>): string => (params ? `${key} ${JSON.stringify(params)}` : key);
const global = () => ({ plugins: [createTestVuetify()], components: { 'i18n-t': I18nTStub }, config: { globalProperties: mockGlobalProperties({ $t }) } });

const OWN_STAKE = 'c3'.repeat(28);
const POLICY = 'ab'.repeat(28);
const GERO = Cardano.AssetId(`${POLICY}4745524f`);

/** A base address of the open wallet's own account (its stake key), with any payment key. */
function ownAddress(byte = 'd4'): string {
  return Cardano.BaseAddress.fromCredentials(
    Cardano.NetworkId.Testnet,
    { type: Cardano.CredentialType.KeyHash, hash: byte.repeat(28) as unknown as Cardano.Credential['hash'] },
    { type: Cardano.CredentialType.KeyHash, hash: OWN_STAKE as unknown as Cardano.Credential['hash'] },
  ).toAddress().toBech32();
}

interface Built { id: string; cbor: string; outputs: Cardano.TxOut[] }
const out = (address: string, coins: bigint, assets?: Map<Cardano.AssetId, bigint>): Cardano.TxOut =>
  ({ address: Cardano.PaymentAddress(address), value: { coins, ...(assets ? { assets } : {}) } });

/** A transaction spending `inputs` into `outputs`. With no inputs given, one made-up input. */
function build(outputs: Cardano.TxOut[], inputs: { txId: string; index: number }[] = [], fee = 180_000n, seed = 1): Built {
  const tx = Serialization.Transaction.fromCore({
    id: Cardano.TransactionId('0'.repeat(64)),
    body: {
      inputs: (inputs.length > 0 ? inputs : [{ txId: seed.toString(16).padStart(64, 'e'), index: 0 }]).map(i => ({ txId: Cardano.TransactionId(i.txId), index: i.index })),
      outputs,
      fee,
    },
    witness: { signatures: new Map() },
  });
  return { id: String(tx.getId()), cbor: tx.toCbor(), outputs };
}
const provenFrom = (...sources: Built[]): Map<OutputRef, Cardano.TxOut> =>
  new Map(sources.flatMap(s => s.outputs.map((o, index) => [outputRef({ txId: s.id, index }), o] as [OutputRef, Cardano.TxOut])));

/** The translator of the pure tests: English, as the wallet writes it. */
const WORDS: Record<string, string> = {
  'transactions.received': 'Received',
  'transactions.sent': 'Sent',
  'gerovault.history.category.incoming': 'incoming',
  'gerovault.history.category.outgoing': 'outgoing',
  'gerovault.history.category.internal': 'internal',
  'gerovault.history.category.income': 'income',
  'gerovault.history.category.policy': 'policy',
  'gerovault.history.title.received': 'Deposit',
  'gerovault.history.title.sent': 'Payment',
  'gerovault.history.title.moved': 'Moved within the vault',
  'gerovault.history.title.unknown': 'Transaction',
  'gerovault.proposals.row.reading': 'Reading the transaction',
  'notify.inbox.justNow': 'now',
};
const t = (key: string, v: Record<string, unknown> = {}): string => {
  if (key === 'gerovault.spend.ada') return `${String(v['amount'])} ADA`;
  if (key === 'gerovault.history.assets') return `+${String(v['count'])} assets`;
  if (key === 'gerovault.history.ago') return `${String(v['time'])} ago`;
  if (key === 'gerovault.history.last.received') return `Received ${String(v['amount'])}`;
  if (key === 'gerovault.history.last.sent') return `Sent ${String(v['amount'])}`;
  if (key === 'gerovault.proposals.row.more') return `and ${String(v['count'])} more`;
  if (key === 'gerovault.time.hours') return `${String(v['n'])}h`;
  if (key === 'gerovault.time.minutes') return `${String(v['n'])}m`;
  if (key === 'gerovault.time.days') return `${String(v['n'])}d`;
  return WORDS[key] ?? key;
};

let f: VaultFixture;
let VAULT: string;
let deposit: Built;      // this wallet pays 1,000 ADA and 250 GERO into the vault
let funding: Built;      // where this wallet's own money came from
let payment: Built;      // the vault pays 200.5 ADA to a payee and 30 ADA to a second one, change back
let consolidate: Built;  // the vault spends two of its own outputs into one
let entries: Record<'deposit' | 'payment' | 'consolidate', LedgerEntry>;
const context = () => ({ vaultAddress: VAULT, ownStakeKeyHash: OWN_STAKE });
const names = () => ({ vault: displayLabel('Treasury'), wallet: 'Main wallet' });

beforeAll(async () => {
  f = await vaultFixture();
  VAULT = f.address;
  funding = build([out(ownAddress(), 2_000_000_000n, new Map([[GERO, 250n]]))], [], 170_000n, 2);
  deposit = build(
    [out(VAULT, 1_000_000_000n, new Map([[GERO, 250n]])), out(ownAddress('d5'), 999_800_000n)],
    [{ txId: funding.id, index: 0 }],
    200_000n,
  );
  payment = build(
    [out(payeeAddress('a1'), 200_500_000n), out(payeeAddress('b2'), 30_000_000n), out(VAULT, 769_319_000n, new Map([[GERO, 250n]]))],
    [{ txId: deposit.id, index: 0 }],
    181_000n,
  );
  consolidate = build([out(VAULT, 769_100_000n, new Map([[GERO, 250n]]))], [{ txId: payment.id, index: 2 }], 219_000n);
  entries = {
    deposit: ledgerEntry(deposit.cbor, deposit.id, provenFrom(funding), context()) as LedgerEntry,
    payment: ledgerEntry(payment.cbor, payment.id, provenFrom(deposit), context()) as LedgerEntry,
    consolidate: ledgerEntry(consolidate.cbor, consolidate.id, provenFrom(payment), context()) as LedgerEntry,
  };
});

beforeEach(() => {
  localStorage.clear();
});

describe('what a transaction did to the vault', () => {
  it('shows a deposit message only when its bytes match the hash in the transaction', () => {
    const tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(deposit.cbor)).toCore();
    tx.auxiliaryData = messageData(['Funding', 'December']);
    tx.body.auxiliaryDataHash = Cardano.computeAuxiliaryDataHash(tx.auxiliaryData);
    const original = Serialization.Transaction.fromCore(tx);
    const read = (cbor: string) => ledgerEntry(cbor, original.getId(), provenFrom(funding), context());
    expect(read(original.toCbor())).toMatchObject({ kind: 'received', publicMessage: ['Funding', 'December'] });
    tx.auxiliaryData = messageData(['Different']);
    const altered = read(Serialization.Transaction.fromCore(tx).toCbor());
    expect(altered?.kind).toBe('received');
    expect(altered?.publicMessage).toBeUndefined();
  });

  it('reads a deposit: the vault spent nothing, and what arrived is the amount', () => {
    const e = entries.deposit;
    expect(e.kind).toBe('received');
    expect(e.amount).toEqual({ lovelace: 1_000_000_000n, tokens: [{ policyId: POLICY, assetNameHex: '4745524f', quantity: 250n }] });
    expect(e.counterparty).toEqual({ address: ownAddress(), party: 'wallet' });
    expect(e.feeFromVault).toBe(false);
    expect(e.left).toEqual({ lovelace: 0n, tokens: [] });
    expect(e.outputs.map(o => o.party)).toEqual(['vault', 'wallet']);
  });

  it('reads a payment: what went to others is the amount, the change is not, and the fee came from the vault', () => {
    const e = entries.payment;
    expect(e.kind).toBe('sent');
    expect(e.amount).toEqual({ lovelace: 230_500_000n, tokens: [] });
    expect(e.counterparty).toEqual({ address: payeeAddress('a1'), party: 'external' });
    expect(e.more).toBe(1);
    expect(e.fee).toBe(181_000n);
    expect(e.feeFromVault).toBe(true);
    expect(e.left.lovelace).toBe(1_000_000_000n);
    expect(e.arrived.lovelace).toBe(769_319_000n);
    // What left, what arrived, what was paid and the fee add up.
    expect(e.left.lovelace - e.arrived.lovelace).toBe((e.amount?.lovelace ?? 0n) + e.fee);
  });

  it('reads a transaction that pays nobody else as moved: only the fee left', () => {
    const e = entries.consolidate;
    expect(e.kind).toBe('moved');
    expect(e.amount).toEqual({ lovelace: 0n, tokens: [] });
    expect(e.counterparty).toEqual({ address: VAULT, party: 'vault' });
    expect(e.left.lovelace - e.arrived.lovelace).toBe(219_000n);
  });

  it('says nothing about who paid when an input cannot be proven', () => {
    const e = ledgerEntry(deposit.cbor, deposit.id, new Map(), context()) as LedgerEntry;
    expect(e.kind).toBe('unknown');
    expect(e.amount).toBeUndefined();
    expect(e.counterparty).toBeUndefined();
    expect(e.inputs).toEqual([{ txId: funding.id, index: 0 }]);
    // Its outputs are its own bytes, so they are still shown.
    expect(e.arrived.lovelace).toBe(1_000_000_000n);
  });

  it('reads nothing from bytes that are not the transaction asked for', () => {
    expect(ledgerEntry(deposit.cbor, payment.id, new Map(), context())).toBeUndefined();
    expect(ledgerEntry('00', deposit.id, new Map(), context())).toBeUndefined();
    expect(inputRefsOf(deposit.cbor, payment.id)).toBeUndefined();
    expect(inputRefsOf(payment.cbor, payment.id)).toEqual([`${deposit.id}#0`]);
  });

  it('takes an address for this wallet by its stake key, never by a look-alike', () => {
    expect(stakeKeyHashOf(ownAddress('99'))).toBe(OWN_STAKE);
    expect(stakeKeyHashOf(payeeAddress())).toBeUndefined();
    expect(stakeKeyHashOf('not an address')).toBeUndefined();
    // Without the wallet's stake key nothing is "this wallet".
    const e = ledgerEntry(deposit.cbor, deposit.id, provenFrom(funding), { vaultAddress: VAULT }) as LedgerEntry;
    expect(e.counterparty?.party).toBe('external');
  });

  it('adds values up token by token', () => {
    const a = { lovelace: 5n, tokens: [{ policyId: 'p', assetNameHex: 'a', quantity: 1n }] };
    const b = { lovelace: 7n, tokens: [{ policyId: 'p', assetNameHex: 'a', quantity: 2n }, { policyId: 'q', assetNameHex: '', quantity: 9n }] };
    expect(sumValues([a, b])).toEqual({ lovelace: 12n, tokens: [{ policyId: 'p', assetNameHex: 'a', quantity: 3n }, { policyId: 'q', assetNameHex: '', quantity: 9n }] });
  });
});

describe('ADA with two decimals', () => {
  it('cuts to two decimals, groups thousands, and never rounds up', () => {
    expect(formatLovelaceAsAda2(1_000_000_000n)).toBe('1,000.00');
    expect(formatLovelaceAsAda2(200_500_000n)).toBe('200.50');
    expect(formatLovelaceAsAda2(1_999_999n)).toBe('1.99');
    expect(formatLovelaceAsAda2(0n)).toBe('0.00');
    expect(formatLovelaceAsAda2(9_999n)).toBe('0.00');
    expect(formatLovelaceAsAda2(184_220_510_000n)).toBe('184,220.51');
    expect(formatLovelaceAsAda2(-12_500_000_000n)).toBe('-12,500.00');
    expect(formatLovelaceAsAda2(-1n)).toBe('0.00');
  });
});

describe('the words of a row', () => {
  const item = (b: Built): VaultHistoryEntry => ({ txHash: b.id, blockHeight: 4_000_000, blockTime: 1_800_000_000 });

  it('says incoming, the signed amount, the tokens with it, and this wallet by its name', () => {
    expect(historyRow(item(deposit), entries.deposit, false, undefined, names(), t)).toEqual({
      txHash: deposit.id,
      kind: 'received',
      title: 'Deposit',
      category: 'incoming',
      kindText: 'incoming',
      tone: 'success',
      amountText: '+1,000.00 ADA',
      assetsText: '+1 assets',
      counterparty: 'Main wallet',
    });
  });

  it('says outgoing, a minus, the first payee shortened, and how many more', () => {
    const row = historyRow(item(payment), entries.payment, false, undefined, names(), t);
    expect(row).toMatchObject({ kind: 'sent', title: 'Payment', category: 'outgoing', kindText: 'outgoing', tone: 'error', amountText: '−230.50 ADA', assetsText: '' });
    expect(row.counterparty).toBe(`${shortAddress(payeeAddress('a1'))} and 1 more`);
    expect(row.counterparty).not.toContain(payeeAddress('a1'));
  });

  it('says internal, no sign, and the vault by its own name', () => {
    expect(historyRow(item(consolidate), entries.consolidate, false, undefined, names(), t)).toMatchObject({
      kind: 'moved', title: 'Moved within the vault', category: 'internal', kindText: 'internal', tone: 'neutral', amountText: '0.00 ADA', counterparty: displayLabel('Treasury'),
    });
  });

  it('names a transaction that came from a proposal by the proposal\'s note, and carries the link', () => {
    const proposal: HistoryProposal = { proposalId: 'ab'.repeat(16), memo: 'December rent', signed: [] };
    const row = historyRow(item(payment), entries.payment, false, proposal, names(), t);
    expect(row.title).toBe(displayLabel('December rent'));
    expect(row.proposalId).toBe('ab'.repeat(16));
    // A proposal without a note keeps the plain wording, and still links.
    expect(historyRow(item(payment), entries.payment, false, { ...proposal, memo: '' }, names(), t)).toMatchObject({ title: 'Payment', proposalId: 'ab'.repeat(16) });
  });

  it('shows no amount, direction or counterparty for a transaction it has not read, and never a made-up one', () => {
    const blank = { kindText: '', amountText: '', assetsText: '', counterparty: '', tone: 'neutral' };
    expect(historyRow(item(deposit), undefined, true, undefined, names(), t)).toMatchObject({ kind: 'reading', title: 'Reading the transaction', ...blank });
    expect(historyRow(item(deposit), undefined, false, undefined, names(), t)).toMatchObject({ kind: 'unread', title: 'Transaction', ...blank });
    const unknown = ledgerEntry(deposit.cbor, deposit.id, new Map(), context());
    expect(historyRow(item(deposit), unknown, false, undefined, names(), t)).toMatchObject({ kind: 'unknown', title: 'Transaction', ...blank });
  });

  it('writes the last activity in one line, and how long ago', () => {
    expect(lastActivityText(entries.deposit, t)).toBe('Received 1,000.00 ADA');
    expect(lastActivityText(entries.payment, t)).toBe('Sent 230.50 ADA');
    expect(lastActivityText(entries.consolidate, t)).toBe('Moved within the vault');
    const NOW = 1_800_000_000_000;
    expect(agoLine(NOW / 1000 - 2 * 3600, NOW, t)).toBe('2h ago');
    expect(agoLine(NOW / 1000 - 20, NOW, t)).toBe('now');
    expect(agoLine(null, NOW, t)).toBe('');
  });

  it('takes the newest transaction as the last activity only once it is read', () => {
    const history = [item(payment), item(deposit)];
    expect(lastActivity(history, new Map([[payment.id, entries.payment]]))?.entry).toBe(entries.payment);
    // The newest one is not read yet: nothing is shown, not the one before it.
    expect(lastActivity(history, new Map([[deposit.id, entries.deposit]]))).toBeUndefined();
    expect(lastActivity(history, new Map([[payment.id, ledgerEntry(payment.cbor, payment.id, new Map(), context()) as LedgerEntry]]))).toBeUndefined();
    expect(lastActivity([], new Map())).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// Views

const blank = { render: () => null };
const NOW = 1_800_000_600_000;

function historyOf(...built: Built[]): VaultHistoryEntry[] {
  return built.map((b, i) => ({ txHash: b.id, blockHeight: 4_000_000 - i, blockTime: 1_800_000_000 - i * 3600 }));
}

function listRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: blank },
      { path: '/vaults/:vaultId/history', name: GEROVAULT_TAB_ROUTES.history, component: blank },
      { path: '/vaults/:vaultId/proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: blank },
    ],
  });
}

describe('the History list', () => {
  const PROPOSAL = 'cd'.repeat(16);
  async function mountList(open: string | null = null, extra: Record<string, unknown> = {}) {
    const router = listRouter();
    await router.push('/');
    await router.isReady();
    const wrapper = mount(VaultHistoryList, {
      props: {
        state: 'ready',
        entries: historyOf(consolidate, payment, deposit),
        more: false,
        loadingMore: false,
        network: 'preprod',
        vaultId: f.id,
        ledger: new Map([[payment.id, entries.payment], [deposit.id, entries.deposit], [consolidate.id, entries.consolidate]]),
        proposals: new Map<string, HistoryProposal>([[payment.id, { proposalId: PROPOSAL, memo: 'December rent', signed: ['k1', 'k2'] }]]),
        names: names(),
        ownerName: (c: string) => ({ k1: 'Adam (you)', k2: 'Dana' })[c] ?? c,
        ownerCount: 3,
        open,
        now: () => NOW,
        ...extra,
      },
      global: { ...global(), plugins: [createTestVuetify(), router] },
    });
    await flushPromises();
    return wrapper;
  }
  type List = Awaited<ReturnType<typeof mountList>>;
  const row = (wrapper: List, b: Built) => wrapper.get(`[data-test="vault-history-row"][data-tx="${b.id}"]`);
  const tile = (wrapper: List, id: string) => wrapper.get(`[data-test="vault-history-sum-${id}"]`).text();

  it('has the toolbar: what this device checked, the filters, and a status only on a row still being received (GV-34)', async () => {
    const tip = historyOf(consolidate, payment, deposit)[0].blockHeight as number;
    const wrapper = await mountList(null, { tipHeight: tip + 5 });
    expect(wrapper.get('[data-test="vault-history-reconciled"]').text()).toBe('All 3 transactions checked on this device');
    // The newest is 6 blocks deep, so still being received; the others are 7 and 8 deep.
    expect(row(wrapper, consolidate).get('[data-test="vault-history-status"]').text()).toBe('gerovault.history.receiving {"depth":6,"total":15}');
    expect(wrapper.findAll('[data-test="vault-history-status"]')).toHaveLength(3);
    // Settled is the default and says nothing; nothing is "unpriced".
    await wrapper.setProps({ tipHeight: tip + 13 });
    expect(wrapper.findAll('[data-test="vault-history-status"]')).toHaveLength(1);
    expect(row(wrapper, consolidate).find('[data-test="vault-history-status"]').exists()).toBe(true);
    expect(row(wrapper, deposit).find('[data-test="vault-history-status"]').exists()).toBe(false);
    await wrapper.setProps({ tipHeight: null });
    expect(wrapper.find('[data-test="vault-history-status"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('unpriced');
    expect(wrapper.find('[data-test="vault-history-fiat"]').exists()).toBe(false);

    await wrapper.get('[data-test="vault-history-filter-money"]').trigger('click');
    expect(wrapper.findAll('[data-test="vault-history-row"]')).toHaveLength(3);
    await wrapper.get('[data-test="vault-history-filter-policy"]').trigger('click');
    expect(wrapper.findAll('[data-test="vault-history-row"]')).toHaveLength(0);
    expect(wrapper.find('[data-test="vault-history-none"]').exists()).toBe(true);
    // The tiles are the month's, whatever the filter.
    expect(tile(wrapper, 'out')).toContain('−230.50 ADA');
    await wrapper.get('[data-test="vault-history-filter-all"]').trigger('click');
    expect(wrapper.findAll('[data-test="vault-history-row"]')).toHaveLength(3);
    await wrapper.get('[data-test="vault-history-export"]').trigger('click');
    expect(wrapper.emitted('export')).toHaveLength(1);
  });

  it('sums the month into four tiles from the rows read on this device', async () => {
    const wrapper = await mountList();
    expect(tile(wrapper, 'in')).toContain('+1,000.00 ADA');
    expect(tile(wrapper, 'in')).toContain('and 1 asset · 1 deposit');
    expect(tile(wrapper, 'out')).toContain('−230.50 ADA');
    expect(tile(wrapper, 'out')).toContain('1 payment');
    expect(tile(wrapper, 'out')).not.toContain('asset');
    // The payment's 0.181 and the consolidation's 0.219; the deposit's fee was not the vault's.
    expect(tile(wrapper, 'fees')).toContain('0.40 ADA');
    expect(tile(wrapper, 'fees')).toContain('2 requests');
    expect(tile(wrapper, 'rewards')).toContain('0.00 ADA');
    expect(wrapper.find('[data-test="vault-history-sum-excluded"]').exists()).toBe(false);
  });

  it('counts nothing for a row this device could not read, and says how many it left out (GV-34)', async () => {
    const wrapper = await mountList(null, { ledger: new Map([[payment.id, entries.payment]]) });
    expect(row(wrapper, deposit).get('[data-test="vault-history-icon"]').attributes('data-kind')).toBe('neutral');
    expect(wrapper.get('[data-test="vault-history-reconciled"]').text()).toBe('1 of 3 checked on this device');
    expect(tile(wrapper, 'in')).toContain('0.00 ADA');
    expect(tile(wrapper, 'in')).toContain('0 deposits');
    expect(tile(wrapper, 'fees')).toContain('1 request');
    expect(wrapper.get('[data-test="vault-history-sum-excluded"]').text()).toBe('2 transactions this device could not read are not counted.');
  });

  it('groups the rows by day, newest first, with what each day moved', async () => {
    // Local noon, so the three rows fall on two local days whatever the machine's time zone.
    const noon = new Date(2027, 0, 15, 12, 0, 0).getTime();
    const at = (hoursBefore: number): number => Math.floor(noon / 1000) - hoursBefore * 3600;
    const wrapper = await mountList(null, {
      now: () => noon,
      entries: [
        { txHash: consolidate.id, blockHeight: 4_000_000, blockTime: at(1) },
        { txHash: payment.id, blockHeight: 3_999_999, blockTime: at(2) },
        { txHash: deposit.id, blockHeight: 3_999_998, blockTime: at(26) },
      ],
    });
    const days = wrapper.findAll('[data-test="vault-history-day"]');
    expect(days.map(d => d.attributes('data-day'))).toEqual(['2027-01-15', '2027-01-14']);
    expect(days[0].get('[data-test="vault-history-day-label"]').text()).toContain('Today');
    expect(days[1].get('[data-test="vault-history-day-label"]').text()).toContain('Yesterday');
    expect(days[0].findAll('[data-test="vault-history-row"]').map(r => r.attributes('data-tx'))).toEqual([consolidate.id, payment.id]);
    expect(days[1].findAll('[data-test="vault-history-row"]').map(r => r.attributes('data-tx'))).toEqual([deposit.id]);
    expect(days[0].get('[data-test="vault-history-day-net"]').text()).toBe('−230.50 ADA');
    expect(days[1].get('[data-test="vault-history-day-net"]').text()).toBe('+1,000.00 ADA');
  });

  it('says what happened in each row, and the hash is not what a row shows', async () => {
    const wrapper = await mountList();
    const received = row(wrapper, deposit);
    expect(received.get('[data-test="vault-history-title"]').text()).toBe('Deposit');
    expect(received.get('[data-test="vault-history-icon"]').attributes('data-kind')).toBe('in');
    expect(received.get('[data-test="vault-history-amount"]').text()).toBe('+1,000.00 ADA');
    expect(received.get('[data-test="vault-history-amount"]').classes()).toContain('delta-up');
    expect(received.get('[data-test="vault-history-assets"]').text()).toContain('1');
    expect(received.get('[data-test="vault-history-party-line"]').text()).toContain('gerovault.history.from');
    expect(received.get('[data-test="vault-history-party"]').text()).toBe('Main wallet');
    expect(received.find('[data-test="vault-history-quorum"]').exists()).toBe(false);

    const sent = row(wrapper, payment);
    expect(sent.get('[data-test="vault-history-icon"]').attributes('data-kind')).toBe('out');
    expect(sent.get('[data-test="vault-history-amount"]').text()).toBe('−230.50 ADA');
    expect(sent.get('[data-test="vault-history-amount"]').classes()).toContain('delta-down');
    expect(sent.get('[data-test="vault-history-party-line"]').text()).toContain('gerovault.history.to');
    expect(sent.get('[data-test="vault-history-party"]').text()).toContain(shortAddress(payeeAddress('a1')));
    // Who signed: their initials, their names on hover, and how many of the owners.
    const quorum = sent.get('[data-test="vault-history-quorum"]');
    expect(quorum.attributes('title')).toBe('signed by Adam (you), Dana');
    expect(quorum.findAll('.vault-history__avatar').map(a => a.text())).toEqual(['AD', 'DA']);
    expect(quorum.text()).toContain('2 of 3 signed');

    // Only the fee left the vault: no amount, no other side.
    const moved = row(wrapper, consolidate);
    expect(moved.get('[data-test="vault-history-icon"]').attributes('data-kind')).toBe('neutral');
    expect(moved.get('[data-test="vault-history-amount"]').text()).toBe('gerovault.history.feeAmount {"amount":"0.21 ADA"}');
    expect(moved.get('[data-test="vault-history-no-funds"]').text()).toBe('gerovault.history.noFundsMoved');
    expect(moved.find('[data-test="vault-history-party"]').exists()).toBe(false);

    // No row shows a transaction id until it is opened.
    expect(wrapper.text()).not.toContain(deposit.id);
    expect(wrapper.find('[data-test="vault-history-details"]').exists()).toBe(false);
  });

  it('marks a policy row by what it is about, and shows its fee instead of an amount', async () => {
    const staking: LedgerEntry = { ...entries.consolidate, certificates: 1, policyAreas: ['staking'] };
    const voting: LedgerEntry = { ...entries.payment, kind: 'moved', amount: { lovelace: 0n, tokens: [] }, more: 0, votes: 1, policyAreas: ['governance'] };
    const wrapper = await mountList(null, { ledger: new Map([[consolidate.id, staking], [payment.id, voting], [deposit.id, entries.deposit]]) });
    expect(row(wrapper, consolidate).get('[data-test="vault-history-icon"]').attributes('data-kind')).toBe('policy');
    expect(row(wrapper, consolidate).findAll('[data-test="vault-history-area"]').map(a => a.text())).toEqual(['gerovault.tabs.staking']);
    expect(row(wrapper, payment).findAll('[data-test="vault-history-area"]').map(a => a.text())).toEqual(['gerovault.tabs.governance']);
    expect(row(wrapper, consolidate).get('[data-test="vault-history-amount"]').text()).toContain('gerovault.history.feeAmount');
    await wrapper.get('[data-test="vault-history-filter-policy"]').trigger('click');
    expect(wrapper.findAll('[data-test="vault-history-row"]')).toHaveLength(2);
  });

  it('titles a transaction that came from a proposal with its note, and links to the proposal from its details', async () => {
    const wrapper = await mountList(payment.id);
    const title = row(wrapper, payment).get('[data-test="vault-history-title"]');
    expect(title.text()).toBe(displayLabel('December rent'));
    const link = row(wrapper, payment).get('[data-test="vault-history-proposal-link"]');
    expect(link.text()).toBe(displayLabel('December rent'));
    expect(link.attributes('href')).toContain(`/vaults/${f.id}/proposal/${PROPOSAL}`);
    // A deposit never came from a proposal.
    await wrapper.setProps({ open: deposit.id });
    expect(row(wrapper, deposit).find('[data-test="vault-history-proposal"]').exists()).toBe(false);
  });

  it('asks to open a row when it is clicked, and to close the open one', async () => {
    const wrapper = await mountList();
    const toggle = row(wrapper, deposit).get('[data-test="vault-history-toggle"]');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    await toggle.trigger('click');
    expect(wrapper.emitted('open')?.[0]).toEqual([deposit.id]);
    await wrapper.setProps({ open: deposit.id });
    expect(row(wrapper, deposit).get('[data-test="vault-history-toggle"]').attributes('aria-expanded')).toBe('true');
    await row(wrapper, deposit).get('[data-test="vault-history-toggle"]').trigger('click');
    expect(wrapper.emitted('open')?.[1]).toEqual([null]);
  });

  it('brings the row the route names into view (the ?tx= link of the Last activity tile)', async () => {
    const seen: (string | null)[] = [];
    const real = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { seen.push(this.getAttribute('data-tx')); };
    try {
      const wrapper = await mountList(payment.id);
      await flushPromises();
      expect(seen).toContain(payment.id);
      expect(row(wrapper, payment).find('[data-test="vault-history-details"]').exists()).toBe(true);
      expect(wrapper.findAll('[data-test="vault-history-details"]')).toHaveLength(1);
    } finally {
      Element.prototype.scrollIntoView = real;
    }
  });

  it('opens a payment into the flow diagram first: the vault\'s coins in, each payee, the change and the fee out', async () => {
    const wrapper = await mountList(payment.id);
    const details = row(wrapper, payment).get('[data-test="vault-history-details"]');
    const diagram = wrapper.getComponent(TxFlowDiagram);
    const model = diagram.props('model');
    expect(model.inputs.map(n => [n.kind, n.address, n.lovelace, n.count])).toEqual([['own', VAULT, 1_000_000_000, 1]]);
    expect(model.outputs.map(n => [n.kind, n.lovelace])).toEqual([['other', 200_500_000], ['other', 30_000_000], ['own', 769_319_000], ['fee', 181_000]]);
    expect(diagram.props('labels')?.[VAULT]).toBe('This vault');
    expect(diagram.props('labels')?.[payeeAddress('a1')]).toBe(shortAddress(payeeAddress('a1')));
    expect(diagram.props('subLabels')?.[`out:own:${VAULT}`]).toBe('Change, back to the vault');
    expect(diagram.props('subLabels')?.['src:fee']).toBe('From the vault');
    // The legend names only what the diagram draws: no wallet of yours, nothing unchecked.
    expect(details.findAll('[data-test="vault-history-legend"] li').map(li => li.attributes('data-legend'))).toEqual(['vault', 'other', 'fee']);
    expect(details.get('[data-test="vault-history-flow-note"]').text()).toBe('gerovault.history.flow.note');
    // The diagram comes before the facts.
    const order = details.findAll('[data-test="vault-history-flow"], .vault-history__facts').map(el => el.classes());
    expect(order[0]).toContain('vault-history__flow');

    // By how much the vault's balance moved, and why.
    expect(details.findAll('[data-test="vault-history-change-pill"]').map(p => p.text())).toEqual(['−230.681 ADA']);
    expect(details.get('[data-test="vault-history-change-breakdown"]').text()).toBe('230.5 sent + 0.181 fee');
  });

  it('names a proposer device that prepared the payment, with its role, beside who signed (GV-111)', async () => {
    const wrapper = await mountList(payment.id, {
      proposals: new Map<string, HistoryProposal>([[payment.id, { proposalId: PROPOSAL, memo: 'Invoice 42', signed: ['k1', 'k2'], preparedBy: { label: 'Bookkeeper', standing: 'bound' } }]]),
    });
    const details = row(wrapper, payment).get('[data-test="vault-history-details"]');
    expect(details.get('[data-test="vault-history-prepared-by"]').text()).toBe(`gerovault.proposals.preparedBy ${JSON.stringify({ name: displayLabel('Bookkeeper') })}`);
    expect(details.get('[data-test="vault-history-signers"]').text()).toBe('Adam (you), Dana');
  });

  it('shows the facts of a payment: the id with copy and the explorer, when, the fee, the proposal and who signed; every output whole on request', async () => {
    const tip = historyOf(consolidate, payment, deposit)[1].blockHeight as number;
    const wrapper = await mountList(payment.id, { tipHeight: tip + 99 });
    const details = row(wrapper, payment).get('[data-test="vault-history-details"]');
    expect(details.get('[data-test="vault-history-tx"]').text().replace(/\s/g, '')).toBe(payment.id);
    expect(details.find('.vault-history__tx button').exists()).toBe(true);
    expect(details.get('[data-test="vault-history-details-time"]').text()).toContain('"height":"3,999,999"');
    // 100 blocks deep: received, and final 2,060 blocks (about 11 hours) from now.
    expect(details.get('[data-test="vault-history-settlement"]').text()).toBe('Received · final in about 11h (2,160 blocks)');
    expect(details.get('[data-test="vault-history-details-fee"]').text()).toContain('"amount":"0.181"');
    expect(details.get('[data-test="vault-history-proposal-link"]').attributes('href')).toContain(`/vaults/${f.id}/proposal/${PROPOSAL}`);
    expect(details.get('[data-test="vault-history-signers"]').text()).toBe('Adam (you), Dana');

    expect(details.find('[data-test="vault-history-exact"]').exists()).toBe(false);
    await details.get('[data-test="vault-history-exact-toggle"]').trigger('click');
    expect(details.get('[data-test="vault-history-left"]').text()).toContain('"amount":"1,000"');
    const outputs = details.findAll('[data-test="vault-history-output"]');
    expect(outputs).toHaveLength(3);
    // A payee's address is shown whole; the vault's own output is named.
    expect(outputs[0].text().replace(/\s/g, '')).toContain(payeeAddress('a1'));
    expect(outputs[0].text()).toContain('"amount":"200.5"');
    expect(outputs[2].get('[data-test="vault-history-output-name"]').text()).toBe(displayLabel('Treasury'));
    // The Details layer shows it without asking.
    await wrapper.setProps({ open: deposit.id });
    expect(wrapper.find('[data-test="vault-history-exact"]').exists()).toBe(false);
    await wrapper.setProps({ detailsVisible: true });
    expect(wrapper.find('[data-test="vault-history-exact"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="vault-history-exact-toggle"]').exists()).toBe(false);
  });

  it('draws a deposit from this wallet in the wallet\'s own colour, and says what the vault gained', async () => {
    const wrapper = await mountList(deposit.id);
    const details = row(wrapper, deposit).get('[data-test="vault-history-details"]');
    const diagram = wrapper.getComponent(TxFlowDiagram);
    expect(diagram.props('labels')?.[ownAddress()]).toBe('Main wallet');
    expect(diagram.props('accents')).toEqual({ [ownAddress()]: 'var(--g-success)', [ownAddress('d5')]: 'var(--g-success)' });
    expect(details.findAll('[data-test="vault-history-legend"] li').map(li => li.attributes('data-legend'))).toEqual(['vault', 'other', 'wallet', 'fee']);
    expect(details.findAll('[data-test="vault-history-change-pill"]').map(p => p.text())).toEqual(['+1,000 ADA', '+250 GERO']);
    expect(details.find('[data-test="vault-history-change-breakdown"]').exists()).toBe(false);
    expect(details.find('[data-test="vault-history-proposal"]').exists()).toBe(false);

    await details.get('[data-test="vault-history-exact-toggle"]').trigger('click');
    expect(details.get('[data-test="vault-history-from"]').text()).toContain('Main wallet');
    expect(details.find('[data-test="vault-history-left"]').exists()).toBe(false);
    expect(details.findAll('[data-test="vault-history-output-name"]').map(n => n.text())).toEqual([displayLabel('Treasury'), 'Main wallet']);
  });

  it('draws an input it could not check as one box without an amount, and claims no balance change', async () => {
    const unknown = ledgerEntry(deposit.cbor, deposit.id, new Map(), context()) as LedgerEntry;
    const wrapper = await mountList(deposit.id, { ledger: new Map([[deposit.id, unknown]]) });
    const details = row(wrapper, deposit).get('[data-test="vault-history-details"]');
    expect(details.get('[data-test="vault-history-unknown"]').text()).toBe('gerovault.history.unknown');
    const model = wrapper.getComponent(TxFlowDiagram).props('model');
    expect(model.inputs).toEqual([{ key: 'in:unchecked', kind: 'unchecked', address: '', lovelace: 0, count: 1, tokens: [] }]);
    expect(details.findAll('[data-test="vault-history-legend"] li').map(li => li.attributes('data-legend'))).toContain('unchecked');
    expect(details.find('[data-test="vault-history-change"]').exists()).toBe(false);
    expect(row(wrapper, deposit).get('[data-test="vault-history-amount"]').text()).toBe('');
  });

  it('keeps a transaction it could not read as a row with its time, and says so in the details', async () => {
    const wrapper = await mountList(deposit.id, { ledger: new Map(), reading: new Set<string>() });
    const unread = row(wrapper, deposit);
    expect(unread.get('[data-test="vault-history-title"]').text()).toBe('Transaction');
    expect(unread.get('[data-test="vault-history-amount"]').text()).toBe('');
    expect(unread.find('[data-test="vault-history-time"]').exists()).toBe(true);
    expect(unread.get('[data-test="vault-history-unread"]').text()).toBe('gerovault.history.unread');
    expect(unread.find('[data-test="vault-history-flow"]').exists()).toBe(false);
    expect(unread.get('[data-test="vault-history-tx"]').text().replace(/\s/g, '')).toBe(deposit.id);
  });

  it('holds the room of the tiles and rows while it loads, and shows no toolbar yet', async () => {
    const wrapper = await mountList(null, { state: 'loading' });
    expect(wrapper.findAll('.vault-history__tile-skeleton')).toHaveLength(4);
    expect(wrapper.find('[data-test="vault-history-toolbar"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="vault-history-row"]').exists()).toBe(false);
    await wrapper.setProps({ state: 'ready' });
    expect(wrapper.findAll('[data-test="vault-history-summary"] .vault-history__tile')).toHaveLength(4);
  });
});

describe('the Last activity tile', () => {
  it('says the newest transaction in one line, when, and opens its row in History', async () => {
    const router = listRouter();
    await router.push('/');
    await router.isReady();
    const [item] = historyOf(deposit);
    const wrapper = mount(VaultLastActivityTile, {
      props: { vaultId: f.id, item, entry: entries.deposit, now: () => (item.blockTime as number) * 1000 + 2 * 3600_000 },
      global: { ...global(), plugins: [createTestVuetify(), router] },
    });
    expect(wrapper.get('[data-test="vault-last-activity-text"]').text()).toBe('Received 1,000.00 ADA');
    expect(wrapper.get('[data-test="vault-last-activity-when"]').text()).toBe('2h ago');
    await flushPromises();
    expect(wrapper.html()).toContain(`/vaults/${f.id}/history?tx=${deposit.id}`);
  });
});

describe('"Your sync" as an icon', () => {
  it('shows one icon whose state and tooltip follow the reads', async () => {
    let clock = 5_000_000;
    const wrapper = mount(VaultSyncIcon, { props: { state: 'loading', readMark: [], now: () => clock }, global: global() });
    const icon = () => wrapper.get('[data-test="vault-sync"]');
    expect(icon().attributes('data-state')).toBe('reading');
    expect(icon().attributes('aria-label')).toBe('Sync: Updating, not updated yet');
    expect(icon().find('.mdi-lan-pending').exists()).toBe(true);

    await wrapper.setProps({ state: 'ready', readMark: [1] });
    expect(icon().attributes('data-state')).toBe('fresh');
    expect(icon().attributes('aria-label')).toBe('Sync: Up to date, updated 0s ago');
    expect(icon().find('.mdi-lan-connect').exists()).toBe(true);

    // The next read fails: stale, and since when.
    clock += 40_000;
    await wrapper.setProps({ state: 'error' });
    await nextTick();
    expect(icon().attributes('data-state')).toBe('stale');
    expect(icon().classes()).toContain('vault-sync-icon--stale');
    expect(icon().find('.mdi-lan-disconnect').exists()).toBe(true);
    // It takes no room of a tile: one button, no text of its own.
    expect(icon().text()).toBe('');
  });
});

describe('the vault screen', () => {
  function reader(history: VaultHistoryEntry[], sources: Built[]): VaultChainReader {
    const cbors = new Map(sources.map(s => [s.id, s.cbor]));
    return {
      network: 'preprod',
      utxos: async () => [],
      history: async (_address, read) => ((read?.page ?? 1) === 1 ? history : []),
      txCbor: async ids => new Map(ids.filter(id => cbors.has(id)).map(id => [id, cbors.get(id) as string])),
      submit: async () => '',
    };
  }

  async function mountVault(path: string, chain: VaultChainReader, proposals: unknown[] = []) {
    walletStore.loggedWallet = { id: 7, network: 'Preprod', type: 'Normal', name: 'Main wallet', baseAddress: ownAddress() } as never;
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: blank },
        { path: '/vaults', name: GEROVAULT_OVERVIEW_ROUTE, component: blank },
        {
          path: '/vaults/:vaultId',
          component: GerovaultVault,
          children: [
            { path: '', name: GEROVAULT_VAULT_ROUTE, redirect: (to: RouteLocationNormalized) => ({ name: GEROVAULT_TAB_ROUTES.proposals, params: to.params }) },
            ...GEROVAULT_TABS.map(tab => ({ path: tab, name: GEROVAULT_TAB_ROUTES[tab], component: GerovaultTabPanel })),
            { path: 'proposal/:proposalId', name: GEROVAULT_PROPOSAL_ROUTE, component: blank },
          ],
        },
        { path: '/vaults/:vaultId/spend', name: GEROVAULT_SPEND_ROUTE, component: blank },
      ],
    });
    await router.push(path);
    await router.isReady();
    const walletId = ref(7);
    const notes: unknown[] = [];
    const client = {
      list: vi.fn(async () => ({ room: { available: true, canPost: true }, proposals })),
      notes: vi.fn(async () => ({ notes })),
      addNote: vi.fn(async (_wallet: number, _vault: string, input: { txId: string; text: string; reference?: string }) => {
        notes.push({ ...input, noteId: String(notes.length), at: NOW, proof: 'signed', credential: f.record.participants[0].credential });
      }),
    };
    const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
      attachTo: document.body,
      global: {
        plugins: [createTestVuetify(), router],
        components: { 'i18n-t': I18nTStub },
        config: { globalProperties: mockGlobalProperties({ $t }) },
        provide: {
          [GEROVAULT_STORE as symbol]: memoryStore([f.record]),
          [GEROVAULT_WALLET as symbol]: () => ({ walletId: walletId.value, network: 'preprod' }),
          [GEROVAULT_CHAIN_READER as symbol]: () => chain,
          [GEROVAULT_CHAIN_TICK as symbol]: () => undefined,
          [GEROVAULT_PROPOSAL_CLIENT as symbol]: client,
        },
      },
    });
    for (let i = 0; i < 6; i++) await flushPromises();
    return { wrapper, router, client, walletId };
  }

  it('adds tags and an invoice to a deposit, then shows the reloaded metadata only on that row', async () => {
    const chain = reader(historyOf(payment, deposit), [payment, deposit, funding]);
    const { wrapper, client } = await mountVault(`/vaults/${f.id}/history?tx=${deposit.id}`, chain);
    await wrapper.get('[data-test="vault-history-add-note"]').trigger('click');
    const tags = wrapper.get('[data-test="vault-history-note-tags"] input');
    const text = wrapper.get('[data-test="vault-history-note-text"] textarea');
    const submit = () => wrapper.get('[data-test="vault-history-note-form"]').trigger('submit');
    await tags.setValue('bad/tag');
    await submit();
    expect(client.addNote).not.toHaveBeenCalled();
    await tags.setValue('grant, #Q1 grant');
    await text.setValue('x'.repeat(280));
    await submit();
    expect(client.addNote).not.toHaveBeenCalled();
    await text.setValue('  First payment ');
    await wrapper.get('[data-test="vault-history-note-reference"] input').setValue(' INV-8 ');
    await submit();
    await flushPromises();
    expect(client.addNote).toHaveBeenCalledWith(7, f.id, { txId: deposit.id, text: 'First payment #grant #Q1', reference: 'INV-8' });
    expect(wrapper.get('[data-test="vault-history-note"]').text()).toContain('Alice');
    expect(wrapper.get('[data-test="vault-history-note"]').text()).toContain('First payment');
    const [paid, received] = wrapper.findAll('[data-test="vault-history-row"]');
    expect(paid.find('[data-test="vault-history-metadata"]').exists()).toBe(false);
    expect(received.get('[data-test="vault-history-metadata"]').text()).toContain('INV-8');
    expect(received.get('[data-test="vault-history-metadata"]').text()).toContain('#grant #Q1');
    expect(received.get('[data-test="vault-history-amount"]').text()).toBe('+1,000.00 ADA');
  });

  it('clears private metadata, drafts and posting rights when a different wallet cannot load its records', async () => {
    const chain = reader(historyOf(payment, deposit), [payment, deposit, funding]);
    const proposal = { proposalId: 'cd'.repeat(16), txId: payment.id, status: 'open', memo: 'Rent #office', signed: [] };
    const { wrapper, client, walletId } = await mountVault(`/vaults/${f.id}/history?tx=${deposit.id}`, chain, [proposal]);
    await wrapper.get('[data-test="vault-history-add-note"]').trigger('click');
    await wrapper.get('[data-test="vault-history-note-tags"] input').setValue('donation');
    await wrapper.get('[data-test="vault-history-note-form"]').trigger('submit');
    await flushPromises();
    expect(wrapper.text()).toContain('#donation');
    expect(wrapper.text()).toContain('#office');
    await wrapper.get('[data-test="vault-history-add-note"]').trigger('click');
    await wrapper.get('[data-test="vault-history-note-text"] textarea').setValue('draft');
    client.list.mockRejectedValue(new Error('unavailable'));
    client.notes.mockRejectedValue(new Error('unavailable'));
    walletId.value = 8;
    await flushPromises();
    expect(wrapper.get('[data-test="vault-history-list"]').text()).not.toMatch(/#donation|#office/);
    expect(wrapper.find('[data-test="vault-history-note-form"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="vault-history-add-note"]').exists()).toBe(false);
  });

  it('reads the history into a ledger on this device, links a row to its proposal, and opens the row the route names', async () => {
    const chain = reader(historyOf(payment, deposit), [payment, deposit, funding]);
    const proposal = { proposalId: 'cd'.repeat(16), txId: payment.id, status: 'open', memo: 'December rent', signed: [f.record.participants[0].credential] };
    const { wrapper, router } = await mountVault(`/vaults/${f.id}/history?tx=${payment.id}`, chain, [proposal]);
    const rows = wrapper.findAll('[data-test="vault-history-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0].get('[data-test="vault-history-title"]').text()).toBe(displayLabel('December rent'));
    expect(rows[0].get('[data-test="vault-history-amount"]').text()).toBe('−230.50 ADA');
    expect(rows[1].get('[data-test="vault-history-amount"]').text()).toBe('+1,000.00 ADA');
    // This wallet paid the deposit in: named, not an address.
    expect(rows[1].get('[data-test="vault-history-party"]').text()).toBe('Main wallet');
    // The route's row is open, with who signed by the name the vault gives them.
    expect(rows[0].find('[data-test="vault-history-details"]').exists()).toBe(true);
    expect(rows[0].get('[data-test="vault-history-signers"]').text()).toContain('Alice');
    // Opening another row is the route's doing, so Back and a shared link agree. Read the row again:
    // the toolbar above it renders after the first read.
    await wrapper.findAll('[data-test="vault-history-row"]')[1].get('[data-test="vault-history-toggle"]').trigger('click');
    await flushPromises();
    await vi.waitFor(() => expect(router.currentRoute.value.query['tx']).toBe(deposit.id));
    expect(wrapper.findAll('[data-test="vault-history-details"]')).toHaveLength(1);
  });

  it('shows the last activity among the tiles once it is read, linking to its row, and no tile before', async () => {
    const empty = await mountVault(`/vaults/${f.id}/proposals`, reader([], []));
    expect(empty.wrapper.find('[data-test="vault-last-activity"]').exists()).toBe(false);
    empty.wrapper.unmount();

    // History is there, the transaction cannot be read: still no tile, never a made-up line.
    const unread = await mountVault(`/vaults/${f.id}/proposals`, reader(historyOf(deposit), []));
    expect(unread.wrapper.find('[data-test="vault-last-activity"]').exists()).toBe(false);
    unread.wrapper.unmount();

    const { wrapper } = await mountVault(`/vaults/${f.id}/proposals`, reader(historyOf(deposit), [deposit, funding]));
    const tile = wrapper.get('[data-test="vault-last-activity"]');
    expect(tile.get('[data-test="vault-last-activity-text"]').text()).toBe('Received 1,000.00 ADA');
    expect(tile.attributes('href')).toContain(`/vaults/${f.id}/history?tx=${deposit.id}`);
    // "Your sync" is an icon beside the title chips now, not a tile.
    expect(wrapper.find('.gerovault-vault__name [data-test="vault-sync"]').exists()).toBe(true);
    expect(wrapper.find('.gerovault-vault__summary [data-test="vault-sync"]').exists()).toBe(false);
  });

  it('keeps every control of the header where it is when Details turns on: what Details adds comes under the header', async () => {
    const { wrapper } = await mountVault(`/vaults/${f.id}/proposals`, reader([], []));
    const header = wrapper.get('.gerovault-vault__header');
    const shape = () => ({
      html: header.html(),
      children: Array.from(header.element.children).map(el => el.className),
      actions: Array.from(wrapper.get('[data-test="vault-header-actions"]').element.children).map(el => el.className.replace(/\s*details-toggle__\S+/g, '')),
    });
    const before = shape();
    expect(before.children).toEqual(['gerovault-vault__title', 'gerovault-vault__actions']);
    expect(wrapper.find('[data-test="vault-id-line"]').exists()).toBe(false);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', cancelable: true }));
    await nextTick();
    const after = shape();
    expect(after.children).toEqual(before.children);
    expect(after.actions).toEqual(before.actions);
    // The vault id is shown, as a sibling after the header, never inside it.
    const id = wrapper.get('[data-test="vault-id-line"]');
    expect(header.element.contains(id.element)).toBe(false);
    expect(header.element.compareDocumentPosition(id.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(id.text()).toContain(f.id);
    expect(header.text()).not.toContain(f.id);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt', cancelable: true }));
    await nextTick();
  });
});
