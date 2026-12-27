import { describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { getUtxos } from '@/chrome/serialization';
import { MAX_ANSWER_BYTES, answerBytes } from './answerSize';
import { cardanoUtxosAnswer } from './cardanoUtxosAnswer';

const ADDRESS = Cardano.PaymentAddress('addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp');
const POLICY = 'aa'.repeat(28);
const ADA = 1_000_000n;

function utxo(n: number, coins: bigint, assets?: Map<Cardano.AssetId, bigint>): Cardano.Utxo {
  const txId = Cardano.TransactionId(n.toString(16).padStart(64, '0'));
  return [{ txId, index: 0, address: ADDRESS }, { address: ADDRESS, value: { coins, assets } }];
}

const coins = (hexes: string[]) => hexes.map((hex) => Serialization.TransactionUnspentOutput.fromCbor(HexBlob(hex)).output().amount().coin());
const amount = (lovelace: bigint) => String(new Serialization.Value(lovelace).toCbor());
const everything = (utxos: Cardano.Utxo[], collateral?: Cardano.Utxo) =>
  getUtxos(undefined, undefined, utxos, collateral as Cardano.Utxo).map((entry) => String(entry.toCbor()));

function result(params: unknown, utxos: Cardano.Utxo[], collateral?: Cardano.Utxo): string[] {
  const answer = cardanoUtxosAnswer(params, utxos, collateral as Cardano.Utxo);
  if (!('result' in answer) || !answer.result) throw new Error('no UTxOs in the answer');
  return answer.result;
}

/** 1,700 UTxOs of 1.001 to 2.7 ADA: some 350 KB, where the relay takes about 80. */
const many = Array.from({ length: 1700 }, (_, i) => utxo(i + 1, ADA + BigInt(i + 1) * 1000n));

describe('cardanoUtxosAnswer', () => {
  it('sends every UTxO when they fit', () => {
    const few = [utxo(3, 5n * ADA), utxo(1, 2n * ADA), utxo(2, 9n * ADA)];
    for (const none of [undefined, null, {}, [], [null, null]]) expect(result(none, few)).toEqual(everything(few));
    expect(result({}, few, few[1])).toEqual(everything(few, few[1]));
    expect(result({}, [])).toEqual([]);
  });

  it('sends the UTxOs with the most ADA when not all fit', () => {
    const hexes = result({}, many);
    expect(answerBytes(hexes)).toBeLessThanOrEqual(MAX_ANSWER_BYTES);
    expect(answerBytes(hexes)).toBeGreaterThan(MAX_ANSWER_BYTES - 500);
    // The last ones hold the most, and they keep the usual order.
    expect(hexes).toEqual(everything(many).slice(-hexes.length));
  });

  it('never sends the collateral', () => {
    const collateral = many[1699];
    expect(coins(result({}, many, collateral))).not.toContain(collateral[1].value.coins);
  });

  it('passes over a UTxO that is too large by itself', () => {
    const assets = new Map(Array.from({ length: 1500 }, (_, i) => [Cardano.AssetId(POLICY + i.toString(16).padStart(64, '0')), 1n] as const));
    const huge = utxo(9999, 900n * ADA, assets);
    expect(coins(result({}, [huge, utxo(1, ADA), utxo(2, 2n * ADA)]))).toEqual([ADA, 2n * ADA]);
  });

  it('covers an amount from the largest UTxOs when the usual selection is too large', () => {
    // Smallest first, 500 ADA takes some 400 UTxOs, which do not fit; the largest ones do.
    const hexes = result({ amount: amount(500n * ADA) }, many);
    expect(answerBytes(hexes)).toBeLessThanOrEqual(MAX_ANSWER_BYTES);
    expect(coins(hexes).reduce((sum, coin) => sum + coin, 0n)).toBeGreaterThanOrEqual(500n * ADA);
  });

  it('keeps the usual selection for an amount that fits', () => {
    const usual = getUtxos(amount(20n * ADA), undefined, many, undefined as unknown as Cardano.Utxo).map((entry) => String(entry.toCbor()));
    expect(result({ amount: amount(20n * ADA) }, many)).toEqual(usual);
  });

  it('says so when what fits does not cover the amount, and null when the wallet lacks it', () => {
    expect(cardanoUtxosAnswer({ amount: amount(2500n * ADA) }, many, undefined as unknown as Cardano.Utxo)).toEqual({ error: expect.stringContaining('pages') });
    expect(cardanoUtxosAnswer({ amount: amount(9000n * ADA) }, many, undefined as unknown as Cardano.Utxo)).toEqual({ result: null });
  });

  it('counts the tokens of an amount too, not only its ADA', () => {
    const asset = Cardano.AssetId(`${POLICY}58`);
    const target = (quantity: bigint) => ({ amount: String(Serialization.Value.fromCore({ coins: 500n * ADA, assets: new Map([[asset, quantity]]) }).toCbor()) });
    // Held with little ADA, it is left out of what fits; held with a lot, it is sent.
    const small = [...many, utxo(5000, ADA, new Map([[asset, 5n]]))];
    const large = [...many, utxo(5000, 50n * ADA, new Map([[asset, 5n]]))];
    expect(cardanoUtxosAnswer(target(5n), small, undefined as unknown as Cardano.Utxo)).toEqual({ error: expect.stringContaining('pages') });
    expect(coins(result(target(5n), large))).toContain(50n * ADA);
    expect(cardanoUtxosAnswer(target(6n), large, undefined as unknown as Cardano.Utxo)).toEqual({ error: expect.stringContaining('pages') });
  });

  it('never cuts a page short, whether it is asked for by name or by position', () => {
    const page = { page: 1, limit: 1000 };
    const all = everything(many);
    expect(result({ paginate: page }, many)).toEqual(all.slice(1000, 2000));
    expect(result([null, page], many)).toEqual(all.slice(1000, 2000));
    expect(result([null, { page: 0, limit: 20 }], many)).toEqual(all.slice(0, 20));
  });

  it('reads an amount given by position', () => {
    expect(result([amount(ADA), null], many)).toHaveLength(1);
  });
});
