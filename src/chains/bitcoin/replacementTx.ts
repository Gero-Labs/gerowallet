/**
 * The BIP-125 replacement of a Bitcoin send Gero made: the same coins and the same payments, with
 * a higher fee. Pure; what may be replaced at all is decided in chrome/bitcoinSpeedUp.ts.
 *
 * What holds for every replacement built here:
 * - every input of the original is spent again, in order, with its own sequence, and the locktime
 *   stays (BIP-326 fields included);
 * - every output but the change keeps its script and value byte for byte: the higher fee comes from
 *   the change, or from an added coin, never from what someone is paid;
 * - change stays on the original's own change address: the pair is one payment to whoever looks;
 * - a silent payment never gets another input: its output is derived from the inputs, so the
 *   recipient would not find the money.
 */
import * as bitcoin from 'bitcoinjs-lib';
import type { IUnifiedUtxo } from '@/chains/common/interfaces';
import { changeOutput, getBitcoinNetwork, isTaprootScript, utxoToPsbtInput, type ChangeAddress, type PsbtAccount } from './bitcoinPsbtBuilder';
import { isProtectedUtxo, MAX_FEE_RATE_SAT_VB, MAX_FEE_SATS } from './bitcoinSendGuards';
import { outpointsOf, type BitcoinSendRecord } from './sendRecords';

export const SPEED_UP_ERROR_CODES = [
  'NOT_AVAILABLE', 'CONFIRMED', 'COINS_REUSED', 'OUTPUT_SPENT', 'CHECK_FAILED', 'RATE_TOO_LOW',
  'FEE_LIMIT', 'NOT_ENOUGH', 'SILENT_PAYMENT', 'FEE_CHANGED', 'SIGNING_FAILED', 'SEND_FAILED',
  // Anything unexpected, such as a device answer that came after its 10 minutes
  'FAILED',
] as const;
export type SpeedUpErrorCode = typeof SPEED_UP_ERROR_CODES[number];

export class SpeedUpError extends Error {
  constructor(readonly code: SpeedUpErrorCode) {
    super(code);
    this.name = 'SpeedUpError';
  }
}

/** Change below this goes to the fee, as for a send (bitcoinCoinSelection.ts). */
const DUST_SATS = 546n;
const RBF_SEQUENCE = 0xfffffffd;
/** BIP-125 rule 4: a replacement pays for its own relay, at 1 sat/vB, on top of the original fee. */
const RELAY_SAT_VB = 1;

/** A send read back from its record, checked. */
export interface OriginalSend {
  tx: bitcoin.Transaction;
  psbt: bitcoin.Psbt;
  inputTotal: bigint;
  fee: bigint;
  vsize: number;
  /** The change output's index, or null when the send had none */
  changeIndex: number | null;
  silentPayment: boolean;
}

export interface Replacement {
  psbtHex: string;
  fee: bigint;
  /** Whether a further coin of the wallet pays (part of) the higher fee */
  addedCoin: boolean;
}

const sum = (values: Iterable<bigint>) => [...values].reduce((a, b) => a + b, 0n);

/**
 * Reads a record back. Anything about it that does not add up makes the send not replaceable.
 * `firstAddress` is the wallet's 0/0, where change went before each send had a fresh address.
 */
export function readOriginal(record: BitcoinSendRecord, firstAddress: string): OriginalSend {
  const network = getBitcoinNetwork(record.network);
  let tx: bitcoin.Transaction;
  let psbt: bitcoin.Psbt;
  try {
    tx = bitcoin.Transaction.fromHex(record.txHex);
    psbt = bitcoin.Psbt.fromHex(record.psbtHex, { network });
  } catch {
    throw new SpeedUpError('NOT_AVAILABLE');
  }
  const sameInputs = tx.ins.length === psbt.txInputs.length && tx.ins.every((input, i) =>
    input.hash.equals(psbt.txInputs[i].hash) && input.index === psbt.txInputs[i].index && input.sequence === psbt.txInputs[i].sequence);
  const values = psbt.data.inputs.map((input) => input.witnessUtxo);
  if (tx.getId() !== record.txid || !sameInputs || tx.locktime !== psbt.locktime || values.some((v) => !v)
    // BIP-125: one input that signals makes the transaction replaceable
    || !tx.ins.some((input) => input.sequence <= RBF_SEQUENCE)) {
    throw new SpeedUpError('NOT_AVAILABLE');
  }
  const inputTotal = sum(values.map((v) => BigInt(v!.value)));
  const fee = inputTotal - sum(tx.outs.map((out) => BigInt(out.value)));
  if (fee < 0n) throw new SpeedUpError('NOT_AVAILABLE');
  // Gero puts change last, after what is paid. A lone output to oneself is the payment.
  // Change names its key path in the PSBT (changeOutput); older sends brought it to `firstAddress`.
  const last = tx.outs.length - 1;
  const data = psbt.data.outputs[last];
  const named = !!(data?.bip32Derivation?.length || data?.tapBip32Derivation?.length)
    && psbt.txOutputs.length === tx.outs.length && tx.outs[last].script.equals(psbt.txOutputs[last].script);
  const hasChange = last > 0 && (named || tx.outs[last].script.equals(bitcoin.address.toOutputScript(firstAddress, network)));
  return { tx, psbt, inputTotal, fee, vsize: tx.virtualSize(), changeIndex: hasChange ? last : null, silentPayment: record.silentPayment };
}

/** The most a signed input's witness weighs: a 72-byte signature and the key, or a Schnorr signature. */
function witnessWeight(script: Uint8Array): number {
  if (isTaprootScript(script)) return 66;
  // P2WPKH: OP_0 and a 20-byte hash
  if (script.length === 22 && script[0] === 0 && script[1] === 20) return 108;
  throw new SpeedUpError('NOT_AVAILABLE');
}

/** The largest the signed transaction can be, so its real rate is never under the chosen one. */
function maxVsize(inputScripts: Uint8Array[], outputScripts: Uint8Array[]): number {
  const varInt = (n: number) => (n < 0xfd ? 1 : 3);
  const stripped = 8 + varInt(inputScripts.length) + 41 * inputScripts.length
    + varInt(outputScripts.length) + outputScripts.reduce((size, script) => size + 8 + varInt(script.length) + script.length, 0);
  return Math.ceil((4 * stripped + 2 + inputScripts.reduce((w, script) => w + witnessWeight(script), 0)) / 4);
}

const inputScriptsOf = (original: OriginalSend) => original.psbt.data.inputs.map((input) => input.witnessUtxo!.script);

/** The lowest whole rate a replacement of this send may pay (BIP-125 rules 3 and 4). */
export function minimumRate(original: OriginalSend): number {
  const vsize = maxVsize(inputScriptsOf(original), original.tx.outs.map((out) => out.script));
  return Math.max(
    Math.ceil((Number(original.fee) + vsize * RELAY_SAT_VB) / vsize),
    Math.floor(Number(original.fee) / original.vsize) + 1,
  );
}

export interface ReplacementOptions {
  feeRate: number;
  network: string;
  /** Where change goes when the original had none; its own change address is always kept */
  changeAddress: string | ChangeAddress;
  account: PsbtAccount;
  /** The wallet's coins, for when the change cannot pay the higher fee */
  utxos: readonly IUnifiedUtxo[];
  /** Coins another unconfirmed send already uses, as `txid:index` */
  reserved?: ReadonlySet<string>;
}

/** The unsigned replacement at `feeRate`, or a `SpeedUpError` saying why there is none. */
export function buildReplacement(original: OriginalSend, options: ReplacementOptions): Replacement {
  const { feeRate } = options;
  if (!Number.isSafeInteger(feeRate) || feeRate < minimumRate(original)) throw new SpeedUpError('RATE_TOO_LOW');
  if (feeRate > MAX_FEE_RATE_SAT_VB) throw new SpeedUpError('FEE_LIMIT');

  const network = getBitcoinNetwork(options.network);
  // The original's change output, key path included, or a new one: only its value is set below
  const change = original.changeIndex === null
    ? changeOutput(options.changeAddress, 0, network, options.account)
    : { ...original.psbt.data.outputs[original.changeIndex], script: original.tx.outs[original.changeIndex].script, value: 0 };
  const paid = original.tx.outs.filter((_, i) => i !== original.changeIndex);
  const paidTotal = sum(paid.map((out) => BigInt(out.value)));
  const paidScripts = paid.map((out) => out.script);
  const scriptOf = (utxo: IUnifiedUtxo) => bitcoin.address.toOutputScript(utxo.address, network);

  /** Fee and change when `added` coins join the original's, or null when they cannot pay. */
  const settle = (added: IUnifiedUtxo[]): { fee: bigint; change: bigint } | null => {
    const inputs = [...inputScriptsOf(original), ...added.map(scriptOf)];
    const available = original.inputTotal + sum(added.map((u) => BigInt(u.value))) - paidTotal;
    const withChange = BigInt(maxVsize(inputs, [...paidScripts, change.script]) * feeRate);
    if (available - withChange >= DUST_SATS) return { fee: withChange, change: available - withChange };
    // What is left is too small to be an output: it goes to the fee, as for a send. An added
    // coin must bring change back, so it is never spent on the fee whole.
    const vsize = maxVsize(inputs, paidScripts);
    if (added.length === 0 && available >= BigInt(vsize * feeRate) && available >= original.fee + BigInt(vsize * RELAY_SAT_VB)) {
      return { fee: available, change: 0n };
    }
    return null;
  };

  let added: IUnifiedUtxo[] = [];
  let settled = settle(added);
  if (!settled) {
    if (original.silentPayment) throw new SpeedUpError('SILENT_PAYMENT');
    const own = new Set(outpointsOf(original.tx));
    const coins = options.utxos
      .filter((u) => u.confirmed && !!u.address && !isProtectedUtxo(u, options.network))
      .filter((u) => !own.has(`${u.txHash}:${u.index}`) && !options.reserved?.has(`${u.txHash}:${u.index}`))
      .sort((a, b) => (BigInt(a.value) < BigInt(b.value) ? -1 : 1));
    const one = coins.find((coin) => settle([coin]));
    if (one) added = [one];
    else for (const coin of [...coins].reverse()) {
      added.push(coin);
      if (settle(added)) break;
    }
    settled = settle(added);
    if (!settled) throw new SpeedUpError('NOT_ENOUGH');
  }
  if (settled.fee > MAX_FEE_SATS) throw new SpeedUpError('FEE_LIMIT');

  const psbt = new bitcoin.Psbt({ network });
  psbt.setVersion(original.tx.version);
  psbt.setLocktime(original.tx.locktime);
  original.tx.ins.forEach((input, i) => {
    const { witnessUtxo, bip32Derivation, tapInternalKey, tapBip32Derivation } = original.psbt.data.inputs[i];
    psbt.addInput({
      hash: input.hash,
      index: input.index,
      sequence: input.sequence,
      witnessUtxo,
      ...(bip32Derivation && { bip32Derivation }),
      ...(tapInternalKey && { tapInternalKey }),
      ...(tapBip32Derivation && { tapBip32Derivation }),
    });
  });
  for (const utxo of added) psbt.addInput(utxoToPsbtInput(utxo, network, RBF_SEQUENCE, options.account));
  for (const out of paid) psbt.addOutput({ script: out.script, value: out.value });
  if (settled.change > 0n) psbt.addOutput({ ...change, value: Number(settled.change) });
  return { psbtHex: psbt.toHex(), fee: settled.fee, addedCoin: added.length > 0 };
}
