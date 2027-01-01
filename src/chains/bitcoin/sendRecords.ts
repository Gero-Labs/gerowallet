/**
 * The worker's record of the Bitcoin sends Gero broadcast and that have not confirmed, so one can
 * be sped up (BIP-125 replacement, replacementTx.ts).
 *
 * A record is the signed transaction and the unsigned PSBT it came from. The PSBT names every
 * input's value, script, key path and sequence, so nothing about the original is ever read from a
 * page or a server.
 *
 * OX Agent: [javascript-sensitive-data-protection] records hold no private key, live in the
 * extension's private store only and never leave the worker (they link the wallet's coins to its
 * payments).
 */
import * as bitcoin from 'bitcoinjs-lib';
import { getPrivate, setPrivate } from '@/utils/privateStore';
import { sendRecordsKey } from './sendRecordStorage';

export interface BitcoinSendRecord {
  txid: string;
  network: string;
  /** The transaction as broadcast */
  txHex: string;
  /** The unsigned PSBT it was signed from */
  psbtHex: string;
  /** Pays a silent payment address: its output is derived from the inputs, so they must not change */
  silentPayment: boolean;
  createdAt: number;
}

export const SEND_RECORD_TTL_MS = 30 * 24 * 60 * 60_000;
/** Newest kept; a wallet rarely has more than a few sends unconfirmed */
export const MAX_SEND_RECORDS = 50;

const TXID = /^[0-9a-f]{64}$/;
const HEX = /^(?:[0-9a-f]{2})+$/;

function isRecord(value: unknown): value is BitcoinSendRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<Record<keyof BitcoinSendRecord, unknown>>;
  return typeof r.txid === 'string' && TXID.test(r.txid)
    && typeof r.network === 'string'
    && typeof r.txHex === 'string' && HEX.test(r.txHex)
    && typeof r.psbtHex === 'string' && HEX.test(r.psbtHex)
    && typeof r.silentPayment === 'boolean'
    && typeof r.createdAt === 'number' && Number.isFinite(r.createdAt);
}

/** Changes per wallet run one after another, so two sends never overwrite each other's record. */
const queues = new Map<number, Promise<unknown>>();
function serial<T>(walletId: number, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(walletId) ?? Promise.resolve()).then(task, task);
  queues.set(walletId, run.catch(() => undefined));
  return run;
}

const isFresh = (record: BitcoinSendRecord, now: number) => now - record.createdAt < SEND_RECORD_TTL_MS;

export async function readSendRecords(walletId: number, now = Date.now()): Promise<BitcoinSendRecord[]> {
  const value = await getPrivate(sendRecordsKey(walletId));
  return Array.isArray(value) ? value.filter(isRecord).filter((r) => isFresh(r, now)) : [];
}

/** The coins a transaction spends, as `txid:index`. */
export function outpointsOf(tx: bitcoin.Transaction): string[] {
  return tx.ins.map((input) => `${Buffer.from(input.hash).reverse().toString('hex')}:${input.index}`);
}

/** The coins a recorded send spends; none when its bytes cannot be read. */
export function recordedOutpoints(record: BitcoinSendRecord): string[] {
  try {
    return outpointsOf(bitcoin.Transaction.fromHex(record.txHex));
  } catch {
    return [];
  }
}

/**
 * Keeps a broadcast send. An older one that spends any of the same coins goes: this send replaced
 * it, or was made after the network dropped it, and only one of them can ever confirm.
 */
export function recordSend(
  walletId: number,
  send: Pick<BitcoinSendRecord, 'network' | 'txHex' | 'psbtHex' | 'silentPayment'>,
  now = Date.now(),
): Promise<void> {
  return serial(walletId, async () => {
    const tx = bitcoin.Transaction.fromHex(send.txHex);
    const txid = tx.getId();
    const spent = new Set(outpointsOf(tx));
    const kept = (await readSendRecords(walletId, now)).filter((r) => !recordedOutpoints(r).some((o) => spent.has(o)));
    const { network, txHex, psbtHex, silentPayment } = send;
    await setPrivate(
      sendRecordsKey(walletId),
      [{ txid, network, txHex, psbtHex, silentPayment, createdAt: now }, ...kept].slice(0, MAX_SEND_RECORDS),
    );
  });
}

/** Drops the records of sends that confirmed, and the expired ones. Writes only when one goes. */
export function dropConfirmedSends(walletId: number, isConfirmed: (txid: string) => boolean, now = Date.now()): Promise<void> {
  return serial(walletId, async () => {
    const stored = await getPrivate(sendRecordsKey(walletId));
    if (!Array.isArray(stored) || stored.length === 0) return;
    const kept = stored.filter(isRecord).filter((r) => isFresh(r, now) && !isConfirmed(r.txid));
    if (kept.length !== stored.length) await setPrivate(sendRecordsKey(walletId), kept);
  });
}

/** After a history sync: the sends it shows as confirmed can no longer be sped up. Never fails the sync. */
export function forgetConfirmedSends(walletId: number, transactions: ReadonlyArray<{ id: string; pending?: boolean }>): void {
  const confirmed = new Set(transactions.filter((tx) => tx.pending === false).map((tx) => tx.id));
  void dropConfirmedSends(walletId, (txid) => confirmed.has(txid)).catch(() => undefined);
}
