import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { fromHex, readArray, readMap, readUint, toHex } from '@/shared/gerovault/decode/cbor';

export const tools = ['transaction', 'witness', 'utxo', 'address', 'utilities'] as const;
export type Tool = typeof tools[number];
export const conversions = ['textHex', 'hexText', 'lovelace', 'value'] as const;
export type Conversion = typeof conversions[number];
export const maxChars = 160 * 1024;
const maxBytes = 64 * 1024;

export interface Inspection {
  output: string;
  facts: [string, string][];
  cborBytes?: number;
  utxoRef?: string;
  transaction?: { cbor: string; tx: Cardano.Tx };
}

export class InputError extends Error {}

export function hexInput(text: string): HexBlob {
  const hex = text.trim().replace(/^0x/i, '').replace(/\s/g, '');
  if (hex.length > maxBytes * 2) throw new InputError('tooLarge');
  if (!hex || hex.length % 2 || /[^a-f\d]/i.test(hex)) throw new InputError('badHex');
  return HexBlob(hex.toLowerCase());
}

export function fileText(bytes: Uint8Array): string {
  if (bytes.length > maxChars) throw new InputError('tooLarge');
  // A binary transaction/UTxO starts with an array, a witness set with a map.
  if ([4, 5].includes(bytes[0] >> 5)) return toHex(bytes);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function envelope(input: string): string {
  if (!input.trimStart().startsWith('{')) return input;
  try {
    const { cborHex } = JSON.parse(input);
    if (typeof cborHex === 'string') return cborHex;
  } catch { /* Use a single error without interpolating pasted data. */ }
  throw new InputError('badEnvelope');
}

// Keep ordinary string-keyed asset and signature maps readable. Metadata and
// Plutus maps can contain e.g. both integer 1 and text "1" at the same level.
export function pretty(value: unknown): string {
  const typedKey = (key: unknown) => ({
    type: key instanceof Uint8Array ? 'bytes' : typeof key, value: key,
  });
  return JSON.stringify(value, (_key, item) => {
    if (typeof item === 'bigint') return item.toString();
    if (item instanceof Uint8Array) return { bytes: toHex(item) };
    if (item instanceof Map) {
      return Array.from(item.keys()).every(k => typeof k === 'string')
        ? Object.fromEntries(item)
        : { entries: Array.from(item, ([key, val]) => ({ key: typedKey(key), value: val })) };
    }
    if (item instanceof Set) return Array.from(item);
    return item;
  }, 2);
}

function singleItem(hex: HexBlob) {
  const reader = new Serialization.CborReader(hex);
  reader.skipValue();
  if (reader.getBytesRemaining() !== 0) throw new InputError('trailing');
}

// Fail closed on transaction fields that the review cannot interpret.
function checkFields(bytes: Uint8Array, allowed: readonly number[]) {
  const seen = new Set<bigint>();
  for (const [key] of readMap(bytes, 'fields')) {
    const n = readUint(key, 'field');
    if (seen.has(n) || !allowed.includes(Number(n))) throw new InputError('badFields');
    seen.add(n);
  }
  return seen;
}

export function transactionFromHex(hex: HexBlob): Cardano.Tx {
  const frame = readArray(fromHex(hex), 'transaction');
  if (frame.length !== 3 && frame.length !== 4) throw new InputError('badTransaction');
  const fields = checkFields(frame[0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);
  if (![0n, 1n, 2n].every(n => fields.has(n))) throw new InputError('badTransaction');
  checkFields(frame[1], [0, 1, 2, 3, 4, 5, 6, 7]);
  const tx = Serialization.Transaction.fromCbor(Serialization.TxCBOR(hex));
  // Bind the SDK review to the original body and witness set, including a
  // definite frame and the actual validity flag on modern transactions.
  if (tx.body().toCbor() !== toHex(frame[0]) || tx.witnessSet().toCbor() !== toHex(frame[1]) ||
      (frame.length === 4 && toHex(frame[2]) !== (tx.isValid() ? 'f5' : 'f4'))) throw new InputError('badTransaction');
  return tx.toCore();
}

function inspectAddress(input: string): Inspection {
  const text = input.trim();
  const bech = /^(addr|stake)(_test)?1/i.test(text);
  const addr = bech ? Cardano.Address.fromBech32(text) : Cardano.Address.fromBytes(hexInput(text));
  const canonical = addr.toBech32();
  if (bech && canonical !== text.toLowerCase()) throw new InputError('badAddress');
  const kind = addr.asBase() ? 'base' : addr.asEnterprise() ? 'enterprise' : addr.asReward() ? 'reward' : 'pointer';
  return {
    output: bech ? addr.toBytes() : canonical,
    facts: [['common.type', 'dev.' + kind], ['common.network', networkKey(addr.getNetworkId())],
      ['dev.format', bech ? 'Hex' : 'Bech32']],
  };
}

function networkKey(id: number): string {
  return id === 1 ? 'dev.mainnet' : id === 0 ? 'dev.testnet' : String(id);
}

function convert(input: string, mode: Conversion): Inspection {
  const facts: Inspection['facts'] = [];
  if (mode === 'textHex') {
    const bytes = new TextEncoder().encode(input);
    if (bytes.length > maxBytes) throw new InputError('tooLarge');
    return { output: toHex(bytes), facts };
  }
  if (mode === 'lovelace') {
    const digits = input.trim();
    if (!/^\d{1,20}$/.test(digits) || BigInt(digits) > 0xffffffffffffffffn) throw new InputError('badAmount');
    return { output: Serialization.Value.fromCore({ coins: BigInt(digits) }).toCbor(), facts };
  }
  const hex = hexInput(input);
  if (mode === 'hexText') return { output: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fromHex(hex)), facts };
  singleItem(hex);
  const value = Serialization.Value.fromCbor(hex).toCore();
  return { output: pretty(value), cborBytes: hex.length / 2,
    facts: [['transactions.lovelace', String(value.coins)], ['assets.assets', String(value.assets?.size ?? 0)]] };
}

export function inspect(tool: Tool, input: string, mode: Conversion = 'textHex'): Inspection {
  if (input.length > maxChars) throw new InputError('tooLarge');
  try {
    if (tool === 'utilities') return convert(input, mode);
    if (tool === 'address') return inspectAddress(input);
    const hex = hexInput(envelope(input));
    const cborBytes = hex.length / 2;
    singleItem(hex);
    if (tool === 'transaction') {
      const tx = transactionFromHex(hex);
      return {
        transaction: { cbor: hex, tx }, output: pretty(tx), cborBytes,
        facts: [['gerovault.spend.sheet.inputs', String(tx.body.inputs.length)], ['gerovault.history.outputs', String(tx.body.outputs.length)],
          ['dev.fee', String(tx.body.fee)], ['gerovault.home.signatures.title', String(tx.witness.signatures.size)]],
      };
    }
    if (tool === 'witness') {
      checkFields(fromHex(hex), [0, 1, 2, 3, 4, 5, 6, 7]);
      const set = Serialization.TransactionWitnessSet.fromCbor(hex).toCore();
      return { output: pretty(set), cborBytes, facts: [['gerovault.home.signatures.title', String(set.signatures.size)],
        ['dev.scripts', String(set.scripts?.length ?? 0)], ['dev.datums', String(set.datums?.length ?? 0)],
        ['dev.redeemers', String(set.redeemers?.length ?? 0)]] };
    }
    const item = Serialization.TransactionUnspentOutput.fromCbor(hex).toCore();
    return { output: pretty(item), cborBytes, utxoRef: `${item[0].txId}#${item[0].index}`,
      facts: [['transactions.lovelace', String(item[1].value.coins)],
      ['assets.assets', String(item[1].value.assets?.size ?? 0)], ['dev.index', String(item[0].index)]] };
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError(({ transaction: 'badTransaction', address: 'badAddress', witness: 'badWitness',
      utxo: 'badUtxo', utilities: mode === 'hexText' ? 'badText' : 'badValue' })[tool]);
  }
}

const inputRef = '825820' + '00'.repeat(32) + '00';
const address = '60' + '11'.repeat(28);
const output = '82581d' + address + '1a000f4240';
const witness = 'a10081825820' + 'aa'.repeat(32) + '5840' + 'bb'.repeat(64);
export function example(tool: Tool, mode: Conversion): string {
  const utilities = { textHex: 'Gero 👋', hexText: '4765726f20f09f918b', lovelace: '1000000', value: '1a000f4240' };
  return { transaction: '84a30081' + inputRef + '0181' + output + '021a00029810a0f5f6', witness,
    utxo: '82' + inputRef + output, address, utilities: utilities[mode] }[tool];
}
