// Payjoin send end to end against mocked receivers: BIP-78 over HTTPS, BIP-77 through a mocked
// OHTTP relay and directory (real envelopes both ways), and every way back to the Original.
import { describe, expect, it, vi } from 'vitest';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';

vi.mock('vite-plugin-node-polyfills/shims/buffer', async () => {
  const { createRequire } = await import('node:module');
  const { Buffer } = createRequire(import.meta.url)('node:buffer');
  return { default: Buffer, Buffer };
});

import { concatBytes, hkdfExpand, hkdfExtract, publicKeyOf, setupBaseReceiver } from './hpke';
import { encodeVarint, type OhttpKey } from './ohttp';
import { feeContributionFor, PAYJOIN_MAYBE_SENT_ERROR, sendWithPayjoin, type PayjoinSendInput } from './payjoinSend';
import { openMessageA, sealMessageB } from './payjoinV2Messages';
import type { PayjoinEndpoint } from './payjoinEndpoint';
import type { FetchLike } from './payjoinTransport';

const network = bitcoin.networks.testnet;
const SENDER_KEY = new Uint8Array(32).fill(1);
const RECEIVER_KEY = new Uint8Array(32).fill(2);
const p2wpkh = (sk: Uint8Array) => bitcoin.payments.p2wpkh({ pubkey: Buffer.from(ecc.pointFromScalar(sk, true)!), network }).output!;
const SENDER_SCRIPT = p2wpkh(SENDER_KEY);
const RECEIVER_SCRIPT = p2wpkh(RECEIVER_KEY);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

function signer(sk: Uint8Array): bitcoin.Signer {
  return { publicKey: Buffer.from(ecc.pointFromScalar(sk, true)!), sign: (hash) => Buffer.from(ecc.sign(hash, sk)) };
}

function signAndExtract(psbt: bitcoin.Psbt, indices: readonly number[], sk: Uint8Array): bitcoin.Transaction {
  for (const i of indices) {
    psbt.signInput(i, signer(sk));
    psbt.finalizeInput(i);
  }
  return psbt.extractTransaction(true);
}

const SENDER_PREV = Buffer.alloc(32, 0xaa);
const RECEIVER_PREV = Buffer.alloc(32, 0xbb);
const PAYMENT = 30_000;
const ORIGINAL_FEE = 300;

/** The wallet's Original: one input, payment, change last. */
function original(): { unsigned: bitcoin.Psbt; signed: bitcoin.Transaction } {
  const unsigned = new bitcoin.Psbt({ network });
  unsigned.setVersion(2);
  unsigned.setLocktime(800_000);
  unsigned.addInput({ hash: SENDER_PREV, index: 0, sequence: 0xfffffffd, witnessUtxo: { script: SENDER_SCRIPT, value: 100_000 } });
  unsigned.addOutput({ script: RECEIVER_SCRIPT, value: PAYMENT });
  unsigned.addOutput({ script: SENDER_SCRIPT, value: 100_000 - PAYMENT - ORIGINAL_FEE });
  const signed = signAndExtract(bitcoin.Psbt.fromBase64(unsigned.toBase64(), { network }), [0], SENDER_KEY);
  return { unsigned, signed };
}

/** A receiver's answer to an Original: adds its coin, takes `contribution` from the change. */
function receiverProposal(originalBase64: string, options: { contribution?: number; payment?: number } = {}): bitcoin.Psbt {
  const sent = bitcoin.Psbt.fromBase64(originalBase64, { network });
  const proposal = new bitcoin.Psbt({ network });
  proposal.setVersion(sent.version);
  proposal.setLocktime(sent.locktime);
  const senderIn = sent.txInputs[0];
  proposal.addInput({ hash: Buffer.from(senderIn.hash), index: senderIn.index, sequence: senderIn.sequence, witnessUtxo: sent.data.inputs[0].witnessUtxo });
  proposal.addInput({ hash: RECEIVER_PREV, index: 1, sequence: senderIn.sequence, witnessUtxo: { script: RECEIVER_SCRIPT, value: 50_000 } });
  proposal.addOutput({ script: Buffer.from(sent.txOutputs[0].script), value: options.payment ?? PAYMENT + 50_000 });
  proposal.addOutput({ script: Buffer.from(sent.txOutputs[1].script), value: sent.txOutputs[1].value - (options.contribution ?? 136) });
  proposal.signInput(1, signer(RECEIVER_KEY));
  proposal.finalizeInput(1);
  return proposal;
}

function respond(status: number, body: Uint8Array): Response {
  return {
    status,
    headers: new Headers(),
    body: new ReadableStream({ start(c) { c.enqueue(body); c.close(); } }),
  } as unknown as Response;
}

function baseInput(endpoint: PayjoinEndpoint, fetch: FetchLike, broadcast = vi.fn(async (txHex: string) => bitcoin.Transaction.fromHex(txHex).getId())) {
  const { unsigned, signed } = original();
  const input: PayjoinSendInput = {
    endpoint,
    unsigned,
    signedOriginal: signed,
    payeeScript: RECEIVER_SCRIPT,
    feeRate: 2,
    network,
    isOwnScript: (script) => hex(script) === hex(SENDER_SCRIPT),
    signInputs: async (psbt, indices) => signAndExtract(psbt, indices, SENDER_KEY),
    broadcast,
    fetch,
  };
  return { input, broadcast, signed };
}

const V1: PayjoinEndpoint = { version: 1, url: 'https://pay.example.org/pj?store=1' };

describe('BIP-78 (v1)', () => {
  it('sends the checked payjoin, with only the sender\'s input signed by the wallet', async () => {
    const fetch = vi.fn<FetchLike>(async (_url, init) => {
      const base64 = new TextDecoder().decode(init.body as Uint8Array);
      return respond(200, new TextEncoder().encode(receiverProposal(base64).toBase64()));
    });
    const { input, broadcast } = baseInput(V1, fetch);
    const result = await sendWithPayjoin(input);

    expect(result.payjoin).toBe('used');
    expect(broadcast).toHaveBeenCalledTimes(1);
    const tx = bitcoin.Transaction.fromHex(result.txHex);
    expect(tx.ins).toHaveLength(2);
    expect(tx.ins.every((i) => i.witness.length === 2)).toBe(true);
    expect(tx.outs[0].value).toBe(PAYMENT + 50_000);

    const [url, init] = fetch.mock.calls[0];
    const sent = new URL(url);
    expect(sent.origin + sent.pathname).toBe('https://pay.example.org/pj');
    expect(sent.searchParams.get('store')).toBe('1');
    expect(sent.searchParams.get('v')).toBe('1');
    expect(sent.searchParams.get('disableoutputsubstitution')).toBe('true');
    expect(sent.searchParams.get('additionalfeeoutputindex')).toBe('1');
    expect(Number(sent.searchParams.get('maxadditionalfeecontribution'))).toBeGreaterThanOrEqual(136);
    expect(Number(sent.searchParams.get('minfeerate'))).toBe(2);
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });

    // The receiver got a finalized Original with no key paths
    const asSent = bitcoin.Psbt.fromBase64(new TextDecoder().decode(init.body as Uint8Array), { network });
    expect(asSent.data.inputs[0].finalScriptWitness).toBeDefined();
    expect(asSent.data.inputs[0].bip32Derivation).toBeUndefined();
  });

  it.each([
    ['receiver:unavailable', () => respond(503, new TextEncoder().encode('{"errorCode":"unavailable","message":"<script>"}'))],
    ['receiver:unknown', () => respond(400, new TextEncoder().encode('{"errorCode":"something-new"}'))],
    ['receiver:badResponse', () => respond(200, new TextEncoder().encode('not a psbt'))],
  ])('broadcasts the Original on %s', async (reason, answer) => {
    const { input, broadcast, signed } = baseInput(V1, vi.fn<FetchLike>(async () => answer()));
    const result = await sendWithPayjoin(input);
    expect(result).toMatchObject({ payjoin: 'fallback', reason, txHex: signed.toHex() });
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith(signed.toHex());
  });

  it('broadcasts the Original when the receiver cannot be reached', async () => {
    const { input, signed } = baseInput(V1, vi.fn<FetchLike>(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await sendWithPayjoin(input)).toMatchObject({ payjoin: 'fallback', reason: 'receiver:network', txHex: signed.toHex() });
  });

  it('broadcasts the Original when the proposal pays the recipient less', async () => {
    const fetch = vi.fn<FetchLike>(async (_url, init) => {
      const base64 = new TextDecoder().decode(init.body as Uint8Array);
      return respond(200, new TextEncoder().encode(receiverProposal(base64, { payment: PAYMENT - 1 }).toBase64()));
    });
    const { input, signed } = baseInput(V1, fetch);
    expect(await sendWithPayjoin(input)).toMatchObject({ payjoin: 'fallback', reason: 'check:paymentOutputChanged', txHex: signed.toHex() });
  });

  it('broadcasts the Original when the proposal takes more fee than offered', async () => {
    const fetch = vi.fn<FetchLike>(async (_url, init) => {
      const base64 = new TextDecoder().decode(init.body as Uint8Array);
      return respond(200, new TextEncoder().encode(receiverProposal(base64, { contribution: 5_000 }).toBase64()));
    });
    const { input } = baseInput(V1, fetch);
    expect(await sendWithPayjoin(input)).toMatchObject({ payjoin: 'fallback', reason: 'check:feeContributionTooHigh' });
  });

  it('broadcasts the Original when the network refuses the payjoin', async () => {
    const fetch = vi.fn<FetchLike>(async (_url, init) => {
      const base64 = new TextDecoder().decode(init.body as Uint8Array);
      return respond(200, new TextEncoder().encode(receiverProposal(base64).toBase64()));
    });
    const broadcast = vi.fn(async (txHex: string) => {
      if (bitcoin.Transaction.fromHex(txHex).ins.length === 2) throw new Error('missing inputs');
      return bitcoin.Transaction.fromHex(txHex).getId();
    });
    const { input, signed } = baseInput(V1, fetch, broadcast);
    expect(await sendWithPayjoin(input)).toMatchObject({ payjoin: 'fallback', reason: 'broadcast', txHex: signed.toHex() });
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it('says the payment may have gone out when neither broadcast is accepted after the payjoin\'s failed', async () => {
    const fetch = vi.fn<FetchLike>(async (_url, init) => {
      const base64 = new TextDecoder().decode(init.body as Uint8Array);
      return respond(200, new TextEncoder().encode(receiverProposal(base64).toBase64()));
    });
    const broadcast = vi.fn(async (): Promise<string> => { throw new Error('txn-mempool-conflict'); });
    const { input } = baseInput(V1, fetch, broadcast);
    await expect(sendWithPayjoin(input)).rejects.toThrow(PAYJOIN_MAYBE_SENT_ERROR);
  });

  it('offers no fee contribution when the payment goes to one of the wallet\'s own scripts', () => {
    const { unsigned } = original();
    expect(feeContributionFor(unsigned, 300n, 141, () => true, SENDER_SCRIPT)).toBeUndefined();
    expect(feeContributionFor(unsigned, 300n, 141, (s) => hex(s) === hex(SENDER_SCRIPT), RECEIVER_SCRIPT)).toEqual({ vout: 1, maxAmount: 145n });
  });
});

// ── BIP-77: a mocked OHTTP gateway and directory, with real envelopes ──

const GATEWAY_KEY = new Uint8Array(32).fill(3);
const V2_RECEIVER_KEY = new Uint8Array(32).fill(4);
const OHTTP_KEY: OhttpKey = { keyId: 1, publicKey: publicKeyOf(GATEWAY_KEY) };

class Reader {
  offset = 0;
  constructor(readonly bytes: Uint8Array) {}
  varint(): number {
    const first = this.bytes[this.offset++];
    let value = first & 0x3f;
    for (let i = 1; i < 1 << (first >> 6); i++) value = value * 256 + this.bytes[this.offset++];
    return value;
  }
  take(n: number): Uint8Array {
    const out = this.bytes.subarray(this.offset, this.offset + n);
    this.offset += n;
    return out;
  }
  text(): string {
    return new TextDecoder().decode(this.take(this.varint()));
  }
}

/** The gateway's side: opens a request and seals `status` + `body` as its response. */
function gateway(request: Uint8Array) {
  const hdr = request.subarray(0, 7);
  const enc = request.subarray(7, 72);
  const info = concatBytes(new TextEncoder().encode('message/bhttp request'), new Uint8Array([0]), hdr);
  const context = setupBaseReceiver(enc, GATEWAY_KEY, info);
  const r = new Reader(context.open(request.subarray(72)));
  r.varint();
  const method = r.text();
  r.text(); // scheme
  const authority = r.text();
  const path = r.text();
  r.take(r.varint()); // headers
  const body = r.take(r.varint());
  const reply = (status: number, content: Uint8Array) => {
    const secret = context.export(new TextEncoder().encode('message/bhttp response'), 32);
    const nonce = new Uint8Array(32).fill(9);
    const prk = hkdfExtract(concatBytes(enc, nonce), secret);
    const bhttp = new Uint8Array(8192 - 32 - 16);
    bhttp.set(concatBytes(encodeVarint(1), encodeVarint(status), encodeVarint(0), encodeVarint(content.length), content, encodeVarint(0)));
    const ct = chacha20poly1305(hkdfExpand(prk, 'key', 32), hkdfExpand(prk, 'nonce', 12)).encrypt(bhttp);
    return respond(200, concatBytes(nonce, ct));
  };
  return { method, target: `https://${authority}${path}`, body, reply };
}

describe('BIP-77 (v2)', () => {
  it('posts message A through the relay, polls its own mailbox, and sends the checked payjoin', async () => {
    const endpoint: PayjoinEndpoint = {
      version: 2,
      mailbox: 'https://payjo.in/TXJCGKTKXLUUZ',
      directory: 'https://payjo.in',
      receiverKey: publicKeyOf(V2_RECEIVER_KEY),
      ohttpKey: OHTTP_KEY,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    };
    const relayed: string[] = [];
    let messageB: Uint8Array | null = null;
    let polls = 0;
    const fetch = vi.fn<FetchLike>(async (url, init) => {
      relayed.push(url);
      expect(init.headers).toEqual({ 'Content-Type': 'message/ohttp-req' });
      const request = gateway(init.body as Uint8Array);
      if (request.method === 'POST') {
        expect(request.target).toBe(endpoint.mailbox);
        const { replyPublicKey, body } = openMessageA(request.body, V2_RECEIVER_KEY);
        const text = new TextDecoder().decode(body.subarray(0, body.indexOf(0)));
        const [base64, query] = text.split('\n');
        expect(new URLSearchParams(query).get('v')).toBe('2');
        expect(new URLSearchParams(query).get('disableoutputsubstitution')).toBe('true');
        messageB = sealMessageB(receiverProposal(base64).toBuffer(), V2_RECEIVER_KEY, replyPublicKey);
        return request.reply(200, new Uint8Array(0));
      }
      expect(request.method).toBe('GET');
      expect(request.target).toMatch(/^https:\/\/payjo\.in\/[02-9AC-HJ-NP-Z]{13}$/);
      polls += 1;
      return polls < 2 ? request.reply(202, new Uint8Array(0)) : request.reply(200, messageB!);
    });
    const { input } = baseInput(endpoint, fetch);
    const result = await sendWithPayjoin({ ...input, pickRelay: () => 'https://relay.example.org' });

    expect(result.payjoin).toBe('used');
    expect(bitcoin.Transaction.fromHex(result.txHex).ins).toHaveLength(2);
    expect(relayed.every((u) => u === 'https://relay.example.org/https://payjo.in/')).toBe(true);
    expect(polls).toBe(2);
  }, 20_000);

  it('broadcasts the Original when the receiver answers with an error', async () => {
    const endpoint: PayjoinEndpoint = {
      version: 2,
      mailbox: 'https://payjo.in/TXJCGKTKXLUUZ',
      directory: 'https://payjo.in',
      receiverKey: publicKeyOf(V2_RECEIVER_KEY),
      ohttpKey: OHTTP_KEY,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    };
    let reply: Uint8Array | null = null;
    const fetch = vi.fn<FetchLike>(async (_url, init) => {
      const request = gateway(init.body as Uint8Array);
      if (request.method === 'POST') {
        const { replyPublicKey } = openMessageA(request.body, V2_RECEIVER_KEY);
        reply = sealMessageB(new TextEncoder().encode('{"errorCode":"not-enough-money"}'), V2_RECEIVER_KEY, replyPublicKey);
        return request.reply(200, new Uint8Array(0));
      }
      return request.reply(200, reply!);
    });
    const { input, signed } = baseInput(endpoint, fetch);
    expect(await sendWithPayjoin({ ...input, pickRelay: () => 'https://relay.example.org' }))
      .toMatchObject({ payjoin: 'fallback', reason: 'receiver:not-enough-money', txHex: signed.toHex() });
  });

  it('broadcasts the Original when the receiver does not answer in time', async () => {
    const endpoint: PayjoinEndpoint = {
      version: 2,
      mailbox: 'https://payjo.in/TXJCGKTKXLUUZ',
      directory: 'https://payjo.in',
      receiverKey: publicKeyOf(V2_RECEIVER_KEY),
      ohttpKey: OHTTP_KEY,
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    };
    let clock = 1_000_000;
    const fetch = vi.fn<FetchLike>(async (_url, init) => {
      const request = gateway(init.body as Uint8Array);
      clock += 30_000; // each long poll takes 30 s
      return request.reply(request.method === 'POST' ? 200 : 202, new Uint8Array(0));
    });
    const { input, signed } = baseInput(endpoint, fetch);
    const result = await sendWithPayjoin({ ...input, pickRelay: () => 'https://relay.example.org', now: () => clock });
    expect(result).toMatchObject({ payjoin: 'fallback', reason: 'receiver:timeout', txHex: signed.toHex() });
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('broadcasts the Original when the session has expired', async () => {
    const endpoint: PayjoinEndpoint = {
      version: 2,
      mailbox: 'https://payjo.in/TXJCGKTKXLUUZ',
      directory: 'https://payjo.in',
      receiverKey: publicKeyOf(V2_RECEIVER_KEY),
      ohttpKey: OHTTP_KEY,
      expiresAt: Math.floor(Date.now() / 1000) - 1,
    };
    const fetch = vi.fn<FetchLike>();
    const { input } = baseInput(endpoint, fetch);
    expect(await sendWithPayjoin(input)).toMatchObject({ payjoin: 'fallback', reason: 'receiver:expired' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
