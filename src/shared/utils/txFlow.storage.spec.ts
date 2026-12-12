import { describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { Hash28ByteBase16 } from '@cardano-sdk/crypto';
import { convertTransactionsForStorage } from '@/chrome/serialization';
import { buildTxFlow, type FlowTxRecord } from './txFlow';

// The flow diagram's failed-script guard reads `isValid` from the STORED record, not from CBOR.
// This runs a real transaction through the storage conversion so a rename on either side fails here.

const OWN = Cardano.BaseAddress.fromCredentials(
  Cardano.NetworkId.Mainnet,
  { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16('1'.repeat(56)) },
  { type: Cardano.CredentialType.KeyHash, hash: Hash28ByteBase16('f'.repeat(56)) },
).toAddress().toBech32();

function storedRecord(isValid: boolean): FlowTxRecord {
  const body: Cardano.TxBody = {
    inputs: [{ txId: Cardano.TransactionId('a'.repeat(64)), index: 0 }],
    outputs: [{ address: Cardano.PaymentAddress(OWN), value: { coins: 4_800_000n } }],
    fee: 200_000n,
  };
  const tx = Serialization.Transaction.fromCore({
    id: Serialization.TransactionBody.fromCore(body).hash(),
    body,
    witness: { signatures: new Map() },
    isValid,
  });
  const id = tx.getId();
  const [record] = convertTransactionsForStorage(
    [{ tx_hash: id, cbor: tx.toCbor(), utxo: { inputs: [{ address: OWN, amount: [{ unit: 'lovelace', quantity: 5_000_000 }] }], outputs: [] } }] as never,
    [],
  );
  return record as unknown as FlowTxRecord;
}

describe('flow diagram on stored records', () => {
  it('keeps isValid: false through storage, so a failed-script transaction draws no diagram', () => {
    const failed = storedRecord(false);
    expect(failed.isValid).toBe(false);
    expect(buildTxFlow(failed, new Set([OWN]))).toBeNull();
  });

  it('draws a valid transaction from the same storage path', () => {
    const valid = storedRecord(true);
    expect(valid.isValid).toBe(true);
    expect(buildTxFlow(valid, new Set([OWN]))?.outputs.map((node) => node.kind)).toEqual(['own', 'fee']);
  });
});

describe('batch transaction conversion', () => {
  const unit = Cardano.AssetId('a'.repeat(56) + '01');
  function raw(index: number) {
    const body: Cardano.TxBody = {
      inputs: [{ txId: Cardano.TransactionId('b'.repeat(64)), index }],
      outputs: [{ address: Cardano.PaymentAddress(OWN), value: { coins: 1_000_000n, assets: new Map([[unit, 7n]]) } }],
      fee: 200_000n,
    };
    const tx = Serialization.Transaction.fromCore({
      id: Serialization.TransactionBody.fromCore(body).hash(), body, witness: { signatures: new Map() }, isValid: true,
    });
    return { tx_hash: tx.getId(), cbor: tx.toCbor() };
  }

  it('decodes 100 raw transactions once each and never re-decodes a stored body', () => {
    const batch = Array.from({ length: 100 }, (_, i) => raw(i));
    const decode = vi.spyOn(Serialization.TxCBOR, 'deserialize');
    try {
      const rows = convertTransactionsForStorage(batch, []);
      expect(rows.map(tx => tx.id)).toEqual(batch.map(tx => tx.tx_hash));
      expect(decode).toHaveBeenCalledTimes(100);
      decode.mockClear();
      const before = structuredClone(rows);
      expect(convertTransactionsForStorage(rows, [])).toEqual(before);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      decode.mockRestore();
    }
  });

  it('enriches an earlier input from a later row and retains extra output fields', () => {
    const source = raw(0);
    const spent = {
      ...raw(1),
      utxo: {
        inputs: [{ tx_hash: source.tx_hash, output_index: 0, amount: [{ unit: 'lovelace', quantity: 1_000_000 }] }],
        outputs: [{ address: OWN, data_hash: 'saved' }],
      },
    };
    const [first, second] = convertTransactionsForStorage([spent, source], []);
    expect(first.utxo.inputs[0].amount).toEqual(second.utxo.outputs[0].amount);
    expect(first.utxo.inputs[0].amount).toContainEqual({ unit, quantity: 7 });
    expect(first.utxo.outputs[0]).toMatchObject({ data_hash: 'saved', address: OWN });
  });

  it('tries malformed array CBOR only once, skips maps and keeps both fallback records', () => {
    const rows = [{ tx_hash: 'bad', cbor: '84ff' }, { tx_hash: 'map', cbor: 'a0' }];
    const decode = vi.spyOn(Serialization.TxCBOR, 'deserialize');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(convertTransactionsForStorage(rows, [])).toEqual(rows.map(tx => ({ ...tx, id: tx.tx_hash })));
      expect(decode).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      decode.mockRestore();
      warn.mockRestore();
    }
  });
});
