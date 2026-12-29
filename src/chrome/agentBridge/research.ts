import type { Cardano } from '@cardano-sdk/core';
import { WalletType } from '@/models/types';
import { networkStore } from '@/stores/networkStore';
import { walletStore } from '@/stores/walletStore';
import { slotAtFrom } from '@/shared/utils/transaction';
import networks from '@/utils/networks';
import { getPrivate, removePrivate, setPrivate, withPrivateTransaction } from '@/utils/privateStore';
import {
  inspectResource, paymentProof, preparePayment, purchaseLimit, redeem,
  type Challenge, type Checkout, type PaymentNetwork, type Receipt,
} from '@/services/agent/x402';
import { comparison, compareMarket, marketAssets } from './market';
import { purchaseKey, purchaseLimitKey, removeCheckoutRecords } from './walletRecords';
import { AgentSettingsError } from './settings';
import { trustedDeviceRequired, trustedDeviceRule } from './signingPolicy';
import type { AgentResponseBody } from './protocol';

type Review = { walletId: number; challenge: Challenge; draft: Checkout['draft'] };
type Guard = (walletId: number) => Promise<void>;
const key = purchaseKey;
const limitKey = purchaseLimitKey;

// The owner may delete the wallet while a merchant, guard or confirmation is outstanding.
// Only update the original reservation. Compare and write together across extension contexts.
function replacePending(id: number, expected: Receipt, next: Receipt | null): Promise<void> {
  return withPrivateTransaction(async () => {
    const stored = await getPrivate<Receipt>(key(id));
    if (stored?.state !== 'pending' || stored.txId !== expected.txId || stored.at !== expected.at || stored.reviewed) {
      throw new AgentSettingsError('EXPIRED');
    }
    if (next) await setPrivate(key(id), next);
    else await removePrivate(key(id));
  });
}

/**
 * What a payment must be told of the open wallet's network, read from the wallet's network
 * registry and the synced tip: checkout names no chain and no network itself. Null where the
 * registry gives the network no x402 name: nothing is asked, built or reported there. Whose
 * wallet is open is the caller's to have checked.
 */
function checkoutNetwork(): PaymentNetwork | null {
  const wallet = walletStore.loggedWallet;
  const name = wallet ? networks.resolveX402Network(wallet.chain, wallet.network) : undefined;
  if (!wallet || !name) return null;
  // An entry with a name but no whole network id is a registry gone wrong: no address could match
  // it, so checkout is refused by name here and not as "no supported offer" later.
  const id: unknown = networks.resolveNetworkId(wallet.chain, wallet.network);
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) return null;
  return {
    name,
    id,
    // Counted from the tip the wallet holds and the time of its block. Never guessed: a tip with
    // no usable time tells no slot (`slotAtFrom`), and then no payment is built.
    slotAt: (atMs) => slotAtFrom(networkStore.tip, atMs),
  };
}

export function createResearch(guard: Guard) {
  let current: Review | null = null;
  let busy = false;
  let generation = 0;

  async function lastReceipt(id: number) {
    const receipt = await getPrivate<Receipt>(key(id)) ?? null;
    if (receipt?.state === 'pending' && walletStore.loggedWallet?.id === id
      && walletStore.transactions?.some(tx => tx.tx_hash === receipt.txId && !tx.pending && tx.block_height > 0)) {
      return { ...receipt, state: 'confirmed' as const };
    }
    return receipt;
  }

  /**
   * The most one purchase may cost, as this wallet's owner set it. Null: they set none, and no
   * amount is built in. Only an ABSENT entry means none. A stored value that is no limit, a null
   * included, is a record gone wrong: read as "none" it would silently take the owner's
   * protection away, so nothing is paid on its word until they set the limit again.
   */
  async function limitOf(id: number): Promise<bigint | null> {
    const stored = await getPrivate<unknown>(limitKey(id));
    if (stored === undefined) return null;
    try {
      const limit = purchaseLimit(stored);
      if (limit !== null) return limit;
    } catch {
      // Refused below.
    }
    throw new AgentSettingsError('LIMIT_UNREADABLE');
  }

  function active(id: number): Review | null {
    if (current && current.challenge.expiresAt <= Date.now()) current = null;
    return current?.walletId === id ? current : null;
  }

  async function checkout(id: number): Promise<Checkout> {
    const receipt = await lastReceipt(id);
    const limit = await limitOf(id);
    const review = active(id);
    const offer = review?.challenge;
    // Under the owner's trusted-device rule, or while that rule is not known, there is nothing
    // to approve here, and the page says which of the two it is.
    const rule = trustedDeviceRule();
    const held = rule !== 'not_required';
    return {
      limit: limit?.toString() ?? null,
      offer: offer ? { network: offer.network, url: offer.url, payTo: offer.payTo, amount: offer.amount, expiresAt: offer.expiresAt } : null,
      draft: held ? null : review?.draft ?? null, receipt, trustedDeviceRequired: held, signingPolicyUnknown: rule === 'unknown',
    };
  }

  // The authenticated MCP dispatch is limited to these reads. There is no resource
  // URL, payment proof, merchant content, wallet address or tx identifier on this path.
  async function read(id: number, method: string, args: unknown): Promise<AgentResponseBody> {
    const bad = { ok: false, code: 'BAD_REQUEST' } as const;
    if (method === 'compare_swap_quotes') {
      const request = comparison(args);
      return request ? { ok: true, result: await compareMarket(request) } : bad;
    }
    if (method === 'find_market_assets') {
      const ticker = (args as { ticker?: unknown })?.ticker;
      if (typeof ticker !== 'string' || !ticker.trim() || ticker.length > 32 || Object.keys(args as object).length !== 1) return bad;
      const matches = (await marketAssets()).filter(t => t.ticker.toUpperCase() === ticker.trim().toUpperCase());
      return { ok: true, result: { network: 'cardano:mainnet', assets: matches.slice(0, 12), truncated: matches.length > 12 } };
    }
    if (method !== 'get_x402_status' || (args !== undefined && (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length))) return bad;
    // The status is of the open wallet's own network, named so that a Mainnet payment is never
    // taken for a test one. Read before anything is awaited, for the wallet the bridge checked.
    const on = walletStore.loggedWallet?.id === id ? checkoutNetwork() : null;
    if (!on) return { ok: false, code: 'NETWORK_NOT_ALLOWED' };
    // The status needs no limit, and never reads it: an assistant is told nothing about it.
    const receipt = await lastReceipt(id);
    const offer = active(id)?.challenge ?? null;
    return { ok: true, result: {
      network: on.name, asset: 'lovelace',
      offer: offer && { merchant: new URL(offer.url).hostname, amount: offer.amount, expiresAt: offer.expiresAt },
      latestPayment: receipt && { merchant: receipt.merchant, amount: receipt.amount, fee: receipt.fee, at: receipt.at, state: receipt.state },
    } };
  }

  function prepare(challenge: Challenge, limit: bigint | null) {
    // The owner's "Require a trusted device" rule: a send is approved on their phone, and checkout
    // signs on this computer. So nothing is built, and `redeem` (which prepares the payment
    // again before the proof exists, and once more right before it leaves) releases nothing,
    // while the rule is on or is not known.
    if (trustedDeviceRequired()) return null;
    const wallet = walletStore.loggedWallet;
    // An offer is paid by the wallet it was read for, on the network it was read for.
    const on = checkoutNetwork();
    if (!wallet || !on || on.name !== challenge.network || on.id !== challenge.networkId || wallet.type !== WalletType.Normal || wallet.encryptionMethod === 'prf'
      || wallet.prfEncryptedPrivateKey || walletStore.isSyncing || !networkStore.epochParams) return null;
    // The payment must still be valid on chain, when it is shown and again when it is sent
    // (`redeem` prepares it once more, before any proof exists): past its last slot the service
    // refuses it, and a proof sent anyway would only leave a pending receipt behind. A tip that
    // can no longer tell the slot counts as passed.
    const slotNow = on.slotAt(Date.now());
    if (slotNow === undefined || challenge.until === undefined || challenge.until <= slotNow) return null;
    const keys = walletStore.keys;
    const addresses = new Set<string>([...(keys?.payment ?? []), ...(keys?.change ?? [])].map(k => k.address));
    return preparePayment(challenge, walletStore.utxos as Cardano.Utxo[], addresses, networkStore.epochParams, Date.now(), limit);
  }

  // Only reachable through the extension-page registry. No MCP caller can choose
  // a destination, build a payment, supply witnesses, or fetch a paid response.
  async function owner(data: Record<string, unknown>) {
    const { walletId, action } = data;
    if (typeof walletId !== 'number') throw new AgentSettingsError('BAD_REQUEST');
    const started = generation;
    await guard(walletId);
    if (action === 'assets') return marketAssets();
    if (action === 'compare') {
      const request = comparison(data['pair']);
      if (!request) throw new AgentSettingsError('BAD_REQUEST');
      return compareMarket(request);
    }
    // Everything below is checkout, which exists where the registry names an x402 network. Elsewhere
    // no service is asked, no offer is kept and nothing is built, whatever the page sent.
    const on = checkoutNetwork();
    if (!on) throw new AgentSettingsError('NETWORK_NOT_ALLOWED');
    if (action === 'checkout') return checkout(walletId);
    if (busy) throw new AgentSettingsError('BUSY');
    busy = true;
    try {
      if (action === 'cancel') {
        current = null;
        return checkout(walletId);
      }
      if (action === 'limit') {
        let limit: bigint | null;
        try {
          limit = purchaseLimit(data['limit']);
        } catch {
          throw new AgentSettingsError('BAD_REQUEST');
        }
        if (limit === null) await removePrivate(limitKey(walletId));
        else await setPrivate(limitKey(walletId), limit.toString());
        // An offer under review is judged again by the new limit: one it no longer allows loses
        // its approval, one it now allows can be approved without asking the service again.
        const review = active(walletId);
        if (review) {
          const draft = prepare(review.challenge, limit);
          current = { ...review, draft: draft && { ...draft, reviewId: crypto.randomUUID() } };
        }
        return checkout(walletId);
      }
      const prior = await lastReceipt(walletId);
      if (prior?.state === 'pending' && !prior.reviewed) {
        // Never resubmit. Even after the maximum three-minute TTL the merchant may
        // already have submitted it. Require a person to check before a fresh order.
        if (action !== 'acknowledge' || prior.txId !== data['txId'] || Date.now() < prior.at + 240000) {
          throw new AgentSettingsError('PENDING');
        }
        await replacePending(walletId, prior, { ...prior, reviewed: true });
        return checkout(walletId);
      }
      if (action === 'inspect') {
        // Before any service is asked: an unreadable limit pays nothing.
        await limitOf(walletId);
        current = null;
        const challenge = await inspectResource(data['url'], on);
        const limit = await limitOf(walletId);
        await guard(walletId);
        if (started !== generation) throw new AgentSettingsError('EXPIRED');
        const draft = prepare(challenge, limit);
        current = { walletId, challenge, draft: draft && { ...draft, reviewId: crypto.randomUUID() } };
        return checkout(walletId);
      }
      if (action !== 'redeem' || typeof data['witnesses'] !== 'string') throw new AgentSettingsError('BAD_REQUEST');
      // Read again here: the limit may have been lowered since the review was shown.
      const limit = await limitOf(walletId);
      const review = active(walletId);
      if (!review?.draft || data['reviewId'] !== review.draft.reviewId || data['txId'] !== review.draft.txId
        || prepare(review.challenge, limit)?.txId !== data['txId']) throw new AgentSettingsError('EXPIRED');
      const { challenge, draft } = review;
      const proof = paymentProof(challenge, draft, data['witnesses']);
      if (prior?.txId === draft.txId) throw new AgentSettingsError('PENDING');
      const pending: Receipt = {
        state: 'pending', merchant: new URL(challenge.url).hostname, amount: challenge.amount, fee: draft.fee,
        txId: draft.txId, at: Date.now(),
      };
      // Reserve before exposing any signed bytes. A worker restart or ambiguous
      // response must never automatically spend again.
      await setPrivate(key(walletId), pending);
      try {
        await guard(walletId);
        // The last look, with nothing awaited between it and the send: the reservation and the
        // check above took a moment, and the owner's rule, the wallet or the chain's slot may
        // have changed in it. Preparing the payment again asks all of them.
        if (active(walletId) !== review || challenge.expiresAt <= Date.now() + 5000
          || prepare(challenge, limit)?.txId !== draft.txId) throw new AgentSettingsError('EXPIRED');
      } catch (error) {
        // No proof has left the wallet yet.
        await replacePending(walletId, pending, prior);
        throw error;
      }
      current = null;
      let content: string | undefined;
      let receipt = pending;
      try {
        content = await redeem(challenge.url, proof, draft.txId, challenge.network);
        receipt = { ...pending, state: 'settled' };
        await replacePending(walletId, pending, receipt);
      } catch (error) {
        if (error instanceof AgentSettingsError) throw error;
        // Even a failed HTTP response can follow a successful broadcast.
      }
      await guard(walletId);
      return { limit: limit?.toString() ?? null, offer: null, draft: null, receipt, content };
    } finally {
      busy = false;
    }
  }
  /** A wallet is being deleted: its payment records go with it (its id comes back for a later wallet). */
  async function forget(id: number): Promise<void> {
    if (current?.walletId === id) current = null;
    await removeCheckoutRecords(id);
  }

  return { read, owner, forget, clear() { generation++; current = null; } };
}
