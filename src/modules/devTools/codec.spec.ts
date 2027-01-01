import { describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { ed25519 } from '@noble/curves/ed25519';
import { fromHex, toHex } from '@/shared/gerovault/decode/cbor';
import { example, fileText, inspect, maxChars, pretty, tools } from './codec';
import { addWitnesses, reviewProblem } from './transactionImport';

const cbor = example('transaction', 'textHex');
const item = inspect('transaction', cbor).transaction!;
const testnet = Cardano.NetworkId.Testnet;
const witnessFor = (byte: number, id = String(item.tx.id)) => {
  const key = new Uint8Array(32).fill(byte);
  const signature = ed25519.sign(fromHex(id), key);
  return 'a10081825820' + toHex(ed25519.getPublicKey(key)) + '5840' + toHex(signature);
};

describe('developer tools', () => {
  it.each(tools)('decodes the %s example', tool => {
    expect(inspect(tool, example(tool, 'textHex')).output).not.toBe('');
  });
  it('accepts binary, hex and JSON text envelopes for the same transaction', () => {
    for (const data of [fromHex(cbor), new TextEncoder().encode(' 0x' + cbor + '\n'),
      new TextEncoder().encode(JSON.stringify({ type: 'Tx ConwayEra', cborHex: cbor }))]) {
      expect(inspect('transaction', fileText(data)).transaction?.cbor).toBe(cbor);
    }
    expect(item.tx.body.fee).toBe(170000n);
    expect(item.tx.body.outputs[0].value.coins).toBe(1000000n);
  });
  it('counts decoded bytes and shows the transaction and output index together', () => {
    expect(inspect('transaction', JSON.stringify({ cborHex: ' 0x' + cbor + ' ' })).cborBytes).toBe(cbor.length / 2);
    const utxo = example('utxo', 'textHex');
    const decoded = inspect('utxo', utxo);
    expect(decoded.cborBytes).toBe(utxo.length / 2);
    expect(decoded.utxoRef).toBe('00'.repeat(32) + '#0');
    expect(inspect('witness', 'a0').cborBytes).toBe(1);
  });
  it('rejects malformed, multiple, unsupported and oversized payloads', () => {
    for (const raw of ['0', 'zz', '{}', 'a0', cbor + '00', cbor.replace('84a3', '84a40201'), cbor.replace('84a3', '84a4186301')]) {
      expect(() => inspect('transaction', raw)).toThrow();
    }
    expect(() => fileText(new Uint8Array(maxChars + 1))).toThrow('tooLarge');
    expect(() => inspect('transaction', 'ff'.repeat(65537))).toThrow('tooLarge');
    expect(() => inspect('witness', cbor)).toThrow('badWitness');
  });
  it('preserves large numbers, bytes and distinct metadata key types', () => {
    const map = new Map<unknown, unknown>([[1n, 9007199254740993n], ['1', new Uint8Array([10, 255])]]);
    expect(JSON.parse(pretty(map)).entries).toEqual([
      { key: { type: 'bigint', value: '1' }, value: '9007199254740993' },
      { key: { type: 'string', value: '1' }, value: { bytes: '0aff' } },
    ]);
  });
  it('converts addresses in both directions, including a mainnet stake address', () => {
    for (const raw of ['e1' + '33'.repeat(28), '01' + '42'.repeat(56), example('address', 'textHex')]) {
      expect(inspect('address', inspect('address', raw).output).output).toBe(raw);
    }
  });
  it('keeps meaningful whitespace and rejects malformed UTF-8 and non-decimal amounts', () => {
    const text = ' Gero 👋\n';
    expect(inspect('utilities', inspect('utilities', text).output, 'hexText').output).toBe(text);
    expect(() => inspect('utilities', 'ff', 'hexText')).toThrow('badText');
    for (const amount of ['1.5', '1,000', '-1', '0x10', ' ', '18446744073709551616']) {
      expect(() => inspect('utilities', amount, 'lovelace')).toThrow('badAmount');
    }
    expect(inspect('utilities', '1000000', 'lovelace').output).toBe('1a000f4240');
    expect(JSON.parse(inspect('utilities', '1a000f4240', 'value').output).coins).toBe('1000000');
  });
});

describe('imported transaction review', () => {
  it('refuses a different network, a failure flag, uncommitted metadata and bad signatures', () => {
    expect(reviewProblem(item, testnet)).toBeNull();
    expect(reviewProblem(item, Cardano.NetworkId.Mainnet)).toBe('dev.wrongNetwork');
    const check = (raw: string) => reviewProblem(inspect('transaction', raw).transaction!, testnet);
    expect(check(cbor.replace('f5f6', 'f4f6'))).toBe('dev.markedFailed');
    expect(check(cbor.slice(0, -2) + 'a10101')).toBe('dev.badMetadata');
    expect(check(cbor.replace('a0f5f6', example('witness', 'textHex') + 'f5f6'))).toBe('dev.badSignatures');
  });
  it('preserves body bytes and previous signatures across two wallets, rejects unrelated ones', async () => {
    const a = await addWitnesses(item, witnessFor(1));
    const partial = inspect('transaction', a).transaction!;
    expect(reviewProblem(partial, testnet)).toBeNull();
    const combined = await addWitnesses(partial, witnessFor(2));
    const readBody = (hex: string) => Serialization.Transaction.fromCbor(Serialization.TxCBOR(hex)).body().toCbor();
    expect(readBody(combined)).toBe(readBody(cbor));
    expect(inspect('transaction', combined).transaction?.tx.witness.signatures.size).toBe(2);
    await expect(addWitnesses(partial, witnessFor(1))).rejects.toThrow();
    await expect(addWitnesses(partial, witnessFor(2, '00'.repeat(32)))).rejects.toThrow();
    await expect(addWitnesses(item, 'a0')).rejects.toThrow();
  });
});
