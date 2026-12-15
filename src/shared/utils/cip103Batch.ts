/**
 * CIP-103 (`api.cip103.signTxs`): a dApp asks for several transactions to be signed in one
 * approval, a later one possibly spending an output of an earlier one (issue 1108).
 *
 * Pure helpers shared by the worker (which signs) and the approval screens (which show the
 * batch). Nothing here trusts the page: the request is re-validated, every transaction is decoded
 * from its own CBOR, and the outputs a later transaction may spend come from that CBOR, never
 * from a UTxO list a page sends.
 */
import { Cardano } from '@cardano-sdk/core';
import { deserializeCardanoJsSdkTx } from '@/chrome/cardanoJsSdkCbor';

/**
 * The most transactions one request may carry. Each one is reviewed, scanned and signed (a
 * password wallet decrypts its key once per transaction), and the spec names no limit.
 */
export const MAX_SIGN_TXS = 10;

export interface SignTxsItem {
  /** The transaction's CBOR, hex. */
  cbor: string;
  partialSign: boolean;
}

/** The validated request, or why it was refused (`reason`). */
export type ParsedSignTxsRequest = { txs: SignTxsItem[] } | { reason: string };

const HEX = /^(?:[0-9a-fA-F]{2})+$/;

/**
 * The `txs` argument of `signTxs`, as the page sent it. Only an array of 1 to MAX_SIGN_TXS
 * objects with a hex `cbor` and, if present, a boolean `partialSign` is accepted; nothing else of
 * an item is kept.
 */
export function parseSignTxsRequest(raw: unknown): ParsedSignTxsRequest {
  if (!Array.isArray(raw)) return { reason: 'txs must be an array' };
  if (raw.length === 0) return { reason: 'txs is empty' };
  if (raw.length > MAX_SIGN_TXS) return { reason: `at most ${MAX_SIGN_TXS} transactions per request` };
  const txs: SignTxsItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i] as { cbor?: unknown; partialSign?: unknown } | null;
    if (!item || typeof item !== 'object') return { reason: `transaction ${i}: not an object` };
    if (typeof item.cbor !== 'string' || !HEX.test(item.cbor)) {
      return { reason: `transaction ${i}: cbor must be hex` };
    }
    if (item.partialSign !== undefined && typeof item.partialSign !== 'boolean') {
      return { reason: `transaction ${i}: partialSign must be a boolean` };
    }
    txs.push({ cbor: item.cbor.toLowerCase(), partialSign: item.partialSign === true });
  }
  return { txs };
}

export interface DecodedBatchTx {
  cbor: string;
  tx: Cardano.Tx;
  /** The hash of the body decoded here: what the signer signs. */
  id: Cardano.TransactionId;
}

export class BatchDecodeError extends Error {
  constructor(readonly index: number, message: string) {
    super(message);
    this.name = 'BatchDecodeError';
  }
}

/**
 * Every transaction of the batch, decoded from its own CBOR. Throws BatchDecodeError naming the
 * first one that does not decode, and refuses a batch that names the same transaction twice
 * (one id signed twice is one transaction, and the second answer would be meaningless).
 */
export function decodeBatch(cbors: readonly string[]): DecodedBatchTx[] {
  const seen = new Set<string>();
  return cbors.map((cbor, index) => {
    let tx: Cardano.Tx;
    try {
      tx = deserializeCardanoJsSdkTx(cbor);
    } catch {
      throw new BatchDecodeError(index, `transaction ${index} could not be decoded`);
    }
    if (!tx?.body || !tx.id) throw new BatchDecodeError(index, `transaction ${index} could not be decoded`);
    const id = String(tx.id);
    if (seen.has(id)) throw new BatchDecodeError(index, `transaction ${index} repeats an earlier transaction`);
    seen.add(id);
    return { cbor, tx, id: tx.id };
  });
}

/**
 * The outputs that transactions before `index` pay to the wallet, as UTxOs transaction `index`
 * may spend. Each one is taken from the decoded transaction itself, keyed by that transaction's
 * own id, so it exists exactly when the earlier transaction lands. `isOwn` decides which
 * addresses are the wallet's.
 */
export function chainedOwnUtxos(
  batch: readonly DecodedBatchTx[],
  index: number,
  isOwn: (address: string) => boolean,
): Cardano.Utxo[] {
  const utxos: Cardano.Utxo[] = [];
  for (let k = 0; k < Math.min(index, batch.length); k++) {
    const { tx, id } = batch[k];
    tx.body.outputs.forEach((output, outputIndex) => {
      const address = String(output.address);
      if (!isOwn(address)) return;
      utxos.push([{ txId: id, index: outputIndex, address: output.address }, output]);
    });
  }
  return utxos;
}

/**
 * The batch as transaction records (`tx_hash`, `cbor`), the shape `historySource` reads, so a
 * proof of an output another transaction of the batch creates is found in the batch itself.
 */
export function batchHistoryRecords(batch: readonly DecodedBatchTx[]): { tx_hash: string; cbor: string }[] {
  return batch.map(({ id, cbor }) => ({ tx_hash: String(id), cbor }));
}

/** The message of a TxSignError for transaction `index`: CIP-103 asks that it names the index. */
export function batchFailureMessage(index: number, reason: string): string {
  return `Transaction ${index}: ${reason}`;
}
