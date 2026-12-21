import { describe, expect, it, vi } from 'vitest';

// bitcoinjs-lib is externalized to Node by Vitest and checks its arguments against Node's
// Buffer, while the sources get the polyfill: hand the sources Node's Buffer too.
vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire } = await import('node:module');
  const { Buffer } = createRequire(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import vectors from './__fixtures__/bip322-vectors.json';
import { bip137MessageHash } from './bip137';
import {
  bip322MessageHash,
  bip322ToSign,
  bip322ToSpend,
  compactSize,
  outputScriptFor,
  signBip137,
  signBip322Simple,
  signBitcoinMessage,
  verifyBitcoinMessage,
  type MessageKey,
} from './bitcoinMessage';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** WIF → private key (base58, checksum dropped: test vectors only). */
function wifKey(wif: string): MessageKey {
  let n = 0n;
  for (const ch of wif) n = n * 58n + BigInt(ALPHABET.indexOf(ch));
  const hex = n.toString(16).padStart(76, '0');
  const privateKey = Buffer.from(hex.slice(2, 66), 'hex');
  return { privateKey, publicKey: Buffer.from(ecc.pointFromScalar(privateKey, true)!) };
}

function addressOf(key: MessageKey, type: 'legacy' | 'segwit' | 'taproot', network = bitcoin.networks.bitcoin): string {
  return bitcoin.address.fromOutputScript(outputScriptFor(key, type), network);
}

describe('BIP-322 hashes', () => {
  it.each(vectors.tx_hashes)('matches the vector for message "$message"', (v) => {
    expect(bip322MessageHash(v.message).toString('hex')).toBe(v.message_hash);
    const script = bitcoin.address.toOutputScript(v.address, bitcoin.networks.bitcoin);
    const toSpend = bip322ToSpend(v.message, script);
    expect(toSpend.getId()).toBe(v.to_spend_tx_hash);
    expect(bip322ToSign(toSpend).getId()).toBe(v.to_sign_tx_hash);
  });
});

describe('verifyBitcoinMessage: BIP-322 vectors', () => {
  const simple = vectors.simple.flatMap(v => v.bip322_signatures.map(sig => ({ ...v, sig })));

  it.each(simple.filter(v => v.type === 'p2wpkh' || v.type === 'p2tr'))('accepts $type "$message"', (v) => {
    expect(verifyBitcoinMessage(v.address, v.message, v.sig)).toEqual({ status: 'valid', format: 'bip322-simple' });
  });

  it.each(simple.filter(v => v.type.startsWith('p2wsh')))('cannot check $type, never calls it invalid', (v) => {
    expect(verifyBitcoinMessage(v.address, v.message, v.sig)).toEqual({ status: 'unsupported', reason: 'script' });
  });

  it.each(vectors.error)('never accepts: $description', (v) => {
    expect(verifyBitcoinMessage(v.address, v.message, v.signature).status).not.toBe('valid');
  });

  it.each(vectors.error.filter(v => /p2wpkh simple|p2tr simple|base64|empty|invalid signature prefix|single zero/.test(v.description)))(
    'calls it invalid: $description', (v) => {
      expect(verifyBitcoinMessage(v.address, v.message, v.signature).status).toBe('invalid');
    });

  it('answers unsupported for full and proof-of-funds signatures', () => {
    const v = vectors.simple[0];
    expect(verifyBitcoinMessage(v.address, v.message, 'fulAgAAAAA==')).toEqual({ status: 'unsupported', reason: 'full' });
    expect(verifyBitcoinMessage(v.address, v.message, 'pofcHNidP8=')).toEqual({ status: 'unsupported', reason: 'full' });
  });

  it('reads no oversized signature or message', () => {
    const v = vectors.simple[0];
    expect(verifyBitcoinMessage(v.address, v.message, 'A'.repeat(8 * 1024 + 4))).toEqual({ status: 'invalid', reason: 'malformed' });
    expect(verifyBitcoinMessage(v.address, 'x'.repeat(64 * 1024 + 1), v.bip322_signatures[0])).toEqual({ status: 'invalid', reason: 'malformed' });
  });

  it('refuses something that is not an address', () => {
    expect(verifyBitcoinMessage('not-an-address', 'x', 'AA==')).toEqual({ status: 'invalid', reason: 'address' });
  });
});

describe('signing', () => {
  const v = vectors.simple.find(s => s.type === 'p2wpkh')!;
  const key = wifKey(v.private_keys[0]);

  it('derives the vector address from the vector key', () => {
    expect(addressOf(key, 'segwit')).toBe(v.address);
  });

  it.each(['', 'Hello World', 'ünïcödé ₿', 'x'.repeat(300)])('signs P2WPKH and P2TR so the verifier accepts (%#)', (message) => {
    for (const type of ['segwit', 'taproot'] as const) {
      const sig = signBip322Simple(message, key, type);
      expect(verifyBitcoinMessage(addressOf(key, type), message, sig)).toEqual({ status: 'valid', format: 'bip322-simple' });
      expect(verifyBitcoinMessage(addressOf(key, type), `${message}!`, sig).status).toBe('invalid');
      expect(verifyBitcoinMessage(addressOf(key, type), message, `smp${sig}`).status).toBe('valid');
    }
  });

  it('signs a P2WPKH vector byte for byte (RFC 6979 is deterministic)', () => {
    const vec = vectors.simple.find(s => s.type === 'p2wpkh' && s.message === 'Hello World')!;
    expect(vec.bip322_signatures.map(s => s.replace(/^smp/, ''))).toContain(signBip322Simple(vec.message, wifKey(vec.private_keys[0]), 'segwit'));
  });

  it('signs a testnet address the same way', () => {
    const address = addressOf(key, 'taproot', bitcoin.networks.testnet);
    expect(verifyBitcoinMessage(address, 'm', signBitcoinMessage('m', key, 'taproot')).status).toBe('valid');
  });

  it('signs legacy addresses with BIP-137', () => {
    const sig = signBitcoinMessage('hello', key, 'legacy');
    expect(Buffer.from(sig, 'base64')).toHaveLength(65);
    expect(verifyBitcoinMessage(addressOf(key, 'legacy'), 'hello', sig)).toEqual({ status: 'valid', format: 'bip137' });
    expect(verifyBitcoinMessage(addressOf(key, 'legacy'), 'hellO', sig).status).toBe('invalid');
  });
});

describe('BIP-137', () => {
  it('matches Bitcoin Core (rpc_signmessage.py)', () => {
    const key = wifKey('cUeKHd5orzT3mz8P9pxyREHfsWtVfgsfDjiZZBcjUBAaGk1BTj7N');
    const message = 'This is just a test message';
    const expected = 'INbVnW4e6PeRmsv2Qgu8NuopvrVjkcxob+sX8OcZG0SALhWybUjzMLPdAsXI46YZGb0KQTRii+wWIQzRpG/U+S0=';
    expect(addressOf(key, 'legacy', bitcoin.networks.testnet)).toBe('mpLQjfK79b7CCV4VMJWEWAj5Mpx8Up5zxB');
    expect(signBip137(message, key)).toBe(expected);
    expect(verifyBitcoinMessage('mpLQjfK79b7CCV4VMJWEWAj5Mpx8Up5zxB', message, expected)).toEqual({ status: 'valid', format: 'bip137' });
  });

  it('hashes a message over 252 bytes with a 3-byte length', () => {
    expect(compactSize(253)).toEqual(Buffer.from([0xfd, 0xfd, 0x00]));
    expect(Buffer.from(bip137MessageHash('a'.repeat(300)))).not.toEqual(Buffer.from(bip137MessageHash('a'.repeat(44))));
  });

  it('takes a BIP-137 signature for P2WPKH and P2SH-P2WPKH (hardware wallets, Electrum)', () => {
    const key = wifKey(vectors.simple[0].private_keys[0]);
    const raw = Buffer.from(signBip137('hw', key), 'base64');
    const recid = raw[0] - 31;
    const segwit = Buffer.concat([Buffer.from([39 + recid]), raw.subarray(1)]).toString('base64');
    const nested = Buffer.concat([Buffer.from([35 + recid]), raw.subarray(1)]).toString('base64');
    const p2shP2wpkh = bitcoin.payments.p2sh({ redeem: bitcoin.payments.p2wpkh({ pubkey: Buffer.from(key.publicKey) }) }).address!;
    expect(verifyBitcoinMessage(addressOf(key, 'segwit'), 'hw', segwit).status).toBe('valid');
    expect(verifyBitcoinMessage(p2shP2wpkh, 'hw', nested).status).toBe('valid');
    // Electrum writes the compressed P2PKH header for segwit addresses too
    expect(verifyBitcoinMessage(addressOf(key, 'segwit'), 'hw', raw.toString('base64')).status).toBe('valid');
    // Never for an address the key does not pay
    expect(verifyBitcoinMessage(vectors.error[3].address, 'hw', segwit).status).toBe('invalid');
    // Nor for Taproot
    expect(verifyBitcoinMessage(addressOf(key, 'taproot'), 'hw', segwit).status).toBe('invalid');
  });

  it('refuses loose base64', () => {
    const v = vectors.simple[0];
    const sig = v.bip322_signatures[0].slice(3);
    expect(verifyBitcoinMessage(v.address, v.message, ` ${sig}`).status).toBe('valid'); // trimmed
    expect(verifyBitcoinMessage(v.address, v.message, sig.replace(/=+$/, '')).status).toBe('invalid');
    expect(verifyBitcoinMessage(v.address, v.message, `${sig.slice(0, 10)}\n${sig.slice(10)}`).status).toBe('invalid');
  });
});
