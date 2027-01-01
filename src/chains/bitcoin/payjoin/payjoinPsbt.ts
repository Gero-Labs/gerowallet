/**
 * PSBT helpers for Payjoin: the Original as sent (finalized, no key paths or other wallet data)
 * and reading a binary PSBT out of a zero-padded message.
 */
import * as bitcoin from 'bitcoinjs-lib';

function compactSize(n: number): Buffer {
  if (n < 0xfd) return Buffer.from([n]);
  if (n <= 0xffff) {
    const b = Buffer.alloc(3);
    b[0] = 0xfd;
    b.writeUInt16LE(n, 1);
    return b;
  }
  const b = Buffer.alloc(5);
  b[0] = 0xfe;
  b.writeUInt32LE(n, 1);
  return b;
}

/** A witness stack as PSBT's final script witness field writes it. */
export function serializeWitness(stack: readonly Uint8Array[]): Buffer {
  return Buffer.concat([compactSize(stack.length), ...stack.flatMap((item) => [compactSize(item.length), Buffer.from(item)])]);
}

/**
 * The Original PSBT a receiver gets: the wallet's unsigned PSBT with each input's final scripts
 * taken from the signed transaction, its UTXO data, and nothing else (no key paths, no global
 * xpubs, no output data). Throws when the signed transaction is not this PSBT's.
 */
export function originalForReceiver(unsigned: bitcoin.Psbt, signedTx: bitcoin.Transaction, network: bitcoin.Network): bitcoin.Psbt {
  const tx = unsigned.txInputs;
  if (signedTx.ins.length !== tx.length || signedTx.outs.length !== unsigned.txOutputs.length
    || signedTx.version !== unsigned.version || signedTx.locktime !== unsigned.locktime) {
    throw new Error('Signed transaction does not match the Original');
  }
  const out = new bitcoin.Psbt({ network });
  out.setVersion(unsigned.version);
  out.setLocktime(unsigned.locktime);
  tx.forEach((txIn, i) => {
    const signedIn = signedTx.ins[i];
    if (!Buffer.from(signedIn.hash).equals(Buffer.from(txIn.hash)) || signedIn.index !== txIn.index || signedIn.sequence !== txIn.sequence) {
      throw new Error('Signed transaction does not match the Original');
    }
    const data = unsigned.data.inputs[i];
    out.addInput({
      hash: Buffer.from(txIn.hash),
      index: txIn.index,
      sequence: txIn.sequence,
      ...(data.witnessUtxo ? { witnessUtxo: data.witnessUtxo } : {}),
      ...(data.nonWitnessUtxo ? { nonWitnessUtxo: data.nonWitnessUtxo } : {}),
    });
    out.updateInput(i, {
      ...(signedIn.script.length ? { finalScriptSig: Buffer.from(signedIn.script) } : {}),
      ...(signedIn.witness.length ? { finalScriptWitness: serializeWitness(signedIn.witness) } : {}),
    });
  });
  unsigned.txOutputs.forEach((o, j) => {
    const signedOut = signedTx.outs[j];
    if (BigInt(signedOut.value) !== BigInt(o.value) || !Buffer.from(signedOut.script).equals(Buffer.from(o.script))) {
      throw new Error('Signed transaction does not match the Original');
    }
    out.addOutput({ script: Buffer.from(o.script), value: o.value });
  });
  return out;
}

class ByteReader {
  offset = 0;
  constructor(readonly bytes: Uint8Array) {}

  compactSize(): number {
    const first = this.byte();
    if (first < 0xfd) return first;
    const len = first === 0xfd ? 2 : first === 0xfe ? 4 : 8;
    let n = 0;
    for (let i = 0; i < len; i++) n += this.byte() * 2 ** (8 * i);
    if (!Number.isSafeInteger(n)) throw new Error('PSBT: bad length');
    return n;
  }

  byte(): number {
    if (this.offset >= this.bytes.length) throw new Error('PSBT: truncated');
    return this.bytes[this.offset++];
  }

  take(n: number): Uint8Array {
    if (this.offset + n > this.bytes.length) throw new Error('PSBT: truncated');
    const out = this.bytes.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }

  /** Skips one key-value map; returns the global unsigned transaction when it is in it. */
  map(): Uint8Array | undefined {
    let unsignedTx: Uint8Array | undefined;
    for (;;) {
      const keyLength = this.compactSize();
      if (keyLength === 0) return unsignedTx;
      const key = this.take(keyLength);
      const value = this.take(this.compactSize());
      if (keyLength === 1 && key[0] === 0x00) unsignedTx = value;
    }
  }
}

const PSBT_MAGIC = [0x70, 0x73, 0x62, 0x74, 0xff];

/** The binary PSBT at the start of `bytes`, without what follows it (BIP-77 zero padding). */
export function psbtFromPadded(bytes: Uint8Array, network: bitcoin.Network): bitcoin.Psbt {
  const r = new ByteReader(bytes);
  for (const b of PSBT_MAGIC) if (r.byte() !== b) throw new Error('PSBT: bad magic');
  const unsignedTx = r.map();
  if (!unsignedTx) throw new Error('PSBT: no unsigned transaction');
  const tx = bitcoin.Transaction.fromBuffer(Buffer.from(unsignedTx));
  for (let i = 0; i < tx.ins.length + tx.outs.length; i++) r.map();
  return bitcoin.Psbt.fromBuffer(Buffer.from(bytes.subarray(0, r.offset)), { network });
}
