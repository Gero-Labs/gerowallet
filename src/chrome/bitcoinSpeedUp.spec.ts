import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import type { IUnifiedUtxo } from '@/chains/common/interfaces';
import { deriveBitcoinAccountXpubs, deriveBitcoinAddress } from '@/chains/bitcoin/bitcoinKeyManager';
import { bitcoinAccountPath } from '@/chains/bitcoin/bitcoinPaths';
import { buildSimpleSendPsbt } from '@/chains/bitcoin/bitcoinPsbtBuilder';
import { signAndFinalizePsbt } from '@/chains/bitcoin/bitcoinSigner';
import { SpeedUpError } from '@/chains/bitcoin/replacementTx';
import { readSendRecords, recordSend } from '@/chains/bitcoin/sendRecords';
import { assertStillReplaceable, canSpeedUp, prepareSpeedUp, quoteSpeedUp, type SpeedUpContext } from './bitcoinSpeedUp';
import { EXTENSION_PAGE_ONLY_METHODS } from './senderTrust';

// BIP-39 test phrase, never used to hold funds.
const PHRASE = `${'abandon '.repeat(11)}about`;
const OTHER = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
const NET = 'Testnet';
const xpub = deriveBitcoinAccountXpubs(PHRASE, NET, 'segwit', [0])[0];
const change = deriveBitcoinAddress(xpub, NET, 'segwit', 0, 0);
const account = { xpub, path: bitcoinAccountPath(NET, 'segwit', 0) };
const coin = (n: number, value: number): IUnifiedUtxo => ({
  txHash: n.toString(16).padStart(2, '0').repeat(32), index: n, address: change, value: BigInt(value), confirmed: true, raw: {},
  derivationChain: 0, derivationIndex: 0,
});

let walletId = 100;
let context: SpeedUpContext;
beforeEach(() => {
  context = { walletId: ++walletId, network: NET, firstAddress: change, nextChange: { address: deriveBitcoinAddress(xpub, NET, 'segwit', 1, 0), chain: 1, index: 0 }, account, transactions: [], utxos: [], spendState: vi.fn(async () => ({ confirmed: false, spent: false })) };
});

async function send(coins: IUnifiedUtxo[], amount = 20_000) {
  const psbtHex = buildSimpleSendPsbt(coins, OTHER, BigInt(amount), change, 1, NET, account).raw.hex;
  const { id, hex } = signAndFinalizePsbt(psbtHex, PHRASE, NET);
  await recordSend(walletId, { network: NET, txHex: hex, psbtHex, silentPayment: false });
  return id;
}
const codeOf = async (run: Promise<unknown>) => run.then(() => null, (e) => (e instanceof SpeedUpError ? e.code : Promise.reject(e)));
const storeTx = (id: string, pending: boolean, inputs: Array<{ txid: string; vout: number }> = []) =>
  ({ id, pending, inputs: inputs.map((i) => ({ ...i, address: '', value: 0 })) }) as unknown as SpeedUpContext['transactions'][number];

describe('Bitcoin speed up', () => {
  it('is offered for a recorded pending send, without asking the network', async () => {
    const txid = await send([coin(1, 60_000)]);
    expect(await canSpeedUp(context, txid)).toBe(true);
    expect(await canSpeedUp(context, 'ab'.repeat(32))).toBe(false);
    expect(await canSpeedUp(context, 'not a txid')).toBe(false);
    expect(await canSpeedUp({ ...context, network: 'Mainnet' }, txid)).toBe(false);
    expect(await canSpeedUp({ ...context, transactions: [storeTx(txid, false)] }, txid)).toBe(false);
    expect(context.spendState).not.toHaveBeenCalled();
  });

  it('quotes the minimum and the rates above it', async () => {
    const txid = await send([coin(1, 60_000)]);
    const quote = await quoteSpeedUp(context, txid, [9, 1, 5]);
    expect(quote.originalFee).toBe(141);
    expect(quote.minimumRate).toBe(2);
    expect(quote.options.map((o) => o.feeRate)).toEqual([2, 9, 5]);
    expect(quote.options[1].fee).toBeGreaterThanOrEqual(9 * 141);
  });

  it('says per rate when the wallet cannot pay it', async () => {
    const txid = await send([coin(1, 20_000)], 19_000);
    const quote = await quoteSpeedUp(context, txid, [50]);
    expect(quote.options[0].error).toBeUndefined();
    expect(quote.options[1]).toEqual({ feeRate: 50, error: 'NOT_ENOUGH' });
  });

  it('still quotes the other rates when one is above the limit', async () => {
    const txid = await send([coin(1, 60_000)]);
    const { options } = await quoteSpeedUp(context, txid, [1200, 30]);
    expect(options.map((o) => [o.feeRate, o.error])).toEqual([[2, undefined], [1200, 'FEE_LIMIT'], [30, undefined]]);
  });

  it('passes over a coin that came without an address', async () => {
    const txid = await send([coin(1, 20_000)], 19_000);
    context.utxos = [{ ...coin(2, 50_000), address: '' }, coin(3, 60_000)];
    expect((await quoteSpeedUp(context, txid, [50])).options[1]).toMatchObject({ addedCoin: true });
  });

  it('builds only the fee the user confirmed', async () => {
    const txid = await send([coin(1, 60_000)]);
    const { options: [, fast] } = await quoteSpeedUp(context, txid, [9]);
    expect((await prepareSpeedUp(context, { txid, feeRate: 9, fee: fast.fee })).fee).toBe(fast.fee);
    expect(await codeOf(prepareSpeedUp(context, { txid, feeRate: 9, fee: fast.fee! - 1 }))).toBe('FEE_CHANGED');
    expect(await codeOf(prepareSpeedUp(context, { txid, feeRate: 9.5, fee: fast.fee }))).toBe('RATE_TOO_LOW');
    expect(await codeOf(prepareSpeedUp(context, { txid, feeRate: 1001, fee: fast.fee }))).toBe('FEE_LIMIT');
  });

  it('refuses a confirmed original, a spent output, and an answer it could not get', async () => {
    const txid = await send([coin(1, 60_000)]);
    const spendState = (state: Awaited<ReturnType<SpeedUpContext['spendState']>>) => ({ ...context, spendState: async () => state });
    expect(await codeOf(assertStillReplaceable(spendState({ confirmed: true, spent: false }), txid))).toBe('CONFIRMED');
    expect(await codeOf(assertStillReplaceable(spendState({ confirmed: false, spent: true }), txid))).toBe('OUTPUT_SPENT');
    expect(await codeOf(assertStillReplaceable({ ...context, spendState: async () => { throw new Error('offline'); } }, txid))).toBe('CHECK_FAILED');
    // Dropped by the network: the record is enough to send it again at a higher fee
    expect(await codeOf(assertStillReplaceable(spendState(null), txid))).toBeNull();
  });

  it('refuses when another pending transaction uses the original\'s coins', async () => {
    const txid = await send([coin(1, 60_000)]);
    const rival = { ...context, transactions: [storeTx('cd'.repeat(32), true, [{ txid: '01'.repeat(32), vout: 1 }])] };
    expect(await canSpeedUp(rival, txid)).toBe(false);
    expect(await codeOf(quoteSpeedUp(rival, txid, [9]))).toBe('COINS_REUSED');
  });

  it('never adds a coin another recorded send spends', async () => {
    await send([coin(5, 90_000)]);
    const txid = await send([coin(1, 20_000)], 19_000);
    const quote = await quoteSpeedUp({ ...context, utxos: [coin(5, 90_000)] }, txid, [20]);
    expect(quote.options[1].error).toBe('NOT_ENOUGH');
  });

  it('can speed up a replacement again, and not the send it replaced', async () => {
    const txid = await send([coin(1, 60_000)]);
    const { options: [min] } = await quoteSpeedUp(context, txid, []);
    const { psbtHex } = await prepareSpeedUp(context, { txid, feeRate: min.feeRate, fee: min.fee });
    const { id, hex } = signAndFinalizePsbt(psbtHex, PHRASE, NET);
    await recordSend(walletId, { network: NET, txHex: hex, psbtHex, silentPayment: false });
    expect((await readSendRecords(walletId)).map((r) => r.txid)).toEqual([id]);
    expect(await canSpeedUp(context, txid)).toBe(false);
    expect((await quoteSpeedUp(context, id, [])).originalFee).toBe(min.fee);
  });
});

describe('Bitcoin speed up in the worker', () => {
  const bg = readFileSync(join(__dirname, 'background.ts'), 'utf8');
  const handler = (name: string) => {
    const start = bg.indexOf(`app.addToOptions(MessageTypes.${name},`);
    expect(start).toBeGreaterThan(-1);
    return bg.slice(start, bg.indexOf('\n});', start));
  };

  it('answers extension pages only', () => {
    for (const method of ['BITCOIN_SPEED_UP_QUOTE', 'BITCOIN_SPEED_UP', 'BITCOIN_PREPARE_SPEED_UP']) {
      expect(EXTENSION_PAGE_ONLY_METHODS.has(method)).toBe(true);
    }
  });

  it('records every send it broadcasts, after the broadcast', () => {
    for (const [name, broadcast] of [['SEND_BITCOIN', 'broadcastBitcoinSend('], ['BITCOIN_SUBMIT_SEND', 'broadcastBitcoinTx('], ['BITCOIN_SPEED_UP', 'broadcastBitcoinSend(']]) {
      const body = handler(name);
      expect(body.lastIndexOf('rememberBitcoinSend(')).toBeGreaterThan(body.indexOf(broadcast));
    }
  });

  it('checks a device-signed replacement again before it goes out', () => {
    const submit = handler('BITCOIN_SUBMIT_SEND');
    expect(submit.indexOf('assertStillReplaceable(')).toBeGreaterThan(submit.indexOf('takePreparedSend('));
    expect(submit.indexOf('assertStillReplaceable(')).toBeLessThan(submit.indexOf('broadcastBitcoinTx('));
  });
});
