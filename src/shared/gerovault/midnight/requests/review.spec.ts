// @vitest-environment node
// The review: a request file becomes either a complete review or every refusal found, judged on
// this device against the record and a fresh state read, as the contract would judge it.
import { sha256 } from '@noble/hashes/sha2.js';
import { describe, expect, it } from 'vitest';
import {
  MIDNIGHT_REQUEST_KIND_INFO,
  type MidnightMaintenanceBody,
  type MidnightRefusalCode,
  type MidnightRequestBodies,
  type MidnightRequestFile,
  type MidnightRequestKind,
  type MidnightReviewContext,
  type MidnightReviewResult,
} from '@/modules/gerovault/midnight/contracts';
import { guardianKeyCard, jubjubPointHex, keyCardToJson, requestCode, fieldElementFromHex, type FieldElement } from '@/shared/gerovault/midnight/keys';
import { createMidnightVaultRequests, MidnightRequestError } from './requests';
import { statementDigest } from './statement';
import type { MidnightDecodedMaintenance, MidnightMaintenanceSpec } from './maintenance';
import {
  CONTRACT, DELEGATE, GUARDIANS, NOW, OUTSIDER, OWNERS, PRODUCTION_BUILD, TEST_BUILD,
  address, approvalKeyOf, chainState, emptyPolicy, guardianKeyOf, hex, ownerApproval, ownerSet, recoveryConfig, reviewContext, vaultRecord,
} from './__fixtures__/vault';

/**
 * A stand-in for the ledger builder: one update per spec, the data it signs a function of the
 * contract, the counter and the body, as the ledger's `dataToSign` is. `faulty` replaces it for
 * one test, to show the review checks what a rebuilder hands back.
 */
const dataOf = (spec: Pick<MidnightMaintenanceSpec, 'contract' | 'counter' | 'body'>): Uint8Array => new TextEncoder().encode(JSON.stringify([spec.contract, spec.counter, spec.body]));
const built = (spec: MidnightMaintenanceSpec): MidnightDecodedMaintenance => ({ contract: spec.contract, counter: spec.counter, body: spec.body, dataToSign: dataOf(spec) });
let faulty: ((spec: MidnightMaintenanceSpec) => MidnightDecodedMaintenance | undefined) | undefined;
const rebuilt: MidnightMaintenanceSpec[] = [];
const requests = createMidnightVaultRequests({
  maintenance: {
    rebuild: async spec => {
      rebuilt.push(spec);
      return faulty ? faulty(spec) : built(spec);
    },
  },
});

async function withFaulty<T>(rebuild: NonNullable<typeof faulty>, run: () => Promise<T>): Promise<T> {
  faulty = rebuild;
  try {
    return await run();
  } finally {
    faulty = undefined;
  }
}

interface FileOptions {
  readonly nonce?: string;
  readonly expiry?: number;
  /** `propose-owners`: the committee counter the file names ('1' by default), null to leave it out. */
  readonly committeeCounter?: string | null;
  readonly build?: string;
}

/** A request file as a proposer would write it, its digest computed independently of the review. */
async function fileOf<K extends MidnightRequestKind>(kind: K, body: MidnightRequestBodies[K], options: FileOptions = {}): Promise<MidnightRequestFile<K>> {
  const info = MIDNIGHT_REQUEST_KIND_INFO[kind];
  const nonce = options.nonce ?? (info.nonce === 'recovery' ? '3' : info.nonce === 'committee' ? '1' : '7');
  const expiry = options.expiry ?? NOW + 3600;
  const digest = kind === 'maintenance'
    ? hex(sha256(dataOf({ contract: CONTRACT, counter: nonce, body: body as MidnightMaintenanceBody })))
    : await statementDigest(TEST_BUILD.buildId, { network: 'preprod', contract: CONTRACT, kind, nonce, expiry, body });
  return {
    type: 'gero-vault/v1|midnight-request',
    version: 1,
    network: 'preprod',
    contract: CONTRACT,
    build: options.build ?? TEST_BUILD.buildId,
    kind,
    signers: info.signers,
    nonce,
    expiry,
    body,
    digest,
    ...(kind === 'propose-owners' && options.committeeCounter !== null ? { maintenance: { counter: options.committeeCounter ?? '1' } } : {}),
    createdAt: NOW * 1000,
  } as MidnightRequestFile<K>;
}

/** A file with another body, its digest left as it was (for bodies the pure circuits cannot encode). */
const withBody = (file: MidnightRequestFile, body: unknown): unknown => ({ ...file, body });

const review = (file: unknown, context: MidnightReviewContext = reviewContext()): Promise<MidnightReviewResult> =>
  requests.reviewRequest(typeof file === 'string' ? file : JSON.stringify(file), context);

async function refusalsOf(file: unknown, context?: MidnightReviewContext): Promise<readonly MidnightRefusalCode[]> {
  const result = await review(file, context);
  if (result.ok === true) throw new Error('expected refusals');
  return result.refusals;
}

async function reviewed(file: unknown, context?: MidnightReviewContext) {
  const result = await review(file, context);
  if (result.ok === false) throw new Error(`refused: ${result.refusals.join(', ')}`);
  return result.review;
}

const payout = (amount = '1000', recipient = address(0x33)) => fileOf('payout', { recipient, amount });

describe('a payout', () => {
  it('reviews complete, with the state it was read from', async () => {
    const result = await reviewed(await payout());
    expect(result.content).toEqual({ kind: 'payout', recipient: address(0x33), amount: '1000', whitelisted: null });
    expect(result.build).toEqual({ buildId: TEST_BUILD.buildId, profile: 'test' });
    expect(result.nonce).toEqual({ kind: 'owner', value: '7' });
    expect(result.stateRead).toEqual({ source: 'indexer.preprod.test', blockHeight: 1234, at: (NOW - 10) * 1000 });
    expect(result.requestCode).toBeNull();
    expect(result.approvals).toBeNull();
    expect(result.warnings).toEqual(['TEST_DELAYS']);
  });

  it('counts the approvals this device holds for it', async () => {
    const file = await payout();
    const record = vaultRecord({ requests: [{ request: file, approvals: [ownerApproval(OWNERS[1], file.digest)], state: 'open', updatedAt: NOW * 1000 }] });
    expect((await reviewed(file, reviewContext({ record }))).approvals).toEqual({ collected: 1, threshold: 2 });
  });

  it('warns above the balance last read, and says whether the recipient is on the whitelist', async () => {
    const policy = { ...emptyPolicy(), whitelistEnabled: true, whitelist: [{ recipient: address(0x33), scope: 'quorumOnly' as const }, null, null, null, null, null, null, null] };
    const result = await reviewed(await payout('60000000'), reviewContext({ state: chainState({ policy }) }));
    expect(result.warnings).toEqual(['TEST_DELAYS', 'ABOVE_BALANCE']);
    expect(result.content).toMatchObject({ whitelisted: true });
  });

  it('warns when the payout goes to one of this wallet\'s own addresses, and only when the caller passes them', async () => {
    const file = await payout();
    expect((await reviewed(file)).warnings).toEqual(['TEST_DELAYS']);
    expect((await reviewed(file, reviewContext({ ownAddresses: [] }))).warnings).toEqual(['TEST_DELAYS']);
    expect((await reviewed(file, reviewContext({ ownAddresses: [address(0x44), address(0x55)] }))).warnings).toEqual(['TEST_DELAYS']);
    expect((await reviewed(file, reviewContext({ ownAddresses: [address(0x44), address(0x33)] }))).warnings).toEqual(['TEST_DELAYS', 'RECIPIENT_IS_OWN_ADDRESS']);
  });

  it('compares own addresses by the bytes they name, and ignores entries that are no address of the network', async () => {
    const file = await payout();
    const junk = [address(0x33, 'mainnet'), address(0x33).toUpperCase(), 'nonsense', 42 as never, null as never];
    expect((await reviewed(file, reviewContext({ ownAddresses: junk }))).warnings).toEqual(['TEST_DELAYS']);
    expect((await reviewed(file, reviewContext({ ownAddresses: [...junk, address(0x33)] }))).warnings).toEqual(['TEST_DELAYS', 'RECIPIENT_IS_OWN_ADDRESS']);
  });

  it('never warns that the recipient is an owner: the record holds owner keys, not addresses', async () => {
    const result = await reviewed(await payout('1000', address(0x33)), reviewContext({ ownAddresses: [address(0x77)] }));
    expect(result.warnings).not.toContain('RECIPIENT_IS_OWN_ADDRESS');
    expect(result.warnings).not.toContain('RECIPIENT_IS_OWNER');
  });

  it('refuses an upper-case recipient inside a file', async () => {
    const file = await payout();
    expect(await refusalsOf({ ...file, body: { ...file.body, recipient: address(0x33).toUpperCase() } })).toEqual(['RECIPIENT_INVALID']);
  });

  it('refuses an amount the contract refuses, and a recipient it cannot pay', async () => {
    expect(await refusalsOf(await payout('0'))).toEqual(['AMOUNT_INVALID']);
    const file = await payout();
    expect(await refusalsOf(withBody(file, { ...file.body, amount: (1n << 128n).toString() }))).toEqual(['AMOUNT_INVALID']);
    expect(await refusalsOf({ ...file, body: { ...file.body, recipient: address(0x33, 'mainnet') } })).toEqual(['RECIPIENT_INVALID']);
    const policy = { ...emptyPolicy(), whitelistEnabled: true };
    expect(await refusalsOf(file, reviewContext({ state: chainState({ policy }) }))).toEqual(['RECIPIENT_NOT_WHITELISTED']);
  });
});

describe('the file and the vault it names', () => {
  it('stops at a file it cannot read', async () => {
    expect(await refusalsOf('{')).toEqual(['FILE_MALFORMED']);
    expect(await refusalsOf({ ...(await payout()), type: 'other' })).toEqual(['WRONG_TYPE']);
  });

  it('refuses another network, another vault, a candidate, and a build it does not pin or allow', async () => {
    const file = await payout();
    expect(await refusalsOf({ ...file, contract: '33'.repeat(32) })).toEqual(expect.arrayContaining(['OTHER_VAULT', 'DIGEST_MISMATCH']));
    expect(await refusalsOf(file, reviewContext({ record: vaultRecord({ status: 'candidate' }) }))).toEqual(['VAULT_NOT_ACCEPTED']);
    expect(await refusalsOf({ ...file, build: 'gvmn-test-0000000000000000' })).toEqual(['UNKNOWN_BUILD']);
    expect(await refusalsOf({ ...file, build: PRODUCTION_BUILD.buildId })).toEqual(['BUILD_MISMATCH']);
    const onPreview = await refusalsOf({ ...file, network: 'preview' }, reviewContext({ record: vaultRecord({ network: 'preview' }), state: chainState({ network: 'preview' }, { network: 'preview' }) }));
    expect(onPreview).toEqual(expect.arrayContaining(['NETWORK_CLOSED', 'BUILD_NOT_ALLOWED']));
    expect(await refusalsOf({ ...file, network: 'preview' })).toEqual(expect.arrayContaining(['WRONG_NETWORK', 'NETWORK_CLOSED']));
  });

  it('refuses a request this seed does not sign', async () => {
    const record = vaultRecord({ self: [{ role: 'guardian', index: 4 }] });
    expect(await refusalsOf(await payout(), reviewContext({ record }))).toEqual(['NOT_A_SIGNER']);
  });

  it('refuses a digest that is not the statement of the body', async () => {
    const file = await payout();
    expect(await refusalsOf({ ...file, digest: '00'.repeat(32) })).toEqual(['DIGEST_MISMATCH']);
    expect(await refusalsOf({ ...file, expiry: file.expiry + 1 })).toEqual(['DIGEST_MISMATCH']);
  });

  it('reports every refusal it finds, never only the first', async () => {
    const file = await payout('0');
    const refusals = await refusalsOf({ ...file, digest: '00'.repeat(32) }, reviewContext({ record: vaultRecord({ status: 'candidate' }), state: null }));
    expect(refusals).toEqual(expect.arrayContaining(['VAULT_NOT_ACCEPTED', 'DIGEST_MISMATCH', 'STATE_UNAVAILABLE', 'AMOUNT_INVALID']));
  });
});

describe('the statement against the state', () => {
  it('refuses owners without a state read, or a read it cannot use', async () => {
    const file = await payout();
    expect(await refusalsOf(file, reviewContext({ state: null }))).toEqual(['STATE_UNAVAILABLE']);
    expect(await refusalsOf(file, reviewContext({ state: chainState(null) }))).toEqual(['STATE_UNAVAILABLE']);
    expect(await refusalsOf(file, reviewContext({ state: chainState({}, { contractAddress: '33'.repeat(32) }) }))).toEqual(['STATE_UNAVAILABLE']);
  });

  it('refuses a nonce behind or ahead of the chain', async () => {
    expect(await refusalsOf(await fileOf('payout', { recipient: address(1), amount: '1' }, { nonce: '6' }))).toEqual(['NONCE_STALE']);
    expect(await refusalsOf(await fileOf('payout', { recipient: address(1), amount: '1' }, { nonce: '8' }))).toEqual(['NONCE_AHEAD']);
  });

  it('refuses an expiry past, within the node margin, or beyond the kind bound', async () => {
    expect(await refusalsOf(await fileOf('payout', { recipient: address(1), amount: '1' }, { expiry: NOW - 1 }))).toEqual(['EXPIRED']);
    expect(await refusalsOf(await fileOf('payout', { recipient: address(1), amount: '1' }, { expiry: NOW + 30 }))).toEqual(['EXPIRED']);
    expect(await refusalsOf(await fileOf('payout', { recipient: address(1), amount: '1' }, { expiry: NOW + 7 * 86_400 + 1 }))).toEqual(['EXPIRY_TOO_FAR']);
    expect((await reviewed(await fileOf('payout', { recipient: address(1), amount: '1' }, { expiry: NOW + 7 * 86_400 }))).expiry).toBe(NOW + 7 * 86_400);
  });
});

describe('an owner change', () => {
  const NEW = [OWNERS[0], OWNERS[1], OUTSIDER];
  const handover = { inserts: [], removals: [], authority: { keys: NEW.map(o => o.upgrade.publicKey), threshold: 2 } };

  it('reviews with the committee the owners will hold, rebuilding the handover from the file', async () => {
    rebuilt.length = 0;
    const file = await fileOf('propose-owners', ownerSet(NEW, 2));
    expect(file.maintenance).toEqual({ counter: '1' });
    const result = await reviewed(file);
    expect(result.content).toEqual({
      kind: 'propose-owners',
      proposed: ownerSet(NEW, 2),
      current: ownerSet(OWNERS, 2),
      committee: { keys: NEW.map(o => o.upgrade.publicKey), threshold: 2 },
    });
    // Exactly the proposed owners' upgrade keys in slot order, at their threshold, at the file's counter.
    expect(rebuilt).toEqual([{ network: 'preprod', contract: CONTRACT, build: TEST_BUILD.buildId, counter: '1', body: handover }]);
  });

  it('refuses one without its committee counter, or at a counter the chain is not at', async () => {
    expect(await refusalsOf(await fileOf('propose-owners', ownerSet(NEW, 2), { committeeCounter: null }))).toEqual(['MAINTENANCE_MISSING']);
    expect(await refusalsOf(await fileOf('propose-owners', ownerSet(NEW, 2), { committeeCounter: '0' }))).toEqual(['NONCE_STALE']);
    expect(await refusalsOf(await fileOf('propose-owners', ownerSet(NEW, 2), { committeeCounter: '2' }))).toEqual(['NONCE_AHEAD']);
  });

  it('refuses one whose handover cannot be rebuilt, or rebuilds as another update', async () => {
    const file = await fileOf('propose-owners', ownerSet(NEW, 2));
    expect(await withFaulty(() => undefined, () => refusalsOf(file))).toEqual(['MAINTENANCE_MALFORMED']);
    expect(await withFaulty(spec => ({ ...built(spec), contract: '33'.repeat(32) }), () => refusalsOf(file))).toEqual(['MAINTENANCE_MISMATCH']);
    expect(await withFaulty(spec => ({ ...built(spec), counter: '2' }), () => refusalsOf(file))).toEqual(['MAINTENANCE_MISMATCH']);
    const otherCommittee = { ...handover, authority: { keys: [OUTSIDER.upgrade.publicKey], threshold: 1 } };
    expect(await withFaulty(spec => ({ ...built(spec), body: otherCommittee }), () => refusalsOf(file))).toEqual(['MAINTENANCE_MISMATCH']);
    expect(await withFaulty(() => { throw new Error('ledger'); }, () => refusalsOf(file))).toEqual(['MAINTENANCE_MALFORMED']);
  });

  it('refuses a file that still carries update bytes', async () => {
    const file = await fileOf('propose-owners', ownerSet(NEW, 2));
    expect(await refusalsOf({ ...file, maintenance: { update: 'abcd' } })).toEqual(['FILE_MALFORMED']);
    expect(await refusalsOf({ ...file, maintenance: { counter: '1', update: 'abcd' } })).toEqual(['FILE_MALFORMED']);
  });

  it('refuses an owner set the contract refuses', async () => {
    const body = (owners: MidnightRequestBodies['propose-owners']) => fileOf('propose-owners', owners);
    const set = ownerSet(NEW, 2);
    expect(await refusalsOf(await body({ ...set, threshold: 0 }))).toContain('THRESHOLD_INVALID');
    expect(await refusalsOf(await body({ ...set, threshold: 4 }))).toContain('THRESHOLD_INVALID');
    expect(await refusalsOf(withBody(await body(set), { ...set, owners: set.owners.slice(0, 4) }))).toContain('OWNER_SET_INVALID');
    const identity = { approvalKey: `${'00'.repeat(32)}01${'00'.repeat(31)}`, upgradeKey: OUTSIDER.upgrade.publicKey };
    expect(await refusalsOf(await body({ ...set, owners: [set.owners[0], set.owners[1], identity, null, null] }))).toContain('KEY_INVALID');
    expect(await refusalsOf(await body({ ...set, owners: [set.owners[0], set.owners[1], { ...set.owners[2]!, upgradeKey: '00'.repeat(32) }, null, null] }))).toContain('KEY_INVALID');
    expect(await refusalsOf(await body({ ...set, owners: [set.owners[0], set.owners[1], set.owners[0], null, null] }))).toContain('KEY_REUSED');
  });

  it('names only the owner set rule when such a set gives no committee to build', async () => {
    const file = await fileOf('propose-owners', { ...ownerSet(NEW, 2), threshold: 4 });
    expect(await withFaulty(() => undefined, () => refusalsOf(file))).toEqual(['THRESHOLD_INVALID']);
  });

  it('refuses an owner key that is a delegate key, or a guardian key this device knows', async () => {
    const withDelegate = { ...ownerSet(NEW, 2), owners: [...ownerSet(NEW, 2).owners.slice(0, 3), { approvalKey: jubjubPointHex(DELEGATE.key.publicKey), upgradeKey: OWNERS[2].upgrade.publicKey }, null] };
    const policy = { ...emptyPolicy(), delegates: [{ key: jubjubPointHex(DELEGATE.key.publicKey), cap: '10', period: 600 }, null] };
    expect(await refusalsOf(await fileOf('propose-owners', withDelegate), reviewContext({ state: chainState({ policy }) }))).toContain('KEY_REUSED');

    const guardianCard = keyCardToJson(guardianKeyCard(GUARDIANS[0]));
    const record = vaultRecord();
    const guardians = record.participants.guardians.map((g, i) => (i === 0 && g ? { ...g, card: guardianCard } : g));
    const asOwner = { ...ownerSet(NEW, 2), owners: [...ownerSet(NEW, 2).owners.slice(0, 3), { approvalKey: guardianKeyOf(GUARDIANS[0]), upgradeKey: OWNERS[2].upgrade.publicKey }, null] };
    const context = reviewContext({ record: vaultRecord({ participants: { ...record.participants, guardians } }) });
    expect(await refusalsOf(await fileOf('propose-owners', asOwner), context)).toEqual(['GUARDIAN_IS_OWNER']);
  });

  it('cancels only the pending change', async () => {
    const pendingOwners = { ...ownerSet(NEW, 2), executableAfter: NOW + 60 };
    expect(await refusalsOf(await fileOf('cancel-owners', ownerSet(NEW, 2)))).toEqual(['NOT_PENDING']);
    expect(await refusalsOf(await fileOf('cancel-owners', ownerSet(NEW, 3)), reviewContext({ state: chainState({ pendingOwners }) }))).toContain('NOT_PENDING');
    const result = await reviewed(await fileOf('cancel-owners', ownerSet(NEW, 2)), reviewContext({ state: chainState({ pendingOwners }) }));
    expect(result.content).toEqual({ kind: 'cancel-owners', proposed: ownerSet(NEW, 2), current: ownerSet(OWNERS, 2) });
  });

  it('compares the pending set without its labels', async () => {
    const pendingOwners = { ...ownerSet(NEW, 2), executableAfter: NOW + 60 };
    const labelled = { ...ownerSet(NEW, 2), owners: ownerSet(NEW, 2).owners.map(slot => (slot ? { ...slot, label: 'claimed' } : null)) };
    expect((await review(await fileOf('cancel-owners', labelled), reviewContext({ state: chainState({ pendingOwners }) }))).ok).toBe(true);
  });
});

describe('a policy change', () => {
  const delegateSlot = (cap: string, period: number) => ({ key: jubjubPointHex(DELEGATE.key.publicKey), cap, period });
  const policyOf = (overrides: Partial<MidnightRequestBodies['propose-policy']> = {}) => ({ ...emptyPolicy(), ...overrides });

  it('reviews a valid policy with the current one', async () => {
    const policy = policyOf({ whitelistEnabled: true, whitelist: [{ recipient: address(1), scope: 'any' }, null, null, null, null, null, null, null], delegates: [delegateSlot('100', 3600), null] });
    const result = await reviewed(await fileOf('propose-policy', policy));
    expect(result.content).toEqual({ kind: 'propose-policy', policy, current: emptyPolicy() });
  });

  it('refuses a policy the contract refuses', async () => {
    expect(await refusalsOf(await fileOf('propose-policy', policyOf({ delegates: [delegateSlot('100', 599), null] })))).toEqual(['POLICY_INVALID']);
    expect(await refusalsOf(await fileOf('propose-policy', policyOf({ delegates: [delegateSlot('0', 600), null] })))).toEqual(['POLICY_INVALID']);
    expect(await refusalsOf(await fileOf('propose-policy', policyOf({ delegates: [delegateSlot('1', 600), delegateSlot('2', 600)] })))).toEqual(['KEY_REUSED']);
    expect(await refusalsOf(await fileOf('propose-policy', policyOf({ whitelist: [{ recipient: address(1), scope: 'any' }, { recipient: address(1), scope: 'quorumOnly' }, null, null, null, null, null, null] })))).toEqual(['POLICY_INVALID']);
    const valid = await fileOf('propose-policy', policyOf());
    expect(await refusalsOf(withBody(valid, policyOf({ whitelist: [null, null, null] })))).toEqual(['POLICY_INVALID']);
    expect(await refusalsOf(withBody(valid, policyOf({ whitelist: [{ recipient: address(1, 'mainnet'), scope: 'any' }, null, null, null, null, null, null, null] })))).toEqual(['RECIPIENT_INVALID']);
    expect(await refusalsOf(await fileOf('propose-policy', policyOf({ delegates: [{ key: approvalKeyOf(OWNERS[0]), cap: '1', period: 600 }, null] })))).toEqual(['KEY_REUSED']);
  });

  it('narrows only: never turns the whitelist off, adds, widens, raises or shortens', async () => {
    const current = policyOf({ whitelistEnabled: true, whitelist: [{ recipient: address(1), scope: 'quorumOnly' }, null, null, null, null, null, null, null], delegates: [delegateSlot('100', 3600), null] });
    const context = reviewContext({ state: chainState({ policy: current }) });
    const narrow = (policy: MidnightRequestBodies['narrow-policy']) => fileOf('narrow-policy', policy);
    expect((await review(await narrow({ ...current, delegates: [delegateSlot('50', 7200), null] }), context)).ok).toBe(true);
    expect((await review(await narrow({ ...current, whitelist: Array.from({ length: 8 }, () => null), delegates: [null, null] }), context)).ok).toBe(true);
    expect(await refusalsOf(await narrow({ ...current, whitelistEnabled: false }), context)).toEqual(['POLICY_WIDENS']);
    expect(await refusalsOf(await narrow({ ...current, whitelist: [{ recipient: address(1), scope: 'any' }, null, null, null, null, null, null, null] }), context)).toEqual(['POLICY_WIDENS']);
    expect(await refusalsOf(await narrow({ ...current, whitelist: [{ recipient: address(1), scope: 'quorumOnly' }, { recipient: address(2), scope: 'quorumOnly' }, null, null, null, null, null, null] }), context)).toEqual(['POLICY_WIDENS']);
    expect(await refusalsOf(await narrow({ ...current, delegates: [delegateSlot('101', 3600), null] }), context)).toEqual(['POLICY_WIDENS']);
    expect(await refusalsOf(await narrow({ ...current, delegates: [delegateSlot('100', 3599), null] }), context)).toEqual(['POLICY_WIDENS']);
    expect(await refusalsOf(await narrow({ ...current, delegates: [null, delegateSlot('100', 3600)] }), context)).toEqual(['POLICY_WIDENS']);
  });

  it('cancels only the pending policy', async () => {
    const pending = policyOf({ delegates: [delegateSlot('100', 3600), null] });
    expect(await refusalsOf(await fileOf('cancel-policy', pending))).toEqual(['NOT_PENDING']);
    const context = reviewContext({ state: chainState({ pendingPolicy: { policy: pending, executableAfter: NOW + 60 } }) });
    expect((await reviewed(await fileOf('cancel-policy', pending), context)).content).toEqual({ kind: 'cancel-policy', policy: pending, current: emptyPolicy() });
  });
});

describe('a guardian change', () => {
  const guardianSet = (threshold = 2, settings: Partial<MidnightRequestBodies['propose-guardians']> = {}) => ({
    guardians: [...GUARDIANS.map(g => ({ key: guardianKeyOf(g), salt: hex(g.salt) })), null, null],
    threshold,
    recoveryDelay: 60,
    cooldown: 120,
    expiryWindow: 600,
    ...settings,
  });

  it('reviews with its request code, and says whether it cancels a pending recovery', async () => {
    const file = await fileOf('propose-guardians', guardianSet());
    const result = await reviewed(file);
    expect(result.requestCode).toEqual(requestCode({ network: 'preprod', contract: CONTRACT, digest: fieldElementFromHex(file.digest) as FieldElement }));
    expect(result.content).toEqual({ kind: 'propose-guardians', guardians: guardianSet(), current: recoveryConfig(), cancelsPendingRecovery: false });
    const pendingRecovery = { ...ownerSet(OWNERS, 2), executableAfter: NOW + 60, expiresAfter: NOW + 660, approvedBy: [true, true, false, false, false] };
    expect((await reviewed(file, reviewContext({ state: chainState({ pendingRecovery }) }))).content).toMatchObject({ cancelsPendingRecovery: true });
  });

  it('refuses a threshold that is not a strict majority, and settings off the build values', async () => {
    expect(await refusalsOf(await fileOf('propose-guardians', guardianSet(1)))).toEqual(['GUARDIAN_THRESHOLD_INVALID']);
    expect(await refusalsOf(await fileOf('propose-guardians', guardianSet(4)))).toEqual(['GUARDIAN_THRESHOLD_INVALID']);
    expect(await refusalsOf(await fileOf('propose-guardians', guardianSet(2, { recoveryDelay: 59 })))).toEqual(['RECOVERY_SETTINGS_INVALID']);
    expect(await refusalsOf(await fileOf('propose-guardians', guardianSet(2, { cooldown: 172_800 })))).toEqual(['RECOVERY_SETTINGS_INVALID']);
    expect(await refusalsOf(await fileOf('propose-guardians', guardianSet(2, { expiryWindow: 2_592_000 })))).toEqual(['RECOVERY_SETTINGS_INVALID']);
    const off = { guardians: [null, null, null, null, null], threshold: 0, recoveryDelay: 60, cooldown: 120, expiryWindow: 600 };
    expect((await review(await fileOf('propose-guardians', off))).ok).toBe(true);
  });

  it('refuses a guardian that is an owner, a delegate, or listed twice', async () => {
    const set = guardianSet();
    const asOwner = { ...set, guardians: [{ key: approvalKeyOf(OWNERS[0]), salt: '01'.repeat(32) }, ...set.guardians.slice(1)] };
    expect(await refusalsOf(await fileOf('propose-guardians', asOwner))).toEqual(['GUARDIAN_IS_OWNER']);
    const policy = { ...emptyPolicy(), delegates: [{ key: jubjubPointHex(DELEGATE.key.publicKey), cap: '10', period: 600 }, null] };
    const asDelegate = { ...set, guardians: [{ key: jubjubPointHex(DELEGATE.key.publicKey), salt: '01'.repeat(32) }, ...set.guardians.slice(1)] };
    expect(await refusalsOf(await fileOf('propose-guardians', asDelegate), reviewContext({ state: chainState({ policy }) }))).toEqual(['KEY_REUSED']);
    const twice = { ...set, guardians: [set.guardians[0], set.guardians[0], set.guardians[2], null, null] };
    expect(await refusalsOf(await fileOf('propose-guardians', twice))).toEqual(['KEY_REUSED']);
  });

  it('cancels only the pending configuration', async () => {
    const config = recoveryConfig(GUARDIANS.slice(0, 1), 1);
    expect(await refusalsOf(await fileOf('cancel-guardians', config))).toEqual(['NOT_PENDING']);
    const context = reviewContext({ state: chainState({ pendingGuardians: { config, executableAfter: NOW + 60 } }) });
    expect((await reviewed(await fileOf('cancel-guardians', config), context)).content).toEqual({ kind: 'cancel-guardians', config });
  });
});

describe('a recovery', () => {
  const NEW = [OUTSIDER];
  const guardianRecord = vaultRecord({ self: [{ role: 'guardian', index: 4 }] });
  const pendingRecovery = { ...ownerSet(NEW, 1), executableAfter: NOW + 60, expiresAfter: NOW + 660, approvedBy: [true, false, true, false, false] };

  it('lets a guardian review a proposal without a state read, and says so', async () => {
    const file = await fileOf('propose-recovery', ownerSet(NEW, 1));
    const result = await reviewed(file, reviewContext({ record: guardianRecord, state: null }));
    expect(result.warnings).toEqual(['TEST_DELAYS', 'STATE_UNREAD']);
    expect(result.stateRead).toBeNull();
    expect(result.nonce).toEqual({ kind: 'recovery', value: '3' });
    expect(result.requestCode).toHaveLength(4);
    expect(result.content).toEqual({ kind: 'propose-recovery', proposed: ownerSet(NEW, 1), current: null, appliesFrom: null, expiresAfter: null, approvedSlots: [] });
  });

  it('refuses a proposed owner that is a guardian, and a set the contract refuses', async () => {
    const withGuardian = { ...ownerSet(NEW, 1), owners: [ownerSet(NEW, 1).owners[0], { approvalKey: guardianKeyOf(GUARDIANS[1]), upgradeKey: OWNERS[0].upgrade.publicKey }, null, null, null] };
    const card = keyCardToJson(guardianKeyCard(GUARDIANS[1]));
    const record = vaultRecord();
    const guardians = record.participants.guardians.map((g, i) => (i === 1 && g ? { ...g, card } : g));
    expect(await refusalsOf(await fileOf('propose-recovery', withGuardian), reviewContext({ record: vaultRecord({ self: [{ role: 'guardian', index: 4 }], participants: { ...record.participants, guardians } }) }))).toEqual(['GUARDIAN_IS_OWNER']);
    expect(await refusalsOf(await fileOf('propose-recovery', ownerSet(NEW, 2)), reviewContext({ record: guardianRecord }))).toEqual(['THRESHOLD_INVALID']);
  });

  it('withdraws and cancels only the pending recovery, at the recovery nonce', async () => {
    expect(await refusalsOf(await fileOf('withdraw-recovery', ownerSet(NEW, 1)), reviewContext({ record: guardianRecord }))).toEqual(['NOT_PENDING']);
    const context = reviewContext({ state: chainState({ pendingRecovery }) });
    const cancel = await reviewed(await fileOf('cancel-recovery', ownerSet(NEW, 1)), context);
    expect(cancel.nonce).toEqual({ kind: 'recovery', value: '3' });
    expect(cancel.content).toEqual({ kind: 'cancel-recovery', proposed: ownerSet(NEW, 1), current: ownerSet(OWNERS, 2), appliesFrom: NOW + 60, expiresAfter: NOW + 660, approvedSlots: [0, 2] });
    expect(await refusalsOf(await fileOf('cancel-recovery', ownerSet(NEW, 1), { nonce: '7' }), context)).toEqual(['NONCE_AHEAD']);
    expect(await refusalsOf(await fileOf('cancel-recovery', ownerSet(OWNERS, 2)), context)).toEqual(['NOT_PENDING']);
  });

  it('bounds an owner cancel at 48 hours and a guardian proposal at 30 days', async () => {
    const context = reviewContext({ state: chainState({ pendingRecovery }) });
    expect(await refusalsOf(await fileOf('cancel-recovery', ownerSet(NEW, 1), { expiry: NOW + 2 * 86_400 + 1 }), context)).toEqual(['EXPIRY_TOO_FAR']);
    expect((await review(await fileOf('propose-recovery', ownerSet(NEW, 1), { expiry: NOW + 30 * 86_400 }), reviewContext({ record: guardianRecord }))).ok).toBe(true);
  });
});

describe('a maintenance request', () => {
  const pin = (circuit: 'execute' | 'deposit') => TEST_BUILD.circuits[circuit].verifierKey.sha256;
  const insertExecute: MidnightMaintenanceBody = { inserts: [{ circuit: 'execute', verifierKeySha256: pin('execute') }], removals: ['deposit'], authority: null };

  it('reviews an update of pinned keys, its digest the SHA-256 of the data the committee signs', async () => {
    rebuilt.length = 0;
    const file = await fileOf('maintenance', insertExecute);
    expect(file).not.toHaveProperty('maintenance');
    expect(file.digest).toBe(hex(sha256(dataOf({ contract: CONTRACT, counter: '1', body: insertExecute }))));
    const result = await reviewed(file);
    expect(result.content).toEqual({ kind: 'maintenance', update: insertExecute });
    expect(result.nonce).toEqual({ kind: 'committee', value: '1' });
    // Rebuilt from the file alone: its contract, the counter it signs, its body, the vault's build.
    expect(rebuilt).toEqual([{ network: 'preprod', contract: CONTRACT, build: TEST_BUILD.buildId, counter: '1', body: insertExecute }]);
  });

  it('ties the digest to the contract, the counter and the body: change one and it no longer matches', async () => {
    const file = await fileOf('maintenance', insertExecute);
    expect(await refusalsOf({ ...file, body: { ...insertExecute, removals: [] } })).toEqual(['DIGEST_MISMATCH']);
    expect(await refusalsOf({ ...file, nonce: '2' })).toEqual(expect.arrayContaining(['NONCE_AHEAD', 'DIGEST_MISMATCH']));
    expect(await refusalsOf({ ...file, digest: '00'.repeat(32) })).toEqual(['DIGEST_MISMATCH']);
    expect(await refusalsOf({ ...file, contract: '33'.repeat(32) })).toContain('OTHER_VAULT');
  });

  it('refuses a body no update can be built from, or one that builds another update', async () => {
    const file = await fileOf('maintenance', insertExecute);
    expect(await withFaulty(() => undefined, () => refusalsOf(file))).toEqual(['MAINTENANCE_MALFORMED']);
    expect(await withFaulty(() => { throw new Error('ledger'); }, () => refusalsOf(file))).toEqual(['MAINTENANCE_MALFORMED']);
    expect(await withFaulty(spec => ({ ...built(spec), contract: '33'.repeat(32) }), () => refusalsOf(file))).toEqual(['MAINTENANCE_MISMATCH']);
    expect(await withFaulty(spec => ({ ...built(spec), counter: '2' }), () => refusalsOf(file))).toEqual(['MAINTENANCE_MISMATCH']);
    // The builder puts entries in the one order an update has; a body in another order is not that update.
    const twoRemovals = { ...insertExecute, removals: ['execute' as const, 'deposit' as const] };
    const reordered = await fileOf('maintenance', twoRemovals);
    expect(await withFaulty(spec => ({ ...built(spec), body: { ...spec.body, removals: ['deposit', 'execute'] } }), () => refusalsOf(reordered))).toEqual(['MAINTENANCE_MISMATCH']);
  });

  it('refuses a committee counter of its own: a maintenance request signs it as its nonce', async () => {
    const file = await fileOf('maintenance', insertExecute);
    expect(await refusalsOf({ ...file, maintenance: { counter: '1' } })).toEqual(['MAINTENANCE_UNEXPECTED']);
    expect(await refusalsOf({ ...file, maintenance: { update: 'beef' } })).toEqual(['FILE_MALFORMED']);
  });

  it('refuses unknown circuits, unpinned keys and a committee other than the owners', async () => {
    const unknown = { ...insertExecute, removals: ['transfer' as never] };
    expect(await refusalsOf(await fileOf('maintenance', unknown))).toEqual(['MAINTENANCE_UNKNOWN_CIRCUIT']);
    const unpinned = { ...insertExecute, inserts: [{ circuit: 'execute' as const, verifierKeySha256: pin('deposit') }] };
    expect(await refusalsOf(await fileOf('maintenance', unpinned))).toEqual(['MAINTENANCE_KEY_MISMATCH']);
    const invalid = { ...insertExecute, authority: { keys: [OWNERS[0].upgrade.publicKey, OWNERS[0].upgrade.publicKey], threshold: 1 } };
    expect(await refusalsOf(await fileOf('maintenance', invalid))).toEqual(['MAINTENANCE_AUTHORITY_INVALID']);
    const elsewhere = { ...insertExecute, authority: { keys: [OUTSIDER.upgrade.publicKey], threshold: 1 } };
    expect(await refusalsOf(await fileOf('maintenance', elsewhere))).toEqual(['MAINTENANCE_COMMITTEE_MISMATCH']);
    const owners = { ...insertExecute, authority: { keys: OWNERS.map(o => o.upgrade.publicKey), threshold: 2 } };
    expect((await review(await fileOf('maintenance', owners))).ok).toBe(true);
  });

  it('names only the body rule when the builder refuses such a body, or builds the pinned key instead', async () => {
    const unknown = await fileOf('maintenance', { ...insertExecute, removals: ['transfer' as never] });
    expect(await withFaulty(() => undefined, () => refusalsOf(unknown))).toEqual(['MAINTENANCE_UNKNOWN_CIRCUIT']);
    const unpinned = await fileOf('maintenance', { ...insertExecute, inserts: [{ circuit: 'execute' as const, verifierKeySha256: pin('deposit') }] });
    expect(await withFaulty(spec => ({ ...built(spec), body: insertExecute }), () => refusalsOf(unpinned))).toEqual(['MAINTENANCE_KEY_MISMATCH']);
  });

  it('refuses a maintenance part on a kind that carries none', async () => {
    expect(await refusalsOf({ ...(await payout()), maintenance: { counter: '1' } })).toEqual(['MAINTENANCE_UNEXPECTED']);
  });
});

describe('createRequest', () => {
  it('writes a request at the current nonce that its own review accepts', async () => {
    const context = reviewContext();
    const file = await requests.createRequest('payout', { recipient: address(0x44), amount: '25' }, { ...context, expiry: NOW + 600 });
    expect(file).toMatchObject({ kind: 'payout', signers: 'owners', nonce: '7', expiry: NOW + 600, contract: CONTRACT, build: TEST_BUILD.buildId, createdAt: NOW * 1000 });
    expect(file.digest).toBe(await statementDigest(TEST_BUILD.buildId, { network: 'preprod', contract: CONTRACT, kind: 'payout', nonce: '7', expiry: NOW + 600, body: file.body }));
    expect((await review(file, context)).ok).toBe(true);
  });

  it('lowercases a recipient typed or scanned all in upper case, and writes only lower case', async () => {
    const context = reviewContext();
    const upper = address(0x44).toUpperCase();
    const file = await requests.createRequest('payout', { recipient: ` ${upper}\n`, amount: '25' }, { ...context, expiry: NOW + 600 });
    expect(file.body.recipient).toBe(address(0x44));
    expect(file.digest).toBe(await statementDigest(TEST_BUILD.buildId, { network: 'preprod', contract: CONTRACT, kind: 'payout', nonce: '7', expiry: NOW + 600, body: { recipient: address(0x44), amount: '25' } }));
    expect((await review(file, context)).ok).toBe(true);

    const whitelist = [{ recipient: address(0x45).toUpperCase(), scope: 'any' as const }, null, null, null, null, null, null, null];
    const policy = await requests.createRequest('propose-policy', { ...emptyPolicy(), whitelistEnabled: true, whitelist }, { ...context, expiry: NOW + 600 });
    expect(policy.body.whitelist[0]).toEqual({ recipient: address(0x45), scope: 'any' });
  });

  it('refuses a mixed-case recipient instead of guessing its case', async () => {
    const mixed = address(0x44).replace(/1([a-z])/, (_, c: string) => `1${c.toUpperCase()}`);
    expect(mixed.toLowerCase()).toBe(address(0x44));
    const error = await requests.createRequest('payout', { recipient: mixed, amount: '25' }, { ...reviewContext(), expiry: NOW + 600 }).catch(e => e);
    expect((error as MidnightRequestError).refusals).toEqual(['RECIPIENT_INVALID']);
  });

  it('takes the recovery nonce for a bound cancel, and carries a retry', async () => {
    const pendingRecovery = { ...ownerSet([OUTSIDER], 1), executableAfter: NOW + 60, expiresAfter: NOW + 660, approvedBy: [true, false, false, false, false] };
    const retry = { of: '55'.repeat(32), reason: 'expired' as const };
    const file = await requests.createRequest('cancel-recovery', ownerSet([OUTSIDER], 1), { ...reviewContext({ state: chainState({ pendingRecovery }) }), expiry: NOW + 3600, retry });
    expect(file.nonce).toBe('3');
    expect(file.retry).toEqual(retry);
  });

  it('names the committee counter just read in an owner change, and nothing in any other kind', async () => {
    const next = ownerSet([OWNERS[0], OWNERS[1], OUTSIDER], 2);
    const context = reviewContext({ state: chainState({}, { committee: { keys: OWNERS.map(o => o.upgrade.publicKey), threshold: 2, counter: '5', check: 'owners' } }) });
    const file = await requests.createRequest('propose-owners', next, { ...context, expiry: NOW + 3600 });
    expect(file.maintenance).toEqual({ counter: '5' });
    expect(file.nonce).toBe('7');
    expect((await review(file, context)).ok).toBe(true);
    expect(await requests.createRequest('payout', { recipient: address(0x44), amount: '25' }, { ...context, expiry: NOW + 600 })).not.toHaveProperty('maintenance');
  });

  it('writes a maintenance request with no update bytes, its digest over the update built from the body', async () => {
    const body: MidnightMaintenanceBody = { inserts: [], removals: ['deposit'], authority: null };
    const file = await requests.createRequest('maintenance', body, { ...reviewContext(), expiry: NOW + 3600 });
    expect(file).not.toHaveProperty('maintenance');
    expect(file.nonce).toBe('1');
    expect(file.digest).toBe(hex(sha256(dataOf({ contract: CONTRACT, counter: '1', body }))));
    await expect(withFaulty(() => undefined, () => requests.createRequest('maintenance', body, { ...reviewContext(), expiry: NOW + 3600 })))
      .rejects.toMatchObject({ refusals: ['MAINTENANCE_MALFORMED'] });
  });

  it('refuses to write a request its review would refuse, naming every refusal', async () => {
    const error = await requests.createRequest('payout', { recipient: address(0x44), amount: '0' }, { ...reviewContext(), expiry: NOW + 8 * 86_400 }).catch(e => e);
    expect(error).toBeInstanceOf(MidnightRequestError);
    expect((error as MidnightRequestError).refusals).toEqual(expect.arrayContaining(['AMOUNT_INVALID', 'EXPIRY_TOO_FAR']));
    const noState = await requests.createRequest('payout', { recipient: address(0x44), amount: '1' }, { ...reviewContext({ state: null }), expiry: NOW + 600 }).catch(e => e);
    expect((noState as MidnightRequestError).refusals).toEqual(['STATE_UNAVAILABLE']);
  });
});
