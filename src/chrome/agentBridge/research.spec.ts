import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { Network, WalletType } from '@/models/types';
import type { Checkout } from '@/services/agent/x402';
import { getPrivate, getPrivateEntries, removePrivate, setPrivate } from '@/utils/privateStore';
import { createResearch } from './research';

const stores = vi.hoisted(() => ({ wallet: {} as Record<string, unknown> }));
vi.mock('@/stores/walletStore', () => ({ walletStore: stores.wallet }));
vi.mock('@/stores/networkStore', () => ({ networkStore: {
  epochParams: { minFeeConstant: 155381, minFeeCoefficient: 44, coinsPerUtxoByte: 4310 },
} }));
vi.mock('./market', () => ({}));

const records = () => getPrivateEntries('agentAccess:');
const walletId = 7;
const url = 'https://merchant.example/private-resource';
const address = (byte: string) => Cardano.Address.fromBytes(HexBlob('60' + byte.repeat(28))).toBech32();
const own = address('01');
const payTo = address('02');
const input = { txId: Cardano.TransactionId('ab'.repeat(32)), index: 0, address: own };
const req = { amount: '2000000', payTo, scheme: 'exact', asset: 'lovelace', network: 'cardano:preprod', maxTimeoutSeconds: 120 };
const encode = (value: unknown) => btoa(JSON.stringify(value));
const unpaid = (amount = req.amount) => new Response(null, { status: 402, headers: {
  'PAYMENT-REQUIRED': encode({ x402Version: 2, resource: { url }, accepts: [{ ...req, amount }] }),
} });
const witnesses = Serialization.TransactionWitnessSet.fromCore({
  signatures: new Map([['11'.repeat(32), '22'.repeat(64)]]) as Cardano.Witness['signatures'],
}).toCbor();
const inspect = { walletId, action: 'inspect', url };
const request = vi.fn();
const guard = vi.fn(async (_id: number) => {});
async function review() {
  const service = createResearch(guard);
  const { draft } = await service.owner(inspect) as Checkout;
  expect(draft).toBeTruthy();
  const pay = { walletId, action: 'redeem', witnesses, txId: draft!.txId, reviewId: draft!.reviewId };
  return { service, pay };
}

beforeEach(async () => {
  Object.assign(stores.wallet, {
    loggedWallet: { id: walletId, type: WalletType.Normal, network: Network.PREPROD },
    keys: { payment: [{ address: own }] }, utxos: [[input, { address: own, value: { coins: 10000000n } }]],
    transactions: [], isSyncing: false,
  });
  guard.mockReset();
  for (const [key] of await records()) await removePrivate(key);
  vi.stubGlobal('fetch', request.mockReset().mockImplementation(() => unpaid()));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('owner-only x402 checkout', () => {
  it('binds approval to the exact review and only shares a redacted summary', async () => {
    const { service, pay } = await review();
    await expect(service.owner({ ...pay, reviewId: 'different' })).rejects.toThrow('EXPIRED');
    expect(request).toHaveBeenCalledTimes(1);
    expect(await service.read(walletId, 'get_x402_status', { url })).toEqual({ ok: false, code: 'BAD_REQUEST' });
    const status = await service.read(walletId, 'get_x402_status', {});
    expect(status).toMatchObject({ result: { offer: { merchant: 'merchant.example', amount: req.amount } } });
    expect(JSON.stringify(status)).not.toMatch(/private-resource|addr_test|txCbor/);
    const receipt = encode({ success: true, transaction: pay.txId, network: req.network });
    request.mockResolvedValueOnce(new Response('private-pass', { headers: { 'PAYMENT-RESPONSE': receipt } }));
    expect(await service.owner(pay)).toMatchObject({ receipt: { state: 'settled' }, content: 'private-pass' });
    const result = await service.read(walletId, 'get_x402_status', {});
    expect(result).toMatchObject({ result: { offer: null, latestPayment: { state: 'settled' } } });
    expect(JSON.stringify(result)).not.toContain(pay.txId);
    expect(JSON.stringify([result, await records()])).not.toMatch(/private-pass|private-resource|witnesses/);
    await expect(service.owner(pay)).rejects.toThrow('EXPIRED');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('sends once on double approval and preserves an uncertain payment across worker restarts', async () => {
    const { service, pay } = await review();
    let atSend: unknown;
    request.mockImplementationOnce(async () => {
      atSend = (await records()).map(([, value]) => value);
      throw Error('connection lost');
    });
    const results = await Promise.allSettled([service.owner(pay), service.owner(pay)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(atSend).toMatchObject([{ state: 'pending', txId: pay.txId }]);
    const restarted = createResearch(guard);
    await expect(restarted.owner(inspect)).rejects.toThrow('PENDING');
    await expect(restarted.owner({ walletId, action: 'acknowledge', txId: pay.txId })).rejects.toThrow('PENDING');
    expect(request).toHaveBeenCalledTimes(2);
    stores.wallet['transactions'] = [{ tx_hash: pay.txId, pending: false, block_height: 10 }];
    expect(await restarted.read(walletId, 'get_x402_status', {})).toMatchObject({ result: { latestPayment: { state: 'confirmed' } } });
  });

  it('requires manual acknowledgement of an unresolved payment after expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, pay } = await review();
    request.mockRejectedValueOnce(Error('connection lost'));
    await service.owner(pay);
    vi.setSystemTime(Date.now() + 241000);
    await expect(service.owner(inspect)).rejects.toThrow('PENDING');
    await service.owner({ walletId, action: 'acknowledge', txId: pay.txId });
    expect(await service.owner(inspect)).toMatchObject({ offer: { url } });
    await expect(service.owner(pay)).rejects.toThrow('EXPIRED');
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('rolls back the reservation when access ends before the signed request leaves', async () => {
    const { service, pay } = await review();
    guard.mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('LOCKED'));
    await expect(service.owner(pay)).rejects.toThrow('LOCKED');
    expect(request).toHaveBeenCalledTimes(1);
    expect(await records()).toHaveLength(0);
  });

  it.each(['deleted', 'replaced'])('does not restore a %s receipt when the merchant answers late', async change => {
    const { service, pay } = await review();
    const key = 'agentAccess:purchase:' + walletId;
    const replacement = change === 'deleted' ? undefined : { state: 'pending', txId: 'another purchase' };
    request.mockImplementationOnce(async () => {
      expect(await getPrivate(key)).toMatchObject({ state: 'pending', txId: pay.txId });
      await service.forget(walletId);
      if (replacement) await setPrivate(key, replacement);
      const receipt = encode({ success: true, transaction: pay.txId, network: req.network });
      return new Response('private-pass', { headers: { 'PAYMENT-RESPONSE': receipt } });
    });
    await expect(service.owner(pay)).rejects.toThrow('EXPIRED');
    expect(await getPrivate(key)).toEqual(replacement);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('keeps the previous receipt deleted if the wallet is removed before sending', async () => {
    const { service, pay } = await review();
    await setPrivate('agentAccess:purchase:' + walletId, { state: 'settled', txId: 'previous' });
    guard.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
      await service.forget(walletId);
      throw Error('WRONG_WALLET');
    });
    await expect(service.owner(pay)).rejects.toThrow('EXPIRED');
    expect(await records()).toHaveLength(0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('offers no checkout outside Preprod: no service is asked and nothing is built', async () => {
    stores.wallet['loggedWallet'] = { id: walletId, type: WalletType.Normal, network: Network.MAINNET };
    const service = createResearch(guard);
    for (const action of ['inspect', 'checkout', 'cancel', 'redeem', 'acknowledge']) {
      await expect(service.owner({ walletId, action, url })).rejects.toThrow('NETWORK_NOT_ALLOWED');
    }
    expect(request).not.toHaveBeenCalled();
    expect(await records()).toHaveLength(0);
  });

  it('has no built-in price cap: with no limit set, a 250 ADA offer is payable from a wallet that holds it', async () => {
    stores.wallet['utxos'] = [[input, { address: own, value: { coins: 400000000n } }]];
    request.mockImplementation(() => unpaid('250000000'));
    const service = createResearch(guard);
    expect(await service.owner(inspect)).toMatchObject({ offer: { amount: '250000000' }, draft: { fee: expect.any(String) }, limit: null });
  });

  it('holds a purchase to the limit the owner set, and to nothing else', async () => {
    const service = createResearch(guard);
    expect(await service.owner({ walletId, action: 'limit', limit: '1500000' })).toMatchObject({ limit: '1500000' });
    // A 2 ADA offer above a 1.5 ADA limit is shown, and cannot be approved.
    expect(await service.owner(inspect)).toMatchObject({ offer: { amount: req.amount }, draft: null, limit: '1500000' });
    // Raising the limit makes the same offer payable without asking the service again.
    const raised = await service.owner({ walletId, action: 'limit', limit: '2000000' }) as Checkout;
    expect(raised).toMatchObject({ offer: { amount: req.amount }, limit: '2000000' });
    expect(raised.draft).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
    // Lowering it takes the approval away: the payment that was reviewed is refused.
    await service.owner({ walletId, action: 'limit', limit: '1000000' });
    const pay = { walletId, action: 'redeem', witnesses, txId: raised.draft!.txId, reviewId: raised.draft!.reviewId };
    await expect(service.owner(pay)).rejects.toThrow('EXPIRED');
    expect(request).toHaveBeenCalledTimes(1);
    // Kept across a worker start, for this wallet only.
    const restarted = createResearch(guard);
    expect(await restarted.owner({ walletId, action: 'checkout' })).toMatchObject({ limit: '1000000' });
    expect(await restarted.owner({ walletId: 8, action: 'checkout' })).toMatchObject({ limit: null });
    // No limit again.
    expect(await restarted.owner({ walletId, action: 'limit', limit: null })).toMatchObject({ limit: null });
    expect(await records()).toHaveLength(0);
  });

  it.each(['0', '-1', '1.5', '1e6', '', ' 5', 7, undefined, '1'.repeat(18)])('refuses a malformed limit %j and stores nothing', async limit => {
    const service = createResearch(guard);
    await expect(service.owner({ walletId, action: 'limit', limit })).rejects.toThrow('BAD_REQUEST');
    expect(await records()).toHaveLength(0);
  });

  // Only an absent entry means "no limit". Anything else that is no limit (a null included) is a
  // record gone wrong, and reading it as "none" would silently take the owner's protection away.
  it.each([null, 0, '', '0', 'abc', {}])('pays nothing while the stored limit is %j, until the owner sets it again', async stored => {
    await setPrivate('agentAccess:purchaseLimit:' + walletId, stored);
    const service = createResearch(guard);
    await expect(service.owner({ walletId, action: 'checkout' })).rejects.toThrow('LIMIT_UNREADABLE');
    await expect(service.owner(inspect)).rejects.toThrow('LIMIT_UNREADABLE');
    // No service was asked for an offer that could not be paid.
    expect(request).not.toHaveBeenCalled();
    // The assistant's status needs no limit, and still answers.
    expect(await service.read(walletId, 'get_x402_status', {})).toMatchObject({ ok: true });
    // Setting it again, or removing it, is the way out.
    expect(await service.owner({ walletId, action: 'limit', limit: null })).toMatchObject({ limit: null });
    expect(await service.owner(inspect)).toMatchObject({ offer: { amount: req.amount }, limit: null });
  });

  it('never tells an assistant the limit', async () => {
    const service = createResearch(guard);
    await service.owner({ walletId, action: 'limit', limit: '1500000' });
    expect(JSON.stringify(await service.read(walletId, 'get_x402_status', {}))).not.toMatch(/limit|1500000/);
  });

  it('also uses ADA held at an owned change address', async () => {
    stores.wallet['keys'] = { payment: [], change: [{ address: own }] };
    await review();
  });

  it('discards an offer if the wallet changed during the unpaid request', async () => {
    const service = createResearch(guard);
    request.mockImplementationOnce(() => { service.clear(); return unpaid(); });
    await expect(service.owner(inspect)).rejects.toThrow('EXPIRED');
    expect(await service.owner({ walletId, action: 'checkout' })).toMatchObject({ offer: null, draft: null });
  });
});
