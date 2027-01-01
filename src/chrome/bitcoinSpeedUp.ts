/**
 * Speed up: replaces one of the logged wallet's own pending Bitcoin sends with the same payment
 * at a higher fee (BIP-125). The page names the send and a fee rate only; the original comes from
 * the worker's record of it (sendRecords.ts) and the replacement is built here (replacementTx.ts).
 */
import type { IUnifiedUtxo } from '@/chains/common/interfaces';
import type { UnifiedTransaction } from '@/chains/bitcoin/bitcoinTransactionParser';
import type { ChangeAddress, PsbtAccount } from '@/chains/bitcoin/bitcoinPsbtBuilder';
import {
  buildReplacement, minimumRate, readOriginal, SpeedUpError,
  type OriginalSend, type Replacement, type SpeedUpErrorCode,
} from '@/chains/bitcoin/replacementTx';
import { outpointsOf, readSendRecords, recordedOutpoints } from '@/chains/bitcoin/sendRecords';
import { MAX_FEE_RATE_SAT_VB } from '@/chains/bitcoin/bitcoinSendGuards';

export interface SpeedUpContext {
  walletId: number;
  network: string;
  /** The wallet's first address: sends made before fresh addresses brought change back to it */
  firstAddress: string;
  /** Where change goes when the original had none (WalletBg.nextBitcoinChange) */
  nextChange: ChangeAddress;
  account: PsbtAccount;
  transactions: readonly UnifiedTransaction[];
  utxos: readonly IUnifiedUtxo[];
  /** BitcoinApi.getSpendState */
  spendState: (txid: string) => Promise<{ confirmed: boolean; spent: boolean } | null>;
}

export interface SpeedUpOption {
  feeRate: number;
  fee?: number;
  addedCoin?: boolean;
  error?: SpeedUpErrorCode;
}

export interface SpeedUpQuote {
  originalFee: number;
  minimumRate: number;
  options: SpeedUpOption[];
}

/** Rates one quote answers for: the three speeds. The minimum is always added. */
const MAX_QUOTED_RATES = 3;

export function readTxid(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw new SpeedUpError('NOT_AVAILABLE');
  return value;
}

function readFeeRate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new SpeedUpError('RATE_TOO_LOW');
  return value;
}

interface Replaceable {
  original: OriginalSend;
  /** Coins the wallet's other unconfirmed sends use, as `txid:index` */
  reserved: Set<string>;
}

/** The send to replace, from what this device holds (no request leaves it), or why there is none. */
async function findReplaceable(context: SpeedUpContext, txid: string): Promise<Replaceable> {
  const records = (await readSendRecords(context.walletId)).filter((r) => r.network === context.network);
  const record = records.find((r) => r.txid === txid);
  if (!record) throw new SpeedUpError('NOT_AVAILABLE');
  if (context.transactions.some((tx) => tx.id === txid && !tx.pending)) throw new SpeedUpError('CONFIRMED');
  const original = readOriginal(record, context.firstAddress);

  const reserved = new Set<string>();
  for (const other of records) {
    if (other.txid !== txid) recordedOutpoints(other).forEach((o) => reserved.add(o));
  }
  for (const tx of context.transactions) {
    if (tx.id !== txid) (tx.inputs ?? []).forEach((input) => reserved.add(`${input.txid}:${input.vout}`));
  }
  // The network dropped the original and its coins went into another send: replacing it now
  // would take that one's place instead
  if (outpointsOf(original.tx).some((o) => reserved.has(o))) throw new SpeedUpError('COINS_REUSED');
  return { original, reserved };
}

/** Asks the network what this device cannot know: a confirmation, or someone spending an output. */
async function assertUnspent(context: SpeedUpContext, txid: string): Promise<void> {
  let state: Awaited<ReturnType<SpeedUpContext['spendState']>>;
  try {
    state = await context.spendState(txid);
  } catch {
    throw new SpeedUpError('CHECK_FAILED');
  }
  if (state?.confirmed) throw new SpeedUpError('CONFIRMED');
  // Replacing it would cancel the transaction that spends it too
  if (state?.spent) throw new SpeedUpError('OUTPUT_SPENT');
}

function build(context: SpeedUpContext, { original, reserved }: Replaceable, feeRate: number): Replacement {
  if (feeRate > MAX_FEE_RATE_SAT_VB) throw new SpeedUpError('FEE_LIMIT');
  return buildReplacement(original, {
    feeRate,
    network: context.network,
    changeAddress: context.nextChange,
    account: context.account,
    utxos: context.utxos,
    reserved,
  });
}

/** Whether to offer Speed up for a send. Reads only this device. */
export async function canSpeedUp(context: SpeedUpContext, txid: unknown): Promise<boolean> {
  try {
    await findReplaceable(context, readTxid(txid));
    return true;
  } catch (error) {
    if (error instanceof SpeedUpError) return false;
    throw error;
  }
}

export async function quoteSpeedUp(context: SpeedUpContext, txid: unknown, feeRates: unknown): Promise<SpeedUpQuote> {
  const id = readTxid(txid);
  if (!Array.isArray(feeRates) || feeRates.length > MAX_QUOTED_RATES) throw new SpeedUpError('RATE_TOO_LOW');
  const rates = feeRates.map(readFeeRate);
  const replaceable = await findReplaceable(context, id);
  await assertUnspent(context, id);
  const minimum = minimumRate(replaceable.original);
  const options = [...new Set([minimum, ...rates.filter((rate) => rate > minimum)])].map((feeRate): SpeedUpOption => {
    try {
      const { fee, addedCoin } = build(context, replaceable, feeRate);
      return { feeRate, fee: Number(fee), addedCoin };
    } catch (error) {
      if (error instanceof SpeedUpError) return { feeRate, error: error.code };
      throw error;
    }
  });
  return { originalFee: Number(replaceable.original.fee), minimumRate: minimum, options };
}

/**
 * The replacement to sign. `fee` is the one the user confirmed: coins may have changed since the
 * quote, and a different fee is never signed.
 */
export async function prepareSpeedUp(
  context: SpeedUpContext,
  request: { txid?: unknown; feeRate?: unknown; fee?: unknown },
): Promise<{ txid: string; psbtHex: string; fee: number; silentPayment: boolean }> {
  const txid = readTxid(request?.txid);
  const feeRate = readFeeRate(request.feeRate);
  const replaceable = await findReplaceable(context, txid);
  await assertUnspent(context, txid);
  const { psbtHex, fee } = build(context, replaceable, feeRate);
  if (request.fee !== Number(fee)) throw new SpeedUpError('FEE_CHANGED');
  return { txid, psbtHex, fee: Number(fee), silentPayment: replaceable.original.silentPayment };
}

/** Before broadcasting a replacement the device took its time to sign. */
export async function assertStillReplaceable(context: SpeedUpContext, txid: string): Promise<void> {
  await findReplaceable(context, txid);
  await assertUnspent(context, txid);
}
