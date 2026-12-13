// The ledger export (GV-45), to the design's "Export ledger": rows from this device's reading,
// provider-only rows without amounts, depth and status from the tip with unsettled rows marked (never
// left out), memos and approvers only when asked, Gero CSV one row per event and asset leg under the
// design's header, unpriced cells empty, Koinly's universal CSV, formula cells neutralised, and the
// vault's signers read from the transaction's own witnesses (GV-112).
import { describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Ed25519PrivateKey, ready, type Ed25519PublicKeyHex, type Ed25519SignatureHex } from '@cardano-sdk/crypto';
import { HexBlob } from '@cardano-sdk/util';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import type { HistoryProposal } from './historyDisplay';
import { verifiedSigners, type LedgerEntry } from './ledger';
import { csvCell } from '@/shared/utils/csvCell';
import { GERO_CSV_HEADER, exportFileName, exportRows, exportSummary, geroCsv, geroJson, koinlyCsv, statusOf, unpricedTokens, type ExportOptions } from './ledgerExport';

const POLICY = 'cd'.repeat(28);
const VAULT_ID = 'ab'.repeat(32);
const hash = (n: number) => n.toString(16).padStart(64, '0');
const PAYEE = 'addr_test1vzs0vqxnxn6w5tyezsrj0gs3lgl3l9z3v8g4fq9xr3q8t8c4hd5yq';
const VAULT = 'addr_test1xq3k9vme2sxl7r4dq0ghn5wtc8yaf6zue2pk3jlsx9dq4hm7v0ret5cw8naug2ykp6zfs3l9xq0d';

function entry(kind: LedgerEntry['kind'], n: number, over: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    txHash: hash(n), kind, more: 0, fee: 180_000n, feeFromVault: kind !== 'received',
    inputs: [], outputs: [], left: { lovelace: 0n, tokens: [] }, arrived: { lovelace: 0n, tokens: [] },
    ...(kind === 'unknown' ? {} : { amount: { lovelace: 0n, tokens: [] }, counterparty: { address: kind === 'moved' ? VAULT : PAYEE, party: kind === 'moved' ? 'vault' as const : 'external' as const } }),
    ...over,
  };
}

const TIP = 1_000_000;
const history: VaultHistoryEntry[] = [
  { txHash: hash(4), blockHeight: TIP - 3, blockTime: 1_796_000_400 },
  { txHash: hash(3), blockHeight: TIP - 100, blockTime: 1_796_000_300 },
  { txHash: hash(2), blockHeight: TIP - 5000, blockTime: 1_796_000_200 },
  { txHash: hash(1), blockHeight: TIP - 9000, blockTime: 1_796_000_100 },
];
const entries = new Map<string, LedgerEntry>([
  [hash(1), entry('received', 1, { amount: { lovelace: 1_000_000_000n, tokens: [{ policyId: POLICY, assetNameHex: '474552', quantity: 500n }] } })],
  [hash(2), entry('sent', 2, { amount: { lovelace: 230_500_000n, tokens: [] } })],
  [hash(3), entry('moved', 3, { amount: { lovelace: 0n, tokens: [] } })],
  // hash(4) could not be read on this device.
]);
const proposals = new Map<string, HistoryProposal>([[hash(2), { proposalId: 'p', memo: '=HYPERLINK("x")', signed: ['aa', 'bb'], proposer: 'aa' }]]);
const names = (c: string) => (c === 'aa' ? 'Adam' : 'Bob');
const ALL: ExportOptions = { memos: true, approvers: true };
const NONE: ExportOptions = { memos: false, approvers: false };

describe('the ledger export', () => {
  it('includes public messages separately while keeping owner metadata private', () => {
    const full = '🧾'.repeat(16);
    const publicMessage = ['=SUM(1,2)', full, 'Funding'];
    const ledger = new Map(entries).set(hash(2), { ...entries.get(hash(2))!, publicMessage });
    const rows = exportRows(history, ledger, proposals, TIP, ALL, names);
    const csv = geroCsv(rows, VAULT_ID, NONE);
    expect(csv.split('\r\n')[0]).toMatch(/,public_message$/);
    expect(csv).toContain(`"'=SUM(1,2)\n${full}Funding"`);
    const json = geroJson(rows, { vaultId: VAULT_ID, network: 'preprod', exportedAt: 0, tipHeight: TIP }, NONE);
    expect(JSON.parse(json).rows[2].publicMessage).toEqual(publicMessage);
    const koinly = koinlyCsv(rows, NONE, () => '');
    expect(koinly).toContain(`CIP-20 · =SUM(1,2)\n${full}Funding`);
    for (const file of [csv, json, koinly]) expect(file).not.toContain('HYPERLINK');
  });

  it('reads settlement from the tip: settled at 15 blocks, final at 2,160', () => {
    expect(statusOf(TIP - 13, TIP)).toBe('pending');
    expect(statusOf(TIP - 14, TIP)).toBe('settled');
    expect(statusOf(TIP - 2159, TIP)).toBe('final');
    expect(statusOf(null, TIP)).toBe('pending');
  });

  it('exports what this device read, a provider-only row without amounts, and every row marked, none left out', () => {
    const rows = exportRows(history, entries, proposals, TIP, NONE, names);
    expect(rows.map(r => [r.kind, r.status, r.reconciled, r.depth])).toEqual([
      ['provider_only', 'pending', false, 4],
      ['moved', 'settled', true, 101],
      ['sent', 'final', true, 5001],
      ['received', 'final', true, 9001],
    ]);
    expect(rows[2]).toMatchObject({ lovelaceOut: 230_500_000n, feeLovelace: 180_000n, counterparty: PAYEE });
    expect(rows.some(r => r.memo !== undefined || r.approvers !== undefined)).toBe(false);
    expect(exportSummary(rows)).toEqual({ total: 4, reconciled: 3, providerOnly: 1, notSettled: 1, rolledBack: 0 });
    expect(unpricedTokens(rows).map(t => t.assetNameHex)).toEqual(['474552']);
  });

  it('carries memos, the proposer and who approved only when asked', () => {
    const rows = exportRows(history, entries, proposals, TIP, ALL, names);
    expect(rows[2]).toMatchObject({ memo: '=HYPERLINK("x")', proposer: 'Adam', approvers: ['Adam', 'Bob'] });
  });

  it('includes tags and attributed notes on each leg only by request, preserving the original transaction categories', () => {
    const notes = new Map([[hash(1), [
      { credential: 'aa', text: 'Client, "ABC" #grant #Q1', reference: 'INV-42', proof: 'signed' as const },
      { credential: 'bb', text: 'Matched #grant', proof: 'signed' as const },
      { credential: 'bb', text: 'Old #ignored', proof: 'invalid' as const },
    ]]]);
    const tagged = new Map([[hash(2), { proposalId: 'p', memo: 'Rent #office', reference: 'PO-1', signed: [] }]]);
    const rows = exportRows(history, entries, tagged, TIP, ALL, names, undefined, notes);
    const meta = { vaultId: VAULT_ID, network: 'preprod', exportedAt: 0, tipHeight: TIP };
    const json = JSON.parse(geroJson(rows, meta, ALL));
    expect(json.rows[2]).toMatchObject({ category: 'payment', memo: 'Rent #office', tags: ['office'], reference: 'PO-1' });
    expect(json.rows[3]).toMatchObject({ category: 'deposit', tags: ['grant', 'Q1'] });
    expect(json.rows[3].notes).toEqual([
      { author: 'Adam', text: 'Client, "ABC" #grant #Q1', reference: 'INV-42' },
      { author: 'Bob', text: 'Matched #grant' },
      { proof: 'invalid', text: 'Old #ignored' },
    ]);
    const csv = geroCsv(rows, VAULT_ID, ALL).trimEnd().split('\r\n');
    expect(csv[0]).toBe(`${GERO_CSV_HEADER.join(',')},tags`);
    expect(csv.slice(-2).every(l => l.includes('INV-42') && l.endsWith(',grant; Q1'))).toBe(true);
    expect(koinlyCsv(rows, ALL, () => '').match(/INV-42/g)).toHaveLength(2);
    for (const file of [geroJson(rows, meta, NONE), geroCsv(rows, VAULT_ID, NONE), koinlyCsv(rows, NONE, () => '')]) {
      expect(file).not.toMatch(/grant|office|INV-42|PO-1/);
    }
    expect(exportRows(history, entries, tagged, TIP, NONE, names, undefined, notes)[3]).not.toHaveProperty('tags');
  });

  it('writes Gero CSV under the design’s header, one row per asset leg, fiat cells empty and memos never run', () => {
    const lines = geroCsv(exportRows(history, entries, proposals, TIP, ALL, names), VAULT_ID, ALL).trimEnd().split('\r\n');
    expect(lines[0]).toBe(GERO_CSV_HEADER.join(','));
    expect(lines[0]).toBe('id,vault_id,time,block,slot,depth,status,supersedes,type,category,counterparty,label,asset,amount,fee_ada,fiat_at_tx,fiat_ccy,rate_source,rate_time,proposer,approvers,signers,executor,delegate_key,order_id,memo,notes');
    const cells = (line: string) => line.split(',');
    // Provider-only: no asset, no amount, marked.
    expect(cells(lines[1]).slice(5, 9)).toEqual(['4', 'provider_only', '', 'provider_only']);
    // The send: ADA out, the vault's fee, the proposer and approvers, the memo defused.
    expect(lines[3]).toContain(`${hash(2)}#0,${VAULT_ID},`);
    expect(lines[3]).toContain(',sent,payment,' + PAYEE + ',,ADA,-230.500000,0.180000,,,,,Adam,Adam; Bob,,,,,"\'=HYPERLINK(""x"")"');
    // The deposit: two legs, ADA then the token, the fee on neither (another party paid it).
    expect(lines[4]).toContain(`${hash(1)}#0,`);
    expect(lines[4]).toContain(',received,deposit,' + PAYEE + ',,ADA,1000.000000,,');
    expect(lines[5]).toContain(`${hash(1)}#1,`);
    expect(lines[5]).toContain(`,${POLICY}.474552,500,,`);
  });

  it('writes Gero JSON with every amount as a string and no price', () => {
    const json = JSON.parse(geroJson(exportRows(history, entries, proposals, TIP, NONE, names), { vaultId: VAULT_ID, network: 'preprod', exportedAt: 1_796_100_000_000, tipHeight: TIP }, NONE));
    expect(json).toMatchObject({ format: 'gero-vault-ledger/v1', tipHeight: TIP, summary: { total: 4, notSettled: 1 } });
    expect(json.rows[0]).toMatchObject({ status: 'provider_only', reconciled: false, depth: 4 });
    expect(json.rows[3]).toMatchObject({ kind: 'received', category: 'deposit', lovelaceIn: '1000000000', tokensIn: [{ policyId: POLICY, assetNameHex: '474552', quantity: '500' }], fiat: null });
  });

  it('writes Koinly’s universal CSV, oldest first, one row per asset, the fee on the first, a move as a cost', () => {
    const csv = koinlyCsv(exportRows(history, entries, proposals, TIP, NONE, names), NONE, t => (t.assetNameHex === '474552' ? 'GER' : ''));
    expect(csv.trimEnd().split('\r\n')).toEqual([
      'Date,Sent Amount,Sent Currency,Received Amount,Received Currency,Fee Amount,Fee Currency,Net Worth Amount,Net Worth Currency,Label,Description,TxHash',
      `2026-11-30 00:55:00 UTC,,,1000.000000,ADA,,,,,,,${hash(1)}`,
      `2026-11-30 00:55:00 UTC,,,500,GER,,,,,,,${hash(1)}`,
      `2026-11-30 00:56:40 UTC,230.500000,ADA,,,0.180000,ADA,,,,,${hash(2)}`,
      `2026-11-30 00:58:20 UTC,0.180000,ADA,,,,,,,cost,,${hash(3)}`,
    ]);
  });

  it('neutralises formula cells and quotes what needs it', () => {
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-230.500000')).toBe('-230.500000');
    expect(csvCell('-1+1')).toBe("'-1+1");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('plain')).toBe('plain');
    expect(exportFileName(VAULT_ID, 'koinly_csv', Date.UTC(2026, 11, 1))).toBe('gerovault-abababab-koinly-2026-12-01.csv');
  });
});

describe('a request a proposer device prepared (GV-111)', () => {
  it('writes the proposer’s label and role in the proposer column, only when who approved is asked for', () => {
    const prepared = new Map<string, HistoryProposal>([[hash(2), { proposalId: 'p', memo: 'Invoice 42', signed: ['aa', 'bb'], preparedBy: { label: 'Bookkeeper', standing: 'removed' } }]]);
    const row = exportRows(history, entries, prepared, TIP, ALL, names).find(r => r.txHash === hash(2));
    expect(row).toMatchObject({ proposer: 'Bookkeeper (proposer)', approvers: ['Adam', 'Bob'] });
    const line = geroCsv([row as NonNullable<typeof row>], VAULT_ID, ALL).split('\r\n')[1].split(',');
    expect(line[GERO_CSV_HEADER.indexOf('proposer')]).toBe('Bookkeeper (proposer)');
    expect(exportRows(history, entries, prepared, TIP, NONE, names).find(r => r.txHash === hash(2))).not.toHaveProperty('proposer');
  });
});

describe('the on-chain signers (GV-112)', () => {
  /** A transaction whose witnesses are `signers`' signatures over its id, and one forged witness when asked. */
  async function signedTx(signers: readonly Ed25519PrivateKey[], forged?: Ed25519PrivateKey): Promise<{ id: string; cbor: string }> {
    const body = {
      inputs: [{ txId: Cardano.TransactionId('e'.repeat(64)), index: 0 }],
      outputs: [{ address: Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, { type: Cardano.CredentialType.KeyHash, hash: 'aa'.repeat(28) as unknown as Cardano.Credential['hash'] }).toAddress().toBech32() as unknown as Cardano.PaymentAddress, value: { coins: 2_000_000n } }],
      fee: 180_000n,
    };
    const unsigned = Serialization.Transaction.fromCore({ id: Cardano.TransactionId('0'.repeat(64)), body, witness: { signatures: new Map() } });
    const id = String(unsigned.getId());
    const signatures = new Map<Ed25519PublicKeyHex, Ed25519SignatureHex>();
    for (const key of signers) signatures.set(key.toPublic().hex(), key.sign(HexBlob(id)).hex());
    // A key that signed something else: present in the witness set, never a signer.
    if (forged) signatures.set(forged.toPublic().hex(), forged.sign(HexBlob('f'.repeat(64))).hex());
    const tx = Serialization.Transaction.fromCore({ id: Cardano.TransactionId(id), body, witness: { signatures } });
    return { id, cbor: tx.toCbor() };
  }
  const key = (byte: number) => Ed25519PrivateKey.fromNormalBytes(new Uint8Array(32).fill(byte));
  const hashOf = (k: Ed25519PrivateKey) => k.toPublic().hash().hex();

  it('names only the keys whose witness verifies over the transaction id', async () => {
    await ready();
    const [a, b, c] = [key(1), key(2), key(3)];
    const tx = await signedTx([a, b], c);
    expect(verifiedSigners(tx.cbor, tx.id)).toEqual([hashOf(a), hashOf(b)].sort());
    // Other bytes for the id asked: nobody.
    expect(verifiedSigners(tx.cbor, hash(9))).toEqual([]);
    expect(verifiedSigners('00', tx.id)).toEqual([]);
  });

  it('writes the vault\u2019s participants who signed into `signers`, whatever the options, named only when asked, and nobody else', async () => {
    await ready();
    const [a, b, stranger] = [key(1), key(2), key(4)];
    const credentials = new Map([[hashOf(a), 'aa'], [hashOf(b), 'bb']]);
    const signed = new Map(entries);
    signed.set(hash(2), { ...(entries.get(hash(2)) as LedgerEntry), signers: [hashOf(a), hashOf(stranger)] });
    // Named only when who approved is asked for: otherwise by key hash, as the chain names them.
    expect(exportRows(history, signed, new Map(), TIP, ALL, names, k => credentials.get(k)).find(r => r.txHash === hash(2))?.signers).toEqual(['Adam']);
    const rows = exportRows(history, signed, new Map(), TIP, NONE, names, k => credentials.get(k));
    const row = rows.find(r => r.txHash === hash(2));
    expect(row?.signers).toEqual(['aa']);
    expect(rows.find(r => r.txHash === hash(1))).not.toHaveProperty('signers');
    const csv = geroCsv(rows, VAULT_ID, NONE).split('\r\n');
    const line = csv.find(l => l.startsWith(`${hash(2)}#0`)) as string;
    expect(line.split(',')[GERO_CSV_HEADER.indexOf('signers')]).toBe('aa');
    const json = JSON.parse(geroJson(rows, { vaultId: VAULT_ID, network: 'preprod', exportedAt: 0, tipHeight: TIP }, NONE)) as { rows: { txHash: string; signers?: string[]; approvers?: string[] }[] };
    expect(json.rows.find(r => r.txHash === hash(2))).toMatchObject({ signers: ['aa'] });
    expect(json.rows.find(r => r.txHash === hash(2))).not.toHaveProperty('approvers');
  });
});
