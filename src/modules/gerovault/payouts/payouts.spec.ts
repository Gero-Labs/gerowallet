// A vault's batch payout (GV-94): every row checked with the spend page's rules, then split into
// proposals that fit, each spending its own UTxOs.
import { beforeAll, describe, expect, it } from 'vitest';
import { Cardano } from '@cardano-sdk/core';
import { spendContextOf, type VaultSpendContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { TEST_PARAMS, fundingTransaction, lovelaceOutput, payeeAddress, seededRandom, testReader } from '@/modules/gerovault/spend/__fixtures__/testVault';
import { drepVault } from '@/modules/gerovault/governance/__fixtures__/govFixture';
import { parsePayoutList, type PayoutContext } from './payoutList';
import { splitPayout } from './payoutSplit';

const POLICY = 'ab'.repeat(28);
const GUILD = `${POLICY}${Buffer.from('GUILD').toString('hex')}`;
let context: VaultSpendContext;

beforeAll(async () => {
  context = await spendContextOf((await drepVault()).record);
});

const payout = (over: Partial<PayoutContext['holdings']> = {}): PayoutContext => ({
  networkId: context.networkId,
  holdings: { lovelace: 900_000_000n, assets: new Map([[GUILD, 10_000n]]), ...over },
  coinsPerUtxoByte: TEST_PARAMS.coinsPerUtxoByte,
});

/** The same payment key and stake key as `payeeAddress`, on mainnet. */
function mainnetAddress(): string {
  const bytes = Cardano.Address.fromBech32(payeeAddress()).toBytes();
  const header = ((parseInt(bytes.slice(0, 2), 16) & 0xf0) | 1).toString(16).padStart(2, '0');
  return Cardano.Address.fromBytes(`${header}${bytes.slice(2)}` as never).toBech32();
}

describe('reading a payout list', () => {
  it('reads payments with ADA and tokens, by name or asset id, and skips the header, comments and blanks', () => {
    const list = parsePayoutList([
      'address, ada, tokens',
      `${payeeAddress('a1')}, 450`,
      '',
      '# a comment',
      `${payeeAddress('a2')}; 1200.5; 5000 GUILD`,
      `${payeeAddress('a3')}\t0\t10 ${GUILD}`,
    ].join('\n'), payout({ lovelace: 2_000_000_000n }));
    expect(list.problems).toEqual([]);
    expect(list.rows.map(r => r.line)).toEqual([2, 5, 6]);
    expect(list.rows[0].recipient).toMatchObject({ lovelace: 450_000_000n });
    expect(list.rows[1].recipient.assets?.get(Cardano.AssetId(GUILD))).toBe(5000n);
    // 0 ADA with tokens pays the minimum the output needs.
    expect(list.rows[2].recipient.lovelace > 0n).toBe(true);
    expect(list.totals.assets.get(GUILD)).toBe(5010n);
    expect(list.shortfalls).toEqual([]);
  });

  it.each([
    ['an address on another network', () => `${mainnetAddress()}, 5`, 'wrong_network'],
    ['something that is not an address', () => 'hello, 5', 'address'],
    ['an amount with seven decimals', () => `${payeeAddress()}, 1.1234567`, 'amount'],
    ['no amount column', () => payeeAddress(), 'columns'],
    ['a token the vault does not hold', () => `${payeeAddress()}, 5, 3 NOPE`, 'token_unknown'],
    ['a token quantity that does not read', () => `${payeeAddress()}, 5, 1.5 GUILD`, 'token_amount'],
    ['less ADA than an output needs', () => `${payeeAddress()}, 0.5`, 'below_min_ada'],
    ['nothing to pay', () => `${payeeAddress()}, 0`, 'amount'],
  ])('flags %s with its line', (_, line, problem) => {
    const list = parsePayoutList(`${payeeAddress('a1')}, 2\n${line()}`, payout());
    expect(list.rows.map(r => r.line)).toEqual([1]);
    expect(list.problems).toEqual([expect.objectContaining({ line: 2, problem })]);
  });

  it('says what the list pays beyond what the vault holds', () => {
    const list = parsePayoutList(`${payeeAddress('a1')}, 600\n${payeeAddress('a2')}, 400, 20000 GUILD`, payout());
    expect(list.shortfalls).toEqual([
      { unit: 'lovelace', need: 1_000_000_000n, have: 900_000_000n },
      { unit: GUILD, need: 20_000n, have: 10_000n },
    ]);
  });
});

describe('splitting a payout into proposals', () => {
  const rowsOf = (n: number, ada = '2') => parsePayoutList(
    Array.from({ length: n }, (_, i) => `${payeeAddress((0x10 + (i % 200)).toString(16).padStart(2, '0'))}, ${ada}`).join('\n'),
    { ...payout(), holdings: { lovelace: 10_000_000_000n, assets: new Map() } },
  ).rows;

  async function split(rows: ReturnType<typeof rowsOf>, outputs: bigint[]) {
    const { reader } = testReader([fundingTransaction(outputs.map(l => lovelaceOutput(context.baseAddress, l)))]);
    return splitPayout(rows, { context, utxos: await reader.utxos(context.baseAddress), protocolParameters: TEST_PARAMS, currentSlot: 70_000_000, txCbor: reader.txCbor, random: seededRandom(5) });
  }

  it('fits a short list in one proposal', async () => {
    const result = await split(rowsOf(12), [300_000_000n]);
    expect(result.ok && result.parts.map(p => p.rows.length)).toEqual([12]);
  });

  it('splits a long list in order, each part spending its own UTxOs', async () => {
    const rows = rowsOf(200);
    const result = await split(rows, [300_000_000n, 300_000_000n, 300_000_000n, 300_000_000n]);
    if (result.ok === false) throw new Error(result.reason);
    expect(result.parts.length).toBeGreaterThan(1);
    expect(result.parts.flatMap(p => p.rows.map(r => r.line))).toEqual(rows.map(r => r.line));
    const inputs = result.parts.flatMap(p => p.built.inputs.map(i => `${i.txId}#${i.index}`));
    expect(new Set(inputs).size).toBe(inputs.length);
  });

  it('refuses to split a vault whose funds sit in one UTxO, rather than build proposals that collide', async () => {
    expect(await split(rowsOf(200), [900_000_000n])).toMatchObject({ ok: false, reason: 'too_few_utxos' });
  });

  it('says when the vault cannot cover the list', async () => {
    expect(await split(rowsOf(3, '200'), [300_000_000n])).toMatchObject({ ok: false, reason: 'funds' });
  });
});
