import { describe, expect, it, vi } from 'vitest';
import { Cardano, Serialization } from '@cardano-sdk/core';
import { HexBlob } from '@cardano-sdk/util';
import * as ed25519 from '@noble/ed25519';
import { blake2bHex } from 'blakejs';
import { AGENT_PROPOSAL_APPROVED_WAIT_MS, AGENT_PROPOSAL_COOLDOWN_MS, AGENT_PROPOSAL_TTL_MS, AGENT_PROPOSAL_VALIDITY_MS } from './config';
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
  const state = { now: T0, flag: true, allowed: true, phone: true, marked: false, name: 'Claude Desktop', through: null as number | null, wallet: { ...WALLET, networkId: 0, supported: true, password: true, syncing: false } as ReturnType<ProposalDeps['wallet']>, ids: 0, confirmed: new Set<string>() };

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
  const deps: ProposalDeps = {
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
    phone: { available: () => true, rule: async () => 'not_required', origin, request: phoneRequest, ...options.phone },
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
  return { proposals, propose, proposed, list, status, reviewOf, state, kv, build, sign, submit, notify, phoneRequest, origin, own, cborFor, flush, witness };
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
      t.state.wallet = { ...WALLET, networkId: 0, supported: true, password: true, syncing: false };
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

  it('keeps one open proposal per pairing, and makes it wait after a refusal or no answer', async () => {
    const t = await setup();
    const first = await t.proposed();
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_PENDING' });
    // Another pairing of the same wallet is not held by it.
    expect((await t.propose(undefined, other(1))).ok).toBe(true);

    await owner(t, { action: 'reject', proposalId: first });
    expect(await t.status(first)).toMatchObject({ status: 'rejected' });
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    t.state.now += AGENT_PROPOSAL_COOLDOWN_MS;
    const second = await t.proposed();

    // Nobody answers: it expires, and the pairing waits again, counted from the expiry.
    t.state.now += AGENT_PROPOSAL_TTL_MS;
    expect(await t.status(second)).toMatchObject({ status: 'expired' });
    expect(await t.propose()).toEqual({ ok: false, code: 'PROPOSAL_COOLDOWN' });
    t.state.now += AGENT_PROPOSAL_COOLDOWN_MS;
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

describe('a phone that shows the request in full (the approval route)', () => {
  const ALLOWED = { ...PAIRING, phone: true };

  it('without it, an address the owner did not list opens Gero, and a request they start there goes out plain', async () => {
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

  it('with it, an address the assistant chose goes straight to the phone, saying who asked', async () => {
    const t = await setup();
    t.state.marked = true;
    const id = await t.proposed(undefined, ALLOWED);
    await t.flush();
    expect(t.notify).not.toHaveBeenCalled();
    expect(t.phoneRequest).toHaveBeenCalledTimes(1);
    expect(t.phoneRequest.mock.calls[0][1]).toEqual({ kind: 'agent', name: 'Claude Desktop', requestId: id });
    // The mark was asked for this pairing and this request.
    expect(t.origin).toHaveBeenLastCalledWith(ALLOWED.id, id);
    expect(await t.status(id, ALLOWED)).toMatchObject({ status: 'submitted' });
  });

  it('with it, a request for a listed address and one the owner starts in Gero say who asked too', async () => {
    const listed = await setup();
    listed.state.marked = true;
    await owner(listed, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [RECIPIENT] } });
    const first = await listed.proposed(undefined, ALLOWED);
    await listed.flush();
    expect(listed.phoneRequest.mock.calls[0][1]).toEqual({ kind: 'agent', name: 'Claude Desktop', requestId: first });

    // No phone permission: the request waits in Gero, and "Approve on my phone" there is marked.
    const started = await setup();
    started.state.marked = true;
    const id = await started.proposed();
    await started.flush();
    expect(started.phoneRequest).not.toHaveBeenCalled();
    expect(started.notify.mock.calls).toEqual([[id]]);
    await owner(started, { action: 'phone', proposalId: id, reviewId: await started.reviewOf(id) });
    await started.flush();
    expect(started.phoneRequest.mock.calls[0][1]).toEqual({ kind: 'agent', name: 'Claude Desktop', requestId: id });
  });

  it('still needs the phone permission and a phone to ask: without either the request opens in Gero', async () => {
    const noPermission = await setup();
    noPermission.state.marked = true;
    await noPermission.proposed();
    await noPermission.flush();
    expect(noPermission.phoneRequest).not.toHaveBeenCalled();
    expect(noPermission.notify).toHaveBeenCalledTimes(1);

    const noPhone = await setup({ phone: { available: () => false } });
    noPhone.state.marked = true;
    await noPhone.proposed(undefined, ALLOWED);
    await noPhone.flush();
    expect(noPhone.phoneRequest).not.toHaveBeenCalled();
    expect(noPhone.notify).toHaveBeenCalledTimes(1);
  });

  it('opens Gero instead when the phone can no longer be told who asked by the time the request would leave', async () => {
    const t = await setup();
    t.state.marked = true;
    // Marked when the payment was built; not any more when the request is about to leave.
    t.origin.mockImplementationOnce(async (_pairingId, proposalId) => ({ kind: 'agent' as const, name: 'Claude Desktop', requestId: proposalId }))
      .mockImplementationOnce(async () => null);
    const id = await t.proposed(undefined, ALLOWED);
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify.mock.calls).toEqual([[id]]);
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'awaiting' });
    expect((await t.list()).proposals[0]).not.toHaveProperty('phone');
  });

  it('a listed address still goes straight to the phone, plain, when it cannot be told who asked', async () => {
    const t = await setup();
    await owner(t, { action: 'limits', limits: { perPayment: null, perDay: null, recipients: [RECIPIENT] } });
    await t.proposed(undefined, ALLOWED);
    await t.flush();
    expect(t.notify).not.toHaveBeenCalled();
    expect(t.phoneRequest.mock.calls[0][1]).toBeNull();
  });

  it('a reader of the mark that fails marks nothing: Gero opens, and a request started there goes out plain', async () => {
    const t = await setup({ phone: { origin: async () => { throw new Error('store closed'); } } });
    const id = await t.proposed(undefined, ALLOWED);
    await t.flush();
    expect(t.phoneRequest).not.toHaveBeenCalled();
    expect(t.notify.mock.calls).toEqual([[id]]);
    await owner(t, { action: 'phone', proposalId: id, reviewId: await t.reviewOf(id) });
    await t.flush();
    expect(t.phoneRequest.mock.calls[0][1]).toBeNull();
  });

  it('opens Gero after all when the marked request brought no usable answer (a phone that said yes and cannot)', async () => {
    const t = await setup();
    t.state.marked = true;
    t.phoneRequest.mockResolvedValueOnce({ decision: 'rejected', reason: 'expired' });
    const id = await t.proposed(undefined, ALLOWED);
    await t.flush();
    expect(t.notify.mock.calls).toEqual([[id]]);
    expect((await t.list()).proposals[0]).toMatchObject({ state: 'awaiting', phone: 'no_answer' });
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
