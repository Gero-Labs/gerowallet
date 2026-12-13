// The vault screen's read model and deposit gate (w10): every gate reason, upgrade-authority drift
// (#1748), missing, mismatched and unexpected verifier keys against the pinned build (#1747,
// #1748), pending changes and recovery from chain state alone with the node's time margin (#1749),
// and guardians as counts only.
import { describe, expect, it } from 'vitest';
import { MIDNIGHT_VAULT_CIRCUITS } from '@/chains/midnight/vault/build';
import { jubjubPointHex } from '@/shared/gerovault/midnight/keys';
import {
  MIDNIGHT_FIRST_PAYOUT_DRILL_LIMIT,
  type MidnightRequestFile,
  type MidnightStoredRequest,
  type MidnightVaultChainState,
  type MidnightVaultHistoryEntry,
} from '../contracts';
import {
  CONTRACT,
  DELEGATE,
  GUARDIANS,
  NOW,
  OUTSIDER,
  OWNERS,
  PRODUCTION_BUILD,
  TEST_BUILD,
  agreedPin,
  approvalKeyOf,
  commitmentOf,
  deployedKeys,
  guardianKeyOf,
  hex,
  ownerSet,
  readyRecord,
  readyState,
} from './__fixtures__/vaultView';
import { MIDNIGHT_FUNDING_REASON_BLOCK, MIDNIGHT_FUNDING_REASONS } from './vaultFunding';
import { midnightDepositGate, midnightVaultView, type MidnightVaultViewInput } from './vaultReadModel';

const view = (input: Partial<MidnightVaultViewInput> = {}) => midnightVaultView({ record: readyRecord(), state: readyState(), now: NOW, ...input });
const reasonsOf = (input: Partial<MidnightVaultViewInput> = {}) => view(input).funding.reasons;
const NIGHT = (n: number) => String(BigInt(n) * 1_000_000n);
const upgradeKeys = OWNERS.map(owner => owner.upgrade.publicKey as string);

describe('a complete vault this device verified', () => {
  it('opens the gate with no reason or block', () => {
    const v = view();
    expect(v.funding).toEqual({ open: true, reasons: [], blocks: [] });
    expect(v.verifierKeys).toMatchObject({ complete: true, missing: [], mismatched: [], unexpected: [], missingDeferredOnly: false, clientListsBuild: true });
    expect(v.verifierKeys?.matching).toEqual([...MIDNIGHT_VAULT_CIRCUITS]);
    expect(v.authority).toMatchObject({ matchesOwners: true, drift: false, kind: 'owners', threshold: 2, clientCheck: 'owners' });
  });

  it('shows the owners and threshold from the chain, with local labels and this device\'s verifications', () => {
    const record = readyRecord({
      participants: {
        ...readyRecord().participants,
        owners: [
          { approvalKey: approvalKeyOf(OWNERS[0]), upgradeKey: upgradeKeys[0], label: 'Ada' },
          { approvalKey: approvalKeyOf(OWNERS[1]), upgradeKey: upgradeKeys[1] },
          { approvalKey: approvalKeyOf(OWNERS[2]), upgradeKey: upgradeKeys[2], label: 'Grace' },
          null,
          null,
        ],
      },
      verifications: [{ approvalKey: approvalKeyOf(OWNERS[1]), method: 'number', verificationDigest: agreedPin().digest, at: NOW - 100 }],
    });
    const v = view({ record });
    expect(v.threshold).toBe(2);
    expect(v.owners?.map(o => [o.slot, o.label ?? null, o.known, o.verification?.method ?? null])).toEqual([
      [0, 'Ada', true, null],
      [1, null, true, 'number'],
      [2, 'Grace', true, null],
    ]);
  });

  it('never takes an owner from the record: the chain lists who owns the vault', () => {
    const record = readyRecord({
      participants: {
        ...readyRecord().participants,
        owners: [
          { approvalKey: approvalKeyOf(OWNERS[0]), upgradeKey: upgradeKeys[1], label: 'Wrong pair' },
          null,
          null,
          { approvalKey: approvalKeyOf(OUTSIDER), upgradeKey: OUTSIDER.upgrade.publicKey, label: 'Not on chain' },
          null,
        ],
      },
    });
    const v = view({ record });
    expect(v.owners).toHaveLength(3);
    expect(v.owners?.[0]).toMatchObject({ known: false });
    expect(v.owners?.[0].label).toBeUndefined();
    expect(JSON.stringify(v)).not.toContain('Not on chain');
  });

  it('shows guardians as a count only, never a commitment or a key', () => {
    const v = view({
      state: readyState({
        pendingRecovery: { ...ownerSet([OWNERS[0], OUTSIDER], 1), executableAfter: NOW + 60, expiresAfter: NOW + 660, approvedBy: [true, false, true, false, false] },
      }),
    });
    expect(v.guardians).toEqual({ count: 3, threshold: 2, enabled: true, recoveryDelay: 60, cooldown: 120, expiryWindow: 600 });
    const text = JSON.stringify(v);
    for (const guardian of GUARDIANS) {
      expect(text).not.toContain(commitmentOf(guardian));
      expect(text).not.toContain(guardianKeyOf(guardian));
      expect(text).not.toContain(hex(guardian.salt));
    }
    expect(text).not.toContain('approvedBy');
  });

  it('is frozen, and the same input gives the same view', () => {
    const v = view();
    expect(Object.isFrozen(v)).toBe(true);
    expect(Object.isFrozen(v.funding.reasons)).toBe(true);
    expect(Object.isFrozen(v.owners)).toBe(true);
    expect(view()).toEqual(v);
  });

  it('marks the test build', () => {
    expect(view().build).toEqual({ buildId: TEST_BUILD.buildId, profile: 'test', testDelays: true });
  });
});

describe('every gate reason', () => {
  it('NOT_ACCEPTED: a candidate', () => {
    const v = view({ record: readyRecord({ status: 'candidate', acceptedAt: null }) });
    expect(v.funding.reasons).toEqual(['NOT_ACCEPTED']);
    expect(v.funding.blocks).toEqual(['NOT_ACCEPTED']);
  });

  it('NETWORK_CLOSED: a network this wallet does not open vaults on', () => {
    expect(reasonsOf({ record: readyRecord({ network: 'mainnet' }), state: readyState({ network: 'mainnet' }, { network: 'mainnet' }) })).toContain('NETWORK_CLOSED');
  });

  it('BUILD_UNKNOWN: no pinned build, or the test build off preprod', () => {
    const unknown = view({ record: readyRecord({ build: 'gvmn-test-0000000000000000' }) });
    expect(unknown.funding.reasons).toContain('BUILD_UNKNOWN');
    expect(unknown.funding.blocks).toContain('UNKNOWN_BUILD');
    expect(unknown.verifierKeys).toBeNull();
    expect(unknown.build.profile).toBeNull();
    expect(reasonsOf({ record: readyRecord({ network: 'preview' }), state: readyState({ network: 'preview' }, { network: 'preview' }) })).toContain('BUILD_UNKNOWN');
  });

  it.each([
    ['deploying', 'LIFECYCLE_DEPLOYING', 'NOT_READY'],
    ['incomplete', 'LIFECYCLE_INCOMPLETE', 'NOT_READY'],
    ['temporary', 'LIFECYCLE_TEMPORARY', 'TEMPORARY'],
  ] as const)('lifecycle %s: %s (%s)', (lifecycle, reason, block) => {
    const v = view({ record: readyRecord({ lifecycle }) });
    expect(v.funding.reasons).toEqual([reason]);
    expect(v.funding.blocks).toEqual([block]);
    expect(v.lifecycle).toBe(lifecycle);
  });

  it('LIFECYCLE_MOVED: the funds went to a successor', () => {
    const v = view({ record: readyRecord({ lifecycle: 'moved', successor: '99'.repeat(32) }) });
    expect(v.funding.reasons).toEqual(['LIFECYCLE_MOVED']);
    expect(v.funding.blocks).toEqual(['TEMPORARY']);
    expect(v.successor).toBe('99'.repeat(32));
  });

  it('STATE_UNAVAILABLE: no read, and nothing from the chain is shown', () => {
    const v = view({ state: null });
    expect(v.funding.reasons).toEqual(['STATE_UNAVAILABLE']);
    expect(v.funding.blocks).toEqual(['NOT_READY']);
    expect(v).toMatchObject({ stateRead: null, balance: null, owners: null, threshold: null, guardians: null, recovery: null, authority: null, verifierKeys: null });
  });

  it('STATE_OTHER_VAULT: a read of another contract or network is not used', () => {
    const other = view({ state: readyState({}, { contractAddress: '33'.repeat(32) }) });
    expect(other.funding.reasons).toEqual(['STATE_OTHER_VAULT']);
    expect(other.owners).toBeNull();
    expect(reasonsOf({ state: readyState({}, { network: 'preview' }) })).toEqual(['STATE_OTHER_VAULT']);
  });

  it('STATE_UNDECODED: the build\'s reader cannot decode the state', () => {
    const v = view({ state: readyState(null) });
    expect(v.funding.reasons).toEqual(['STATE_UNDECODED']);
    expect(v.funding.blocks).toEqual(['UNKNOWN_BUILD']);
    expect(v.owners).toBeNull();
    expect(v.authority).toBeNull();
    expect(v.balance).toBe('50000000');
  });

  it('STATE_NETWORK_MISMATCH: the contract\'s network word names another network', () => {
    expect(reasonsOf({ state: readyState({ network: 'preview' }) })).toContain('STATE_NETWORK_MISMATCH');
    expect(reasonsOf({ state: readyState({ network: null }) })).toContain('STATE_NETWORK_MISMATCH');
  });

  it('BUILD_NOT_MATCHED: the client found another build, or none', () => {
    expect(reasonsOf({ state: readyState({}, { builds: [PRODUCTION_BUILD.buildId] }) })).toEqual(['BUILD_NOT_MATCHED']);
    expect(reasonsOf({ state: readyState({}, { builds: [] }) })).toEqual(['BUILD_NOT_MATCHED']);
    expect(reasonsOf({ state: readyState({}, { operations: 'unknown-build' }) })).toEqual(['BUILD_NOT_MATCHED']);
  });

  it('NOT_VERIFIED: imported by address, never verified on this device', () => {
    const v = view({ record: readyRecord({ agreedConfig: null }) });
    expect(v.funding.reasons).toEqual(['NOT_VERIFIED']);
    expect(v.funding.blocks).toEqual(['NOT_VERIFIED_HERE']);
  });

  it('CONFIG_CHANGED: the configuration on chain is not the one verified here', () => {
    expect(reasonsOf({ state: readyState({ changeDelay: 120 }) })).toEqual(['CONFIG_CHANGED']);
    expect(reasonsOf({ state: readyState({ recovery: { ...readyState().ledger!.recovery, recoveryDelay: 90 } }) })).toEqual(['CONFIG_CHANGED']);
    expect(reasonsOf({ record: readyRecord({ agreedConfig: agreedPin({ guardians: [], guardianThreshold: 0 }) }) })).toEqual(['CONFIG_CHANGED']);
    expect(view({ state: readyState({ changeDelay: 120 }) }).funding.blocks).toEqual(['NOT_VERIFIED_HERE']);
  });

  it('CONFIG_CHANGED: a configuration no verification set can hold', () => {
    const owners = readyState().ledger!.owners.map((o, i) => (i === 0 && o ? { ...o, approvalKey: 'ff'.repeat(64) } : o));
    expect(reasonsOf({ state: readyState({ owners }) })).toContain('CONFIG_CHANGED');
  });

  it('lists every failing condition at once, in the fixed order, each block once', () => {
    const v = view({
      record: readyRecord({ status: 'candidate', acceptedAt: null, lifecycle: 'incomplete', agreedConfig: null }),
      state: readyState({}, { verifierKeys: deployedKeys(TEST_BUILD, TEST_BUILD.deferred), operations: 'incomplete', committee: { keys: [upgradeKeys[0]], threshold: 1, counter: '0', check: 'interim' } }),
    });
    expect(v.funding.reasons).toEqual(['NOT_ACCEPTED', 'LIFECYCLE_INCOMPLETE', 'VERIFIER_KEYS_MISSING', 'AUTHORITY_INTERIM', 'NOT_VERIFIED']);
    expect(v.funding.blocks).toEqual(['NOT_ACCEPTED', 'NOT_READY', 'NOT_VERIFIED_HERE']);
    expect(v.funding.open).toBe(false);
  });

  it('maps every reason to one block of the contract', () => {
    expect(Object.keys(MIDNIGHT_FUNDING_REASON_BLOCK).sort()).toEqual([...MIDNIGHT_FUNDING_REASONS].sort());
  });
});

describe('verifier keys against the audited build (#1747, #1748)', () => {
  it('a split deployment before its completion: the deferred circuits are missing', () => {
    const v = view({ state: readyState({}, { verifierKeys: deployedKeys(TEST_BUILD, TEST_BUILD.deferred) }) });
    expect(v.verifierKeys).toMatchObject({ complete: false, missing: [...TEST_BUILD.deferred], missingDeferredOnly: true, mismatched: [], unexpected: [] });
    expect(TEST_BUILD.deferred).toContain('deposit');
    expect(v.funding.reasons).toEqual(['VERIFIER_KEYS_MISSING']);
    expect(v.funding.blocks).toEqual(['NOT_READY']);
  });

  it('a circuit missing outside the deferred set', () => {
    const v = view({ state: readyState({}, { verifierKeys: deployedKeys(TEST_BUILD, ['execute']) }) });
    expect(v.verifierKeys).toMatchObject({ missing: ['execute'], missingDeferredOnly: false });
    expect(v.funding.reasons).toEqual(['VERIFIER_KEYS_MISSING']);
  });

  it('the client\'s "incomplete" closes the gate even when every key is here', () => {
    expect(reasonsOf({ state: readyState({}, { operations: 'incomplete' }) })).toEqual(['VERIFIER_KEYS_MISSING']);
  });

  it('a key that is not the build\'s', () => {
    const keys = { ...deployedKeys(), execute: '00'.repeat(32) };
    const v = view({ state: readyState({}, { verifierKeys: keys }) });
    expect(v.verifierKeys).toMatchObject({ mismatched: ['execute'], missing: [], complete: false });
    expect(v.funding.reasons).toEqual(['VERIFIER_KEYS_MISMATCHED']);
    expect(v.funding.blocks).toEqual(['UNKNOWN_BUILD']);
  });

  it('a malformed key is a mismatch, never a match', () => {
    const keys = { ...deployedKeys(), deposit: TEST_BUILD.circuits.deposit.verifierKey.sha256.toUpperCase() };
    expect(view({ state: readyState({}, { verifierKeys: keys }) }).verifierKeys?.mismatched).toEqual(['deposit']);
  });

  it('the production build\'s keys on a test-build vault: its deferred circuits differ', () => {
    const differing = MIDNIGHT_VAULT_CIRCUITS.filter(c => TEST_BUILD.circuits[c].verifierKey.sha256 !== PRODUCTION_BUILD.circuits[c].verifierKey.sha256);
    expect(differing.length).toBeGreaterThan(0);
    const v = view({ state: readyState({}, { verifierKeys: deployedKeys(PRODUCTION_BUILD) }) });
    expect(v.verifierKeys?.mismatched).toEqual(differing);
    expect(v.funding.reasons).toContain('VERIFIER_KEYS_MISMATCHED');
  });

  it('an operation the build does not have', () => {
    const v = view({ state: readyState({}, { verifierKeys: { ...deployedKeys(), sweep: '11'.repeat(32), __proto__x: '11'.repeat(32) } }) });
    expect(v.verifierKeys?.unexpected).toEqual(['__proto__x', 'sweep']);
    expect(v.funding.reasons).toEqual(['VERIFIER_KEYS_UNEXPECTED']);
    expect(v.funding.blocks).toEqual(['UNKNOWN_BUILD']);
  });

  it('a missing, a mismatched and an unexpected key at once', () => {
    const keys: Record<string, string> = { ...deployedKeys(TEST_BUILD, ['applyRecovery']), proposeOwners: '00'.repeat(32), extra: '00'.repeat(32) };
    expect(view({ state: readyState({}, { verifierKeys: keys }) }).funding.reasons).toEqual(['VERIFIER_KEYS_MISSING', 'VERIFIER_KEYS_MISMATCHED', 'VERIFIER_KEYS_UNEXPECTED']);
  });

  it('no verifier key at all', () => {
    const v = view({ state: readyState({}, { verifierKeys: {} }) });
    expect(v.verifierKeys?.missing).toEqual([...MIDNIGHT_VAULT_CIRCUITS]);
    expect(v.funding.reasons).toEqual(['VERIFIER_KEYS_MISSING']);
  });
});

describe('the upgrade authority against the owners (#1748)', () => {
  const committee = (keys: readonly string[], threshold: number, check: 'owners' | 'interim' | 'temporary' | 'drift' = 'owners') =>
    readyState({}, { committee: { keys, threshold, counter: '4', check } });

  it('the owners\' keys in any order at the owner threshold is no drift', () => {
    const v = view({ state: committee([...upgradeKeys].reverse(), 2) });
    expect(v.authority).toMatchObject({ matchesOwners: true, drift: false, kind: 'owners', counter: '4' });
    expect(v.funding.open).toBe(true);
  });

  it.each([
    ['an extra key', [...upgradeKeys, OUTSIDER.upgrade.publicKey], 2],
    ['a key missing', upgradeKeys.slice(0, 2), 2],
    ['a stranger in place of an owner', [upgradeKeys[0], upgradeKeys[1], OUTSIDER.upgrade.publicKey], 2],
    ['a lower threshold', upgradeKeys, 1],
    ['a higher threshold', upgradeKeys, 3],
    ['threshold 0', upgradeKeys, 0],
    ['a key twice', [upgradeKeys[0], upgradeKeys[0], upgradeKeys[1], upgradeKeys[2]], 2],
    ['a key in upper case', [upgradeKeys[0].toUpperCase(), upgradeKeys[1], upgradeKeys[2]], 2],
    ['no key', [], 2],
  ] as const)('flags drift for %s', (_, keys, threshold) => {
    const v = view({ state: committee(keys, threshold) });
    expect(v.authority).toMatchObject({ matchesOwners: false, drift: true, kind: 'drift' });
    expect(v.funding.reasons).toEqual(['AUTHORITY_DRIFT']);
    expect(v.funding.blocks).toEqual(['UPGRADE_KEYS_OUT_OF_STEP']);
  });

  it('honours the client\'s drift even when the keys match here', () => {
    const v = view({ state: committee(upgradeKeys, 2, 'drift') });
    expect(v.authority).toMatchObject({ matchesOwners: true, drift: true, kind: 'drift', clientCheck: 'drift' });
    expect(v.funding.reasons).toEqual(['AUTHORITY_DRIFT']);
  });

  it('never takes the client\'s "owners" for a committee that differs', () => {
    expect(view({ state: committee([OUTSIDER.upgrade.publicKey], 1, 'owners') }).authority?.kind).toBe('drift');
  });

  it('names the deployer\'s interim committee', () => {
    const v = view({ state: committee([OUTSIDER.upgrade.publicKey], 1, 'interim') });
    expect(v.authority).toMatchObject({ drift: true, kind: 'interim' });
    expect(v.funding.reasons).toEqual(['AUTHORITY_INTERIM']);
    expect(v.funding.blocks).toEqual(['NOT_READY']);
  });

  it('names the old owners\' committee after a recovery, and flags it', () => {
    const recovered = readyState({ ...ownerSet([OUTSIDER, OWNERS[0]], 1) }, { committee: { keys: upgradeKeys, threshold: 2, counter: '4', check: 'temporary' } });
    const v = view({ state: recovered, record: readyRecord({ lifecycle: 'temporary', agreedConfig: null }) });
    expect(v.authority).toMatchObject({ matchesOwners: false, drift: true, kind: 'temporary' });
    expect(v.funding.reasons).toEqual(['LIFECYCLE_TEMPORARY', 'AUTHORITY_TEMPORARY', 'NOT_VERIFIED']);
    expect(v.funding.blocks).toEqual(['TEMPORARY', 'NOT_VERIFIED_HERE']);
  });

  it('follows an applied owner change: the old committee is now drift', () => {
    const changed = readyState({ ...ownerSet([OWNERS[0], OWNERS[1], OUTSIDER], 2) });
    const v = view({ state: changed });
    expect(v.authority).toMatchObject({ drift: true, kind: 'drift' });
    expect(v.funding.reasons).toEqual(['AUTHORITY_DRIFT', 'CONFIG_CHANGED']);
  });
});

describe('pending changes and recovery, from chain state alone', () => {
  const pendingRecovery = (executableAfter: number, expiresAfter: number, approvedBy = [true, true, false, false, false]) =>
    readyState({ pendingRecovery: { ...ownerSet([OWNERS[0], OUTSIDER], 1), executableAfter, expiresAfter, approvedBy } });

  it('shows a pending recovery: proposed owners in clear, approvals as counts, its times', () => {
    const v = view({ state: pendingRecovery(NOW + 3600, NOW + 4200) });
    expect(v.recovery?.owners.map(o => [o.slot, o.approvalKey, o.current])).toEqual([
      [0, approvalKeyOf(OWNERS[0]), true],
      [1, approvalKeyOf(OUTSIDER), false],
    ]);
    expect(v.recovery).toMatchObject({ threshold: 1, approvals: 2, approvalsNeeded: 2 });
    expect(v.recovery?.timing).toMatchObject({
      executableAfter: NOW + 3600,
      expiresAfter: NOW + 4200,
      earliestApplyAt: NOW + 3570,
      applyFrom: NOW + 3630,
      applyUntil: NOW + 4170,
      expiredAt: NOW + 4230,
      phase: 'waiting',
      secondsUntilEarliestApply: 3570,
    });
    expect(v.recoveryAlert).toBe('pending');
  });

  it('works without anything stored about the vault\'s recovery: the record holds no guardian and no request', () => {
    const record = readyRecord({ participants: { ...readyRecord().participants, guardians: [null, null, null, null, null] }, requests: [] });
    const v = view({ record, state: pendingRecovery(NOW + 60, NOW + 660) });
    expect(v.recoveryAlert).toBe('pending');
    expect(v.recovery?.approvals).toBe(2);
  });

  it.each([
    [NOW + 100, 'waiting', 'pending'],
    [NOW + 30, 'opening', 'pending'],
    [NOW - 30, 'applicable', 'pending'],
    [NOW - 600, 'closing', 'pending'],
    [NOW - 630, 'expired', 'expired'],
  ] as const)('executable after %i: %s, alert %s', (executableAfter, phase, alert) => {
    const v = view({ state: pendingRecovery(executableAfter, executableAfter + 600) });
    expect(v.recovery?.timing.phase).toBe(phase);
    expect(v.recoveryAlert).toBe(alert);
  });

  it('RECOVERY_PENDING: blocks a deposit while a recovery can still apply (#1748)', () => {
    const pending = view({ state: pendingRecovery(NOW + 60, NOW + 660) });
    expect(pending.funding).toEqual({ open: false, reasons: ['RECOVERY_PENDING'], blocks: ['RECOVERY_PENDING'] });
    // Anyone can apply it in this window, and one may still land while it closes.
    expect(reasonsOf({ state: pendingRecovery(NOW - 30, NOW + 570) })).toEqual(['RECOVERY_PENDING']);
    expect(reasonsOf({ state: pendingRecovery(NOW - 600, NOW) })).toEqual(['RECOVERY_PENDING']);
  });

  it('opens again once the recovery can no longer apply, or is gone', () => {
    const expired = view({ state: pendingRecovery(NOW - 700, NOW - 100) });
    expect(expired.recoveryAlert).toBe('expired');
    expect(expired.funding).toEqual({ open: true, reasons: [], blocks: [] });
    expect(view().funding.open).toBe(true);
  });

  it('a pending recovery says nothing about payouts: the vault still shows as ready, with its owners and balance', () => {
    const v = view({ state: pendingRecovery(NOW + 60, NOW + 660) });
    expect(v).toMatchObject({ lifecycle: 'ready', threshold: 2, balance: '50000000' });
    expect(v.owners).toHaveLength(3);
  });

  it('shows no recovery and no alert when none is pending', () => {
    expect(view()).toMatchObject({ recovery: null, recoveryAlert: null, cooldown: null });
  });

  it('shows the cool-down while it may hold', () => {
    expect(view({ state: readyState({ cooldownUntil: NOW + 10 }) }).cooldown).toEqual({ until: NOW + 10, active: true });
    expect(view({ state: readyState({ cooldownUntil: NOW - 29 }) }).cooldown).toEqual({ until: NOW - 29, active: true });
    expect(view({ state: readyState({ cooldownUntil: NOW - 30 }) }).cooldown).toEqual({ until: NOW - 30, active: false });
  });

  it('shows a pending owner change with its proposed owners and times', () => {
    const v = view({ state: readyState({ pendingOwners: { ...ownerSet([OWNERS[0], OWNERS[1], OUTSIDER], 2), executableAfter: NOW + 10 } }) });
    expect(v.pending.owners?.owners.map(o => o.current)).toEqual([true, true, false]);
    expect(v.pending.owners?.threshold).toBe(2);
    expect(v.pending.owners?.timing).toMatchObject({ executableAfter: NOW + 10, earliestApplyAt: NOW - 20, applyFrom: NOW + 40, phase: 'opening', secondsUntilApply: 40 });
    expect(v.funding.open).toBe(true);
  });

  it('shows a pending policy change with its times', () => {
    const policy = { ...readyState().ledger!.policy, delegates: [{ key: jubjubPointHex(DELEGATE.key.publicKey), cap: '1000', period: 600 }, null] };
    const v = view({ state: readyState({ pendingPolicy: { policy, executableAfter: NOW - 30 } }) });
    expect(v.pending.policy?.policy).toEqual(policy);
    expect(v.pending.policy?.timing.phase).toBe('due');
  });

  it('shows a pending guardian change as counts and times', () => {
    const config = { ...readyState().ledger!.recovery, guardians: [commitmentOf(GUARDIANS[0]), null, null, null, null], threshold: 1 };
    const v = view({ state: readyState({ pendingGuardians: { config, executableAfter: NOW + 1000 } }) });
    expect(v.pending.guardians).toMatchObject({ guardians: { count: 1, threshold: 1, enabled: true }, timing: { phase: 'waiting' } });
    expect(JSON.stringify(v.pending.guardians)).not.toContain(commitmentOf(GUARDIANS[0]));
  });

  it('a vault with recovery off', () => {
    const off = { guardians: [null, null, null, null, null], threshold: 0, recoveryDelay: 60, cooldown: 120, expiryWindow: 600 };
    const v = view({ state: readyState({ recovery: off }), record: readyRecord({ agreedConfig: agreedPin({ guardians: [], guardianThreshold: 0 }) }) });
    expect(v.guardians).toMatchObject({ count: 0, threshold: 0, enabled: false });
    expect(v.funding.open).toBe(true);
  });

  it('refuses a now that is not unix seconds', () => {
    expect(() => view({ now: Date.now() + 0.5 })).toThrow(TypeError);
    expect(() => view({ now: -1 })).toThrow(TypeError);
  });
});

describe('a deposit of an amount: the first-payout drill', () => {
  const empty = (input: Partial<MidnightVaultViewInput> = {}) => view({ state: readyState({}, { balance: '0' }), ...input });
  const landedPayout = (state: MidnightStoredRequest['state']): MidnightStoredRequest => ({
    request: { kind: 'payout', digest: '55'.repeat(32) } as unknown as MidnightRequestFile,
    approvals: [],
    state,
    updatedAt: NOW * 1000,
  });
  const entry = (circuits: string[]): MidnightVaultHistoryEntry => ({ txHash: '66'.repeat(32), blockHeight: 10, blockTime: NOW - 500, kind: 'call', circuits, balanceChange: '-1' });

  it('lets the vault hold up to 10 NIGHT before a threshold payout', () => {
    expect(MIDNIGHT_FIRST_PAYOUT_DRILL_LIMIT).toBe(NIGHT(10));
    expect(midnightDepositGate(empty(), NIGHT(10)).open).toBe(true);
    const over = midnightDepositGate(empty(), String(BigInt(NIGHT(10)) + 1n));
    expect(over.reasons).toEqual(['FIRST_PAYOUT_PENDING']);
    expect(over.blocks).toEqual(['FIRST_PAYOUT_PENDING']);
  });

  it('counts what the vault already holds', () => {
    const holding = view({ state: readyState({}, { balance: NIGHT(8) }) });
    expect(midnightDepositGate(holding, NIGHT(2)).open).toBe(true);
    expect(midnightDepositGate(holding, NIGHT(3)).reasons).toEqual(['FIRST_PAYOUT_PENDING']);
  });

  it('opens once a threshold payout landed, in the record or in the history', () => {
    expect(midnightDepositGate(empty({ record: readyRecord({ requests: [landedPayout('landed')] }) }), NIGHT(500)).open).toBe(true);
    expect(midnightDepositGate(empty({ history: [entry(['execute'])] }), NIGHT(500)).open).toBe(true);
    expect(view({ history: [entry(['execute'])] }).firstPayoutLanded).toBe(true);
  });

  it('does not count a payout still on its way, or a delegate payout', () => {
    expect(midnightDepositGate(empty({ record: readyRecord({ requests: [landedPayout('submitted')] }) }), NIGHT(11)).open).toBe(false);
    expect(midnightDepositGate(empty({ history: [entry(['delegatePayout']), { ...entry(['execute']), kind: 'deploy' }] }), NIGHT(11)).open).toBe(false);
  });

  it('keeps every reason of the view, a pending recovery among them', () => {
    const blocked = view({ record: readyRecord({ agreedConfig: null }), state: readyState({}, { balance: '0' }) });
    expect(midnightDepositGate(blocked, NIGHT(11)).reasons).toEqual(['NOT_VERIFIED', 'FIRST_PAYOUT_PENDING']);
    const recovering = view({ state: readyState({ pendingRecovery: { ...ownerSet([OUTSIDER], 1), executableAfter: NOW + 60, expiresAfter: NOW + 660, approvedBy: [true, true, false, false, false] } }, { balance: '0' }) });
    expect(midnightDepositGate(recovering, NIGHT(1))).toEqual({ open: false, reasons: ['RECOVERY_PENDING'], blocks: ['RECOVERY_PENDING'] });
    expect(midnightDepositGate(recovering, NIGHT(11)).reasons).toEqual(['RECOVERY_PENDING', 'FIRST_PAYOUT_PENDING']);
  });

  it('a vault this wallet cannot fund stays closed for any amount', () => {
    expect(midnightDepositGate(view({ state: null }), '1').reasons).toEqual(['STATE_UNAVAILABLE']);
  });

  it.each(['0', '-1', '1.5', '01', '', ' 1', '1e6'])('refuses the amount %j', amount => {
    expect(() => midnightDepositGate(empty(), amount)).toThrow(RangeError);
  });
});

describe('the fixture', () => {
  it('names the vault the requests specs use', () => {
    expect(readyState().contractAddress).toBe(CONTRACT);
    const state: MidnightVaultChainState = readyState();
    expect(Object.keys(state.verifierKeys)).toHaveLength(18);
  });
});
