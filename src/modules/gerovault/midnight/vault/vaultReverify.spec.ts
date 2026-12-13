// Verifying a vault again after an applied change: what differs between the configuration this
// device verified and the chain, a new owner's key card, and the write. The gate itself stays
// closed (`CONFIG_CHANGED`) until the write has run.
import { describe, expect, it, vi } from 'vitest';
import {
  deriveGuardianKeys,
  deriveOwnerKeys,
  guardianKeyCard,
  keyCardToBech32,
  keyCardToJson,
  ownerKeyCard,
  verificationNumber,
} from '@/shared/gerovault/midnight/keys';
import type { MidnightVaultChainState, MidnightVaultRecord, MidnightVaultReverification, MidnightVaultStore } from '../contracts';
import {
  GUARDIANS,
  NOW,
  OUTSIDER,
  OWNERS,
  SEED,
  address,
  agreedPin,
  agreedSet,
  approvalKeyOf,
  commitmentOf,
  deployedKeys,
  emptyPolicy,
  ownerSet,
  readyRecord,
  readyState,
  recoveryConfig,
} from './__fixtures__/vaultView';
import { midnightVaultView } from './vaultReadModel';
import {
  MIDNIGHT_CONFIG_DIFFERENCE_KINDS,
  MidnightReverifyError,
  applyMidnightReverification,
  checkNewOwnerCard,
  midnightReverifyModel,
  type MidnightConfigDifference,
  type MidnightReverifyRequest,
} from './vaultReverify';

const upgradeKeys = (owners: readonly (typeof OWNERS)[number][]) => owners.map(owner => owner.upgrade.publicKey as string);
const keysOf = (owner: (typeof OWNERS)[number]) => ({ approvalKey: approvalKeyOf(owner), upgradeKey: owner.upgrade.publicKey as string });
const NEWCOMER = deriveOwnerKeys(SEED, 'preprod', 41);

/** The chain after an applied owner change: the new owners, and the committee handed over to them. */
function ownersState(owners: readonly (typeof OWNERS)[number][], threshold: number, ledger: Parameters<typeof readyState>[0] = {}): MidnightVaultChainState {
  return readyState({ ...ownerSet(owners, threshold), ...ledger }, { committee: { keys: upgradeKeys(owners), threshold, counter: '2', check: 'owners' } });
}

const model = (state: MidnightVaultChainState | null, record: MidnightVaultRecord = readyRecord()) => midnightReverifyModel({ record, state, now: NOW });

function changed(state: MidnightVaultChainState | null, record?: MidnightVaultRecord) {
  const result = model(state, record);
  if (result.status !== 'changed') throw new Error(`expected a changed configuration, got ${result.status}${result.status === 'unavailable' ? ` ${result.reason}` : ''}`);
  return result;
}

const kinds = (state: MidnightVaultChainState, record?: MidnightVaultRecord) => changed(state, record).differences.map(difference => difference.kind);
const one = <K extends MidnightConfigDifference['kind']>(state: MidnightVaultChainState, kind: K, record?: MidnightVaultRecord) => {
  const found = changed(state, record).differences.filter((difference): difference is Extract<MidnightConfigDifference, { kind: K }> => difference.kind === kind);
  expect(found).toHaveLength(1);
  return found[0];
};

describe('what differs between the verified configuration and the chain', () => {
  it('is nothing when the chain is what this device verified', () => {
    expect(model(readyState())).toEqual({ status: 'unchanged' });
  });

  it('an owner added and an owner removed, each with both its keys', () => {
    const state = ownersState([OWNERS[0], OWNERS[1], OUTSIDER], 2);
    const record = readyRecord({ participants: { ...readyRecord().participants, owners: [...OWNERS.map((owner, i) => ({ ...keysOf(owner), label: `Owner ${i + 1}` })), null, null] } });
    const result = changed(state, record);
    expect(result.differences).toEqual([
      { id: `owner-added:${approvalKeyOf(OUTSIDER)}:${OUTSIDER.upgrade.publicKey}`, kind: 'owner-added', slot: 2, ...keysOf(OUTSIDER), storedCard: false },
      { id: `owner-removed:${approvalKeyOf(OWNERS[2])}:${OWNERS[2].upgrade.publicKey}`, kind: 'owner-removed', ...keysOf(OWNERS[2]), label: 'Owner 3' },
    ]);
    expect(result.addedOwners).toEqual([result.differences[0]]);
    expect(result.from).toEqual({ digest: agreedPin().digest });
    // The pin and the number are those of the set on chain, as the co-owners now read it out.
    const onChain = agreedSet({ owners: [OWNERS[0], OWNERS[1], OUTSIDER].map(owner => ({ approvalKey: owner.approval.publicKey, upgradeKey: owner.upgrade.publicKey })) });
    expect(result.to.pin).toEqual(agreedPin({ owners: onChain.owners }));
    expect(result.to.number).toEqual(verificationNumber(onChain));
    expect(result.to.number).not.toEqual(verificationNumber(agreedSet()));
  });

  it('an owner whose upgrade key alone changed left and joined: it needs its card again', () => {
    const rekeyed = { ...OWNERS[2], upgrade: OUTSIDER.upgrade };
    const state = ownersState([OWNERS[0], OWNERS[1], rekeyed], 2);
    expect(kinds(state)).toEqual(['owner-added', 'owner-removed']);
    expect(one(state, 'owner-added')).toMatchObject({ approvalKey: approvalKeyOf(OWNERS[2]), upgradeKey: OUTSIDER.upgrade.publicKey });
  });

  it('the approval threshold, the waiting time, and the same owners in another order', () => {
    expect(changed(ownersState(OWNERS, 3)).differences).toEqual([{ id: 'threshold', kind: 'threshold', from: 2, to: 3 }]);
    expect(changed(readyState({ changeDelay: 120 })).differences).toEqual([{ id: 'change-delay', kind: 'change-delay', from: 60, to: 120 }]);
    expect(changed(ownersState([OWNERS[1], OWNERS[0], OWNERS[2]], 2)).differences).toEqual([{ id: 'owner-order', kind: 'owner-order' }]);
  });

  it('the allowed-recipients list: turned on, an entry added, removed, its scope changed, reordered', () => {
    const entry = (fill: number, scope: 'any' | 'quorumOnly') => ({ recipient: address(fill), scope });
    const policy = (enabled: boolean, ...entries: ReturnType<typeof entry>[]) => ({ ...emptyPolicy(), whitelistEnabled: enabled, whitelist: [...entries, ...Array.from({ length: 8 - entries.length }, () => null)] });
    expect(changed(readyState({ policy: policy(true, entry(0x33, 'any')) })).differences).toEqual([
      { id: 'whitelist-enabled', kind: 'whitelist-enabled', to: true },
      { id: `whitelist-added:${'33'.repeat(32)}`, kind: 'whitelist-added', recipient: address(0x33), scope: 'any' },
    ]);
    const verified = readyRecord({ agreedConfig: agreedPin({ whitelistEnabled: true, whitelist: [{ recipient: '33'.repeat(32), scope: 'any' }, { recipient: '44'.repeat(32), scope: 'quorumOnly' }] }) });
    expect(model(readyState({ policy: policy(true, entry(0x33, 'any'), entry(0x44, 'quorumOnly')) }), verified)).toEqual({ status: 'unchanged' });
    expect(changed(readyState({ policy: policy(true, entry(0x33, 'quorumOnly')) }), verified).differences).toEqual([
      { id: `whitelist-removed:${'44'.repeat(32)}`, kind: 'whitelist-removed', recipient: address(0x44), scope: 'quorumOnly' },
      { id: `whitelist-scope:${'33'.repeat(32)}`, kind: 'whitelist-scope', recipient: address(0x33), from: 'any', to: 'quorumOnly' },
    ]);
    expect(kinds(readyState({ policy: policy(true, entry(0x44, 'quorumOnly'), entry(0x33, 'any')) }), verified)).toEqual(['whitelist-order']);
    expect(kinds(readyState({ policy: policy(false, entry(0x33, 'any'), entry(0x44, 'quorumOnly')) }), verified)).toEqual(['whitelist-enabled']);
  });

  it('a delegate change alone is no difference: delegates are not in the verified set', () => {
    const delegates = [{ key: approvalKeyOf(OUTSIDER), cap: '10', period: 600 }, null];
    expect(model(readyState({ policy: { ...emptyPolicy(), delegates } }))).toEqual({ status: 'unchanged' });
  });

  it('guardians as counts only, never a commitment, with the recovery settings', () => {
    const joined = deriveGuardianKeys(SEED, 'preprod', 44);
    const state = readyState({ recovery: { ...recoveryConfig([GUARDIANS[0], GUARDIANS[1], joined], 3), recoveryDelay: 90 } });
    const result = changed(state);
    expect(result.differences).toEqual([
      { id: 'guardians', kind: 'guardians', added: 1, removed: 1, total: 3 },
      { id: 'guardian-threshold', kind: 'guardian-threshold', from: 2, to: 3 },
      { id: 'recovery-delay', kind: 'recovery-delay', from: 60, to: 90 },
    ]);
    const text = JSON.stringify(result.differences);
    for (const guardian of [...GUARDIANS, joined]) expect(text).not.toContain(commitmentOf(guardian));
    expect(result.addedOwners).toEqual([]);

    expect(kinds(readyState({ recovery: recoveryConfig([GUARDIANS[1], GUARDIANS[0], GUARDIANS[2]], 2) }))).toEqual(['guardian-order']);
    expect(changed(readyState({ recovery: { ...recoveryConfig(), cooldown: 240, expiryWindow: 1200 } })).differences).toEqual([
      { id: 'cooldown', kind: 'cooldown', from: 120, to: 240 },
      { id: 'expiry-window', kind: 'expiry-window', from: 600, to: 1200 },
    ]);
    expect(changed(readyState({ recovery: { guardians: [null, null, null, null, null], threshold: 0, recoveryDelay: 60, cooldown: 120, expiryWindow: 600 } })).differences).toEqual([
      { id: 'guardians', kind: 'guardians', added: 0, removed: 3, total: 0 },
      { id: 'guardian-threshold', kind: 'guardian-threshold', from: 2, to: 0 },
    ]);
  });

  it('lists every difference at once, in the fixed order, each with its own id, frozen', () => {
    const state = ownersState([OWNERS[0], OUTSIDER, NEWCOMER], 3, { changeDelay: 120, recovery: { ...recoveryConfig([GUARDIANS[0]], 1), cooldown: 240 } });
    const result = changed(state);
    const found = result.differences.map(difference => difference.kind);
    expect(found).toEqual(['owner-added', 'owner-added', 'owner-removed', 'owner-removed', 'threshold', 'change-delay', 'guardians', 'guardian-threshold', 'cooldown']);
    expect(found.map(kind => MIDNIGHT_CONFIG_DIFFERENCE_KINDS.indexOf(kind))).toEqual([...found.map(kind => MIDNIGHT_CONFIG_DIFFERENCE_KINDS.indexOf(kind))].sort((a, b) => a - b));
    expect(new Set(result.differences.map(difference => difference.id)).size).toBe(result.differences.length);
    expect(result.addedOwners.map(owner => owner.approvalKey)).toEqual([approvalKeyOf(OUTSIDER), approvalKeyOf(NEWCOMER)]);
    expect(Object.isFrozen(result) && Object.isFrozen(result.differences) && Object.isFrozen(result.differences[0])).toBe(true);
    expect(model(state)).toEqual(result);
  });

  it('is exactly the gate\'s CONFIG_CHANGED: one never says changed where the other does not', () => {
    for (const state of [readyState(), ownersState(OWNERS, 3), readyState({ changeDelay: 120 }), ownersState([OWNERS[0], OWNERS[1], OUTSIDER], 2)]) {
      const gate = midnightVaultView({ record: readyRecord(), state, now: NOW }).funding.reasons.includes('CONFIG_CHANGED');
      expect(model(state).status).toBe(gate ? 'changed' : 'unchanged');
    }
  });

  it('knows a card the record already holds for an added owner', () => {
    const card = keyCardToJson(ownerKeyCard(OUTSIDER));
    const state = ownersState([OWNERS[0], OWNERS[1], OUTSIDER], 2);
    const holding = (text: string) => readyRecord({ participants: { ...readyRecord().participants, owners: [keysOf(OWNERS[0]), keysOf(OWNERS[1]), { ...keysOf(OUTSIDER), card: text }, null, null] } });
    expect(one(state, 'owner-added', holding(card)).storedCard).toBe(true);
    expect(one(state, 'owner-added', holding(keyCardToJson(ownerKeyCard(NEWCOMER)))).storedCard).toBe(false);
    expect(one(state, 'owner-added', holding('not a card')).storedCard).toBe(false);
  });
});

describe('when the re-verification is not offered', () => {
  const state = ownersState(OWNERS, 3);

  it.each([
    ['NOT_ACCEPTED', readyRecord({ status: 'candidate', acceptedAt: null }), state],
    ['NOT_VERIFIED', readyRecord({ agreedConfig: null }), state],
    ['BUILD_UNKNOWN', readyRecord({ build: 'gvmn-test-0000000000000000' }), state],
    ['STATE_UNAVAILABLE', readyRecord(), null],
    ['STATE_UNAVAILABLE', readyRecord(), readyState(null)],
    ['STATE_UNAVAILABLE', readyRecord(), readyState({}, { contractAddress: '33'.repeat(32) })],
    ['CONTRACT_UNCHECKED', readyRecord(), readyState({ ...ownerSet(OWNERS, 3) }, { verifierKeys: { ...deployedKeys(), execute: '00'.repeat(32) } })],
    ['CONTRACT_UNCHECKED', readyRecord(), readyState({ ...ownerSet(OWNERS, 3) }, { operations: 'unknown-build' })],
    ['AGREED_UNREADABLE', readyRecord({ agreedConfig: { cbor: 'a1616101', digest: agreedPin().digest } }), state],
    ['AGREED_UNREADABLE', readyRecord({ agreedConfig: { cbor: agreedPin().cbor, digest: '00'.repeat(32) } }), state],
    ['OTHER_BUILD', readyRecord({ agreedConfig: agreedPin({ buildHash: 'ab'.repeat(32) }) }), state],
  ] as const)('%s', (reason, record, read) => {
    expect(model(read, record)).toEqual({ status: 'unavailable', reason });
  });

  it('CHAIN_UNREADABLE: a state no verification set can hold', () => {
    const owners = readyState().ledger!.owners.map((owner, i) => (i === 0 && owner ? { ...owner, approvalKey: 'ff'.repeat(64) } : owner));
    expect(model(readyState({ owners }))).toEqual({ status: 'unavailable', reason: 'CHAIN_UNREADABLE' });
  });

  it('refuses a now that is not unix seconds', () => {
    expect(() => midnightReverifyModel({ record: readyRecord(), state, now: -1 })).toThrow(TypeError);
  });
});

describe('a new owner\'s key card', () => {
  const owner = keysOf(OUTSIDER);
  const card = ownerKeyCard(OUTSIDER, { label: 'Dana' });

  it('is taken as JSON or bech32m, with the white space around it dropped, and gives the label it claims', () => {
    expect(checkNewOwnerCard(keyCardToJson(card), 'preprod', owner)).toEqual({ ok: true, card: keyCardToJson(card).trim(), label: 'Dana' });
    expect(checkNewOwnerCard(`  ${keyCardToBech32(card)}\n`, 'preprod', owner)).toEqual({ ok: true, card: keyCardToBech32(card), label: 'Dana' });
    const unlabelled = keyCardToBech32(ownerKeyCard(OUTSIDER));
    expect(checkNewOwnerCard(unlabelled, 'preprod', owner)).toEqual({ ok: true, card: unlabelled });
  });

  it('is refused when it is another owner\'s, however valid', () => {
    expect(checkNewOwnerCard(keyCardToJson(ownerKeyCard(NEWCOMER)), 'preprod', owner)).toEqual({ ok: false, problem: 'OTHER_OWNER' });
    // The right approval key with another upgrade key is another owner too.
    expect(checkNewOwnerCard(keyCardToJson(card), 'preprod', { ...owner, upgradeKey: NEWCOMER.upgrade.publicKey })).toEqual({ ok: false, problem: 'OTHER_OWNER' });
    expect(checkNewOwnerCard(keyCardToJson(card), 'preprod', { ...owner, approvalKey: approvalKeyOf(NEWCOMER) })).toEqual({ ok: false, problem: 'OTHER_OWNER' });
  });

  it('is refused when it does not read, is for another network, or is not an owner\'s', () => {
    expect(checkNewOwnerCard('', 'preprod', owner)).toEqual({ ok: false, problem: 'EMPTY' });
    expect(checkNewOwnerCard('  \n', 'preprod', owner)).toEqual({ ok: false, problem: 'EMPTY' });
    expect(checkNewOwnerCard(undefined, 'preprod', owner)).toEqual({ ok: false, problem: 'EMPTY' });
    expect(checkNewOwnerCard('{"type":"nothing"}', 'preprod', owner)).toEqual({ ok: false, problem: 'UNREADABLE' });
    expect(checkNewOwnerCard(keyCardToJson(card), 'preview', owner)).toEqual({ ok: false, problem: 'WRONG_NETWORK' });
    expect(checkNewOwnerCard(keyCardToJson(guardianKeyCard(GUARDIANS[0])), 'preprod', owner)).toEqual({ ok: false, problem: 'WRONG_ROLE' });
    // A card with the owner's keys and a signature that is not theirs proves nothing.
    const forged = JSON.parse(keyCardToJson(card)) as { signatures: { upgrade: string } };
    forged.signatures.upgrade = (JSON.parse(keyCardToJson(ownerKeyCard(NEWCOMER))) as { signatures: { upgrade: string } }).signatures.upgrade;
    expect(checkNewOwnerCard(JSON.stringify(forged), 'preprod', owner)).toEqual({ ok: false, problem: 'UNREADABLE' });
  });
});

describe('writing the re-verification', () => {
  const WALLET = 3;
  const state = ownersState([OWNERS[0], OWNERS[1], OUTSIDER], 2);
  const card = keyCardToJson(ownerKeyCard(OUTSIDER, { label: 'Dana' })).trim();
  const start = readyRecord({
    participants: {
      owners: [...OWNERS.map((owner, i) => ({ ...keysOf(owner), label: `Owner ${i + 1}` })), null, null],
      guardians: [{ commitment: commitmentOf(GUARDIANS[0]), label: 'Gran' }, { commitment: commitmentOf(GUARDIANS[1]) }, { commitment: commitmentOf(GUARDIANS[2]) }, null, null],
      delegates: [null, null],
    },
    verifications: [{ approvalKey: approvalKeyOf(OWNERS[1]), method: 'qr', verificationDigest: agreedPin().digest, at: NOW - 1000 }],
  });

  function fakeStore(record: MidnightVaultRecord | undefined = start) {
    const written: MidnightVaultReverification[] = [];
    const store: Pick<MidnightVaultStore, 'get' | 'reverify'> = {
      get: vi.fn(async () => record),
      reverify: vi.fn(async (_wallet: number, _vault: string, input: MidnightVaultReverification) => {
        written.push(input);
        return { ...record!, agreedConfig: input.agreedConfig, participants: input.participants, verifications: input.verifications };
      }),
    };
    return { store, written };
  }

  function request(overrides: Partial<MidnightReverifyRequest> = {}, record: MidnightVaultRecord | undefined = start) {
    const { store, written } = fakeStore(record);
    // What the screen showed, over the record as it was when the user began.
    const shown = changed(state, start);
    const full: MidnightReverifyRequest = {
      store,
      walletId: WALLET,
      vaultId: start.vaultId,
      state,
      expected: shown.to.pin.digest,
      confirmed: shown.differences.map(difference => difference.id),
      cards: { [approvalKeyOf(OUTSIDER)]: card },
      compared: [approvalKeyOf(OUTSIDER)],
      now: NOW,
      ...overrides,
    };
    return { full, written, store, shown };
  }

  async function refused(overrides: Partial<MidnightReverifyRequest>, record?: MidnightVaultRecord) {
    const { full, written } = request(overrides, record);
    const error = await applyMidnightReverification(full).catch(e => e);
    expect(error).toBeInstanceOf(MidnightReverifyError);
    expect(written).toEqual([]);
    return error as MidnightReverifyError;
  }

  it('writes the configuration on chain, the participants as the chain lists them, and a record for the new owner', async () => {
    const { full, written, store, shown } = request();
    const after = await applyMidnightReverification(full);
    expect(store.reverify).toHaveBeenCalledWith(WALLET, start.vaultId, written[0]);
    expect(written).toEqual([{
      from: agreedPin().digest,
      agreedConfig: shown.to.pin,
      participants: {
        // Those who stay keep their labels; the new owner comes with its card and the label it claims.
        owners: [{ ...keysOf(OWNERS[0]), label: 'Owner 1' }, { ...keysOf(OWNERS[1]), label: 'Owner 2' }, { ...keysOf(OUTSIDER), label: 'Dana', card }, null, null],
        guardians: start.participants.guardians,
        delegates: [null, null],
      },
      // The old configuration's records go with it; the new owner's is of the new configuration.
      verifications: [{ approvalKey: approvalKeyOf(OUTSIDER), method: 'number', verificationDigest: shown.to.pin.digest, at: NOW }],
    }]);
    expect(after.agreedConfig).toEqual(shown.to.pin);
    // The gate's CONFIG_CHANGED is gone only now.
    expect(midnightVaultView({ record: start, state, now: NOW }).funding.reasons).toEqual(['CONFIG_CHANGED']);
    expect(midnightVaultView({ record: after, state, now: NOW }).funding).toEqual({ open: true, reasons: [], blocks: [] });
  });

  it('writes a change that adds no owner once every difference is confirmed', async () => {
    const threshold = ownersState(OWNERS, 3);
    const shown = changed(threshold, start);
    const { store, written } = fakeStore();
    await applyMidnightReverification({ store, walletId: WALLET, vaultId: start.vaultId, state: threshold, expected: shown.to.pin.digest, confirmed: ['threshold'], cards: {}, compared: [], now: NOW });
    expect(written[0].verifications).toEqual([]);
    expect(written[0].participants.owners).toEqual(start.participants.owners);
    expect(written[0].agreedConfig).toEqual(shown.to.pin);
  });

  it('never accepts a new owner without its verified card', async () => {
    expect(await refused({ cards: {} })).toMatchObject({ code: 'OWNER_CARD', owner: approvalKeyOf(OUTSIDER), problem: 'EMPTY' });
    expect(await refused({ cards: { [approvalKeyOf(OUTSIDER)]: keyCardToJson(ownerKeyCard(NEWCOMER)) } })).toMatchObject({ code: 'OWNER_CARD', problem: 'OTHER_OWNER' });
    expect(await refused({ cards: { [approvalKeyOf(OUTSIDER)]: 'gvmn_nonsense' } })).toMatchObject({ code: 'OWNER_CARD', problem: 'UNREADABLE' });
    // A card under another owner's key is not this owner's card.
    expect(await refused({ cards: { [approvalKeyOf(OWNERS[0])]: card } })).toMatchObject({ code: 'OWNER_CARD', problem: 'EMPTY' });
  });

  it('never accepts a new owner the verification number was not compared with', async () => {
    expect(await refused({ compared: [] })).toMatchObject({ code: 'NOT_COMPARED', owner: approvalKeyOf(OUTSIDER) });
    expect(await refused({ compared: [approvalKeyOf(OWNERS[0])] })).toMatchObject({ code: 'NOT_COMPARED' });
  });

  it('takes a card the record already holds, and still needs the number compared', async () => {
    const holding = { ...start, participants: { ...start.participants, owners: [start.participants.owners[0], start.participants.owners[1], { ...keysOf(OUTSIDER), card }, null, null] } };
    const { full, written } = request({ cards: {} }, holding);
    await applyMidnightReverification(full);
    expect(written[0].participants.owners[2]).toEqual({ ...keysOf(OUTSIDER), label: 'Dana', card });
    expect(await refused({ cards: {}, compared: [] }, holding)).toMatchObject({ code: 'NOT_COMPARED' });
  });

  it('needs every difference confirmed, and no other', async () => {
    const { shown } = request();
    expect(await refused({ confirmed: [] })).toMatchObject({ code: 'NOT_CONFIRMED' });
    expect(await refused({ confirmed: [shown.differences[0].id] })).toMatchObject({ code: 'NOT_CONFIRMED' });
    expect(await refused({ confirmed: [...shown.differences.map(difference => difference.id), 'threshold'] })).toMatchObject({ code: 'NOT_CONFIRMED' });
    expect(await refused({ confirmed: shown.differences.map(() => 'threshold') })).toMatchObject({ code: 'NOT_CONFIRMED' });
  });

  it('refuses when the chain moved on after the user confirmed', async () => {
    const moved = ownersState([OWNERS[0], OWNERS[1], OUTSIDER], 3);
    expect(await refused({ state: moved })).toMatchObject({ code: 'STATE_MOVED' });
    expect(await refused({ expected: '00'.repeat(32) })).toMatchObject({ code: 'STATE_MOVED' });
  });

  it('refuses when there is nothing to verify again, from the stored record and not the screen\'s', async () => {
    expect(await refused({ state: readyState() })).toMatchObject({ code: 'UNAVAILABLE', reason: 'UNCHANGED' });
    expect(await refused({ state: null })).toMatchObject({ code: 'UNAVAILABLE', reason: 'STATE_UNAVAILABLE' });
    expect(await refused({}, { ...start, status: 'candidate', acceptedAt: null })).toMatchObject({ code: 'UNAVAILABLE', reason: 'NOT_ACCEPTED' });
    expect(await refused({}, { ...start, agreedConfig: null })).toMatchObject({ code: 'UNAVAILABLE', reason: 'NOT_VERIFIED' });
    const { store } = fakeStore();
    (store.get as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    await expect(applyMidnightReverification({ ...request().full, store })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(store.reverify).not.toHaveBeenCalled();
  });

  it('lets the store\'s own refusal through', async () => {
    const { full, store } = request();
    (store.reverify as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('STORE_UNAVAILABLE'));
    await expect(applyMidnightReverification(full)).rejects.toThrow('STORE_UNAVAILABLE');
  });
});
