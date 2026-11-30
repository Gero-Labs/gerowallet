// The ledger export (GV-45): rows from this device's reading, provider-only rows without amounts,
// settlement from the tip, notes and signers only when asked, unpriced cells left empty, Koinly's
// universal CSV, and cells a spreadsheet would run as formulas neutralised.
import { describe, expect, it } from 'vitest';
import type { VaultHistoryEntry } from '@/modules/gerovault/contracts';
import type { HistoryProposal } from './historyDisplay';
import type { LedgerEntry } from './ledger';
import { csvCell, exportFileName, exportRows, exportSummary, geroCsv, geroJson, koinlyCsv, statusOf, type ExportOptions } from './ledgerExport';

const POLICY = 'cd'.repeat(28);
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
const ALL: ExportOptions = { memos: true, signers: true, notFinal: true };
const NONE: ExportOptions = { memos: false, signers: false, notFinal: true };

describe('the ledger export', () => {
  it('reads settlement from the tip: settled at 15 blocks, final at 2,160', () => {
    expect(statusOf(TIP - 13, TIP)).toBe('pending');
    expect(statusOf(TIP - 14, TIP)).toBe('settled');
    expect(statusOf(TIP - 2159, TIP)).toBe('final');
    expect(statusOf(null, TIP)).toBe('pending');
  });

  it('exports what this device read, and a provider-only row without amounts', () => {
    const rows = exportRows(history, entries, proposals, TIP, NONE, names);
    expect(rows.map(r => [r.kind, r.status, r.reconciled])).toEqual([
      ['provider_only', 'pending', false],
      ['moved', 'settled', true],
      ['sent', 'final', true],
      ['received', 'final', true],
    ]);
    expect(rows[2]).toMatchObject({ lovelaceOut: 230_500_000n, feeLovelace: 180_000n, counterparty: PAYEE });
    expect(rows[3]).toMatchObject({ lovelaceIn: 1_000_000_000n, feeLovelace: 0n });
    expect(rows.some(r => r.memo !== undefined || r.signedBy !== undefined)).toBe(false);
    expect(exportSummary(rows)).toEqual({ total: 4, reconciled: 3, providerOnly: 1, notSettled: 1, unpriced: 4, rolledBack: 0 });
  });

  it('carries notes and signers only when asked, and leaves out what is not final when asked', () => {
    const rows = exportRows(history, entries, proposals, TIP, ALL, names);
    expect(rows[2]).toMatchObject({ memo: '=HYPERLINK("x")', signedBy: ['Adam', 'Bob'] });
    expect(exportRows(history, entries, proposals, TIP, { ...NONE, notFinal: false }, names).map(r => r.txHash)).toEqual([hash(2), hash(1)]);
  });

  it('writes Gero CSV with empty fiat cells, never zero, and a note that cannot run as a formula', () => {
    const csv = geroCsv(exportRows(history, entries, proposals, TIP, ALL, names), ALL);
    const lines = csv.trimEnd().split('\r\n');
    expect(lines[0]).toBe('date_utc,tx_hash,block_height,status,reconciled,kind,ada_in,ada_out,tokens_in,tokens_out,fee_ada,counterparty,value_fiat,fiat_currency,priced,memo,signed_by');
    expect(lines[3]).toContain(',sent,0.000000,230.500000,,,0.180000,');
    expect(lines[3]).toContain(',,,false,"\'=HYPERLINK(""x"")",Adam; Bob');
    expect(lines[4]).toContain(`500 ${POLICY}.474552`);
    expect(lines[1]).toContain(',pending,false,provider_only,,,,,,');
  });

  it('writes Gero JSON with every amount as a string and no price', () => {
    const json = JSON.parse(geroJson(exportRows(history, entries, proposals, TIP, NONE, names), { vaultId: 'ab'.repeat(32), network: 'preprod', exportedAt: 1_796_100_000_000, tipHeight: TIP }, NONE));
    expect(json).toMatchObject({ format: 'gero-vault-ledger/v1', tipHeight: TIP, summary: { total: 4, unpriced: 4 } });
    expect(json.rows[3]).toMatchObject({ kind: 'received', lovelaceIn: '1000000000', tokensIn: [{ policyId: POLICY, assetNameHex: '474552', quantity: '500' }], fiat: null });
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
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('plain')).toBe('plain');
    expect(exportFileName('ab'.repeat(32), 'koinly_csv', Date.UTC(2026, 11, 1))).toBe('gerovault-abababab-koinly-2026-12-01.csv');
  });
});
