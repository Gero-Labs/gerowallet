import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { inspectResource, parseChallenge, paymentProof, preparePayment, redeem, resourceUrl } from './x402';

const now = 1_800_000_000_000;
const url = 'https://merchant.example/access';
const address = (byte: string, type = '60') => Cardano.Address.fromBytes(HexBlob(type + byte.repeat(28))).toBech32();
const payTo = address('01');
const own = address('02');
const req = { amount: '2000000', payTo, scheme: 'exact', asset: 'lovelace', network: 'cardano:preprod', maxTimeoutSeconds: 120 };
const encode = (value: unknown) => btoa(JSON.stringify(value));
const challenge = (changes = {}) => encode({ x402Version: 2, resource: { url }, accepts: [{ ...req, ...changes }] });
const input = { txId: Cardano.TransactionId('ab'.repeat(32)), index: 0 };
const ownedInput = { ...input, address: Cardano.PaymentAddress(own) };
const utxo: Cardano.Utxo = [ownedInput, { address: ownedInput.address, value: { coins: 10_000_000n } }];
const params = { minFeeConstant: 155381, minFeeCoefficient: 44, coinsPerUtxoByte: 4310 };
const offer = parseChallenge(challenge(), url, now);

afterEach(() => vi.unstubAllGlobals());

describe('x402 direct payments', () => {
  it('inspects an unpaid GET, omitting credentials and refusing redirects', async () => {
    const request = vi.fn(async () => new Response(null, { status: 402, headers: { 'PAYMENT-REQUIRED': challenge() } }));
    vi.stubGlobal('fetch', request);
    expect(await inspectResource(url)).toMatchObject({ amount: req.amount, payTo });
    expect(request).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' }));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(['http://merchant.example', 'https://127.0.0.1', 'https://localhost', 'file:///secret', 'https://user@merchant.example',
    'https://merchant.example/api?key=secret', 'https://merchant.example/#credentials', 'https://merchant.example:3000'])('rejects %s', input => {
    expect(() => resourceUrl(input)).toThrow();
  });

  it.each([{ scheme: 'upto' }, { network: 'cardano:mainnet' }, { asset: 'USDM' }, { amount: '0' }, { amount: '1' + '0'.repeat(17) },
    { amount: '1e6' }, { maxTimeoutSeconds: 0 }, { payTo: address('03', '61') }, { payTo: address('03', '70') },
    { extra: { confirmationPolicy: { l1Confirmations: 21 } } }, { extra: { confirmationPolicy: { l1Confirmations: '1' } } },
    { extra: { assetTransferMethod: 'script' } }, { extra: { assetTransferMethod: 'masumi' } }, { extra: { splits: [] } }])(
    'rejects unsupported requirements %o', changes => expect(() => parseChallenge(challenge(changes), url, now)).toThrow(),
  );

  it('has no price cap of its own: the limit is the one the owner passes, if any', () => {
    const big = parseChallenge(challenge({ amount: '250000000' }), url, now);
    expect(big.amount).toBe('250000000');
    const rich: Cardano.Utxo = [ownedInput, { address: ownedInput.address, value: { coins: 400_000_000n } }];
    const owned = new Set([own]);
    expect(preparePayment(big, [rich], owned, params, now)).not.toBeNull();
    expect(preparePayment(big, [rich], owned, params, now, null)).not.toBeNull();
    expect(preparePayment(big, [rich], owned, params, now, 250_000_000n)).not.toBeNull();
    expect(preparePayment(big, [rich], owned, params, now, 249_999_999n)).toBeNull();
    // The limit is on the price, before the network fee.
    expect(preparePayment(offer, [utxo], owned, params, now, 2_000_000n)).not.toBeNull();
    expect(preparePayment(offer, [utxo], owned, params, now, 1_999_999n)).toBeNull();
  });

  it('accepts the direct payment metadata sent by the Cardano Preprod facilitator', () => {
    const extra = { areFeesSponsored: false, confirmationPolicy: { l1Confirmations: 1 } };
    expect(parseChallenge(challenge({ extra }), url, now).accepted).toEqual({ ...req, extra });
  });

  it.each([true, 'false', 0, null, {}])('refuses sponsored or malformed fee metadata %j', areFeesSponsored => {
    expect(() => parseChallenge(challenge({ extra: { areFeesSponsored } }), url, now)).toThrow();
  });

  it('binds the merchant, scheme and exact resource', () => {
    expect(() => parseChallenge(challenge(), url + '/other', now)).toThrow();
    expect(() => parseChallenge(encode({ x402Version: 2, resource: { url }, accepts: [req, req] }), url, now)).toThrow();
    expect(() => parseChallenge(null, url, now)).toThrow();
  });

  it('builds exactly one payment plus own change and binds the replay input and body hash to the proof', () => {
    const draft = preparePayment(offer, [utxo], new Set([own]), params, now)!;
    const unsigned = Serialization.Transaction.fromCbor(HexBlob(draft.txCbor));
    const body = unsigned.body().toCore();
    expect(body.inputs).toEqual([input]);
    expect(body.outputs).toMatchObject([
      { address: payTo, value: { coins: 2000000n } },
      { address: own, value: { coins: 8000000n - BigInt(draft.fee) } },
    ]);
    expect(body.validityInterval?.invalidHereafter).toBeGreaterThan(0);
    const witness = Serialization.TransactionWitnessSet.fromCore({ signatures: new Map([['11'.repeat(32), '22'.repeat(64)]]) as Cardano.Witness['signatures'] });
    const proof = JSON.parse(atob(paymentProof(offer, draft, witness.toCbor())));
    const signed = Serialization.Transaction.fromCbor(HexBlob(Buffer.from(proof.payload.transaction, 'base64').toString('hex')));
    expect(signed.body().hash()).toBe(unsigned.body().hash());
    expect(signed.witnessSet().toCore().signatures.size).toBe(1);
    expect(body.fee).toBeGreaterThanOrEqual(BigInt(params.minFeeConstant + params.minFeeCoefficient * signed.toCbor().length / 2));
    expect(proof).toMatchObject({ x402Version: 2, resource: { url }, accepted: req, payload: { nonce: input.txId + '#0' } });
    expect(() => paymentProof(offer, { ...draft, txId: '' }, witness.toCbor())).toThrow();
  });

  it('cannot prepare expired, underfunded, token-bearing or foreign inputs', () => {
    expect(preparePayment(offer, [utxo], new Set([own]), params, offer.expiresAt)).toBeNull();
    expect(preparePayment(offer, [utxo], new Set(), params, now)).toBeNull();
    expect(preparePayment({ ...offer, amount: '1' }, [utxo], new Set([own]), params, now)).toBeNull();
    expect(preparePayment(offer, [[ownedInput, { ...utxo[1], value: { coins: 2000000n } }]], new Set([own]), params, now)).toBeNull();
    const assets = new Map([[Cardano.AssetId('aa'.repeat(28)), 1n]]);
    expect(preparePayment(offer, [[ownedInput, { ...utxo[1], value: { coins: 10000000n, assets } }]], new Set([own]), params, now)).toBeNull();
  });

  it('accepts only a matching receipt and never retries a lost response', async () => {
    const ok = encode({ transaction: input.txId, network: req.network, success: true });
    const request = vi.fn().mockResolvedValueOnce(new Response('pass', { headers: { 'PAYMENT-RESPONSE': ok } }))
      .mockResolvedValueOnce(new Response('wrong', { headers: { 'PAYMENT-RESPONSE': ok } })).mockRejectedValueOnce(new Error('timeout'));
    vi.stubGlobal('fetch', request);
    expect(await redeem(url, 'proof', input.txId)).toBe('pass');
    expect(request).toHaveBeenCalledWith(url, expect.objectContaining({ headers: { 'PAYMENT-SIGNATURE': 'proof' }, redirect: 'error' }));
    await expect(redeem(url, 'proof', 'another')).rejects.toThrow();
    await expect(redeem(url, 'proof', input.txId)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(3);
  });
});
