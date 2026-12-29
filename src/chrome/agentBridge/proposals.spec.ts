import { describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import * as ed25519 from '@noble/ed25519';
import { blake2bHex } from 'blakejs';
import {
  AGENT_PROPOSAL_APPROVED_WAIT_MS, AGENT_PROPOSAL_COOLDOWN_MS, AGENT_PROPOSAL_PHONE_PATIENCE_MS, AGENT_PROPOSAL_RETRY_WAIT_MS, AGENT_PROPOSAL_TTL_MS,
  AGENT_PROPOSAL_VALIDITY_MS, AGENT_ROUTE_AUTO_PUSH_MS,
} from './config';
import type { AskMode, Presence } from './route';
import { createPhoneOrigin, createProposals, type PhoneAnswer, type ProposalDeps } from './proposals';
import { AgentSettingsError } from './settings';
import { memoryKv, WALLET } from './testKit';

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const unhex = (text: string) => Uint8Array.from(Buffer.from(text, 'hex'));
const enterprise = (hash: string, header = '60') => Cardano.Address.fromBytes(HexBlob(header + hash)).toBech32();
const RECIPIENT = enterprise('01'.repeat(28));
const OTHER = enterprise('09'.repeat(28));
const PAIRING = { id: '0a0b0c0d', phone: false, balance: true };
/** Another pairing of the same wallet, for a request that must not meet the first one's wait. */
const other = (n: number, changes: Partial<typeof PAIRING> = {}) => ({ ...PAIRING, id: `0e0e0e${String(n).padStart(2, '0')}`, ...changes });
const SLOT = 5000;
const T0 = 1_800_000_000_000;

async function setup(options: { funds?: bigint; phone?: Partial<ProposalDeps['phone']> } = {}) {
  const secret = new Uint8Array(32).fill(1);
  const pub = hex(await ed25519.getPublicKeyAsync(secret));
  const own = enterprise(blake2bHex(unhex(pub), undefined, 28));
  const stakeSecret = new Uint8Array(32).fill(3);
  const stakePub = hex(await ed25519.getPublicKeyAsync(stakeSecret));
  const funds = options.funds ?? 10_000_000n;
  const input = { txId: Cardano.TransactionId('ab'.repeat(32)), index: 0 };
  const kv = memoryKv();
  // `phone`: whether the pairing holds the phone permission NOW. `through`: the slot the wallet's
  // history is complete through (null: unknown), which is what lets an unseen payment be called failed.
  // `marked`: the approval route is on and the phone says it shows a request in full, so a request
  // to it says who asked (`name`: what the owner called the paired app).
  // `route`: the approval route's flag. `presence`: whether the owner is at the computer.
  const state = { now: T0, flag: true, allowed: true, phone: true, marked: false, route: false, presence: 'active' as Presence, name: 'Claude Desktop', lacking: ['iPhone'], through: null as number | null, wallet: { ...WALLET, networkId: 0, supported: true, password: true, passkey: false, syncing: false } as ReturnType<ProposalDeps['wallet']>, ids: 0, confirmed: new Set<string>() };

  const cborFor = (to: string, lovelace: bigint, slot: number) => Serialization.Transaction.fromCore({
    id: Cardano.TransactionId('0'.repeat(64)),
    body: {
      inputs: [input],
      outputs: [
        { address: Cardano.PaymentAddress(to), value: { coins: lovelace } },
        { address: Cardano.PaymentAddress(own), value: { coins: funds - lovelace - 200_000n } },
      ],
      fee: 200_000n,
      validityInterval: { invalidHereafter: Cardano.Slot(slot) },
    },
    witness: { signatures: new Map() },
  }).toCbor();
  const witness = async (txCbor: string, withStake = false) => {
    const id = unhex(Serialization.Transaction.fromCbor(HexBlob(txCbor)).getId());
    const signatures = new Map<string, string>([[pub, hex(await ed25519.signAsync(id, secret))]]);
    if (withStake) signatures.set(stakePub, hex(await ed25519.signAsync(id, stakeSecret)));
    return Serialization.TransactionWitnessSet.fromCore({ signatures } as unknown as Cardano.Witness).toCbor();
  };

  const build = vi.fn(async (to: string, lovelace: bigint, slot: number) => cborFor(to, lovelace, slot));
  const sign = vi.fn(async (txCbor: string, password: string) => {
    if (password !== 'correct') throw new Error('wrong password');
    return witness(txCbor);
  });
  const submit = vi.fn(async (signed: string) => Serialization.Transaction.fromCbor(HexBlob(signed)).getId() as string);
  const notify = vi.fn();
  const phoneRequest = vi.fn(async (txCbor: string, _origin: unknown): Promise<PhoneAnswer> => ({ decision: 'approved', witnessSetCbor: await witness(txCbor, true) }));
  const origin = vi.fn(async (_pairingId: string, proposalId: string) => (state.marked ? { kind: 'agent' as const, name: state.name, requestId: proposalId } : null));
  // What the worker asked to be run later, with the time it is due.
  const timers: Array<{ at: number; work: () => void }> = [];
  const deps: ProposalDeps = {
    routeOn: async () => state.route,
    presence: async () => state.presence,
    later: (work, ms) => { timers.push({ at: state.now + ms, work }); },
    kv,
    now: () => state.now,
    newId: () => `id-${++state.ids}`,
    flagOn: async () => state.flag,
    wallet: () => state.wallet,
    pairingNow: async () => state.allowed ? { phone: state.phone } : null,
    funds: () => ({ ownAddresses: new Set([own]), ownInputs: new Map([[`${'ab'.repeat(32)}#0`, { address: own, coins: funds }]]), lovelace: funds }),
    minLovelace: () => 1_000_000n,
    validUntil: () => SLOT,
    feeRule: () => ({ perByte: 44n, constant: 155_381n }),
    build,
    sign,
    submit,
    confirmed: txId => state.confirmed.has(txId),
    historyThrough: () => state.through,
    notify,
    phone: { available: () => true, shows: () => state.marked, lacking: () => (state.marked ? [] : state.lacking), rule: async () => 'not_required', origin, request: phoneRequest, ...options.phone },
  };
  const proposals = createProposals(deps);
  const propose = (args: unknown = { to: RECIPIENT, amount: '2000000' }, pairing = PAIRING) => proposals.propose(pairing, WALLET, args);
  const proposed = async (args?: unknown, pairing = PAIRING) => {
    const answer = await propose(args, pairing);
    if ('code' in answer) throw new Error(answer.code);
    return (answer.result as { proposalId: string }).proposalId;
  };
  const list = async () => (await proposals.owner({ walletId: WALLET.id, action: 'list' })) as {
    proposals: Array<Record<string, unknown>>; limits: unknown; limitsUnreadable: boolean; password: boolean; phone: { available: boolean; required: boolean; unknown: boolean };
  };
  const status = async (proposalId: string, pairing = PAIRING) => {
    const answer = await proposals.status(pairing, WALLET, { proposalId });
    return 'code' in answer ? answer.code : answer.result as { status: string; txId?: string };
  };
  const reviewOf = async (proposalId: string) => (await list()).proposals.find(p => p['id'] === proposalId)?.['reviewId'];
  // A phone request runs on after the call that started it, through real signature checks
  // (WebCrypto), so it needs more than one turn of the event loop to finish.
  const flush = async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 2));
  };
  /** Lets `ms` pass: what was due in it runs, and what that started is given time to finish. */
  const tick = async (ms: number) => {
    state.now += ms;
    const due = timers.filter(timer => timer.at <= state.now);
    for (const timer of due) timers.splice(timers.indexOf(timer), 1);
    for (const timer of due) timer.work();
    await flush();
  };
  return { proposals, propose, proposed, list, status, reviewOf, state, kv, build, sign, submit, notify, phoneRequest, origin, own, cborFor, flush, witness, deps, tick, timers };
}

const owner = (t: Awaited<ReturnType<typeof setup>>, data: Record<string, unknown>) => t.proposals.owner({ walletId: WALLET.id, ...data });
const codeOf = (work: Promise<unknown>) => work.then(() => 'ok', error => error instanceof AgentSettingsError ? error.code : String(error));

describe('an assistant proposes a payment', () => {
  it('builds it, stores it for the owner and tells the assistant only an id and that it waits', async () => {
    const t = await setup();
    const answer = await t.propose();
    expect(answer).toEqual({ ok: true, result: { proposalId: 'id-1', status: 'awaiting_approval', expiresInSeconds: AGENT_PROPOSAL_TTL_MS / 1000 } });
    expect(t.build).toHaveBeenCalledWith(RECIPIENT, 2_000_000n, SLOT, expect.anything());
    expect(t.notify).toHaveBeenCalledWith('id-1');
    const [shown] = (await t.list()).proposals;
    expect(shown).toMatchObject({ id: 'id-1', pairingId: PAIRING.id, to: RECIPIENT, amount: '2000000', fee: '200000', state: 'awaiting' });
    // The page gets no bytes and no key hashes.
    expect(shown).not.toHaveProperty('txCbor');
    expect(shown).not.toHaveProperty('signers');
    expect(await t.status('id-1')).toEqual({ proposalId: 'id-1', status: 'awaiting_approval' });
    expect(t.sign).not.toHaveBeenCalled();
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('answers a code, and builds nothing, for a request it may not serve', async () => {
    const t = await setup();
    const cases: Array<[string, () => void | Promise<void>, unknown?]> = [
      ['NOT_AVAILABLE', () => { t.state.flag = false; }],
      ['BAD_REQUEST', () => undefined, { to: RECIPIENT, amount: '2000000', memo: 'x' }],
      ['BAD_REQUEST', () => undefined, { to: RECIPIENT, amount: 2000000 }],
      ['BAD_RECIPIENT', () => undefined, { to: enterprise('01'.repeat(28), '61'), amount: '2000000' }],
      ['BAD_RECIPIENT', () => undefined, { to: enterprise('01'.repeat(28), '70'), amount: '2000000' }],
      ['AMOUNT_TOO_SMALL', () => undefined, { to: RECIPIENT, amount: '999999' }],
      ['INSUFFICIENT_FUNDS', () => undefined, { to: RECIPIENT, amount: '10000000' }],
      ['WALLET_NOT_SUPPORTED', () => { t.state.wallet = { ...t.state.wallet!, supported: false }; }],
      ['WALLET_NOT_ALLOWED', () => { t.state.wallet = { ...t.state.wallet!, key: 'ee'.repeat(32) }; }],
      ['WALLET_NOT_ALLOWED', () => { t.state.wallet = null; }],
      ['BUILD_FAILED', () => { t.state.wallet = { ...t.state.wallet!, syncing: true }; }],
    ];
    for (const [code, arrange, args] of cases) {
      t.state.flag = true;
      t.state.wallet = { ...WALLET, networkId: 0, supported: true, password: true, passkey: false, syncing: false };
      await arrange();
      expect(await t.propose(args), code).toEqual({ ok: false, code });
    }
    expect(t.build).not.toHaveBeenCalled();
    expect(t.kv.data.size).toBe(0);
  });

  it('refuses what Nexus built when it is not the asked payment', async () => {
    const t = await setup();
    t.build.mockImplementationOnce(async (_to, lovelace, slot) => t.cborFor(OTHER, lovelace, slot));
    expect(await t.propose()).toEqual({ ok: false, code: 'BUILD_FAILED' });
    t.build.mockImplementationOnce(async (to, lovelace, slot) => t.cborFor(to, lovelace, slot + 1));
    expect(await t.propose()).toEqual({ ok: false, code: 'BUILD_FAILED' });
    t.build.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'INSUFFICIENT_FUNDS' }));
    expect(await t.propose()).toEqual({ ok: false, code: 'INSUFFICIENT_FUNDS' });
    expect((await t.list()).proposals).toEqual([]);
  });

  it('keeps one open proposal per pairing, and makes it wait a moment after a refusal or no answer', async () => {
    const t = await setup();
    const first = await t.proposed();
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_PENDING' });
    // Another pairing of the same wallet is not held by it.
    expect((await t.propose(undefined, other(1))).ok).toBe(true);

    await owner(t, { action: 'reject', proposalId: first });
    expect(await t.status(first)).toMatchObject({ status: 'rejected' });
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    t.state.now += AGENT_PROPOSAL_RETRY_WAIT_MS - 1;
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    t.state.now += 1;
    const second = await t.proposed();

    // Nobody answers: it expires, and the pairing waits again, counted from the expiry.
    t.state.now += AGENT_PROPOSAL_TTL_MS;
    expect(await t.status(second)).toMatchObject({ status: 'expired' });
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    t.state.now += AGENT_PROPOSAL_RETRY_WAIT_MS - 1;
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    t.state.now += 1;
    expect((await t.propose()).ok).toBe(true);
  });

  // One no may be a wrong amount the owner had the assistant put right. A second no to the very
  // next request is an app that keeps asking: it waits long, so no approval is worn out of anyone.
  it('makes a pairing wait long once it was refused twice in a row', async () => {
    const t = await setup();
    const first = await t.proposed();
    await owner(t, { action: 'reject', proposalId: first });
    t.state.now += AGENT_PROPOSAL_RETRY_WAIT_MS;
    const second = await t.proposed();
    await owner(t, { action: 'reject', proposalId: second });
    t.state.now += AGENT_PROPOSAL_RETRY_WAIT_MS;
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    t.state.now += AGENT_PROPOSAL_COOLDOWN_MS - AGENT_PROPOSAL_RETRY_WAIT_MS - 1;
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    t.state.now += 1;
    expect((await t.propose()).ok).toBe(true);
    // Another pairing of the wallet was refused nothing.
    expect((await t.propose(undefined, other(1))).ok).toBe(true);
  });

  it('counts two refusals as a row only when nothing else came between them', async () => {
    const t = await setup();
    const first = await t.proposed();
    await owner(t, { action: 'reject', proposalId: first });
    t.state.now += AGENT_PROPOSAL_RETRY_WAIT_MS;
    // The next one nobody answers.
    await t.proposed();
    t.state.now += AGENT_PROPOSAL_TTL_MS + AGENT_PROPOSAL_RETRY_WAIT_MS;
    const third = await t.proposed();
    await owner(t, { action: 'reject', proposalId: third });
    t.state.now += AGENT_PROPOSAL_RETRY_WAIT_MS;
    const fourth = await t.proposed();
    // And an approval between two refusals.
    await owner(t, { action: 'approve', proposalId: fourth, reviewId: await t.reviewOf(fourth), password: 'correct' });
    t.state.now += AGENT_PROPOSAL_APPROVED_WAIT_MS;
    const fifth = await t.proposed();
    await owner(t, { action: 'reject', proposalId: fifth });
    t.state.now += AGENT_PROPOSAL_RETRY_WAIT_MS;
    expect((await t.propose()).ok).toBe(true);
  });

  it('tells a pairing nothing about another pairing\'s proposal', async () => {
    const t = await setup();
    const id = await t.proposed();
    expect(await t.status(id, other(1))).toBe('NO_PROPOSAL');
    expect(await t.status('nope')).toBe('NO_PROPOSAL');
  });
});

describe('the owner\'s limits', () => {
  it('has none until the owner sets one, then refuses without saying which', async () => {
    const t = await setup({ funds: 100_000_000n });
    expect((await t.list()).limits).toEqual({ perPayment: null, perDay: null, recipients: [] });
    await owner(t, { action: 'limits', limits: { perPayment: '3000000', perDay: '5000000', recipients: [RECIPIENT] } });
    expect((await t.list()).limits).toEqual({ perPayment: '3000000', perDay: '5000000', recipients: [RECIPIENT] });

    // Each from its own pairing: a refusal by the limits makes that pairing wait (below).
    expect(await t.propose({ to: RECIPIENT, amount: '3000001' }, other(1))).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    expect(await t.propose({ to: OTHER, amount: '2000000' }, other(2))).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    const first = await t.proposed({ to: RECIPIENT, amount: '3000000' }, other(3));
    await owner(t, { action: 'approve', proposalId: first, reviewId: await t.reviewOf(first), password: 'correct' });
    // 3 + 2.5 is above the 5 a day.
    expect(await t.propose({ to: RECIPIENT, amount: '2500000' }, other(4))).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    expect((await t.propose({ to: RECIPIENT, amount: '2000000' }, other(5))).ok).toBe(true);
    expect(t.build).toHaveBeenCalledTimes(2);
  });

  it('refuses everything while a stored limit cannot be read, and lets the owner save again', async () => {
    const t = await setup();
    t.kv.data.set(`agentAccess:proposalLimits:${WALLET.id}`, { perPayment: 'lots' });
    expect(await t.propose()).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    expect(await t.list()).toMatchObject({ limits: null, limitsUnreadable: true });
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [] } });
    expect((await t.propose()).ok).toBe(true);
  });

  it('counts a whole day of payments, however many there were', async () => {
    const t = await setup({ funds: 100_000_000n });
    const first = await t.proposed({ to: RECIPIENT, amount: '1000000' });
    await owner(t, { action: 'approve', proposalId: first, reviewId: await t.reviewOf(first), password: 'correct' });
    // 35 payments of 1 in the last day: more rows than the history otherwise keeps.
    const key = `agentAccess:proposals:${WALLET.id}`;
    const [row] = t.kv.data.get(key) as Array<Record<string, unknown>>;
    t.kv.data.set(key, Array.from({ length: 35 }, (_, i) => ({ ...row, id: `old-${i}`, state: 'confirmed', createdAt: T0 - i * 60_000 })));
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: '36000000', recipients: [] } });
    expect(await t.propose({ to: RECIPIENT, amount: '2000000' }, other(1))).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    expect((await t.propose({ to: RECIPIENT, amount: '1000000' }, other(2))).ok).toBe(true);
    // The day is full now, and stays full after the list was written again.
    expect(await t.propose({ to: RECIPIENT, amount: '1000000' }, other(3))).toEqual({ ok: false, code: 'OWNER_LIMIT' });
  });

  it('makes a pairing wait after its limits refused it, so they cannot be searched for', async () => {
    const t = await setup({ funds: 100_000_000n });
    await owner(t, { action: 'limits', limits: { perPayment: '3000000', perDay: null, recipients: [] } });
    expect(await t.propose({ to: RECIPIENT, amount: '9000000' })).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    // A second guess, even one inside the limit, is not judged at all.
    expect(await t.propose({ to: RECIPIENT, amount: '2000000' })).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    expect(t.build).not.toHaveBeenCalled();
    t.state.now += AGENT_PROPOSAL_COOLDOWN_MS;
    expect((await t.propose({ to: RECIPIENT, amount: '2000000' })).ok).toBe(true);

    // The owner changing the limits ends the wait: that is their answer, not the assistant's guess.
    const again = await setup({ funds: 100_000_000n });
    await owner(again, { action: 'limits', limits: { perPayment: '3000000', perDay: null, recipients: [] } });
    expect(await again.propose({ to: RECIPIENT, amount: '9000000' })).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    await owner(again, { action: 'limits', limits: { perPayment: '10000000', perDay: null, recipients: [] } });
    expect((await again.propose({ to: RECIPIENT, amount: '9000000' })).ok).toBe(true);
  });

  it('tells a pairing that may not read the balance nothing that bounds it', async () => {
    const blind = { ...PAIRING, balance: false };
    const t = await setup();
    // More than the wallet holds: no "insufficient funds", and no second guess.
    expect(await t.propose({ to: RECIPIENT, amount: '10000000' }, blind)).toEqual({ ok: false, code: 'BUILD_FAILED' });
    expect(await t.propose({ to: RECIPIENT, amount: '2000000' }, blind)).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    expect(t.build).not.toHaveBeenCalled();
    // The same when it is the builder that finds the funds short.
    const built = await setup();
    built.build.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'INSUFFICIENT_FUNDS' }));
    expect(await built.propose(undefined, blind)).toEqual({ ok: false, code: 'BUILD_FAILED' });
    expect(await built.propose(undefined, blind)).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
  });

  it('refuses a limit that is not one', async () => {
    const t = await setup();
    for (const limits of [{ perPayment: '0', perDay: null, recipients: [] }, { perPayment: null, perDay: null, recipients: ['nonsense'] }, { perPayment: null }, null]) {
      expect(await codeOf(owner(t, { action: 'limits', limits }))).toBe('BAD_REQUEST');
    }
  });
});

describe('the owner approves with the spending password', () => {
  it('signs the stored bytes, stores the proposal as leaving before it submits, and reports the id', async () => {
    const t = await setup();
    const id = await t.proposed();
    const seen: string[] = [];
    t.submit.mockImplementationOnce(async (signed: string) => {
      seen.push(((await t.list()).proposals[0]['state']) as string);
      return Serialization.Transaction.fromCbor(HexBlob(signed)).getId() as string;
    });
    await owner(t, { action: 'approve', proposalId: id, reviewId: await t.reviewOf(id), password: 'correct' });
    expect(seen).toEqual(['submitting']);
    const result = await t.status(id) as { status: string; txId: string };
    expect(result.status).toBe('submitted');
    expect(result.txId).toMatch(/^[0-9a-f]{64}$/);
    t.state.confirmed.add(result.txId);
    expect(await t.status(id)).toMatchObject({ status: 'confirmed', txId: result.txId });
  });

  it('is not called uncertain by a page that reads the list in the moment it leaves', async () => {
    const t = await setup();
    const id = await t.proposed();
    const reviewId = await t.reviewOf(id);
    // A page's poll lands exactly when the proposal is stored as leaving.
    const set = t.kv.set.bind(t.kv);
    let polls = 0;
    t.kv.set = async (key: string, value: unknown) => {
      await set(key, value);
      if (polls === 0 && Array.isArray(value) && value.some(r => (r as { state?: string }).state === 'submitting')) {
        polls += 1;
        await t.list();
      }
    };
    await owner(t, { action: 'approve', proposalId: id, reviewId, password: 'correct' });
    expect(polls).toBe(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
  });

  it('signs once when two approvals arrive at the same moment', async () => {
    const t = await setup();
    const id = await t.proposed();
    const reviewId = await t.reviewOf(id);
    const approve = () => codeOf(owner(t, { action: 'approve', proposalId: id, reviewId, password: 'correct' }));
    // Two windows, or a double press: the second finds the first at work and is turned away
    // before anything is signed for it.
    expect((await Promise.all([approve(), approve()])).sort()).toEqual(['BUSY', 'ok']);
    expect(t.sign).toHaveBeenCalledTimes(1);
    expect(t.submit).toHaveBeenCalledTimes(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
  });

  it('signs nothing for a pairing that lost the permission, and ends its request', async () => {
    const t = await setup();
    const id = await t.proposed();
    const reviewId = await t.reviewOf(id);
    t.state.allowed = false;
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId, password: 'correct' }))).toBe('EXPIRED');
    expect(await codeOf(owner(t, { action: 'phone', proposalId: id, reviewId }))).toBe('EXPIRED');
    expect(t.sign).not.toHaveBeenCalled();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'rejected' });
  });

  it('makes a pairing wait a little after an approval too', async () => {
    const t = await setup({ funds: 100_000_000n });
    const id = await t.proposed();
    await owner(t, { action: 'approve', proposalId: id, reviewId: await t.reviewOf(id), password: 'correct' });
    // "It asked again" right after a yes is how a second payment slips through.
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    t.state.now += AGENT_PROPOSAL_APPROVED_WAIT_MS;
    expect((await t.propose()).ok).toBe(true);
  });

  it('needs the review the owner was shown, a live proposal and the right password', async () => {
    const t = await setup();
    const id = await t.proposed();
    const reviewId = await t.reviewOf(id);
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId: 'other', password: 'correct' }))).toBe('EXPIRED');
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId, password: 'wrong' }))).toBe('SIGN_FAILED');
    // A wrong password leaves it open.
    expect(await t.status(id)).toMatchObject({ status: 'awaiting_approval' });
    t.state.now += AGENT_PROPOSAL_TTL_MS;
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId, password: 'correct' }))).toBe('EXPIRED');
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('never sends twice: a lost answer is uncertain until the chain shows it, or a history complete past its validity does not', async () => {
    const t = await setup();
    const id = await t.proposed();
    t.submit.mockRejectedValueOnce(new Error('network'));
    await owner(t, { action: 'approve', proposalId: id, reviewId: await t.reviewOf(id), password: 'correct' });
    const uncertain = await t.status(id) as { status: string; txId: string };
    expect(uncertain.status).toBe('uncertain');
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId: await t.reviewOf(id), password: 'correct' }))).toBe('EXPIRED');
    // No new proposal from that pairing while one is uncertain.
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_PENDING' });
    expect(t.submit).toHaveBeenCalledTimes(1);

    // Its validity is over by the clock. That alone proves nothing: the wallet's history must be
    // complete past the last slot the payment could have entered, and not show it.
    t.state.now = T0 + AGENT_PROPOSAL_VALIDITY_MS + 11 * 60_000;
    expect(await t.status(id)).toMatchObject({ status: 'uncertain' });
    t.state.through = SLOT;
    expect(await t.status(id)).toMatchObject({ status: 'uncertain' });
    t.state.through = SLOT + 1;
    t.state.wallet = { ...t.state.wallet!, syncing: true };
    expect(await t.status(id)).toMatchObject({ status: 'uncertain' });
    t.state.wallet = { ...t.state.wallet!, syncing: false };
    expect(await t.status(id)).toMatchObject({ status: 'failed' });
    // Seen on chain after all: the chain decides.
    t.state.confirmed.add(uncertain.txId);
    expect(await t.status(id)).toMatchObject({ status: 'confirmed' });
  });

  it('is held back while the owner\'s policy requires a trusted device', async () => {
    const t = await setup({ phone: { rule: async () => 'required' } });
    const id = await t.proposed();
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId: await t.reviewOf(id), password: 'correct' }))).toBe('PHONE_REQUIRED');
    expect(t.sign).not.toHaveBeenCalled();
  });
});

describe('a wallet no spending password opens (a PassKey wallet)', () => {
  const passkey = (t: Awaited<ReturnType<typeof setup>>) => { t.state.wallet = { ...t.state.wallet!, password: false }; };

  it('takes a request, and the owner\'s phone approves and signs it', async () => {
    const t = await setup();
    expect((await t.list()).password).toBe(true);
    passkey(t);
    const id = await t.proposed();
    // The page is told the password approves nothing here, so it offers only the phone.
    expect((await t.list()).password).toBe(false);
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.sign).not.toHaveBeenCalled();
    expect(t.submit).toHaveBeenCalledTimes(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
  });

  it('is never signed for on this computer, whatever a page sends as a password', async () => {
    const t = await setup();
    passkey(t);
    const id = await t.proposed();
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId: await t.reviewOf(id), password: 'correct' }))).toBe('WALLET_NOT_SUPPORTED');
    expect(t.sign).not.toHaveBeenCalled();
    expect(t.submit).not.toHaveBeenCalled();
    expect(await t.status(id)).toMatchObject({ status: 'awaiting_approval' });
  });

  it('takes no request while no phone can be asked: nothing could approve it', async () => {
    const t = await setup({ phone: { available: () => false } });
    passkey(t);
    expect(await t.propose()).toEqual({ ok: false, code: 'WALLET_NOT_SUPPORTED' });
    expect(t.build).not.toHaveBeenCalled();
    expect((await t.list()).proposals).toEqual([]);
  });
});

describe('the owner approves on the phone', () => {
  it('sends the stored bytes, drops the stake signature the phone adds, and submits', async () => {
    const t = await setup();
    const id = await t.proposed();
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.sign).not.toHaveBeenCalled();
    const signed = Serialization.Transaction.fromCbor(HexBlob(t.submit.mock.calls[0][0]));
    expect(signed.toCore().witness.signatures.size).toBe(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
  });

  it('takes a plain no as final, and anything else as no answer', async () => {
    const t = await setup();
    const id = await t.proposed();
    t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected', reason: 'expired' });
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'awaiting', phone: 'no_answer' });
    t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected', reason: 'unsupported_tx' });
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'awaiting', phone: 'cannot_show' });
    t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected' });
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(await t.status(id)).toMatchObject({ status: 'rejected' });
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('ignores an approval whose signature is not this wallet\'s over this transaction', async () => {
    const t = await setup();
    const id = await t.proposed();
    t.phoneRequest.mockResolvedValueOnce({ decision: 'approved', witnessSetCbor: Serialization.TransactionWitnessSet.fromCore({ signatures: new Map([['11'.repeat(32), '22'.repeat(64)]]) } as unknown as Cardano.Witness).toCbor() });
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'awaiting', phone: 'no_answer' });
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('is not offered without remote signing and a paired signing device', async () => {
    const t = await setup({ phone: { available: () => false } });
    const id = await t.proposed();
    expect((await t.list()).phone).toEqual({ available: false, required: false, unknown: false });
    expect(await codeOf(owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) }))).toBe('PHONE_UNAVAILABLE');
  });

  it('goes straight to the phone, with no window on the computer, for a pairing the owner allowed', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [RECIPIENT] } });
    const id = await t.proposed(undefined, { ...PAIRING, phone: true });
    await t.flush();
    expect(t.notify).not.toHaveBeenCalled();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(await t.status(id, { ...PAIRING, phone: true })).toMatchObject({ status: 'submitted' });
  });

  it('opens Gero\'s window after all when a request sent straight to the phone brought no usable answer', async () => {
    for (const reason of ['expired', 'unsupported_tx']) {
      const t = await setup();
      await owner(t, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [RECIPIENT] } });
      t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected', reason });
      const id = await t.proposed(undefined, { ...PAIRING, phone: true });
      await t.flush();
      // The owner is pointed to the proposal in Gero, where the password or another try waits.
      expect(t.notify.mock.calls).toEqual([[id]]);
      expect((await t.list()).proposals[0]).toMatchObject({ state: 'awaiting' });
    }
  });

  it('opens no window for a plain no from the phone, nor for a request the owner started in Gero', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [RECIPIENT] } });
    t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected' });
    await t.proposed(undefined, { ...PAIRING, phone: true });
    await t.flush();
    expect(t.notify).not.toHaveBeenCalled();

    const other = await setup();
    const id = await other.proposed();
    other.phoneRequest.mockResolvedValueOnce({ decision: 'rejected', reason: 'expired' });
    await owner(other, { action: 'phone', proposalId: id, reviewId: await other.reviewOf(id) });
    await other.flush();
    // Only the window that announced the proposal: the owner is already looking at it.
    expect(other.notify).toHaveBeenCalledTimes(1);
  });

  it('keeps a payment the phone approved as leaving while a password approval of the same request gives up', async () => {
    const t = await setup();
    const id = await t.proposed();
    const reviewId = await t.reviewOf(id);
    // The owner asked the phone, and it is still thinking.
    let answerPhone!: () => void;
    t.phoneRequest.mockImplementationOnce(async (txCbor: string) => {
      await new Promise<void>((resolve) => { answerPhone = resolve; });
      return { decision: 'approved', witnessSetCbor: await t.witness(txCbor) };
    });
    await owner(t, { action: 'phone', proposalId: id, reviewId });
    await t.flush();
    // Its submission takes a while.
    let sent!: (txId: string) => void;
    t.submit.mockImplementationOnce(() => new Promise<string>((resolve) => { sent = resolve; }));
    // Meanwhile the owner also types the password; the phone's approval lands while that is signed.
    t.sign.mockImplementationOnce(async (txCbor: string) => {
      answerPhone();
      await t.flush();
      return t.witness(txCbor);
    });
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId, password: 'correct' }))).toBe('EXPIRED');
    // The password attempt is over; the phone's submission is still under way and is not called uncertain.
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'submitting' });
    sent('ab'.repeat(32));
    await t.flush();
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it('sends straight to the phone only to an address the owner listed, and opens Gero for any other', async () => {
    // No list: the assistant chose the address, and the phone shows it shortened, so Gero shows it first.
    const none = await setup();
    await none.proposed(undefined, { ...PAIRING, phone: true });
    await none.flush();
    expect(none.phoneRequest).not.toHaveBeenCalled();
    expect(none.notify).toHaveBeenCalledTimes(1);
    // A list without this address refuses the request altogether, as for any pairing.
    const listed = await setup();
    await owner(listed, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [OTHER] } });
    expect(await listed.propose(undefined, { ...PAIRING, phone: true })).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    expect(listed.phoneRequest).not.toHaveBeenCalled();
  });

  it('uses no approval that arrives after the wallet was locked, the connector switched off or the permission taken away', async () => {
    const gone: Array<(t: Awaited<ReturnType<typeof setup>>) => void> = [
      (t) => { t.state.wallet = null; },
      (t) => { t.state.flag = false; },
      (t) => { t.state.allowed = false; },
    ];
    for (const lose of gone) {
      const t = await setup();
      const id = await t.proposed();
      let answerPhone!: () => void;
      t.phoneRequest.mockImplementationOnce(async (txCbor: string) => {
        await new Promise<void>((resolve) => { answerPhone = resolve; });
        return { decision: 'approved', witnessSetCbor: await t.witness(txCbor) };
      });
      await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
      await t.flush();
      lose(t);
      answerPhone();
      await t.flush();
      expect(t.submit).not.toHaveBeenCalled();
      // The request is over, not left open for a later answer.
      const [row] = t.kv.data.get(`agentAccess:proposals:${WALLET.id}`) as Array<{ state: string }>;
      expect(row.state).toBe('rejected');
    }
  });

  it('ends every open request at once, so a phone answer that follows is not used', async () => {
    const t = await setup();
    const id = await t.proposed();
    let answerPhone!: () => void;
    t.phoneRequest.mockImplementationOnce(async (txCbor: string) => {
      await new Promise<void>((resolve) => { answerPhone = resolve; });
      return { decision: 'approved', witnessSetCbor: await t.witness(txCbor) };
    });
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    await t.proposals.cancelAll();
    expect((await t.list()).proposals[0]).toMatchObject({ id, state: 'rejected' });
    answerPhone();
    await t.flush();
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('falls back to Gero\'s window when the phone cannot be asked', async () => {
    const t = await setup({ phone: { available: () => false } });
    await t.proposed(undefined, { ...PAIRING, phone: true });
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify).toHaveBeenCalledTimes(1);
  });
});

describe('a request to the phone says who asked, where the phone shows it', () => {
  const ALLOWED = { ...PAIRING, phone: true };
  const MARK = (id: string) => ({ kind: 'agent', name: 'Claude Desktop', requestId: id });

  it('without the approval route, an address the owner did not list opens Gero, and a request they start there goes out plain', async () => {
    const t = await setup();
    const id = await t.proposed(undefined, ALLOWED);
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify.mock.calls).toEqual([[id]]);
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.phoneRequest.mock.calls[0][1]).toBeNull();
  });

  it('without the approval route, a listed address still goes straight to the phone, plain', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [RECIPIENT] } });
    await t.proposed(undefined, ALLOWED);
    await t.flush();
    expect(t.notify).not.toHaveBeenCalled();
    expect(t.phoneRequest.mock.calls[0][1]).toBeNull();
  });

  it('with it, a request the owner sends to the phone from Gero says who asked', async () => {
    const t = await setup();
    t.state.route = true;
    t.state.marked = true;
    await owner(t, { action: 'askOn', mode: 'computer' });
    const id = await t.proposed();
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.phoneRequest.mock.calls[0][1]).toEqual(MARK(id));
    // The mark was asked for this pairing and this request.
    expect(t.origin).toHaveBeenLastCalledWith(PAIRING.id, id);
  });

  it('opens Gero instead when the phone can no longer be told who asked by the time the request would leave', async () => {
    const t = await setup();
    t.state.route = true;
    t.state.marked = true;
    await owner(t, { action: 'askOn', mode: 'phone' });
    // Marked when the request was placed; not any more when it is about to leave.
    t.origin.mockImplementationOnce(async (_pairingId, proposalId) => ({ kind: 'agent' as const, name: 'Claude Desktop', requestId: proposalId }))
      .mockImplementationOnce(async () => null);
    const id = await t.proposed();
    // And it stays gone: a later look finds no phone to push to either.
    t.state.marked = false;
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify.mock.calls).toEqual([[id]]);
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'awaiting' });
    expect((await t.list()).proposals[0]).not.toHaveProperty('phone');
  });

  it('a reader of the mark that fails marks nothing: Gero opens, and a request started there goes out plain', async () => {
    const t = await setup({ phone: { origin: async () => { throw new Error('store closed'); } } });
    t.state.route = true;
    t.state.marked = true;
    await owner(t, { action: 'askOn', mode: 'phone' });
    const id = await t.proposed();
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify.mock.calls).toEqual([[id]]);
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.phoneRequest.mock.calls[0][1]).toBeNull();
  });
});

describe('the owner chooses where a request asks (Ask me on)', () => {
  type Listed = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['list']>> & {
    route: { mode: AskMode; chosen: AskMode | null; computer: string; phone: string; lacking: string[] } | null;
  };
  /** The approval route on, with a phone that shows a request in full, and the mode the owner chose (or none). */
  async function routed(mode?: AskMode, options: Parameters<typeof setup>[0] = {}) {
    const t = await setup(options);
    t.state.route = true;
    t.state.marked = true;
    if (mode) await owner(t, { action: 'askOn', mode });
    return t;
  }
  const routeOf = async (t: Awaited<ReturnType<typeof setup>>) => ((await t.list()) as Listed).route;
  const MARK = (id: string) => ({ kind: 'agent' as const, name: 'Claude Desktop', requestId: id });

  it('is not there while its flag is off: no setting is taken, none is told, and requests go as they always did', async () => {
    const t = await setup();
    expect(await routeOf(t)).toBeNull();
    expect(await codeOf(owner(t, { action: 'askOn', mode: 'phone' }))).toBe('NOT_AVAILABLE');
    // Nothing is looked at again, and nothing is scheduled.
    await t.proposed();
    await t.tick(AGENT_ROUTE_AUTO_PUSH_MS * 3);
    expect(t.timers).toHaveLength(0);
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify).toHaveBeenCalledTimes(1);
  });

  it('is Computer until a signing phone is paired and Auto from then on, while the owner has not chosen', async () => {
    const none = await routed(undefined, { phone: { available: () => false } });
    expect(await routeOf(none)).toEqual({ mode: 'computer', chosen: null, computer: 'ok', phone: 'none', lacking: [] });
    const paired = await routed();
    expect(await routeOf(paired)).toEqual({ mode: 'auto', chosen: null, computer: 'ok', phone: 'ok', lacking: [] });
  });

  it('names the paired devices that hold the phone back, cleaned and bounded, and none while the phone can be asked', async () => {
    const t = await routed();
    t.state.marked = false;
    expect(await routeOf(t)).toMatchObject({ phone: 'old', lacking: ['iPhone'] });
    // A label is what the device called itself when it was paired: nothing in it may restyle the
    // line it is shown in, a long one is cut, and a list is not endless.
    t.state.lacking = ['  iPhone\u202E of Adam\n', 'x'.repeat(100), '', 'c', 'd', 'e', 'f', 'g'];
    const told = (await routeOf(t))!.lacking;
    expect(told).toEqual(['iPhone of Adam', 'x'.repeat(40), 'c', 'd', 'e']);
    // No phone at all is another reason, and names nothing.
    const none = await routed(undefined, { phone: { available: () => false } });
    expect(await routeOf(none)).toMatchObject({ phone: 'none', lacking: [] });
    // A reader that fails names nothing: the general text is shown.
    const broken = await routed(undefined, { phone: { lacking: () => { throw new Error('store'); } } });
    broken.state.marked = false;
    expect(await routeOf(broken)).toMatchObject({ phone: 'old', lacking: [] });
  });

  it('keeps the owner\'s choice, and only theirs: the default is never stored', async () => {
    const t = await routed();
    expect(t.kv.data.has('agentAccess:askOn:7')).toBe(false);
    for (const mode of ['computer', 'phone', 'both', 'auto'] as const) {
      await owner(t, { action: 'askOn', mode });
      expect(await routeOf(t)).toMatchObject({ mode, chosen: mode });
      expect(t.kv.data.get('agentAccess:askOn:7')).toBe(mode);
    }
    // Back to "not chosen".
    await owner(t, { action: 'askOn', mode: null });
    expect(await routeOf(t)).toMatchObject({ mode: 'auto', chosen: null });
    expect(t.kv.data.has('agentAccess:askOn:7')).toBe(false);
    for (const bad of ['desktop', '', 7, undefined, ['phone']]) {
      expect(await codeOf(owner(t, { action: 'askOn', mode: bad }))).toBe('BAD_REQUEST');
    }
    // A stored entry that is no mode reads as not chosen.
    await t.kv.set('agentAccess:askOn:7', 'everywhere');
    expect(await routeOf(t)).toMatchObject({ mode: 'auto', chosen: null });
    // And it goes with the wallet.
    await owner(t, { action: 'askOn', mode: 'phone' });
    await t.proposals.forgetWallet(WALLET.id);
    expect(t.kv.data.has('agentAccess:askOn:7')).toBe(false);
  });

  it('Computer: Gero opens and the phone is not asked, whatever the pairing\'s old phone permission says', async () => {
    const t = await routed('computer');
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [RECIPIENT] } });
    const id = await t.proposed(undefined, { ...PAIRING, phone: true });
    await t.tick(AGENT_ROUTE_AUTO_PUSH_MS * 3);
    expect(t.notify.mock.calls).toEqual([[id]]);
    expect(t.phoneRequest).not.toHaveBeenCalled();
  });

  it('Phone: straight to the phone for any address, with no phone permission on the pairing, and Gero does not open', async () => {
    const t = await routed('phone');
    const id = await t.proposed();
    await t.flush();
    expect(t.notify).not.toHaveBeenCalled();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.phoneRequest.mock.calls[0][1]).toEqual(MARK(id));
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
  });

  it('Phone: Gero opens after all when the phone brings no usable answer', async () => {
    const t = await routed('phone');
    t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected', reason: 'expired' });
    const id = await t.proposed();
    await t.flush();
    expect(t.notify.mock.calls).toEqual([[id]]);
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'awaiting', phone: 'no_answer' });
  });

  it('Both: Gero opens and the phone is asked; the first answer the worker accepts decides and signs once', async () => {
    // The password answers first; the phone's approval that follows is not used.
    const first = await routed('both');
    let answer: (value: PhoneAnswer) => void = () => undefined;
    first.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>((resolve) => { answer = resolve; }));
    const id = await first.proposed();
    await first.flush();
    expect(first.notify.mock.calls).toEqual([[id]]);
    expect(first.phoneRequest).toHaveBeenCalledTimes(1);
    expect((await first.list()).proposals[0]).toMatchObject({ state: 'awaiting', phone: 'waiting' });
    await owner(first, { action: 'approve', proposalId: id, reviewId: await first.reviewOf(id), password: 'correct' });
    expect(first.submit).toHaveBeenCalledTimes(1);
    const record = (first.kv.data.get('agentAccess:proposals:7') as Array<{ txCbor: string }>)[0];
    answer({ decision: 'approved', witnessSetCbor: await first.witness(record.txCbor, true) });
    await first.flush();
    expect(first.submit).toHaveBeenCalledTimes(1);
    expect(await first.status(id)).toMatchObject({ status: 'submitted' });
    // No second window for a request that is already open here.
    expect(first.notify).toHaveBeenCalledTimes(1);

    // The phone answers first; the password's approval that follows finds the request over.
    const second = await routed('both');
    const other = await second.proposed();
    await second.flush();
    expect(await second.status(other)).toMatchObject({ status: 'submitted' });
    expect(await codeOf(owner(second, { action: 'approve', proposalId: other, reviewId: 'id-2', password: 'correct' }))).toBe('EXPIRED');
    expect(second.submit).toHaveBeenCalledTimes(1);
    expect(second.sign).not.toHaveBeenCalled();
  });

  it('Both: a no on the phone ends the request here too, and a no here is not undone by the phone', async () => {
    const t = await routed('both');
    t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected' });
    const id = await t.proposed();
    await t.flush();
    expect(await t.status(id)).toMatchObject({ status: 'rejected' });

    const here = await routed('both');
    let answer: (value: PhoneAnswer) => void = () => undefined;
    here.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>((resolve) => { answer = resolve; }));
    const other = await here.proposed();
    await here.flush();
    await owner(here, { action: 'reject', proposalId: other });
    const record = (here.kv.data.get('agentAccess:proposals:7') as Array<{ txCbor: string }>)[0];
    answer({ decision: 'approved', witnessSetCbor: await here.witness(record.txCbor, true) });
    await here.flush();
    expect(here.submit).not.toHaveBeenCalled();
    expect(await here.status(other)).toMatchObject({ status: 'rejected' });
  });

  it('Auto: here while the owner is at the computer, on the phone when it is idle or locked', async () => {
    const here = await routed();
    const id = await here.proposed();
    await here.flush();
    expect(here.notify.mock.calls).toEqual([[id]]);
    expect(here.phoneRequest).not.toHaveBeenCalled();
    for (const presence of ['idle', 'locked'] as const) {
      const away = await routed();
      away.state.presence = presence;
      await away.proposed();
      await away.flush();
      expect(away.notify).not.toHaveBeenCalled();
      expect(away.phoneRequest).toHaveBeenCalledTimes(1);
    }
  });

  // Pause one decision after look() has collected the pending rows and read the saved mode.
  async function pausedAuto() {
    const t = await routed('auto');
    t.phoneRequest.mockResolvedValue({ decision: 'rejected', reason: 'unsupported_tx' });
    await t.proposed();
    t.state.now += AGENT_ROUTE_AUTO_PUSH_MS;
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<Presence>();
    t.deps.presence = () => {
      t.deps.presence = async () => 'active';
      started.resolve();
      return resume.promise;
    };
    const pending = t.proposals.look(WALLET);
    await started.promise;
    await t.flush();
    const finishLook = async () => {
      resume.resolve('active');
      await pending;
      await t.flush();
    };
    return { t, finishLook };
  }

  it('does not automatically send twice when two checks overlap a fast phone refusal', async () => {
    const { t, finishLook } = await pausedAuto();
    const concurrent = t.proposals.look(WALLET);
    await t.flush();
    await finishLook();
    await concurrent;
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
  });

  it('honors a switch to Computer while a previous Auto check is pending', async () => {
    const { t, finishLook } = await pausedAuto();
    expect(await owner(t, { action: 'askOn', mode: 'computer' })).toMatchObject({ route: { mode: 'computer' } });
    await finishLook();
    expect(t.phoneRequest).not.toHaveBeenCalled();
  });

  it.each(['flag', 'route'] as const)('checks %s again after a pending Auto decision', async (flag) => {
    const { t, finishLook } = await pausedAuto();
    t.state[flag] = false;
    await finishLook();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify).toHaveBeenCalledTimes(1);
  });

  it.each(['computer', 'both'] as const)('honors a change from Phone to %s during the final origin read', async (mode) => {
    const t = await routed('phone');
    t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected', reason: 'expired' });
    const pending = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    t.origin.mockImplementationOnce(async (_, id) => MARK(id))
      .mockImplementationOnce(async (_, id) => {
        pending.resolve();
        await resume.promise;
        return MARK(id);
      });
    const id = await t.proposed();
    await pending.promise;
    await owner(t, { action: 'askOn', mode });
    resume.resolve();
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(mode === 'both' ? 1 : 0);
    expect(t.notify.mock.calls).toEqual([[id]]);
  });

  it('discards a routed phone approval if the route was disabled while the phone was signing', async () => {
    const t = await routed('phone');
    t.phoneRequest.mockImplementationOnce(async (txCbor) => {
      const witnessSetCbor = await t.witness(txCbor);
      t.state.route = false;
      return { decision: 'approved', witnessSetCbor };
    });
    const id = await t.proposed();
    await t.flush();
    expect(await t.status(id)).toMatchObject({ status: 'rejected' });
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('does not dispatch a pending Auto request after the proposals flag turns off', async () => {
    const t = await routed('auto');
    await t.proposed();
    t.state.flag = false;
    await t.tick(AGENT_ROUTE_AUTO_PUSH_MS);
    expect(t.phoneRequest).not.toHaveBeenCalled();
  });

  it.each(['alarm', 'status'])('opens one computer fallback after restart when %s finds a lost phone listener', async (first) => {
    const t = await routed('phone');
    t.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>(() => {}));
    const id = await t.proposed();
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.notify).not.toHaveBeenCalled();

    t.state.now += 185_000;
    const restarted = createProposals(t.deps);
    if (first === 'status') await restarted.status(PAIRING, WALLET, { proposalId: id });
    await restarted.look(WALLET);
    await restarted.look(WALLET);
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.notify.mock.calls).toEqual([[id]]);
  });

  it('does not reopen Both on restart and still permits an explicit retry', async () => {
    const t = await routed('both');
    t.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>(() => {}));
    const id = await t.proposed();
    await t.flush();
    const restarted = createProposals(t.deps);
    await restarted.look(WALLET);
    expect(t.notify.mock.calls).toEqual([[id]]);
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    await restarted.owner({ walletId: WALLET.id, action: 'phone', proposalId: id, reviewId: 'id-2' });
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(2);
    expect(t.submit).toHaveBeenCalledOnce();
  });

  it('does not open a fallback for a phone request that expired while the worker was stopped', async () => {
    const t = await routed('phone');
    t.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>(() => {}));
    await t.proposed();
    await t.flush();
    t.state.now += AGENT_PROPOSAL_TTL_MS;
    await createProposals(t.deps).look(WALLET);
    expect(t.notify).not.toHaveBeenCalled();
    expect(t.phoneRequest).toHaveBeenCalledOnce();
  });

  it('Auto: a request that waited 20 seconds unanswered here goes to the phone as well, once, and stays open here', async () => {
    const t = await routed();
    t.phoneRequest.mockResolvedValue({ decision: 'rejected', reason: 'expired' });
    const id = await t.proposed();
    await t.tick(AGENT_ROUTE_AUTO_PUSH_MS - 1);
    // The page asks for the list every few seconds: that is a look, and too early for the phone.
    await t.list();
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    await t.tick(100);
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.phoneRequest.mock.calls[0][1]).toEqual(MARK(id));
    // Still open here, and no second window was opened for it.
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'awaiting', phone: 'no_answer' });
    expect(t.notify).toHaveBeenCalledTimes(1);
    // It is not pushed again by itself, however often the worker looks.
    await t.tick(AGENT_ROUTE_AUTO_PUSH_MS * 2);
    await t.list();
    await t.status(id);
    await t.proposals.look(WALLET);
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
  });

  it('Auto: a worker that was restarted still sends the waiting request to the phone, by its stored creation time', async () => {
    const t = await routed();
    const id = await t.proposed();
    await t.flush();
    // The worker stops: its timer and everything else it held in memory are gone. A new one starts over the same store.
    t.state.now += AGENT_ROUTE_AUTO_PUSH_MS + 5_000;
    const restarted = createProposals(t.deps);
    await restarted.look(WALLET);
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.phoneRequest.mock.calls[0][1]).toEqual(MARK(id));
  });

  it('looks again when the page reads the list and when the assistant asks for the status', async () => {
    for (const look of ['list', 'status'] as const) {
      const t = await routed();
      const id = await t.proposed();
      await t.flush();
      t.state.now += AGENT_ROUTE_AUTO_PUSH_MS;
      const restarted = createProposals(t.deps);
      if (look === 'list') await restarted.owner({ walletId: WALLET.id, action: 'list' });
      else await restarted.status(PAIRING, WALLET, { proposalId: id });
      await t.flush();
      expect(t.phoneRequest, look).toHaveBeenCalledTimes(1);
    }
  });

  it('moves a waiting request when the owner changes the setting to one that includes the phone', async () => {
    const t = await routed('computer');
    const id = await t.proposed();
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    await owner(t, { action: 'askOn', mode: 'phone' });
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
  });

  it('never pushes to a phone that does not show the request in full, and still lets the owner send it the plain one', async () => {
    const t = await routed('phone');
    t.state.marked = false;
    expect(await routeOf(t)).toEqual({ mode: 'computer', chosen: 'phone', computer: 'ok', phone: 'old', lacking: ['iPhone'] });
    const id = await t.proposed();
    await t.tick(AGENT_ROUTE_AUTO_PUSH_MS * 3);
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify.mock.calls).toEqual([[id]]);
    // "Send to my phone" in Gero, where the owner sees the whole request first.
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.phoneRequest.mock.calls[0][1]).toBeNull();
  });

  it('a signing policy that requires the phone wins over the setting', async () => {
    const t = await routed('computer', { phone: { rule: async () => 'required' } });
    expect(await routeOf(t)).toEqual({ mode: 'phone', chosen: 'computer', computer: 'policy', phone: 'ok', lacking: [] });
    await t.proposed();
    await t.flush();
    expect(t.notify).not.toHaveBeenCalled();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
  });

  it('a signing policy that cannot be read lets this computer approve nothing: the phone is asked, or Gero says why', async () => {
    const t = await routed('computer', { phone: { rule: async () => 'unknown' } });
    expect(await routeOf(t)).toEqual({ mode: 'phone', chosen: 'computer', computer: 'policy_unknown', phone: 'ok', lacking: [] });
    const id = await t.proposed();
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });

    // No phone that can be asked: the request waits in Gero, and the password approves nothing.
    const alone = await routed('both', { phone: { rule: async () => { throw new Error('store closed'); }, available: () => false } });
    expect(await routeOf(alone)).toEqual({ mode: 'computer', chosen: 'both', computer: 'policy_unknown', phone: 'none', lacking: [] });
    const other = await alone.proposed();
    await alone.flush();
    expect(alone.notify.mock.calls).toEqual([[other]]);
    expect(await codeOf(owner(alone, { action: 'approve', proposalId: other, reviewId: await alone.reviewOf(other), password: 'correct' }))).toBe('POLICY_UNKNOWN');
    expect(alone.sign).not.toHaveBeenCalled();
  });

  it('still applies the owner\'s limits before anything is shown or pushed', async () => {
    const t = await routed('phone');
    await owner(t, { action: 'limits', limits: { perPayment: '1000000', perDay: null, recipients: [] } });
    expect(await t.propose()).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('asks on the computer when where to ask cannot be worked out', async () => {
    const t = await routed('phone');
    t.deps.presence = async () => { throw new Error('no idle API'); };
    const id = await t.proposed();
    await t.flush();
    // The setting still says Phone, and presence is not needed for it.
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });

    // The stored setting cannot be read: the request is shown here, in full, and nothing is pushed.
    const broken = await routed('phone');
    const read = broken.kv.get.bind(broken.kv);
    broken.kv.get = (async (key: string) => {
      if (key.startsWith('agentAccess:askOn:')) throw new Error('store closed');
      return read(key);
    }) as typeof broken.kv.get;
    const other = await broken.proposed();
    await broken.flush();
    expect(broken.notify.mock.calls).toEqual([[other]]);
    expect(broken.phoneRequest).not.toHaveBeenCalled();
  });
});

// A PassKey wallet has no spending password. Its key is opened by a PassKey prompt in a Gero page,
// so the page signs: it is handed the bytes the worker stored, and hands back a witness set, which
// the worker checks exactly as it checks the phone's.
describe('a PassKey wallet approves on this computer (the approval route)', () => {
  async function passkey(mode: AskMode = 'computer', options: Parameters<typeof setup>[0] = {}) {
    const t = await setup(options);
    t.state.route = true;
    t.state.marked = true;
    t.state.wallet = { ...t.state.wallet!, password: false, passkey: true };
    await owner(t, { action: 'askOn', mode });
    return t;
  }
  const stored = (t: Awaited<ReturnType<typeof setup>>) => (t.kv.data.get('agentAccess:proposals:7') as Array<{ txCbor: string; state: string }>)[0];
  const bytes = async (t: Awaited<ReturnType<typeof setup>>, id: string) => owner(t, { action: 'transaction', proposalId: id, reviewId: await t.reviewOf(id) }) as Promise<{ txCbor: string }>;
  const hand = async (t: Awaited<ReturnType<typeof setup>>, id: string, witnessSetCbor: unknown) =>
    codeOf(owner(t, { action: 'witness', proposalId: id, reviewId: await t.reviewOf(id), witnessSetCbor }));
  /** A witness set by some other key over these bytes. */
  async function foreignWitness(txCbor: string): Promise<string> {
    const secret = new Uint8Array(32).fill(9);
    const pub = hex(await ed25519.getPublicKeyAsync(secret));
    const id = unhex(Serialization.Transaction.fromCbor(HexBlob(txCbor)).getId());
    return Serialization.TransactionWitnessSet.fromCore({ signatures: new Map([[pub, hex(await ed25519.signAsync(id, secret))]]) } as unknown as Cardano.Witness).toCbor();
  }

  it('takes a request with no phone paired, and asks on this computer', async () => {
    const t = await passkey('computer', { phone: { available: () => false } });
    const id = await t.proposed();
    await t.flush();
    expect(t.notify.mock.calls).toEqual([[id]]);
    const listed = await t.list() as unknown as { passkey: boolean; password: boolean; route: unknown };
    expect(listed).toMatchObject({ passkey: true, password: false, route: { mode: 'computer', computer: 'ok', phone: 'none' } });
  });

  it('still takes none without the approval route when no phone can be asked, and tells the page no PassKey approval', async () => {
    const t = await passkey('computer', { phone: { available: () => false } });
    t.state.route = false;
    expect(await t.propose()).toEqual({ ok: false, code: 'WALLET_NOT_SUPPORTED' });
    expect(await t.list()).toMatchObject({ passkey: false });
  });

  it('hands the page the stored bytes of its open request, under the review that is on screen and nothing else', async () => {
    const t = await passkey();
    const id = await t.proposed();
    expect(await bytes(t, id)).toEqual({ txCbor: stored(t).txCbor });
    expect(await codeOf(owner(t, { action: 'transaction', proposalId: id, reviewId: 'another' }))).toBe('EXPIRED');
    expect(await codeOf(owner(t, { action: 'transaction', proposalId: 'nope', reviewId: 'r' }))).toBe('EXPIRED');
    // Not with the route off, not for a wallet the spending password opens, not against the owner's policy.
    t.state.route = false;
    expect(await codeOf(bytes(t, id))).toBe('NOT_AVAILABLE');
    t.state.route = true;
    t.state.wallet = { ...t.state.wallet!, password: true, passkey: false };
    expect(await codeOf(bytes(t, id))).toBe('WALLET_NOT_SUPPORTED');
    for (const [rule, code] of [['required', 'PHONE_REQUIRED'], ['unknown', 'POLICY_UNKNOWN']] as const) {
      const held = await passkey('computer', { phone: { rule: async () => rule } });
      const other = await held.proposed();
      expect(await codeOf(bytes(held, other))).toBe(code);
    }
    // A request that is over hands out nothing.
    await owner(t, { action: 'reject', proposalId: id });
    t.state.wallet = { ...t.state.wallet!, password: false, passkey: true };
    expect(await codeOf(owner(t, { action: 'transaction', proposalId: id, reviewId: 'id-2' }))).toBe('EXPIRED');
  });

  it('rechecks the approval route at submission for a PassKey witness', async () => {
    const t = await passkey();
    const id = await t.proposed();
    const { txCbor } = await bytes(t, id);
    const witness = await t.witness(txCbor);
    const pairingNow = t.deps.pairingNow;
    let checks = 0;
    t.deps.pairingNow = async (pairingId) => {
      // The first read is on entry to witness, the second is in finish after signature verification.
      if (++checks === 2) t.state.route = false;
      return pairingNow(pairingId);
    };
    const result = await hand(t, id, witness);
    expect(t.state.route).toBe(false);
    expect(t.submit).not.toHaveBeenCalled();
    expect(result).toBe('NOT_AVAILABLE');
  });

  it('takes the page\'s signatures as it takes the phone\'s, and submits once', async () => {
    const t = await passkey();
    const id = await t.proposed();
    const { txCbor } = await bytes(t, id);
    // The page's signer may add the stake key's signature, as the phone does: it is dropped.
    expect(await hand(t, id, await t.witness(txCbor, true))).toBe('ok');
    expect(t.submit).toHaveBeenCalledTimes(1);
    const signed = Serialization.Transaction.fromCbor(HexBlob(t.submit.mock.calls[0][0]));
    expect(signed.toCore().witness.signatures.size).toBe(1);
    expect(String(signed.getId())).toBe(String(Serialization.Transaction.fromCbor(HexBlob(txCbor)).getId()));
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
    // The password signer was never asked, and a second hand-in finds the request over.
    expect(t.sign).not.toHaveBeenCalled();
    expect(await codeOf(owner(t, { action: 'witness', proposalId: id, reviewId: 'id-2', witnessSetCbor: await t.witness(txCbor) }))).toBe('EXPIRED');
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it('uses no witness set that does not sign the stored transaction with this wallet\'s keys', async () => {
    const t = await passkey();
    const id = await t.proposed();
    const { txCbor } = await bytes(t, id);
    // Signatures over another payment: the page cannot change what is sent.
    expect(await hand(t, id, await t.witness(t.cborFor(OTHER, 2_000_000n, SLOT)))).toBe('SIGN_FAILED');
    // By a key that is not this wallet's.
    expect(await hand(t, id, await foreignWitness(txCbor))).toBe('SIGN_FAILED');
    // No signature at all, and things that are no witness set.
    expect(await hand(t, id, Serialization.TransactionWitnessSet.fromCore({ signatures: new Map() } as unknown as Cardano.Witness).toCbor())).toBe('SIGN_FAILED');
    expect(await hand(t, id, 'a0zz')).toBe('BAD_REQUEST');
    expect(await hand(t, id, '')).toBe('BAD_REQUEST');
    expect(await hand(t, id, 7)).toBe('BAD_REQUEST');
    expect(await hand(t, id, 'ab'.repeat(20_000))).toBe('BAD_REQUEST');
    expect(t.submit).not.toHaveBeenCalled();
    expect(stored(t).state).toBe('awaiting');
    // The right one still works afterwards.
    expect(await hand(t, id, await t.witness(txCbor))).toBe('ok');
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it('uses no approval once the owner\'s policy leaves only the phone, the pairing may no longer ask, or the limits refuse it', async () => {
    let rule: 'not_required' | 'required' = 'not_required';
    const policy = await passkey('computer', { phone: { rule: async () => rule } });
    const first = await policy.proposed();
    const { txCbor } = await bytes(policy, first);
    rule = 'required';
    expect(await hand(policy, first, await policy.witness(txCbor))).toBe('PHONE_REQUIRED');
    expect(policy.submit).not.toHaveBeenCalled();

    const gone = await passkey();
    const second = await gone.proposed();
    const handed = await bytes(gone, second);
    gone.state.allowed = false;
    expect(await hand(gone, second, await gone.witness(handed.txCbor))).toBe('EXPIRED');
    expect(gone.submit).not.toHaveBeenCalled();
    expect(await gone.status(second)).toMatchObject({ status: 'rejected' });

    const limited = await passkey();
    const third = await limited.proposed();
    const kept = await bytes(limited, third);
    const reviewId = await limited.reviewOf(third);
    await limited.kv.set('agentAccess:proposalLimits:7', { perPayment: '1000000', perDay: null, recipients: [] });
    expect(await codeOf(owner(limited, { action: 'witness', proposalId: third, reviewId, witnessSetCbor: await limited.witness(kept.txCbor) }))).toBe('EXPIRED');
    expect(limited.submit).not.toHaveBeenCalled();
  });

  it('Both: the PassKey approval here and the phone\'s sign once, whichever comes first', async () => {
    const t = await passkey('both');
    let answer: (value: PhoneAnswer) => void = () => undefined;
    t.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>((resolve) => { answer = resolve; }));
    const id = await t.proposed();
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    const { txCbor } = await bytes(t, id);
    expect(await hand(t, id, await t.witness(txCbor))).toBe('ok');
    answer({ decision: 'approved', witnessSetCbor: await t.witness(txCbor, true) });
    await t.flush();
    expect(t.submit).toHaveBeenCalledTimes(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
  });

  it('never reaches the password signer, whatever a page sends as a password', async () => {
    const t = await passkey();
    const id = await t.proposed();
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId: await t.reviewOf(id), password: 'correct' }))).toBe('WALLET_NOT_SUPPORTED');
    expect(t.sign).not.toHaveBeenCalled();
  });
});

describe('who a request to the phone says asked', () => {
  const reader = (over: Partial<Parameters<typeof createPhoneOrigin>[0]> = {}) => {
    const pairingName = vi.fn(async (_id: string): Promise<string | null | undefined> => 'Claude Desktop');
    const origin = createPhoneOrigin({ routeOn: async () => true, phoneShows: () => true, pairingName, ...over });
    return { origin, pairingName };
  };

  it('is the name the owner gave the paired app, and the request it made', async () => {
    expect(await reader().origin('0a0b0c0d', 'p-1')).toEqual({ kind: 'agent', name: 'Claude Desktop', requestId: 'p-1' });
  });

  it('is an empty name for an app the owner never named: the phone then says an AI app asked', async () => {
    expect(await reader({ pairingName: async () => null }).origin('0a0b0c0d', 'p-1')).toEqual({ kind: 'agent', name: '', requestId: 'p-1' });
  });

  it('is nothing while the approval route is off, and the pairing is not even read', async () => {
    const t = reader({ routeOn: async () => false });
    expect(await t.origin('0a0b0c0d', 'p-1')).toBeNull();
    expect(t.pairingName).not.toHaveBeenCalled();
  });

  it('is nothing for a phone that did not say it shows such a request, or a pairing that is gone', async () => {
    expect(await reader({ phoneShows: () => false }).origin('0a0b0c0d', 'p-1')).toBeNull();
    expect(await reader({ pairingName: async () => undefined }).origin('0a0b0c0d', 'p-1')).toBeNull();
  });

  it('is nothing for a request id or a name a phone would refuse', async () => {
    expect(await reader().origin('0a0b0c0d', 'not|an|id')).toBeNull();
    expect(await reader({ pairingName: async () => 'x'.repeat(161) }).origin('0a0b0c0d', 'p-1')).toBeNull();
  });
});

describe('whose proposals', () => {
  it('serves the owner only for the open wallet, and forgets a wallet\'s records with it', async () => {
    const t = await setup();
    await t.proposed();
    expect(await codeOf(t.proposals.owner({ walletId: 8, action: 'list' }))).toBe('WRONG_WALLET');
    // The same id under another identity (a deleted wallet's id came back): nothing of the old one.
    t.state.wallet = { ...t.state.wallet!, key: 'ee'.repeat(32) };
    expect((await t.list()).proposals).toEqual([]);
    await t.proposals.forgetWallet(WALLET.id);
    expect(t.kv.data.size).toBe(0);
  });

  it('ends a removed pairing\'s open proposal', async () => {
    const t = await setup();
    const id = await t.proposed();
    await t.proposals.cancelPairing(PAIRING.id);
    expect((await t.list()).proposals[0]).toMatchObject({ id, state: 'rejected' });
  });

  it('approves nothing while the flag is off, and still lets the owner refuse', async () => {
    const t = await setup();
    const id = await t.proposed();
    const reviewId = await t.reviewOf(id);
    t.state.flag = false;
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId, password: 'correct' }))).toBe('NOT_AVAILABLE');
    expect(await codeOf(owner(t, { action: 'phone', proposalId: id, reviewId }))).toBe('NOT_AVAILABLE');
    expect(await codeOf(owner(t, { action: 'reject', proposalId: id }))).toBe('ok');
  });
});

describe('payment authorization and settlement across asynchronous operations', () => {
  it('holds password approval if the signing policy could not be loaded', async () => {
    vi.doMock('@/db/wallet-db', () => ({ getDb: vi.fn().mockRejectedValue(new Error('config unavailable')) }));
    try {
      const { loadRemoteSigningSettings } = await import('@/services/crossDevice/crossDeviceSettings');
      const { readTrustedDeviceRule } = await import('./proposalWiring');
      // What the worker holds after a load that failed: the defaults, which require nothing.
      const held = await loadRemoteSigningSettings(WALLET.id);
      // The worker's own reader (background.ts), over the same unreadable database.
      const t = await setup({ phone: { rule: walletId => readTrustedDeviceRule(walletId, held) } });
      const id = await t.proposed();
      const result = await codeOf(approve(t, id));
      expect.soft(result).toBe('POLICY_UNKNOWN');
      expect.soft(t.sign).not.toHaveBeenCalled();
      expect(t.submit).not.toHaveBeenCalled();
      // The page is told that the password is not offered, and why.
      expect((await t.list()).phone).toMatchObject({ required: true, unknown: true });
      // The request stays open: the owner can approve once the settings can be read.
      expect(await t.status(id)).toMatchObject({ status: 'awaiting_approval' });
    } finally {
      vi.doUnmock('@/db/wallet-db');
    }
  });

  it('uses no password approval when the signing policy stops being readable while it is signed', async () => {
    let rule: 'not_required' | 'unknown' = 'not_required';
    let fails = false;
    const t = await setup({ phone: { rule: async () => {
      if (fails) throw new Error('reader failed');
      return rule;
    } } });
    const id = await t.proposed();
    t.sign.mockImplementationOnce(async (bytes) => {
      rule = 'unknown';
      return t.witness(bytes);
    });
    expect(await codeOf(approve(t, id))).toBe('POLICY_UNKNOWN');
    expect(t.submit).not.toHaveBeenCalled();
    // A reader that throws has not found out either.
    rule = 'not_required';
    fails = true;
    expect(await codeOf(approve(t, id))).toBe('POLICY_UNKNOWN');
    expect(t.sign).toHaveBeenCalledTimes(1);
    // The phone's approval does not depend on the rule: it is the stricter way.
    fails = false;
    rule = 'unknown';
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  const approve = async (t: Awaited<ReturnType<typeof setup>>, id: string) =>
    owner(t, { action: 'approve', proposalId: id, reviewId: await t.reviewOf(id), password: 'correct' });
  const capAtTwo = (t: Awaited<ReturnType<typeof setup>>) =>
    owner(t, { action: 'limits', limits: { perPayment: null, perDay: '2000000', recipients: [] } });

  it('keeps the allowance reserved when status is checked mid-sync', async () => {
    const t = await setup();
    await capAtTwo(t);
    const id = await t.proposed();
    t.submit.mockRejectedValueOnce(new Error('response lost'));
    await approve(t, id);
    const first = await t.status(id) as { status: string; txId: string };
    expect(first.status).toBe('uncertain');
    t.state.now += 26 * 60_000;
    t.state.wallet!.syncing = true;
    const seen = await t.status(id);
    t.state.wallet!.syncing = false;
    const second = await t.propose({ to: OTHER, amount: '2000000' });
    t.state.confirmed.add(first.txId);
    expect(await t.status(id)).toMatchObject({ status: 'confirmed' });
    expect.soft(seen).toMatchObject({ status: 'uncertain' });
    expect.soft(second.ok).toBe(false);
  });

  it('keeps the allowance reserved for 24 hours after approval', async () => {
    const t = await setup();
    await capAtTwo(t);
    const id = await t.proposed();
    t.state.now += 9 * 60_000;
    await approve(t, id);
    const tx = await t.status(id) as { txId: string };
    t.state.confirmed.add(tx.txId);
    t.state.now += (24 * 60 - 8) * 60_000;
    expect(await t.status(id)).toMatchObject({ status: 'confirmed' });
    expect(await t.propose({ to: OTHER, amount: '2000000' })).toEqual({ ok: false, code: 'OWNER_LIMIT' });
  });

  it('checks the proposal flag again after password signing', async () => {
    const t = await setup();
    const id = await t.proposed();
    t.sign.mockImplementationOnce(async bytes => {
      t.state.flag = false;
      return t.witness(bytes);
    });
    await codeOf(approve(t, id));
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('honors the saved recipient rule when approving an outstanding request', async () => {
    const t = await setup();
    const id = await t.proposed();
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [OTHER] } });
    await codeOf(approve(t, id));
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('tells an assistant that a payment is being sent, without its id, until the network answered', async () => {
    const t = await setup();
    const id = await t.proposed();
    let poll: unknown;
    t.submit.mockImplementationOnce(async (signed) => {
      poll = await t.status(id);
      return Serialization.Transaction.fromCbor(HexBlob(signed)).getId() as string;
    });
    await approve(t, id);
    expect(poll).toEqual({ proposalId: id, status: 'submitting' });
    expect(await t.status(id)).toMatchObject({ status: 'submitted', txId: expect.any(String) });
  });

  it('uses no password approval once the owner\'s policy leaves only a trusted device', async () => {
    let required = false;
    const t = await setup({ phone: { rule: async () => (required ? 'required' : 'not_required') } });
    const id = await t.proposed();
    t.sign.mockImplementationOnce(async (bytes) => {
      required = true;
      return t.witness(bytes);
    });
    expect(await codeOf(approve(t, id))).toBe('PHONE_REQUIRED');
    expect(t.submit).not.toHaveBeenCalled();
    // Still open: the owner can approve it on the phone.
    expect(await t.status(id)).toMatchObject({ status: 'awaiting_approval' });
  });

  it('uses no approval for a pairing that lost the permission while the password was checked', async () => {
    const t = await setup();
    const id = await t.proposed();
    t.sign.mockImplementationOnce(async (bytes) => {
      t.state.allowed = false;
      return t.witness(bytes);
    });
    expect(await codeOf(approve(t, id))).toBe('EXPIRED');
    expect(t.submit).not.toHaveBeenCalled();
    t.state.allowed = true;
    expect(await t.status(id)).toMatchObject({ status: 'rejected' });
  });

  it('reads the limits again in the step that lets a payment leave', async () => {
    const t = await setup();
    const id = await t.proposed();
    // Changed under the open request by another way than the owner's save (which ends it at once).
    t.kv.data.set(`agentAccess:proposalLimits:${WALLET.id}`, { perPayment: '1999999', perDay: null, recipients: [] });
    expect(await codeOf(approve(t, id))).toBe('EXPIRED');
    expect(t.submit).not.toHaveBeenCalled();
    expect(await t.status(id)).toMatchObject({ status: 'rejected' });

    // And limits that cannot be read refuse an approval as they refuse a request.
    const u = await setup();
    const open = await u.proposed();
    u.kv.data.set(`agentAccess:proposalLimits:${WALLET.id}`, { perPayment: 'lots' });
    expect(await codeOf(approve(u, open))).toBe('EXPIRED');
    expect(u.submit).not.toHaveBeenCalled();
  });

  it('ends an open request the newly saved limits refuse, and counts one that fits only once', async () => {
    const t = await setup();
    const older = await t.proposed();
    t.state.now += 1000;
    const newer = await t.proposed(undefined, other(1));
    // Each fits the day alone, the two together do not: the older one stays.
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: '2000000', recipients: [] } });
    expect(await t.status(newer, other(1))).toMatchObject({ status: 'rejected' });
    expect(await t.status(older)).toMatchObject({ status: 'awaiting_approval' });
    // Its own amount is the whole day's limit, and is not counted against itself.
    expect(await codeOf(approve(t, older))).toBe('ok');
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it('asks in Gero, not on the phone, when the phone permission was taken away while the payment was built', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [RECIPIENT] } });
    t.build.mockImplementationOnce(async (to, lovelace, slot) => {
      t.state.phone = false;
      return t.cborFor(to, lovelace, slot);
    });
    const id = await t.proposed(undefined, { ...PAIRING, phone: true });
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify).toHaveBeenCalledWith(id);
    expect(await t.status(id)).toMatchObject({ status: 'awaiting_approval' });
  });

  it('does not read another wallet\'s history into a wallet\'s payments', async () => {
    const t = await setup();
    // One payment whose answer was lost, and one request waiting on the phone.
    const lost = await t.proposed();
    t.submit.mockRejectedValueOnce(new Error('response lost'));
    await approve(t, lost);
    let answer: (value: PhoneAnswer) => void = () => undefined;
    t.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>((resolve) => {
      answer = resolve;
    }));
    const waiting = await t.proposed(undefined, other(1));
    await owner(t, { action: 'phone', proposalId: waiting, reviewId: await t.reviewOf(waiting) });
    await t.flush();
    // Another wallet is opened, far ahead in slots, long after the payment's validity.
    const mine = t.state.wallet!;
    t.state.wallet = { ...mine, id: 8, key: 'ee'.repeat(32) };
    t.state.through = SLOT + 100_000;
    t.state.now += AGENT_PROPOSAL_VALIDITY_MS + 11 * 60_000;
    // The phone's late answer writes the first wallet's records while the other one is open.
    answer({ decision: 'rejected', reason: 'expired' });
    await t.flush();
    const stored = t.kv.data.get(`agentAccess:proposals:${WALLET.id}`) as Array<{ id: string; state: string }>;
    expect(stored.find(r => r.id === lost)?.state).toBe('uncertain');
    // Back in its own wallet, whose history is not past its validity yet, it is still unresolved.
    t.state.wallet = mine;
    t.state.through = SLOT;
    expect(await t.status(lost)).toMatchObject({ status: 'uncertain' });
  });

  it('does not report a successful submission while a send is still in progress', async () => {
    const t = await setup();
    const id = await t.proposed();
    let poll: unknown;
    t.submit.mockImplementationOnce(async () => {
      poll = await t.status(id);
      throw new Error('submission unavailable');
    });
    await approve(t, id);
    expect(await t.status(id)).toMatchObject({ status: 'uncertain' });
    expect(poll).not.toMatchObject({ status: 'submitted' });
  });
});

describe('one app\'s own settings beside the settings for all apps', () => {
  type Own = { askOn: AskMode | null; limits: { perPayment: string | null; perDay: string | null; recipients: string[] } | null; limitsUnreadable: boolean };
  type Listed = { apps: Record<string, Own>; limits: unknown; route: { mode: AskMode; chosen: AskMode | null } | null; proposals: Array<Record<string, unknown>> };
  const APP = PAIRING.id;
  const LIMITS = { perPayment: null, perDay: null, recipients: [] as string[] };
  const listOf = async (t: Awaited<ReturnType<typeof setup>>) => (await t.list()) as unknown as Listed;
  const stateOf = async (t: Awaited<ReturnType<typeof setup>>, id: string) => (await listOf(t)).proposals.find(p => p['id'] === id)?.['state'];

  it('judges an app that has its own limits by them, and every other app by the shared ones', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { ...LIMITS, perPayment: '1000000' } });
    await owner(t, { action: 'limits', pairingId: APP, limits: { ...LIMITS, perPayment: '5000000' } });
    // 2 is over the shared 1 and under this app's own 5.
    expect(await t.propose()).toMatchObject({ ok: true });
    expect(await t.propose(undefined, other(1))).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    const listed = await listOf(t);
    expect(listed.limits).toEqual({ ...LIMITS, perPayment: '1000000' });
    expect(listed.apps).toEqual({ [APP]: { askOn: null, limits: { ...LIMITS, perPayment: '5000000' }, limitsUnreadable: false } });
  });

  it('lets an app\'s own limits be "no limit" while the shared ones hold the others', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { ...LIMITS, perPayment: '1000000' } });
    await owner(t, { action: 'limits', pairingId: APP, limits: LIMITS });
    expect(t.kv.data.get(`agentAccess:proposalLimits:7:${APP}`)).toEqual(LIMITS);
    expect(await t.propose()).toMatchObject({ ok: true });
    expect(await t.propose(undefined, other(1))).toEqual({ ok: false, code: 'OWNER_LIMIT' });
  });

  it('puts an app back on the shared limits when its own are taken away', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { ...LIMITS, perPayment: '1000000' } });
    await owner(t, { action: 'limits', pairingId: APP, limits: { ...LIMITS, perPayment: '5000000' } });
    await owner(t, { action: 'limits', pairingId: APP, limits: null });
    expect(t.kv.data.has(`agentAccess:proposalLimits:7:${APP}`)).toBe(false);
    expect((await listOf(t)).apps).toEqual({});
    expect(await t.propose()).toEqual({ ok: false, code: 'OWNER_LIMIT' });
  });

  it('counts the 24 hours of an app with its own limits apart: the apps on the shared limits share one allowance', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { ...LIMITS, perDay: '3000000' } });
    await owner(t, { action: 'limits', pairingId: APP, limits: { ...LIMITS, perDay: '3000000' } });
    // The app with its own limits asks for 2 of its own 3.
    await t.proposed();
    // That is nothing against the shared 3: another app still has all of it.
    await t.proposed(undefined, other(1));
    // And a third app shares what the second one left: 2 + 2 is over 3.
    expect(await t.propose(undefined, other(2))).toEqual({ ok: false, code: 'OWNER_LIMIT' });
  });

  it('does not charge an app with its own limits for what the others asked for', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', pairingId: APP, limits: { ...LIMITS, perDay: '3000000' } });
    await t.proposed(undefined, other(1));
    await t.proposed(undefined, other(2));
    expect(await t.propose()).toMatchObject({ ok: true });
  });

  it('refuses everything for an app whose own limits cannot be read, and only for it', async () => {
    const t = await setup();
    await t.kv.set(`agentAccess:proposalLimits:7:${APP}`, { perPayment: 'lots' });
    expect(await t.propose()).toEqual({ ok: false, code: 'OWNER_LIMIT' });
    expect(await t.propose(undefined, other(1))).toMatchObject({ ok: true });
    expect((await listOf(t)).apps).toEqual({ [APP]: { askOn: null, limits: null, limitsUnreadable: true } });
    // Saving them again puts it right.
    await owner(t, { action: 'limits', pairingId: APP, limits: LIMITS });
    expect((await listOf(t)).apps[APP]).toMatchObject({ limits: LIMITS, limitsUnreadable: false });
  });

  it('ends an app\'s open request that its new own limits refuse, and no other app\'s', async () => {
    const t = await setup();
    const mine = await t.proposed();
    const theirs = await t.proposed(undefined, other(1));
    await owner(t, { action: 'limits', pairingId: APP, limits: { ...LIMITS, perPayment: '1000000' } });
    expect(await stateOf(t, mine)).toBe('rejected');
    expect(await stateOf(t, theirs)).toBe('awaiting');
  });

  it('ends an app\'s open request that the shared limits refuse once its own are taken away', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { ...LIMITS, perPayment: '1000000' } });
    await owner(t, { action: 'limits', pairingId: APP, limits: LIMITS });
    const id = await t.proposed();
    await owner(t, { action: 'limits', pairingId: APP, limits: null });
    expect(await stateOf(t, id)).toBe('rejected');
  });

  it('saving the shared limits leaves the open request of an app with its own limits alone', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', pairingId: APP, limits: LIMITS });
    const id = await t.proposed();
    await owner(t, { action: 'limits', limits: { ...LIMITS, perPayment: '1000000' } });
    expect(await stateOf(t, id)).toBe('awaiting');
  });

  it('asks the app\'s own limits again, as they are then, in the step that lets a payment leave', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', pairingId: APP, limits: LIMITS });
    const id = await t.proposed();
    // Written past the owner's save, which would have ended the request: the last look must catch it.
    await t.kv.set(`agentAccess:proposalLimits:7:${APP}`, { ...LIMITS, perPayment: '1000000' });
    expect(await codeOf(owner(t, { action: 'approve', proposalId: id, reviewId: await t.reviewOf(id), password: 'correct' }))).toBe('EXPIRED');
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('takes only limits, and only for a pairing id', async () => {
    const t = await setup();
    expect(await codeOf(owner(t, { action: 'limits', pairingId: APP, limits: { perPayment: '-1', perDay: null, recipients: [] } }))).toBe('BAD_REQUEST');
    for (const bad of ['', 'all', '../7', 7, {}, '0A0B0C0D']) {
      expect(await codeOf(owner(t, { action: 'limits', pairingId: bad, limits: LIMITS }))).toBe('BAD_REQUEST');
    }
    // Without a pairing id the shared limits cannot be "taken away": that is said with empty ones.
    expect(await codeOf(owner(t, { action: 'limits', limits: null }))).toBe('BAD_REQUEST');
  });

  describe('Ask me on', () => {
    async function routed() {
      const t = await setup();
      t.state.route = true;
      t.state.marked = true;
      return t;
    }

    it('asks where the app\'s own setting says, and every other app where the shared one says', async () => {
      const t = await routed();
      await owner(t, { action: 'askOn', mode: 'computer' });
      await owner(t, { action: 'askOn', pairingId: APP, mode: 'phone' });
      expect(t.kv.data.get(`agentAccess:askOn:7:${APP}`)).toBe('phone');
      const mine = await t.proposed();
      await t.flush();
      expect(t.phoneRequest).toHaveBeenCalledTimes(1);
      expect(t.notify).not.toHaveBeenCalled();
      const theirs = await t.proposed(undefined, other(1));
      await t.flush();
      expect(t.phoneRequest).toHaveBeenCalledTimes(1);
      expect(t.notify.mock.calls).toEqual([[theirs]]);
      expect(mine).not.toBe(theirs);
      const listed = await listOf(t);
      expect(listed.route).toMatchObject({ mode: 'computer', chosen: 'computer' });
      expect(listed.apps).toEqual({ [APP]: { askOn: 'phone', limits: null, limitsUnreadable: false } });
    });

    it('goes back to the shared setting when the app\'s own is taken away', async () => {
      const t = await routed();
      await owner(t, { action: 'askOn', mode: 'computer' });
      await owner(t, { action: 'askOn', pairingId: APP, mode: 'phone' });
      await owner(t, { action: 'askOn', pairingId: APP, mode: null });
      expect(t.kv.data.has(`agentAccess:askOn:7:${APP}`)).toBe(false);
      expect(t.kv.data.get('agentAccess:askOn:7')).toBe('computer');
      const id = await t.proposed();
      await t.flush();
      expect(t.phoneRequest).not.toHaveBeenCalled();
      expect(t.notify.mock.calls).toEqual([[id]]);
    });

    it('reads a stored entry that is no mode as none of its own', async () => {
      const t = await routed();
      await owner(t, { action: 'askOn', mode: 'computer' });
      await t.kv.set(`agentAccess:askOn:7:${APP}`, 'everywhere');
      expect((await listOf(t)).apps).toEqual({});
      await t.proposed();
      await t.flush();
      expect(t.phoneRequest).not.toHaveBeenCalled();
    });

    it('is not taken while the approval route is off, or for anything that is no pairing id', async () => {
      const off = await setup();
      expect(await codeOf(owner(off, { action: 'askOn', pairingId: APP, mode: 'phone' }))).toBe('NOT_AVAILABLE');
      const t = await routed();
      expect(await codeOf(owner(t, { action: 'askOn', pairingId: 'all', mode: 'phone' }))).toBe('BAD_REQUEST');
      expect(await codeOf(owner(t, { action: 'askOn', pairingId: APP, mode: 'desktop' }))).toBe('BAD_REQUEST');
    });
  });

  describe('what is kept', () => {
    async function withOwn() {
      const t = await setup();
      t.state.route = true;
      await owner(t, { action: 'limits', limits: { ...LIMITS, perPayment: '1000000' } });
      await owner(t, { action: 'askOn', mode: 'computer' });
      for (const id of [APP, other(1).id]) {
        await owner(t, { action: 'limits', pairingId: id, limits: LIMITS });
        await owner(t, { action: 'askOn', pairingId: id, mode: 'phone' });
      }
      return t;
    }
    const keys = (t: Awaited<ReturnType<typeof setup>>) => [...t.kv.data.keys()].filter(key => /:(proposalLimits|askOn):/.test(key)).sort();

    it('goes with its pairing, and only with it', async () => {
      const t = await withOwn();
      await t.proposals.forgetPairing(APP);
      expect(keys(t)).toEqual([
        'agentAccess:askOn:7', `agentAccess:askOn:7:${other(1).id}`,
        'agentAccess:proposalLimits:7', `agentAccess:proposalLimits:7:${other(1).id}`,
      ]);
    });

    it('goes with its wallet, and not with a wallet whose id only starts the same', async () => {
      const t = await withOwn();
      await t.kv.set(`agentAccess:proposalLimits:77:${APP}`, LIMITS);
      await t.kv.set(`agentAccess:askOn:77:${APP}`, 'phone');
      await t.proposals.forgetWallet(WALLET.id);
      expect(keys(t)).toEqual([`agentAccess:askOn:77:${APP}`, `agentAccess:proposalLimits:77:${APP}`]);
    });

    it('is dropped for every pairing that is not there any more', async () => {
      const t = await withOwn();
      await t.proposals.keepPairings([other(1).id]);
      expect(keys(t)).toEqual([
        'agentAccess:askOn:7', `agentAccess:askOn:7:${other(1).id}`,
        'agentAccess:proposalLimits:7', `agentAccess:proposalLimits:7:${other(1).id}`,
      ]);
    });
  });
});

describe('the owner is alerted to a waiting request', () => {
  it('tells of a request once it waits, whatever device it asks on, and of its end once', async () => {
    const t = await setup();
    const alert = vi.fn();
    t.deps.alert = alert;
    const id = await t.proposed();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenLastCalledWith([{ id, pairingId: PAIRING.id, amount: '2000000', to: RECIPIENT }], []);
    // Reads change nothing, so they tell nothing.
    await t.list();
    await t.status(id);
    expect(alert).toHaveBeenCalledTimes(1);
    await owner(t, { action: 'reject', proposalId: id });
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenLastCalledWith([], [id]);
  });

  it('tells of a request that goes to the phone only, where no window opens on the computer', async () => {
    const t = await setup();
    const alert = vi.fn();
    t.deps.alert = alert;
    Object.assign(t.state, { route: true, marked: true, presence: 'idle' });
    const id = await t.proposed();
    await t.flush();
    expect(t.notify).not.toHaveBeenCalled();
    expect(alert.mock.calls[0]).toEqual([[{ id, pairingId: PAIRING.id, amount: '2000000', to: RECIPIENT }], []]);
  });

  it('tells of the end of a request that ran out unanswered', async () => {
    const t = await setup();
    const alert = vi.fn();
    t.deps.alert = alert;
    const id = await t.proposed();
    t.state.now += AGENT_PROPOSAL_TTL_MS + 1;
    await t.list();
    expect(alert).toHaveBeenLastCalledWith([], [id]);
  });

  it('tells of the end of what waited when the wallet is deleted', async () => {
    const t = await setup();
    const alert = vi.fn();
    t.deps.alert = alert;
    const id = await t.proposed();
    await t.proposals.forgetWallet(WALLET.id);
    expect(alert).toHaveBeenLastCalledWith([], [id]);
  });

  it('an alert that throws changes nothing about the request', async () => {
    const t = await setup();
    t.deps.alert = () => { throw new Error('no notifications here'); };
    const id = await t.proposed();
    expect(await t.status(id)).toMatchObject({ status: 'awaiting_approval' });
  });
});

describe('the phone cannot be woken (the relay says so)', () => {
  const routed = async (unreachableThen: 'never' | 'approves') => {
    const t = await setup();
    Object.assign(t.state, { route: true, marked: true, presence: 'idle' });
    t.phoneRequest.mockImplementation(async (txCbor: string, _origin: unknown, onUnreachable?: () => void) => {
      onUnreachable?.();
      if (unreachableThen === 'never') return new Promise<PhoneAnswer>(() => undefined);
      return { decision: 'approved', witnessSetCbor: await t.witness(txCbor, true) };
    });
    return t;
  };

  it('opens Gero here at once for a request that went to the phone only, and keeps it open for the phone', async () => {
    const t = await routed('never');
    const id = await t.proposed();
    await t.flush();
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith(id);
    const [shown] = (await t.list()).proposals;
    expect(shown).toMatchObject({ id, state: 'awaiting', phone: 'unreachable' });
    // Reading it again opens nothing more, and the assistant is told only that it waits.
    await t.list();
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(await t.status(id)).toMatchObject({ status: 'awaiting_approval' });
  });

  it('opens no second window where Gero was opened already (asked on both)', async () => {
    const t = await routed('never');
    await owner(t, { action: 'askOn', mode: 'both' });
    t.state.presence = 'active';
    await t.proposed();
    await t.flush();
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect((await t.list()).proposals[0]).toMatchObject({ phone: 'unreachable' });
  });

  it('still takes the phone\'s approval when the phone comes back', async () => {
    const t = await routed('approves');
    const id = await t.proposed();
    await t.flush();
    expect(t.submit).toHaveBeenCalledTimes(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
  });
});

describe('cancelling waiting alerts', () => {
  for (const action of ['cancelAll', 'cancelPairing'] as const) {
    it(`withdraws the alert after ${action} commits`, async () => {
      const t = await setup();
      const alert = vi.fn();
      t.deps.alert = alert;
      const id = await t.proposed();
      if (action === 'cancelAll') await t.proposals.cancelAll();
      else await t.proposals.cancelPairing(PAIRING.id);
      expect((await t.list()).proposals[0]).toMatchObject({ id, state: 'rejected' });
      expect(alert).toHaveBeenLastCalledWith([], [id]);
    });
  }
});

describe('a request that could name no phone reached none', () => {
  it('ends that attempt, opens Gero here, and lets the owner send it again', async () => {
    const t = await setup();
    Object.assign(t.state, { route: true, marked: true, presence: 'idle' });
    t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected', reason: 'undelivered' });
    const id = await t.proposed();
    await t.flush();
    const [shown] = (await t.list()).proposals;
    expect(shown).toMatchObject({ id, state: 'awaiting', phone: 'undelivered' });
    // It had opened nothing here: now it does, once.
    expect(t.notify).toHaveBeenCalledTimes(1);
    // The attempt is over, so the owner's own "Send to my phone" really sends.
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(2);
  });
});

describe('what a page is told about where a request asks', () => {
  it('says that a request was put on the phone only, and no longer once Gero opened here for it', async () => {
    const t = await setup();
    Object.assign(t.state, { route: true, marked: true, presence: 'idle' });
    let answer: (a: PhoneAnswer) => void = () => undefined;
    t.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>((resolve) => { answer = resolve; }));
    const id = await t.proposed();
    await t.flush();
    expect((await t.list()).proposals[0]).toMatchObject({ id, phone: 'waiting', phoneOnly: true });
    answer({ decision: 'rejected', reason: 'expired' });
    await t.flush();
    const [after] = (await t.list()).proposals;
    expect(after).toMatchObject({ id, phone: 'no_answer' });
    expect(after).not.toHaveProperty('phoneOnly');
  });
});

it('lets the owner retry when the worker restarted during a named phone reconnect wait', async () => {
  const t = await setup();
  Object.assign(t.state, { route: true, marked: true, presence: 'idle' });
  t.phoneRequest.mockImplementationOnce(async (_tx: string, _origin: unknown, onUnreachable?: () => void) => {
    onUnreachable?.();
    return new Promise<PhoneAnswer>(() => undefined);
  });
  const id = await t.proposed();
  await t.flush();
  expect((await t.list()).proposals[0]).toMatchObject({ id, phone: 'unreachable' });
  const restarted = createProposals(t.deps);
  t.state.now += 185_000;
  await restarted.look(WALLET);
  const list = await restarted.owner({ walletId: WALLET.id, action: 'list' });
  expect(list).toMatchObject({ proposals: [{ id, state: 'awaiting', phone: 'no_answer' }] });
  expect(t.notify).toHaveBeenCalledTimes(1);
});

it('keeps a phone-only request out of automatic desktop presentation while its route is being resolved', async () => {
  const t = await setup();
  Object.assign(t.state, { route: true, marked: true, presence: 'idle' });
  await owner(t, { action: 'askOn', mode: 'phone' });
  const entered = Promise.withResolvers<void>();
  const pending = Promise.withResolvers<'idle'>();
  t.deps.presence = () => { entered.resolve(); return pending.promise; };
  t.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>(() => undefined));
  const creating = t.proposed();
  await entered.promise;
  const snapshot = await t.list();
  pending.resolve('idle');
  const id = await creating;
  await t.flush();
  expect((await t.list()).proposals[0]).toMatchObject({ id, phoneOnly: true });
  expect(snapshot.proposals.filter(p => p['state'] === 'awaiting' && !p['phoneOnly'])).toHaveLength(0);
});

// The worker looks at the waiting requests on its alarm. With the approval route off (its default)
// that look used to return before it read anything, so a request that ran out with no page open
// and no assistant asking stayed "waiting" in its notification.
describe('a request that ran out with nobody reading the list', () => {
  it('is settled by the worker\'s own look while the approval route is off, and its alert is withdrawn', async () => {
    const t = await setup();
    const alert = vi.fn();
    t.deps.alert = alert;
    const id = await t.proposed();
    expect(alert).toHaveBeenLastCalledWith([expect.objectContaining({ id })], []);
    t.state.now += AGENT_PROPOSAL_TTL_MS + 1_000;
    await t.proposals.look(WALLET);
    expect(alert).toHaveBeenLastCalledWith([], [id]);
    // It sent nothing to a phone: with the route off a look moves no request.
    expect(t.phoneRequest).not.toHaveBeenCalled();
  });
});

// A page reads the list every few seconds, and each read looks again. One that lands while a new
// request's route is still being decided must leave that request to the step that decides it.
it('leaves a request whose route is still being decided alone when a look lands meanwhile', async () => {
  const t = await setup();
  Object.assign(t.state, { route: true, marked: true, presence: 'idle' });
  await owner(t, { action: 'askOn', mode: 'phone' });
  const entered = Promise.withResolvers<void>();
  const presence = Promise.withResolvers<'idle'>();
  t.deps.presence = () => { entered.resolve(); return presence.promise; };
  // The pairing is asked again right before a request leaves: held here, so the look runs in the gap.
  const pairing = Promise.withResolvers<void>();
  t.deps.pairingNow = async () => { await pairing.promise; return { phone: true }; };
  t.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>(() => undefined));
  const creating = t.proposed();
  await entered.promise;
  const looking = t.proposals.look(WALLET);
  await t.flush();
  presence.resolve('idle');
  const id = await creating;
  await t.flush();
  // A read in the gap: the request is the phone's, so nothing opens on this computer for it.
  expect((await t.list()).proposals[0]).toMatchObject({ id, phoneOnly: true });
  expect(t.notify).not.toHaveBeenCalled();
  pairing.resolve();
  await looking;
  await t.flush();
  expect((await t.list()).proposals[0]).toMatchObject({ id, phone: 'waiting', phoneOnly: true });
  expect(t.notify).not.toHaveBeenCalled();
  expect(t.phoneRequest).toHaveBeenCalledTimes(1);
});

describe('the phone is asked for as long as the request is open', () => {
  /** What the first request to the phone was told about how long it lives. */
  const lifeOf = (t: Awaited<ReturnType<typeof setup>>) => (t.phoneRequest.mock.calls[0] as unknown[])[3] as { until: number; signal: AbortSignal };
  const onPhoneOnly = async () => {
    const t = await setup();
    Object.assign(t.state, { route: true, marked: true, presence: 'idle' });
    let cbor = '';
    let answer: (a: PhoneAnswer) => void = () => undefined;
    t.phoneRequest.mockImplementationOnce((txCbor: string) => {
      cbor = txCbor;
      return new Promise<PhoneAnswer>((resolve) => { answer = resolve; });
    });
    const id = await t.proposed();
    await t.flush();
    return { t, id, cbor: () => cbor, answer: (a: PhoneAnswer) => answer(a) };
  };

  // The owner may pick the phone up minutes after its notification: the request to it ends with
  // the request itself, not with a short wait for the phone to wake.
  it('gives the request to the phone until the moment the request itself runs out', async () => {
    const { t } = await onPhoneOnly();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(lifeOf(t)).toMatchObject({ until: T0 + AGENT_PROPOSAL_TTL_MS });
  });

  it('brings a request that asked only on the phone up here too after a while, and still takes the phone\'s answer', async () => {
    const { t, id, cbor, answer } = await onPhoneOnly();
    expect(t.notify).not.toHaveBeenCalled();
    await t.tick(AGENT_PROPOSAL_PHONE_PATIENCE_MS - 1);
    expect(t.notify).not.toHaveBeenCalled();
    await t.tick(1);
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(t.notify).toHaveBeenCalledWith(id);
    // It still waits for the phone, and a page may now bring it up by itself.
    const [shown] = (await t.list()).proposals;
    expect(shown).toMatchObject({ id, state: 'awaiting', phone: 'waiting' });
    expect(shown).not.toHaveProperty('phoneOnly');
    // The owner picks the phone up after all: its approval is the one that is used.
    answer({ decision: 'approved', witnessSetCbor: await t.witness(cbor(), true) });
    await t.flush();
    expect(t.submit).toHaveBeenCalledTimes(1);
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
    expect(t.notify).toHaveBeenCalledTimes(1);
  });

  it('opens nothing here for a request the phone answered in time', async () => {
    const { t, id, cbor, answer } = await onPhoneOnly();
    answer({ decision: 'approved', witnessSetCbor: await t.witness(cbor(), true) });
    await t.flush();
    expect(await t.status(id)).toMatchObject({ status: 'submitted' });
    await t.tick(AGENT_PROPOSAL_PHONE_PATIENCE_MS);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('opens nothing here while the approval route is switched off meanwhile', async () => {
    const { t } = await onPhoneOnly();
    t.state.flag = false;
    await t.tick(AGENT_PROPOSAL_PHONE_PATIENCE_MS);
    expect(t.notify).not.toHaveBeenCalled();
  });

  // Left out for the phone, a request that was answered here would still be handed to a phone
  // that connects minutes later: a payment to approve that is already decided.
  it('calls the request back from the phone once it no longer waits', async () => {
    const refused = await onPhoneOnly();
    expect(lifeOf(refused.t).signal.aborted).toBe(false);
    await owner(refused.t, { action: 'reject', proposalId: refused.id });
    expect(lifeOf(refused.t).signal.aborted).toBe(true);

    // Approved on this computer while the phone still had it.
    const approved = await onPhoneOnly();
    await owner(approved.t, { action: 'approve', proposalId: approved.id, reviewId: await approved.t.reviewOf(approved.id), password: 'correct' });
    expect(lifeOf(approved.t).signal.aborted).toBe(true);

    // The wallet was locked: every waiting request is over.
    const locked = await onPhoneOnly();
    await locked.t.proposals.cancelAll();
    expect(lifeOf(locked.t).signal.aborted).toBe(true);

    // Run out unanswered.
    const late = await onPhoneOnly();
    late.t.state.now += AGENT_PROPOSAL_TTL_MS;
    await late.t.list();
    expect(lifeOf(late.t).signal.aborted).toBe(true);
  });

  // Gero is already open on a request its owner sent to the phone from there.
  it('opens no second window for a request the owner sent to the phone from Gero', async () => {
    const t = await setup();
    t.phoneRequest.mockImplementationOnce(() => new Promise<PhoneAnswer>(() => undefined));
    const id = await t.proposed();
    expect(t.notify).toHaveBeenCalledTimes(1);
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(lifeOf(t)).toMatchObject({ until: T0 + AGENT_PROPOSAL_TTL_MS });
    await t.tick(AGENT_PROPOSAL_PHONE_PATIENCE_MS);
    expect(t.notify).toHaveBeenCalledTimes(1);
  });
});
