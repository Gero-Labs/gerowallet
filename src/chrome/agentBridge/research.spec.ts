import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import { Blockchain, Network, WalletType } from '@/models/types';
import type { Checkout } from '@/services/agent/x402';
import networks from '@/utils/networks';
import { getPrivate, getPrivateEntries, removePrivate, setPrivate } from '@/utils/privateStore';
import { createResearch } from './research';
import { setTrustedDevicePolicy } from './signingPolicy';

const stores = vi.hoisted(() => ({
  wallet: {} as Record<string, unknown>,
  network: { epochParams: { minFeeConstant: 155381, minFeeCoefficient: 44, coinsPerUtxoByte: 4310 }, tip: null as { slot: number; time: number } | null },
}));
vi.mock('@/stores/walletStore', () => ({ walletStore: stores.wallet }));
vi.mock('@/stores/networkStore', () => ({ networkStore: stores.network }));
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
    loggedWallet: { id: walletId, type: WalletType.Normal, chain: Blockchain.CARDANO, network: Network.PREPROD },
    keys: { payment: [{ address: own }] }, utxos: [[input, { address: own, value: { coins: 10000000n } }]],
    transactions: [], isSyncing: false,
  });
  // The synced tip: a block of twenty seconds ago.
  stores.network.tip = { slot: 120_000_000, time: Date.now() - 20_000 };
  // The owner's signing policy is "ask each time" unless a test says otherwise.
  setTrustedDevicePolicy(() => 'not_required');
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

  it.each([
    ['another chain', { chain: Blockchain.BITCOIN, network: Network.MAINNET }],
    ['a network the registry does not hold', { chain: Blockchain.CARDANO, network: Network.TESTNET }],
  ])('offers no checkout on %s: no service is asked and nothing is built', async (_what, where) => {
    stores.wallet['loggedWallet'] = { id: walletId, type: WalletType.Normal, ...where };
    const service = createResearch(guard);
    for (const action of ['inspect', 'checkout', 'cancel', 'redeem', 'acknowledge']) {
      await expect(service.owner({ walletId, action, url })).rejects.toThrow('NETWORK_NOT_ALLOWED');
    }
    expect(await service.read(walletId, 'get_x402_status', {})).toEqual({ ok: false, code: 'NETWORK_NOT_ALLOWED' });
    expect(request).not.toHaveBeenCalled();
    expect(await records()).toHaveLength(0);
  });

  // Nothing about a network is written into checkout: it works wherever the wallet's network
  // registry gives a network an x402 name, with that network's own address id.
  const payable = networks.networks.filter(info => info.x402Network);
  it.each(payable.map(info => [info.network, info] as const))('checks out on a %s wallet in that network\'s name, addresses and receipt', async (_name, info) => {
    const at = (byte: string) => Cardano.Address.fromBytes(HexBlob('6' + info.networkId + byte.repeat(28))).toBech32();
    const mine = at('01');
    const accepted = { ...req, payTo: at('02'), network: info.x402Network };
    const other = payable.find(one => one.x402Network !== info.x402Network)!;
    const offerFor = (requirements: object) => new Response(null, { status: 402, headers: {
      'PAYMENT-REQUIRED': encode({ x402Version: 2, resource: { url }, accepts: [requirements] }),
    } });
    Object.assign(stores.wallet, {
      loggedWallet: { id: walletId, type: WalletType.Normal, chain: info.blockchain, network: info.network },
      keys: { payment: [{ address: mine }] }, utxos: [[{ ...input, address: mine }, { address: mine, value: { coins: 10000000n } }]],
    });
    const service = createResearch(guard);
    // An offer for another network is no offer to this wallet.
    request.mockImplementationOnce(() => offerFor({ ...accepted, network: other.x402Network }));
    await expect(service.owner(inspect)).rejects.toThrow();
    expect((await service.owner({ walletId, action: 'checkout' }) as Checkout).offer).toBeNull();
    request.mockImplementation(() => offerFor(accepted));
    const { draft, offer } = await service.owner(inspect) as Checkout;
    expect(offer).toMatchObject({ network: info.x402Network, payTo: accepted.payTo, amount: req.amount });
    const outputs = Serialization.Transaction.fromCbor(HexBlob(draft!.txCbor)).body().toCore().outputs;
    expect(outputs.map(output => output.address)).toEqual([accepted.payTo, mine]);
    expect(await service.read(walletId, 'get_x402_status', {})).toMatchObject({
      ok: true, result: { network: info.x402Network, offer: { merchant: 'merchant.example', amount: req.amount } },
    });
    // The service must settle on the same network.
    const pay = { walletId, action: 'redeem', witnesses, txId: draft!.txId, reviewId: draft!.reviewId };
    const receipt = encode({ success: true, transaction: draft!.txId, network: info.x402Network });
    request.mockResolvedValueOnce(new Response('pass', { headers: { 'PAYMENT-RESPONSE': receipt } }));
    expect(await service.owner(pay)).toMatchObject({ receipt: { state: 'settled' }, content: 'pass' });
  });

  // From the review of this change: with no numeric id no address could ever match, and every
  // offer would read as "no supported offer". Refused by name instead, before any service is asked.
  it.each([undefined, null, Number.NaN, '0', 1.5, -1])('refuses checkout outright when the registry holds no whole network id (%s)', async (id) => {
    const resolve = vi.spyOn(networks, 'resolveNetworkId').mockReturnValue(id as never);
    try {
      const service = createResearch(guard);
      for (const action of ['inspect', 'checkout', 'cancel']) {
        await expect(service.owner({ walletId, action, url })).rejects.toThrow('NETWORK_NOT_ALLOWED');
      }
      expect(await service.read(walletId, 'get_x402_status', {})).toEqual({ ok: false, code: 'NETWORK_NOT_ALLOWED' });
      expect(request).not.toHaveBeenCalled();
    } finally {
      resolve.mockRestore();
    }
  });

  // From a review of this change: with "Require a trusted device" on, checkout still signed on
  // this computer after the password. Checkout cannot ask a phone, so it pays nothing then.
  it('builds no payment and releases no proof while the wallet requires a trusted device', async () => {
    let rule: 'required' | 'not_required' = 'required';
    setTrustedDevicePolicy(() => rule);
    const service = createResearch(guard);
    // The offer can be looked at; there is nothing to approve, and the page is told why.
    expect(await service.owner(inspect)).toMatchObject({
      offer: { amount: req.amount }, draft: null, trustedDeviceRequired: true, signingPolicyUnknown: false,
    });

    // The rule is turned on after a payment was reviewed: that payment is not sent either.
    rule = 'not_required';
    const reviewed = await service.owner(inspect) as Checkout;
    expect(reviewed).toMatchObject({ trustedDeviceRequired: false });
    expect(reviewed.draft).toBeTruthy();
    rule = 'required';
    expect(await service.owner({ walletId, action: 'checkout' })).toMatchObject({ draft: null, trustedDeviceRequired: true });
    const pay = { walletId, action: 'redeem', witnesses, txId: reviewed.draft!.txId, reviewId: reviewed.draft!.reviewId };
    await expect(service.owner(pay)).rejects.toThrow('EXPIRED');
    // Two looks at the offer, no paid request, nothing reserved.
    expect(request).toHaveBeenCalledTimes(2);
    expect(await records()).toHaveLength(0);
  });

  // From a recheck of this change: the settings loader answers the disabled defaults when its read
  // fails, and the first version of this guard took those as leave to sign on this computer.
  it.each([
    ['is not known', () => 'unknown'],
    ['cannot be read', () => { throw new Error('settings not loaded'); }],
    ['comes back as a boolean, as the first version of the reader gave it', () => false],
  ])('builds no payment while the wallet\'s signing policy %s, and says that is the reason', async (_what, reader) => {
    setTrustedDevicePolicy(reader as never);
    const service = createResearch(guard);
    expect(await service.owner(inspect)).toMatchObject({
      offer: { amount: req.amount }, draft: null, trustedDeviceRequired: true, signingPolicyUnknown: true,
    });
  });

  // From the same recheck: the rule was read when the proof was prepared, then the receipt was
  // reserved and the wallet checked once more, and a rule turned on in that wait still let the
  // proof go out.
  it.each([
    ['the owner turns the trusted-device rule on', () => setTrustedDevicePolicy(() => 'required')],
    ['the signing policy stops being known', () => setTrustedDevicePolicy(() => 'unknown')],
    ['the payment\'s last valid slot passes', () => { stores.network.tip = { slot: 120_010_000, time: Date.now() }; }],
  ])('sends no proof when %s between the reservation and the send, and keeps no reservation', async (_what, change) => {
    const { service, pay } = await review();
    // The approval's first check passes; the change comes during its last one.
    guard.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => { change(); });
    await expect(service.owner(pay)).rejects.toThrow('EXPIRED');
    // One look at the offer, no paid request, and the reservation is taken back.
    expect(request).toHaveBeenCalledTimes(1);
    expect(await records()).toHaveLength(0);
  });

  it('counts the validity from the synced tip once: the reviewed payment stays the same when the tip moves on', async () => {
    const { service, pay } = await review();
    // A new block arrives before the approval, with a time that is not a whole number of slots on.
    stores.network.tip = { slot: 120_000_037, time: Date.now() + 1 };
    const receipt = encode({ success: true, transaction: pay.txId, network: req.network });
    request.mockResolvedValueOnce(new Response('pass', { headers: { 'PAYMENT-RESPONSE': receipt } }));
    expect(await service.owner(pay)).toMatchObject({ receipt: { state: 'settled' } });
  });

  it('builds nothing while no tip is synced: there is no slot to end the payment\'s validity in', async () => {
    stores.network.tip = null;
    const service = createResearch(guard);
    expect(await service.owner(inspect)).toMatchObject({ offer: { amount: req.amount }, draft: null });
  });

  // From a review of this change. Every `setTip` stores `time: undefined` for a block that came
  // without one, and the slot "now" of such a tip is its own slot: a payment ending there has
  // expired before it is signed, the service refuses it, and its receipt stays pending.
  it.each([
    ['no block time', { slot: 120_000_000 }],
    ['a block time in seconds', { slot: 120_000_000, time: Math.floor(Date.now() / 1000) }],
  ])('builds nothing from a tip with %s: the end of a payment\'s validity is never guessed', async (_what, tip) => {
    stores.network.tip = tip as never;
    const service = createResearch(guard);
    expect(await service.owner(inspect)).toMatchObject({ offer: { amount: req.amount }, draft: null });
  });

  it.each([
    ['has passed on chain', () => ({ slot: 120_010_000, time: Date.now() })],
    ['is the slot the chain is at', () => ({ slot: 120_000_000 + 135, time: Date.now() })],
    ['can no longer be checked', () => ({ slot: 120_000_050 })],
  ])('sends no proof of a reviewed payment whose last valid slot %s, and leaves nothing pending', async (_what, later) => {
    const { service, pay } = await review();
    // Twenty seconds of the tip plus the offer's 115: the payment was built to end at slot 120,000,135.
    stores.network.tip = later() as never;
    await expect(service.owner(pay)).rejects.toThrow('EXPIRED');
    // Nothing left the wallet and nothing was reserved: the owner can look at an offer again at once.
    expect(request).toHaveBeenCalledTimes(1);
    expect(await records()).toHaveLength(0);
    stores.network.tip = { slot: 120_010_000, time: Date.now() };
    expect((await service.owner(inspect) as Checkout).draft).toBeTruthy();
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
