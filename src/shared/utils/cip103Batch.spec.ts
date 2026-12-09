import { describe, expect, it } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import {
  BatchDecodeError,
  MAX_SIGN_TXS,
  batchFailureMessage,
  batchHistoryRecords,
  chainedOwnUtxos,
  decodeBatch,
  parseSignTxsRequest,
} from './cip103Batch';
import { walletWitnessPlan, type KeySet } from './keyCreds';

const address = (byte: string) => Cardano.EnterpriseAddress.fromCredentials(Cardano.NetworkId.Testnet, {
  type: Cardano.CredentialType.KeyHash,
  hash: Hash28ByteBase16(byte.repeat(28)),
}).toAddress().toBech32();
const OWN = address('11');
const OTHER = address('22');
const isOwn = (a: string) => a === OWN;

function txCbor(inputs: { txId: string; index: number }[], outputs: { address: string; coins: bigint }[]): string {
  return Serialization.Transaction.fromCore({
    id: undefined as never,
    body: {
      inputs: inputs.map((i) => ({ txId: Cardano.TransactionId(i.txId), index: i.index })),
      outputs: outputs.map((o) => ({ address: Cardano.PaymentAddress(o.address), value: { coins: o.coins } })),
      fee: 170000n,
    },
    witness: { signatures: new Map() },
  }).toCbor();
}

// tx0 pays the wallet (output 0) and someone else (output 1); tx1 spends tx0#0.
const tx0 = txCbor([{ txId: 'a'.repeat(64), index: 0 }], [{ address: OWN, coins: 5_000_000n }, { address: OTHER, coins: 2_000_000n }]);
const tx0Id = String(Serialization.Transaction.fromCbor(Serialization.TxCBOR(tx0)).getId());
const tx1 = txCbor([{ txId: tx0Id, index: 0 }], [{ address: OTHER, coins: 4_800_000n }]);

describe('parseSignTxsRequest', () => {
  it('keeps the cbor (lower-cased) and partialSign of each item, nothing else', () => {
    expect(parseSignTxsRequest([{ cbor: 'AB', partialSign: true, extra: 1 }, { cbor: 'cd' }]))
      .toEqual({ txs: [{ cbor: 'ab', partialSign: true }, { cbor: 'cd', partialSign: false }] });
  });

  it.each([
    ['not an array', 'ab'],
    ['an empty array', []],
    ['too many', Array.from({ length: MAX_SIGN_TXS + 1 }, () => ({ cbor: 'ab' }))],
    ['a non-object item', ['ab']],
    ['a non-hex cbor', [{ cbor: 'zz' }]],
    ['an odd-length cbor', [{ cbor: 'abc' }]],
    ['a non-boolean partialSign', [{ cbor: 'ab', partialSign: 'yes' }]],
  ])('refuses %s', (_name, raw) => {
    expect('reason' in parseSignTxsRequest(raw)).toBe(true);
  });
});

describe('decodeBatch', () => {
  it('decodes each transaction with the id the signer hashes', () => {
    const batch = decodeBatch([tx0, tx1]);
    expect(batch.map((b) => String(b.id))).toEqual([tx0Id, String(Serialization.Transaction.fromCbor(Serialization.TxCBOR(tx1)).getId())]);
  });

  it('names the transaction that does not decode', () => {
    expect(() => decodeBatch([tx0, 'deadbeef'])).toThrow(BatchDecodeError);
    try { decodeBatch([tx0, 'deadbeef']); } catch (e) { expect((e as BatchDecodeError).index).toBe(1); }
  });

  it('refuses the same transaction twice', () => {
    try {
      decodeBatch([tx0, tx1, tx0]);
      expect.unreachable();
    } catch (e) {
      expect((e as BatchDecodeError).index).toBe(2);
    }
  });
});

describe('chainedOwnUtxos', () => {
  const batch = decodeBatch([tx0, tx1]);

  it('gives the first transaction nothing', () => {
    expect(chainedOwnUtxos(batch, 0, isOwn)).toEqual([]);
  });

  it('gives a later transaction only the earlier outputs at the wallet\'s own addresses, keyed by their own id', () => {
    const utxos = chainedOwnUtxos(batch, 1, isOwn);
    expect(utxos).toHaveLength(1);
    const [input, output] = utxos[0];
    expect(String(input.txId)).toBe(tx0Id);
    expect(input.index).toBe(0);
    expect(String(output.address)).toBe(OWN);
    expect(output.value.coins).toBe(5_000_000n);
  });

  it('never offers what someone else is paid', () => {
    const utxos = chainedOwnUtxos(batch, 2, isOwn);
    expect(utxos.every(([, out]) => String(out.address) === OWN)).toBe(true);
  });
});

// The signer resolves an input only through the UTxOs it is given and skips one it cannot find,
// so without the chained output the wallet would sign nothing for tx1 (worker SIGN_TXS).
describe('signing a chained input', () => {
  const keys = { payment: [{ address: OWN, cred: '11'.repeat(28), path: "m/1852'/1815'/0'/0/0" }] } as unknown as KeySet;
  const batch = decodeBatch([tx0, tx1]);

  it('finds the wallet key for the earlier transaction\'s output', () => {
    const plan = walletWitnessPlan(batch[1].tx, keys, chainedOwnUtxos(batch, 1, isOwn));
    expect(plan.inputs).toHaveLength(1);
    expect(plan.inputs[0].key?.address).toBe(OWN);
  });

  it('finds nothing without it', () => {
    expect(walletWitnessPlan(batch[1].tx, keys, []).inputs).toEqual([]);
  });
});

describe('batchHistoryRecords and batchFailureMessage', () => {
  it('lists each transaction by its id and CBOR', () => {
    expect(batchHistoryRecords(decodeBatch([tx0]))).toEqual([{ tx_hash: tx0Id, cbor: tx0 }]);
  });

  it('names the transaction index in the failure', () => {
    expect(batchFailureMessage(3, 'refused')).toBe('Transaction 3: refused');
  });
});
