// An account's stake-key proof and the grant it buys (gero-backend's contract): which addresses
// need one, the grant kept in memory and dropped before it ends, the challenge, signature and
// exchange with every answer the backend gives, the grant sent on reads in `X-Tax-Grant`, and a
// read that waits for a proof (or stops for one mid-way) and goes on from the same cursor.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { taxOutcome, taxRequest, type TaxTransport, type TaxTransportRequest, type TaxTransportResponse } from './taxClient';
import {
  clearTaxGrants, forgetGrants, GRANT_MARGIN_MS, grantsFor, heldGrant, needsGrant, readable, rememberGrant, requestTaxGrant, taxProofPayload, taxProofSubject,
} from './taxGrants';
import { readTaxWindow } from './taxReader';
import { clearTaxCache, resetTaxSession, useTax } from './useTax';
import { stopTaxSessionWatch, watchTaxSession } from './taxSession';
import { accountStake, adaLeg, event, ownedBy, page, VAULT_STAKE } from './__fixtures__/taxFixtures';

const ME = accountStake('11');
const OTHER = accountStake('22');
const NONCE = 'ab'.repeat(32);
const GRANT = 'cd'.repeat(32);
const SIGNED = { signature: '84a1', key: 'a401' };
const NOW = Date.parse('2026-12-03T12:00:00Z');

beforeEach(() => {
  clearTaxGrants();
  clearTaxCache();
});
afterEach(() => {
  vi.useRealTimers();
  clearTaxGrants();
});

function transportOf(answers: TaxTransportResponse[]) {
  const requests: TaxTransportRequest[] = [];
  const transport: TaxTransport = vi.fn(async (request: TaxTransportRequest) => {
    requests.push(request);
    const next = answers.shift();
    if (!next) throw new Error('no answer');
    // A tax read is answered for the first wallet it named.
    const named = (request.body as { stakeAddresses?: string[] } | undefined)?.stakeAddresses?.[0]
      ?? (request.path.startsWith('/api/tax/') ? decodeURIComponent(request.path.split('/')[4]) : undefined);
    return named ? { ...next, data: ownedBy(next.data, named) } : next;
  });
  return { transport, requests };
}
const answer = (status: number, data: unknown = {}, headers: Record<string, string> = {}): TaxTransportResponse => ({ status, headers, data });
const challenge = answer(200, { nonce: NONCE, ttlSeconds: 120 });
const granted = (stakeAddress = ME, extra: Record<string, unknown> = {}) => answer(200, { stakeAddress, grant: GRANT, expiresInSeconds: 3600, ...extra });

describe('which addresses need a grant', () => {
  it('a mainnet key stake address does; a vault (script), a testnet or a payment address does not', () => {
    expect(needsGrant(ME)).toBe(true);
    expect(needsGrant(VAULT_STAKE)).toBe(false);
    expect(needsGrant(ME.replace('stake1', 'stake_test1'))).toBe(false);
    expect(needsGrant('addr1qx')).toBe(false);
    expect(readable(VAULT_STAKE)).toBe(true);
    expect(readable(ME)).toBe(false);
  });
});

describe('grants in memory', () => {
  it('holds a grant until a minute before it ends, then drops it', () => {
    vi.useFakeTimers({ now: NOW });
    rememberGrant(ME, GRANT, 3600, NOW);
    expect(heldGrant(ME, NOW)).toBe(GRANT);
    expect(heldGrant(ME, NOW + 3600_000 - GRANT_MARGIN_MS - 1)).toBe(GRANT);
    expect(heldGrant(ME, NOW + 3600_000 - GRANT_MARGIN_MS)).toBeNull();
    vi.advanceTimersByTime(3600_000 - GRANT_MARGIN_MS);
    expect(heldGrant(ME, NOW)).toBeNull();
  });

  it('sends one grant per key address in the request\'s order, none for a vault, and names the missing', () => {
    rememberGrant(OTHER, 'ee'.repeat(32), 3600);
    rememberGrant(ME, GRANT, 3600);
    expect(grantsFor([ME, VAULT_STAKE, OTHER])).toEqual({ grants: [GRANT, 'ee'.repeat(32)], missing: [] });
    forgetGrants([OTHER]);
    expect(grantsFor([ME, VAULT_STAKE, OTHER])).toEqual({ grants: [GRANT], missing: [OTHER] });
  });

  it('signs gero-tax/v1|<stake address>|<nonce> as UTF-8, the nonce exactly as given', () => {
    const text = Buffer.from(taxProofPayload(ME, NONCE), 'hex').toString('utf8');
    expect(text).toBe(`gero-tax/v1|${ME}|${NONCE}`);
    expect(taxProofSubject(ME, NONCE)).toBe(text);
    // About 136 bytes: under the Ledger app's 198-byte limit, so it is signed unhashed.
    expect(taxProofPayload(ME, NONCE).length / 2).toBe(136);
  });
});

describe('requestTaxGrant', () => {
  it('signs the nonce with the stake address, trades the signature for a grant and keeps it', async () => {
    const { transport, requests } = transportOf([challenge, granted()]);
    const sign = vi.fn(async () => SIGNED);
    await expect(requestTaxGrant(ME, sign, transport, () => NOW)).resolves.toEqual({ kind: 'granted' });
    expect(sign).toHaveBeenCalledWith(ME, taxProofPayload(ME, NONCE));
    expect(requests[0]).toMatchObject({ method: 'GET', path: '/auth/challenge' });
    expect(requests[1]).toMatchObject({
      method: 'POST',
      path: '/auth/tax-grant',
      headers: { 'X-Wallet-Auth-Nonce': NONCE, 'X-Wallet-Auth-Signature': SIGNED.signature, 'X-Wallet-Auth-Key': SIGNED.key },
    });
    expect(requests[1].body).toBeUndefined();
    expect(heldGrant(ME, NOW)).toBe(GRANT);
  });

  it('asks nothing more when the user declines', async () => {
    const { transport, requests } = transportOf([challenge]);
    await expect(requestTaxGrant(ME, async () => null, transport)).resolves.toEqual({ kind: 'declined' });
    expect(requests).toHaveLength(1);
    expect(heldGrant(ME)).toBeNull();
  });

  it.each([
    ['a refused signature', answer(401, { errorCode: 'TAX_AUTH_FAILED' }), { kind: 'authFailed' }],
    ['a signature naming no key stake address', answer(400, { errorCode: 'TAX_BAD_STAKE_ADDRESS' }), { kind: 'badStakeAddress' }],
    ['the feature switched off', answer(404, { errorCode: 'TAX_DISABLED' }), { kind: 'unavailable' }],
    ['the rate limit', answer(429, { errorCode: 'TAX_RATE_LIMITED' }, { 'retry-after': '12' }), { kind: 'busy', retryAfterMs: 12_000 }],
    ['the grant store down', answer(503, { errorCode: 'TAX_AUTH_UNAVAILABLE' }), { kind: 'failed' }],
    ['a grant for another address', granted(OTHER), { kind: 'failed' }],
    ['a grant with no end', granted(ME, { expiresInSeconds: 'soon' }), { kind: 'failed' }],
    ['a grant that cannot travel in the header', granted(ME, { grant: 'a,b c' }), { kind: 'failed' }],
  ])('answers %s with its outcome and keeps no grant', async (_name, reply, expected) => {
    const { transport } = transportOf([challenge, reply]);
    await expect(requestTaxGrant(ME, async () => SIGNED, transport)).resolves.toEqual(expected);
    expect(heldGrant(ME)).toBeNull();
  });

  it('signs nothing without a well-formed nonce, and says unavailable or busy as the challenge does', async () => {
    const sign = vi.fn(async () => SIGNED);
    await expect(requestTaxGrant(ME, sign, transportOf([answer(200, { nonce: 'xyz' })]).transport)).resolves.toEqual({ kind: 'failed' });
    await expect(requestTaxGrant(ME, sign, transportOf([answer(404)]).transport)).resolves.toEqual({ kind: 'unavailable' });
    await expect(requestTaxGrant(ME, sign, transportOf([answer(429, {}, { 'retry-after': '5' })]).transport)).resolves.toEqual({ kind: 'busy', retryAfterMs: 5_000 });
    await expect(requestTaxGrant(ME, sign, transportOf([]).transport)).resolves.toEqual({ kind: 'failed' });
    expect(sign).not.toHaveBeenCalled();
  });

  it('never asks for a vault or a testnet address', async () => {
    const { transport } = transportOf([]);
    await expect(requestTaxGrant(VAULT_STAKE, async () => SIGNED, transport)).resolves.toEqual({ kind: 'badStakeAddress' });
    expect(transport).not.toHaveBeenCalled();
  });

  it('refuses a signature that is not hex', async () => {
    const { transport, requests } = transportOf([challenge]);
    await expect(requestTaxGrant(ME, async () => ({ signature: 'zz', key: SIGNED.key }), transport)).resolves.toEqual({ kind: 'failed' });
    expect(requests).toHaveLength(1);
  });
});

describe('grants on reads', () => {
  const window = { country: 'GB', taxYear: '2025' };

  it('sends X-Tax-Grant on one wallet\'s GET and on the POST of several, and none without grants', () => {
    expect(taxRequest({ stakeAddresses: [ME], window, grants: [GRANT] }, null).headers).toEqual({ 'X-Tax-Grant': GRANT });
    const post = taxRequest({ stakeAddresses: [ME, VAULT_STAKE, OTHER], window, grants: [GRANT, 'ee'.repeat(32)] }, 'c1');
    expect(post).toMatchObject({ method: 'POST', headers: { 'X-Tax-Grant': `${GRANT},${'ee'.repeat(32)}` } });
    expect(taxRequest({ stakeAddresses: [VAULT_STAKE], window }, null).headers).toBeUndefined();
  });

  it('reads 401 TAX_GRANT_REQUIRED as the addresses to prove; anything else as failed', () => {
    expect(taxOutcome(answer(401, { errorCode: 'TAX_GRANT_REQUIRED', stakeAddresses: [ME, 7] }))).toEqual({ kind: 'grantRequired', stakeAddresses: [ME] });
    expect(taxOutcome(answer(401, { errorCode: 'TAX_GRANT_REQUIRED', stakeAddresses: [] }))).toEqual({ kind: 'failed', status: 401 });
    expect(taxOutcome(answer(401, {}))).toEqual({ kind: 'failed', status: 401 });
    expect(taxOutcome(answer(503, { errorCode: 'TAX_AUTH_UNAVAILABLE' }))).toEqual({ kind: 'failed', status: 503 });
    expect(taxOutcome(answer(404, { errorCode: 'TAX_DISABLED' }))).toEqual({ kind: 'unavailable' });
    expect(taxOutcome(answer(429, { errorCode: 'TAX_CLIENT_BUSY' }, { 'retry-after': '7' }))).toEqual({ kind: 'busy', retryAfterMs: 7_000 });
  });

  it('stops a read for a grant, naming the addresses and keeping the cursor', async () => {
    const first = page([event(1, 'RECEIVE', [adaLeg('in', 5_000_000, '2.00')])], 'c1');
    const outcomes = [taxOutcome(answer(200, first)), taxOutcome(answer(401, { errorCode: 'TAX_GRANT_REQUIRED', stakeAddresses: [ME] }))];
    const result = await readTaxWindow({ fetchPage: async () => outcomes.shift()!, wait: async () => undefined, now: () => NOW });
    expect(result).toMatchObject({ kind: 'stopped', reason: 'grantRequired', stakeAddresses: [ME], resume: { cursor: 'c1' } });
    if (result.kind === 'stopped') expect(result.resume.pages).toHaveLength(1);
  });
});

describe('useTax with an account', () => {
  function start(stakeAddresses: string[], answers: TaxTransportResponse[]) {
    const { transport, requests } = transportOf(answers);
    const scope = effectScope();
    const tax = scope.run(() => useTax({
      network: ref('mainnet'),
      stakeAddresses: ref(stakeAddresses),
      country: ref('GB'),
      year: ref(2025),
      currency: ref('GBP'),
      transport,
      now: () => NOW,
      debounceMs: 0,
    }))!;
    return { tax, requests, scope };
  }
  const one = page([event(1, 'RECEIVE', [adaLeg('in', 5_000_000, '2.00')])]);

  it('asks nothing until the stake key is proved, then reads with the grant by itself', async () => {
    const { tax, requests, scope } = start([ME], [answer(200, one)]);
    await flushPromises();
    expect(tax.state.value).toEqual({ kind: 'needsProof', stakeAddresses: [ME], pages: 0 });
    expect(requests).toHaveLength(0);

    rememberGrant(ME, GRANT, 3600);
    await nextTick();
    await flushPromises();
    expect(tax.state.value.kind).toBe('done');
    expect(requests[0].headers).toEqual({ 'X-Tax-Grant': GRANT });
    scope.stop();
  });

  it('reads a vault with no proof at all', async () => {
    const { tax, requests, scope } = start([VAULT_STAKE], [answer(200, one)]);
    await flushPromises();
    expect(tax.state.value.kind).toBe('done');
    expect(requests[0].headers).toBeUndefined();
    scope.stop();
  });

  it('drops a grant the backend no longer holds, asks for a proof, and goes on from the same cursor', async () => {
    rememberGrant(ME, GRANT, 3600);
    const first = page([event(1, 'RECEIVE', [adaLeg('in', 5_000_000, '2.00')])], 'c1');
    const last = page([event(2, 'RECEIVE', [adaLeg('in', 7_000_000, '3.00')])]);
    const { tax, requests, scope } = start([ME], [
      answer(200, first),
      answer(401, { errorCode: 'TAX_GRANT_REQUIRED', stakeAddresses: [ME, OTHER] }),
      answer(200, last),
    ]);
    await flushPromises();
    // Only this read's own address is asked for: the answer cannot widen it.
    expect(tax.state.value).toEqual({ kind: 'needsProof', stakeAddresses: [ME], pages: 1 });
    expect(heldGrant(ME)).toBeNull();

    rememberGrant(ME, 'ef'.repeat(32), 3600);
    await nextTick();
    await flushPromises();
    expect(tax.state.value.kind).toBe('done');
    expect(requests[2].params?.['cursor']).toBe('c1');
    expect(requests[2].headers).toEqual({ 'X-Tax-Grant': 'ef'.repeat(32) });
    if (tax.state.value.kind === 'done') expect(tax.state.value.pages).toHaveLength(2);
    scope.stop();
  });

  it('fails a grant demand that names none of the read\'s addresses', async () => {
    rememberGrant(ME, GRANT, 3600);
    const { tax, scope } = start([ME], [answer(401, { errorCode: 'TAX_GRANT_REQUIRED', stakeAddresses: [OTHER] })]);
    await flushPromises();
    expect(tax.state.value).toEqual({ kind: 'stopped', reason: 'failed', pages: 0 });
    expect(heldGrant(ME)).toBe(GRANT);
    scope.stop();
  });
});

describe('the tax session', () => {
  afterEach(() => { stopTaxSessionWatch(); });

  function read(stakeAddresses: string[], answers: TaxTransportResponse[]) {
    const { transport, requests } = transportOf(answers);
    const scope = effectScope();
    const tax = scope.run(() => useTax({
      network: ref('mainnet'), stakeAddresses: ref(stakeAddresses), country: ref('GB'), year: ref(2025), currency: ref('GBP'), transport, now: () => NOW, debounceMs: 0,
    }))!;
    return { tax, requests, scope };
  }
  const one = page([event(1, 'RECEIVE', [adaLeg('in', 5_000_000, '2.00')])]);

  it('shows a kept read of an account only while the page holds its grant', async () => {
    rememberGrant(ME, GRANT, 3600);
    const first = read([ME], [answer(200, one)]);
    await flushPromises();
    expect(first.tax.state.value.kind).toBe('done');
    first.scope.stop();

    forgetGrants([ME]);
    const second = read([ME], []);
    await flushPromises();
    expect(second.tax.state.value).toEqual({ kind: 'needsProof', stakeAddresses: [ME], pages: 0 });
    second.scope.stop();
  });

  it('forgets every grant and kept read when the wallet locks, logs out or changes', async () => {
    stopTaxSessionWatch();
    const id = ref<number | null>(1);
    const locked = ref(false);
    watchTaxSession(resetTaxSession, { walletId: () => id.value, locked: () => locked.value });

    const keep = async (): Promise<void> => {
      rememberGrant(ME, GRANT, 3600);
      const r = read([VAULT_STAKE], [answer(200, one)]);
      await flushPromises();
      expect(r.tax.state.value.kind).toBe('done');
      r.scope.stop();
    };
    const kept = async (): Promise<boolean> => {
      const r = read([VAULT_STAKE], [answer(200, one)]);
      await flushPromises();
      r.scope.stop();
      return r.requests.length === 0;
    };

    await keep();
    expect(await kept()).toBe(true);
    id.value = 2;
    expect(heldGrant(ME)).toBeNull();
    expect(await kept()).toBe(false);

    await keep();
    locked.value = true;
    expect(heldGrant(ME)).toBeNull();
    expect(await kept()).toBe(false);

    locked.value = false;
    await keep();
    id.value = null;
    expect(heldGrant(ME)).toBeNull();
    expect(await kept()).toBe(false);
  });

  it('asks nothing while there is no address yet', async () => {
    const r = read([], [answer(200, one)]);
    await flushPromises();
    expect(r.tax.state.value).toEqual({ kind: 'reading', pages: 0, events: 0 });
    expect(r.tax.busy.value).toBe(false);
    expect(r.requests).toHaveLength(0);
    r.scope.stop();
  });
});
