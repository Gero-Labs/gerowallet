/**
 * A vault ledger entry as the flow diagram's model: proven inputs by address, outputs as listed,
 * the fee and the rewards beside them, a balanced sum when everything was proven, and no amount
 * made up for an input that was not.
 */
import { describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import type { FlowNode, TxFlowModel } from '@/shared/utils/txFlow';
import { shortAddress } from '@/modules/gerovault/proposals/proposalDisplay';
import type { LedgerEntry, LedgerInput, LedgerOutput, LedgerParty } from './ledger';
import { balanceChange, dayNet, groupByDay, nameInitials, settlementText, summarize } from './historyGroups';
import { FLOW_UNCHECKED_KEY, ledgerFlow, ledgerFlowLabels, uncheckedInputs } from './ledgerFlow';

const VAULT = 'addr_test1vault';
const WALLET = 'addr_test1wallet';
const PAYEE = 'addr_test1qpayee0000000000000000000000000000000000000000000000payee1';
const OTHER = 'addr_test1qother0000000000000000000000000000000000000000000000other1';
const POLICY = 'ab'.repeat(28);
const GERO = { policyId: POLICY, assetNameHex: '4745524f' };
const NFT = { policyId: POLICY, assetNameHex: '4e4654' };
const GERO_UNIT = `${POLICY}4745524f`;

/** A contract's address: a script payment part. */
const SCRIPT = Cardano.EnterpriseAddress.fromCredentials(
  Cardano.NetworkId.Testnet,
  { type: Cardano.CredentialType.ScriptHash, hash: 'ee'.repeat(28) as unknown as Cardano.Credential['hash'] },
).toAddress().toBech32();

const value = (lovelace: bigint, tokens: { policyId: string; assetNameHex: string; quantity: bigint }[] = []) => ({ lovelace, tokens });
let seq = 0;
const input = (address: string, party: LedgerParty, lovelace: bigint, tokens: Parameters<typeof value>[1] = []): LedgerInput =>
  ({ txId: (++seq).toString(16).padStart(64, '0'), index: 0, address, party, value: value(lovelace, tokens) });
const unproven = (): LedgerInput => ({ txId: (++seq).toString(16).padStart(64, 'f'), index: 1 });
const output = (index: number, address: string, party: LedgerParty, lovelace: bigint, tokens: Parameters<typeof value>[1] = []): LedgerOutput =>
  ({ index, address, party, value: value(lovelace, tokens) });

function entryOf(part: Partial<LedgerEntry> & Pick<LedgerEntry, 'kind' | 'inputs' | 'outputs' | 'fee'>): LedgerEntry {
  const sum = (values: { lovelace: bigint }[]): bigint => values.reduce((total, v) => total + v.lovelace, 0n);
  const fromVault = part.inputs.filter(i => i.party === 'vault');
  return {
    txHash: 'aa'.repeat(32),
    more: 0,
    feeFromVault: fromVault.length > 0,
    left: value(sum(fromVault.map(i => i.value as { lovelace: bigint }))),
    arrived: value(sum(part.outputs.filter(o => o.party === 'vault').map(o => o.value))),
    ...part,
  };
}

/** A payment: three of the vault's coins in, a payee and the change out. */
const payment = (): LedgerEntry => entryOf({
  kind: 'sent',
  fee: 190_000n,
  amount: value(1_280_000n, [{ ...GERO, quantity: 20_000n }]),
  inputs: [
    input(VAULT, 'vault', 1_000_000_000n, [{ ...GERO, quantity: 600_000n }]),
    input(VAULT, 'vault', 1_500_000n, [{ ...GERO, quantity: 400_000n }, { ...NFT, quantity: 1n }]),
    input(VAULT, 'vault', 410_000n),
  ],
  outputs: [
    output(0, PAYEE, 'external', 1_280_000n, [{ ...GERO, quantity: 20_000n }]),
    output(1, VAULT, 'vault', 1_000_440_000n, [{ ...GERO, quantity: 980_000n }, { ...NFT, quantity: 1n }]),
  ],
});

const total = (nodes: FlowNode[]): number => nodes.reduce((sum, node) => sum + node.lovelace, 0);
const balanced = (model: TxFlowModel): boolean => total(model.inputs) === total(model.outputs);
const byKind = (nodes: FlowNode[], kind: FlowNode['kind']): FlowNode | undefined => nodes.find(node => node.kind === kind);

const t = (key: string): string => key;
const tc = (key: string, count: number): string => `${key}:${count}`;
const names = { vault: 'Treasury', wallet: 'Main wallet' };

describe('a ledger entry as the flow diagram\'s model', () => {
  it('groups the vault\'s proven inputs into one box with their count, sum and tokens', () => {
    const model = ledgerFlow(payment());
    expect(model.inputs).toHaveLength(1);
    expect(model.inputs[0]).toMatchObject({ key: `in:own:${VAULT}`, kind: 'own', address: VAULT, count: 3, lovelace: 1_001_910_000 });
    expect(model.inputs[0].tokens).toEqual([{ unit: GERO_UNIT, quantity: 1_000_000 }, { unit: `${POLICY}4e4654`, quantity: 1 }]);
  });

  it('lists the outputs by address, the vault\'s as its own, then the fee as a sink', () => {
    const model = ledgerFlow(payment());
    expect(model.outputs.map(n => [n.kind, n.address, n.lovelace])).toEqual([
      ['other', PAYEE, 1_280_000],
      ['own', VAULT, 1_000_440_000],
      ['fee', '', 190_000],
    ]);
    expect(model.outputs[0].tokens).toEqual([{ unit: GERO_UNIT, quantity: 20_000 }]);
    expect(model.collateralCount).toBe(0);
    expect(model.referenceInputCount).toBe(0);
  });

  it('balances to the lovelace when every input is proven, with nothing left over to call a deposit', () => {
    const model = ledgerFlow(payment());
    expect(balanced(model)).toBe(true);
    expect(byKind(model.outputs, 'deposit')).toBeUndefined();
    expect(byKind(model.inputs, 'refund')).toBeUndefined();
    expect(uncheckedInputs(payment())).toBe(0);
  });

  it('keeps senders at different addresses apart, a contract as a contract', () => {
    const model = ledgerFlow(entryOf({
      kind: 'received',
      fee: 200_000n,
      inputs: [input(WALLET, 'wallet', 5_000_000n), input(OTHER, 'external', 3_000_000n), input(SCRIPT, 'external', 2_200_000n), input(WALLET, 'wallet', 1_000_000n)],
      outputs: [output(0, VAULT, 'vault', 10_000_000n), output(1, WALLET, 'wallet', 1_000_000n)],
    }));
    expect(model.inputs.map(n => [n.kind, n.address, n.count, n.lovelace])).toEqual([
      ['other', WALLET, 2, 6_000_000],
      ['other', OTHER, 1, 3_000_000],
      ['script', SCRIPT, 1, 2_200_000],
    ]);
    expect(balanced(model)).toBe(true);
  });

  it('draws withdrawn rewards as a source, and still balances', () => {
    const model = ledgerFlow(entryOf({
      kind: 'moved',
      fee: 180_000n,
      withdrawnLovelace: 4_200_000n,
      inputs: [input(VAULT, 'vault', 10_000_000n)],
      outputs: [output(0, VAULT, 'vault', 14_020_000n)],
    }));
    expect(byKind(model.inputs, 'rewards')).toMatchObject({ key: 'src:rewards', lovelace: 4_200_000, address: '' });
    expect(model.inputs.map(n => n.kind)).toEqual(['own', 'rewards']);
    expect(balanced(model)).toBe(true);
    expect(byKind(model.outputs, 'deposit')).toBeUndefined();
  });

  it('shows what no output accounts for as a deposit paid, and the reverse as a deposit returned', () => {
    const registering = ledgerFlow(entryOf({
      kind: 'moved',
      fee: 190_000n,
      certificates: 2,
      inputs: [input(VAULT, 'vault', 10_000_000n)],
      outputs: [output(0, VAULT, 'vault', 7_810_000n)],
    }));
    expect(byKind(registering.outputs, 'deposit')).toMatchObject({ lovelace: 2_000_000 });
    expect(balanced(registering)).toBe(true);

    const deregistering = ledgerFlow(entryOf({
      kind: 'moved',
      fee: 190_000n,
      certificates: 1,
      inputs: [input(VAULT, 'vault', 10_000_000n)],
      outputs: [output(0, VAULT, 'vault', 11_810_000n)],
    }));
    expect(byKind(deregistering.inputs, 'refund')).toMatchObject({ lovelace: 2_000_000 });
    expect(balanced(deregistering)).toBe(true);
  });

  it('draws a treasury donation as its own sink, not as a deposit', () => {
    const model = ledgerFlow(entryOf({
      kind: 'moved',
      fee: 200_000n,
      donationLovelace: 5_000_000n,
      inputs: [input(VAULT, 'vault', 10_000_000n)],
      outputs: [output(0, VAULT, 'vault', 4_800_000n)],
    }));
    expect(byKind(model.outputs, 'donation')).toMatchObject({ lovelace: 5_000_000 });
    expect(byKind(model.outputs, 'deposit')).toBeUndefined();
    expect(balanced(model)).toBe(true);
  });

  it('folds the inputs it could not prove into ONE box with their count and no amount, and derives nothing from them', () => {
    const entry = entryOf({
      kind: 'unknown',
      fee: 190_000n,
      inputs: [input(OTHER, 'external', 3_000_000n), unproven(), unproven()],
      // More comes out than the proven input holds: the gap is the unproven inputs', not a refund.
      outputs: [output(0, VAULT, 'vault', 50_000_000n), output(1, OTHER, 'external', 1_000_000n)],
    });
    const model = ledgerFlow(entry);
    expect(uncheckedInputs(entry)).toBe(2);
    expect(model.inputs.map(n => n.kind)).toEqual(['other', 'unchecked']);
    expect(byKind(model.inputs, 'unchecked')).toEqual({ key: FLOW_UNCHECKED_KEY, kind: 'unchecked', address: '', lovelace: 0, count: 2, tokens: [] });
    expect(byKind(model.inputs, 'refund')).toBeUndefined();
    expect(byKind(model.outputs, 'deposit')).toBeUndefined();
    // The proven input keeps exactly what it held.
    expect(model.inputs[0].lovelace).toBe(3_000_000);
  });

  it('still draws a transaction none of whose inputs it could prove', () => {
    const model = ledgerFlow(entryOf({ kind: 'unknown', fee: 170_000n, inputs: [unproven()], outputs: [output(0, VAULT, 'vault', 9_000_000n)] }));
    expect(model.inputs).toEqual([{ key: FLOW_UNCHECKED_KEY, kind: 'unchecked', address: '', lovelace: 0, count: 1, tokens: [] }]);
    expect(model.outputs.map(n => n.kind)).toEqual(['own', 'fee']);
  });
});

describe('what each box of the diagram is called', () => {
  it('names the vault and says what its boxes are: the coins it held, and the change', () => {
    const entry = payment();
    const { labels, subLabels, walletAddresses } = ledgerFlowLabels(entry, ledgerFlow(entry), names, t, tc);
    expect(labels[VAULT]).toBe('gerovault.history.flow.thisVault');
    expect(subLabels[`in:own:${VAULT}`]).toBe('gerovault.history.flow.coinsHeld:3');
    expect(subLabels[`out:own:${VAULT}`]).toBe('gerovault.history.flow.change');
    expect(labels[PAYEE]).toBe(shortAddress(PAYEE));
    expect(subLabels[`out:other:${PAYEE}`]).toBe('common.recipient');
    expect(subLabels['src:fee']).toBe('gerovault.history.flow.feeFromVault');
    expect(walletAddresses).toEqual([]);
  });

  it('names this wallet by its name, a sender as a sender, and leaves a contract its own name', () => {
    const entry = entryOf({
      kind: 'received',
      fee: 200_000n,
      inputs: [input(WALLET, 'wallet', 5_000_000n), input(OTHER, 'external', 3_000_000n), input(SCRIPT, 'external', 2_200_000n)],
      outputs: [output(0, VAULT, 'vault', 10_000_000n)],
    });
    const { labels, subLabels, walletAddresses } = ledgerFlowLabels(entry, ledgerFlow(entry), names, t, tc);
    expect(labels[WALLET]).toBe('Main wallet');
    expect(subLabels[`in:other:${WALLET}`]).toBe('gerovault.history.flow.yourWallet');
    expect(walletAddresses).toEqual([WALLET]);
    expect(subLabels[`in:other:${OTHER}`]).toBe('gerovault.history.flow.sender');
    expect(labels[SCRIPT]).toBeUndefined();
    expect(subLabels[`out:own:${VAULT}`]).toBe('gerovault.history.flow.intoVault');
    // Somebody else paid the fee.
    expect(subLabels['src:fee']).toBeUndefined();
  });

  it('names a vault that migrated here, and the one this vault moved to', () => {
    const moveIn = entryOf({ kind: 'received', fee: 200_000n, inputs: [input(OTHER, 'external', 5_200_000n)], outputs: [output(0, VAULT, 'vault', 5_000_000n)] });
    const from = ledgerFlowLabels(moveIn, ledgerFlow(moveIn), { ...names, migratedFrom: new Map([[OTHER, 'Old treasury']]) }, t, tc);
    expect(from.labels[OTHER]).toBe('Old treasury');
    expect(from.subLabels[`in:other:${OTHER}`]).toBe('gerovault.history.legacyAddress');

    const moveOut = entryOf({ kind: 'sent', fee: 200_000n, inputs: [input(VAULT, 'vault', 5_200_000n)], outputs: [output(0, PAYEE, 'external', 5_000_000n)] });
    const to = ledgerFlowLabels(moveOut, ledgerFlow(moveOut), { ...names, migratedTo: { address: PAYEE, name: 'New treasury' } }, t, tc);
    expect(to.labels[PAYEE]).toBe('New treasury');
  });
});

describe('the arithmetic of the History screen', () => {
  const deposit = (): LedgerEntry => entryOf({
    kind: 'received',
    fee: 200_000n,
    amount: value(1_900_000n, [{ ...GERO, quantity: 5n }, { ...NFT, quantity: 1n }]),
    inputs: [input(WALLET, 'wallet', 2_100_000n, [{ ...GERO, quantity: 5n }, { ...NFT, quantity: 1n }])],
    outputs: [output(0, VAULT, 'vault', 1_900_000n, [{ ...GERO, quantity: 5n }, { ...NFT, quantity: 1n }])],
  });
  const policy = (): LedgerEntry => entryOf({
    kind: 'moved', fee: 190_000n, certificates: 1, amount: value(0n),
    inputs: [input(VAULT, 'vault', 5_000_000n)], outputs: [output(0, VAULT, 'vault', 4_810_000n)],
  });
  const withdrawal = (): LedgerEntry => entryOf({
    kind: 'moved', fee: 180_000n, withdrawnLovelace: 4_200_000n, amount: value(0n),
    inputs: [input(VAULT, 'vault', 10_000_000n)], outputs: [output(0, VAULT, 'vault', 14_020_000n)],
  });
  const unknown = (): LedgerEntry => entryOf({ kind: 'unknown', fee: 170_000n, inputs: [unproven()], outputs: [output(0, VAULT, 'vault', 9_000_000n)] });

  it('sums what came in, what went out, the fees the vault paid and the rewards it withdrew', () => {
    const summary = summarize([payment(), deposit(), policy(), withdrawal()]);
    expect(summary.in).toEqual({ lovelace: 1_900_000n, assets: 2, count: 1 });
    expect(summary.out).toEqual({ lovelace: 1_280_000n, assets: 1, count: 1 });
    // The deposit's fee was the depositor's.
    expect(summary.fees).toEqual({ lovelace: 560_000n, count: 3 });
    expect(summary.rewards).toEqual({ lovelace: 4_200_000n, count: 1 });
    expect(summary.excluded).toBe(0);
  });

  it('counts nothing for a row it could not read or check, and says how many', () => {
    const summary = summarize([undefined, unknown(), deposit()]);
    expect(summary.excluded).toBe(2);
    expect(summary.in.lovelace).toBe(1_900_000n);
    expect(summary.fees).toEqual({ lovelace: 0n, count: 0 });
  });

  it('does not take somebody else\'s withdrawal for the vault\'s rewards', () => {
    const summary = summarize([{ ...deposit(), withdrawnLovelace: 9_000_000n }]);
    expect(summary.rewards).toEqual({ lovelace: 0n, count: 0 });
    expect(dayNet([{ ...deposit(), withdrawnLovelace: 9_000_000n }])).toEqual({ out: 0n, in: 1_900_000n });
  });

  it('nets a day into what was paid out and what arrived', () => {
    expect(dayNet([payment(), deposit(), policy(), withdrawal(), unknown(), undefined])).toEqual({ out: 1_280_000n, in: 6_100_000n });
  });

  it('cuts rows into local days, today and yesterday named, rows without a time apart', () => {
    const noon = new Date(2027, 0, 15, 12).getTime();
    const at = (hours: number): number => Math.floor(noon / 1000) - hours * 3600;
    const rows = [{ id: 'a', time: at(1) }, { id: 'b', time: at(3) }, { id: 'c', time: at(26) }, { id: 'd', time: at(24 * 9) }, { id: 'e', time: null }];
    const groups = groupByDay(rows, row => row.time, noon);
    expect(groups.map(g => [g.key, g.relative, g.rows.map(r => r.id)])).toEqual([
      ['2027-01-15', 'today', ['a', 'b']],
      ['2027-01-14', 'yesterday', ['c']],
      ['2027-01-06', null, ['d']],
      ['', null, ['e']],
    ]);
  });

  it('says by how much the vault\'s balance changed, token by token, and nothing when it cannot know', () => {
    expect(balanceChange({
      ...payment(),
      left: value(1_001_910_000n, [{ ...GERO, quantity: 1_000_000n }, { ...NFT, quantity: 1n }]),
      arrived: value(1_000_440_000n, [{ ...GERO, quantity: 980_000n }, { ...NFT, quantity: 1n }]),
    })).toEqual({ lovelace: -1_470_000n, tokens: [{ ...GERO, quantity: -20_000n }] });
    expect(balanceChange(deposit())?.lovelace).toBe(1_900_000n);
    expect(balanceChange(unknown())).toBeUndefined();
  });

  it('writes where a transaction stands: being received, received and when final, final, or not known', () => {
    const words = (key: string, v: Record<string, unknown> = {}): string => `${key}${Object.keys(v).length ? ` ${JSON.stringify(v)}` : ''}`;
    expect(settlementText(100, null, words)).toBe('gerovault.history.status.pending');
    expect(settlementText(100, 108, words)).toBe('gerovault.history.receiving {"depth":9,"total":15}');
    expect(settlementText(100, 199, words)).toContain('gerovault.history.finalIn');
    expect(settlementText(100, 199, words)).toContain('"blocks":"2,160"');
    expect(settlementText(100, 100 + 2159, words)).toBe('gerovault.history.final');
  });

  it('makes two letters of a signer\'s name', () => {
    expect(nameInitials('Preprod Test (you)')).toBe('PT');
    expect(nameInitials('Dana')).toBe('DA');
    expect(nameInitials('⁨Mystic Crown⁩')).toBe('MC');
    expect(nameInitials('')).toBe('?');
  });
});
