import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// bitcoinjs-lib is externalized to Node by Vitest and checks keys against Node's Buffer.
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire: requireFrom } = await import('node:module');
  const { Buffer } = requireFrom(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import {
  completePreparedSend,
  forgetPreparedSend,
  isBitcoinHardwareType,
  PREPARED_SEND_IN_FLIGHT_ERROR,
  PREPARED_SEND_MISSING_ERROR,
  PREPARED_SEND_REPLACED_ERROR,
  PREPARED_SEND_TTL_MS,
  releasePreparedSend,
  rememberPreparedSend,
  takePreparedSend,
} from './bitcoinHardwareSend';

const { Buffer: NodeBuffer } = createRequire(import.meta.url)('node:buffer') as typeof import('node:buffer');

// Fixed test key, never used to hold funds.
const PRIVATE = NodeBuffer.alloc(32, 7);
const PUBLIC = NodeBuffer.from(ecc.pointFromScalar(PRIVATE, true)!);
const signer = { publicKey: PUBLIC, sign: (hash: Buffer) => NodeBuffer.from(ecc.sign(hash, PRIVATE)) };
const script = bitcoin.payments.p2wpkh({ pubkey: PUBLIC, network: bitcoin.networks.testnet }).output!;

function unsigned(value = 9_000) {
  return new bitcoin.Psbt({ network: bitcoin.networks.testnet })
    .addInput({ hash: NodeBuffer.alloc(32, 1), index: 0, witnessUtxo: { script, value: 10_000 } })
    .addOutput({ script, value });
}
const signedBy = (psbt: bitcoin.Psbt) => psbt.clone().signInput(0, signer);

describe('hardware Send binding', () => {
  beforeEach(() => forgetPreparedSend());

  it('broadcasts the device-signed PSBT the worker prepared, once', () => {
    const psbt = unsigned();
    rememberPreparedSend('7', psbt.toHex(), 0);
    const { txHex, txId, psbtHex } = takePreparedSend('7', signedBy(psbt).toHex(), 'Testnet', 1);
    expect(bitcoin.Transaction.fromHex(txHex).getId()).toBe(txId);
    completePreparedSend(psbtHex);
    expect(() => takePreparedSend('7', signedBy(psbt).toHex(), 'Testnet', 2)).toThrow(PREPARED_SEND_MISSING_ERROR);
  });

  it('keeps the slot when the broadcast failed, so the same signature can be sent again', () => {
    const psbt = unsigned();
    rememberPreparedSend('7', psbt.toHex(), 0);
    const first = takePreparedSend('7', signedBy(psbt).toHex(), 'Testnet', 1);
    // A second submit while the first broadcasts is refused
    expect(() => takePreparedSend('7', signedBy(psbt).toHex(), 'Testnet', 2)).toThrow(PREPARED_SEND_IN_FLIGHT_ERROR);
    releasePreparedSend(first.psbtHex); // the broadcast threw
    expect(takePreparedSend('7', signedBy(psbt).toHex(), 'Testnet', 3).txId).toBe(first.txId);
  });

  it('says when a newer send replaced this one, and a late completion leaves the newer one alone', () => {
    const older = unsigned();
    const newer = unsigned(8_000);
    rememberPreparedSend('7', older.toHex(), 0);
    rememberPreparedSend('7', newer.toHex(), 1);
    expect(() => takePreparedSend('7', signedBy(older).toHex(), 'Testnet', 2)).toThrow(PREPARED_SEND_REPLACED_ERROR);
    completePreparedSend(older.toHex());
    expect(() => takePreparedSend('7', signedBy(newer).toHex(), 'Testnet', 3)).not.toThrow();
  });

  it('refuses a transaction it did not prepare, and keeps the prepared one for a retry', () => {
    const psbt = unsigned();
    rememberPreparedSend('7', psbt.toHex(), 0);
    expect(() => takePreparedSend('7', signedBy(unsigned(8_000)).toHex(), 'Testnet', 1)).toThrow('does not match');
    expect(() => takePreparedSend('7', psbt.toHex(), 'Testnet', 1)).toThrow();
    expect(() => takePreparedSend('7', signedBy(psbt).toBase64(), 'Testnet', 1)).not.toThrow();
  });

  it('refuses another wallet, an expired send and nothing prepared', () => {
    const psbt = unsigned();
    expect(() => takePreparedSend('7', signedBy(psbt).toHex(), 'Testnet', 0)).toThrow(PREPARED_SEND_MISSING_ERROR);
    rememberPreparedSend('7', psbt.toHex(), 0);
    expect(() => takePreparedSend('8', signedBy(psbt).toHex(), 'Testnet', 1)).toThrow(PREPARED_SEND_MISSING_ERROR);
    expect(() => takePreparedSend('7', signedBy(psbt).toHex(), 'Testnet', PREPARED_SEND_TTL_MS)).toThrow(PREPARED_SEND_MISSING_ERROR);
  });

  it('is for hardware wallets only', () => {
    expect(['Ledger', 'Trezor', 'Keystone'].every(isBitcoinHardwareType)).toBe(true);
    expect(['Normal', 'Watch', undefined].some(isBitcoinHardwareType)).toBe(false);
  });

  it('the worker gates both messages on the logged hardware wallet and the prepared slot', () => {
    const bg = readFileSync(join(__dirname, '../../chrome/background.ts'), 'utf8');
    const handler = (name: string) => {
      const start = bg.indexOf(`app.addToOptions(MessageTypes.${name},`);
      expect(start).toBeGreaterThan(-1);
      return bg.slice(start, bg.indexOf('\n});', start));
    };
    const prepare = handler('BITCOIN_PREPARE_SEND');
    expect(prepare.indexOf('bitcoinHardwareWallet(')).toBeLessThan(prepare.indexOf('buildBitcoinSendPsbt('));
    expect(prepare).toContain('rememberPreparedSend(');
    const submit = handler('BITCOIN_SUBMIT_SEND');
    expect(submit.indexOf('takePreparedSend(')).toBeGreaterThan(submit.indexOf('bitcoinHardwareWallet('));
    expect(submit.indexOf('takePreparedSend(')).toBeLessThan(submit.indexOf('broadcastBitcoinTx('));
    // released when the broadcast failed, used up once it went through, before the refresh
    expect(submit.indexOf('releasePreparedSend(')).toBeGreaterThan(submit.indexOf('broadcastBitcoinTx('));
    expect(submit.indexOf('completePreparedSend(')).toBeGreaterThan(submit.indexOf('releasePreparedSend('));
    expect(submit.indexOf('completePreparedSend(')).toBeLessThan(submit.indexOf('refreshBitcoinAfterSend('));
  });
});
