/**
 * GeroVault on Midnight: the vault screen's read model (workstream w10).
 *
 * `midnightVaultView` turns one stored vault record, one decoded state read of its contract and
 * the pinned build of the record into what the vault screen shows, and into the deposit gate. Pure:
 * no network, no store, no clock (the caller passes `now`), no secret. Everything it returns is
 * JSON-safe and frozen.
 *
 * Sources, and which one wins:
 * - The chain state is the only source of owners, threshold, guardians, pending changes, a pending
 *   recovery and the upgrade authority (#1749: the alert reads chain state alone). The record adds
 *   only local labels and this device's verifications, matched by key; a stored owner the chain
 *   does not list is never shown as an owner.
 * - Verifier keys are checked here against the record's pinned build (the manifest's SHA-256 per
 *   circuit, which `build.spec.ts` ties to the audited key files), whatever the client's own
 *   `operations` answer says. Both must pass: the client's answer can add a reason, never remove one.
 * - The upgrade authority is compared here with the owners' upgrade keys and threshold on chain
 *   (#1748), whatever the client's `committee.check` says; the client's answer only names the kind
 *   of difference (interim, temporary), and its `drift` is honoured even when the keys match here.
 * - "Verified here" is recomputed: the verification set rebuilt from the chain state must have the
 *   digest of the record's `agreedConfig`. The cached `lastCheck` is display only and never read.
 *   After an applied owner, policy or guardian change the two differ and the gate stays closed
 *   (`CONFIG_CHANGED`) until this device's user has verified the new configuration
 *   (`vaultReverify.ts`): nothing here ever takes the chain's configuration as verified.
 *
 * Guardians appear as counts only (#1747: the ledger shows how many guardians a vault has, never
 * who), and so does a pending recovery's approval: no commitment, slot or key of a guardian is in
 * the view. Labels are the stored claims as read: show them only through `displayLabel`.
 *
 * The gate is the wallet's own: it says whether THIS wallet sends a deposit (#1747, #1748). The
 * background re-runs it on a fresh read before it builds a deposit; a view over an older read is
 * for display. A pending recovery closes it (`RECOVERY_PENDING`, `vaultFunding.ts`): the contract
 * takes a deposit whatever is pending, and anyone can apply a due recovery. It says nothing about
 * payouts, which owners can still make.
 */
import {
  MIDNIGHT_VAULT_CIRCUITS,
  isMidnightVaultBuildAllowed,
  midnightVaultBuild,
  type MidnightVaultBuild,
  type MidnightVaultCircuit,
} from '@/chains/midnight/vault/build';
import {
  fieldElementFromHex,
  jubjubPointFromHex,
  verificationDigest,
  type FieldElement,
  type KeyCardRole,
  type MidnightVerificationSet,
} from '@/shared/gerovault/midnight/keys';
import { userAddressBytes } from '@/shared/gerovault/midnight/requests/address';
import {
  GEROVAULT_MIDNIGHT_NETWORKS,
  MIDNIGHT_FIRST_PAYOUT_DRILL_LIMIT,
  type Hex32,
  type JubjubPointHex,
  type MidnightCommitteeCheck,
  type MidnightOperationCheck,
  type MidnightOwnerPublicKeys,
  type MidnightOwnerSetBody,
  type MidnightOwnerVerification,
  type MidnightPolicyBody,
  type MidnightRecoveryConfigBody,
  type MidnightVaultChainState,
  type MidnightVaultHistoryEntry,
  type MidnightVaultLedgerView,
  type MidnightVaultLifecycle,
  type MidnightVaultNetwork,
  type MidnightVaultOrigin,
  type MidnightVaultProfile,
  type MidnightVaultRecord,
  type MidnightVaultStatus,
  type StarAmount,
  type UnixSeconds,
  type UpgradeKeyHex,
} from '../contracts';
import { fundingGate, type MidnightFundingGate, type MidnightFundingReason } from './vaultFunding';
import {
  changeTiming,
  cooldownActive,
  isUnixSeconds,
  recoveryTiming,
  type MidnightChangeTiming,
  type MidnightRecoveryTiming,
} from './vaultTiming';

// =================================================================================================
// The view

export interface MidnightVaultViewInput {
  readonly record: MidnightVaultRecord;
  /** The latest state read of the record's contract; null when none could be made. */
  readonly state: MidnightVaultChainState | null;
  /** Unix seconds, this device's clock. */
  readonly now: UnixSeconds;
  /**
   * The vault's history as read (`VaultChainClient.history`), when the screen has it. Used only to
   * see whether a threshold payout has landed, beside the record's own landed payout requests.
   */
  readonly history?: readonly MidnightVaultHistoryEntry[];
}

/** An owner as the chain lists it, with what this device knows about it. */
export interface MidnightOwnerView extends MidnightOwnerPublicKeys {
  /** 0-based slot in the contract's owner array. */
  readonly slot: number;
  /** The local label of the stored owner with these two keys; show it through `displayLabel`. */
  readonly label?: string;
  /** The record holds an owner with exactly these two keys. */
  readonly known: boolean;
  /** This device's verification of this owner, of the agreed configuration; null when none. */
  readonly verification: MidnightOwnerVerification | null;
}

/** An owner of a proposed set (a pending owner change or recovery). */
export interface MidnightProposedOwnerView extends MidnightOwnerView {
  /** Already an owner on chain, with the same two keys. */
  readonly current: boolean;
}

/** Guardians as a count: never a commitment, a slot or a key. */
export interface MidnightGuardiansView {
  readonly count: number;
  /** Approvals a recovery needs; 0 with recovery off. */
  readonly threshold: number;
  readonly enabled: boolean;
  /** Seconds. */
  readonly recoveryDelay: number;
  readonly cooldown: number;
  readonly expiryWindow: number;
}

export interface MidnightPendingOwnersView {
  readonly owners: readonly MidnightProposedOwnerView[];
  readonly threshold: number;
  readonly timing: MidnightChangeTiming;
}

export interface MidnightPendingPolicyView {
  readonly policy: MidnightPolicyBody;
  readonly timing: MidnightChangeTiming;
}

export interface MidnightPendingGuardiansView {
  readonly guardians: MidnightGuardiansView;
  readonly timing: MidnightChangeTiming;
}

export interface MidnightPendingRecoveryView {
  /** The proposed owners, in clear, as the chain holds them. */
  readonly owners: readonly MidnightProposedOwnerView[];
  readonly threshold: number;
  /** Guardian approvals the chain records for it, and how many the vault needs: counts only. */
  readonly approvals: number;
  readonly approvalsNeeded: number;
  readonly timing: MidnightRecoveryTiming;
}

/**
 * The banner of a pending recovery, from chain state alone:
 * - `pending`: an apply can still land (phases `waiting` to `closing`);
 * - `expired`: it can no longer apply and anyone can clear it.
 */
export type MidnightRecoveryAlert = 'pending' | 'expired';

/**
 * - `owners`: the owners' upgrade keys at the owner threshold;
 * - `interim`: the deployer's key, before the completion update (the client's answer);
 * - `temporary`: the old owners' keys after a recovery (the client's answer);
 * - `drift`: anything else.
 */
export type MidnightAuthorityKind = 'owners' | 'interim' | 'temporary' | 'drift';

export interface MidnightAuthorityView {
  readonly keys: readonly UpgradeKeyHex[];
  readonly threshold: number;
  readonly counter: string;
  /** The keys, as a set, are the owners' upgrade keys and the threshold is the owner threshold (at least 1). */
  readonly matchesOwners: boolean;
  /** #1748: the authority differs from the owners, or the client found it does. */
  readonly drift: boolean;
  readonly kind: MidnightAuthorityKind;
  /** The client's own answer, for the Details layer. */
  readonly clientCheck: MidnightCommitteeCheck;
}

/** Every verifier key on chain against the record's pinned build. */
export interface MidnightVerifierKeyReport {
  readonly buildId: string;
  /** Circuits whose key on chain is the build's, in contract order. */
  readonly matching: readonly MidnightVaultCircuit[];
  /** Circuits of the build with no key on chain, in contract order. */
  readonly missing: readonly MidnightVaultCircuit[];
  /** `missing` is part of the build's deferred set: a split deployment before its completion. */
  readonly missingDeferredOnly: boolean;
  /** Circuits whose key on chain is not the build's, in contract order. */
  readonly mismatched: readonly MidnightVaultCircuit[];
  /** Operations on chain the build does not have, sorted. */
  readonly unexpected: readonly string[];
  /** Every circuit present and matching, nothing else. */
  readonly complete: boolean;
  /** The client's own answer, for the Details layer. */
  readonly clientCheck: MidnightOperationCheck;
  /** The client listed the record's build among those the keys are consistent with. */
  readonly clientListsBuild: boolean;
}

export interface MidnightVaultView {
  readonly vaultId: Hex32;
  readonly network: MidnightVaultNetwork;
  readonly contractAddress: Hex32;
  /** The local name as stored; show it through `displayLabel`. */
  readonly name?: string;
  readonly status: MidnightVaultStatus;
  readonly origin: MidnightVaultOrigin;
  /** The lifecycle badge, as the record holds it. */
  readonly lifecycle: MidnightVaultLifecycle;
  readonly successor: Hex32 | null;
  readonly roles: readonly KeyCardRole[];
  /** The record's build; `profile` null for a build this wallet does not pin. */
  readonly build: { readonly buildId: string; readonly profile: MidnightVaultProfile | null; readonly testDelays: boolean };
  /** "Read from ... at block ...": null without a usable read. */
  readonly stateRead: { readonly source: string; readonly blockHeight: number; readonly blockHash: Hex32; readonly blockTime: UnixSeconds; readonly readAt: number } | null;
  /** NIGHT the contract holds, in STAR; null without a usable read. */
  readonly balance: StarAmount | null;
  /** Null without a decoded state. */
  readonly owners: readonly MidnightOwnerView[] | null;
  readonly threshold: number | null;
  readonly guardians: MidnightGuardiansView | null;
  readonly pending: {
    readonly owners: MidnightPendingOwnersView | null;
    readonly policy: MidnightPendingPolicyView | null;
    readonly guardians: MidnightPendingGuardiansView | null;
  };
  readonly recovery: MidnightPendingRecoveryView | null;
  readonly recoveryAlert: MidnightRecoveryAlert | null;
  /** The recovery cool-down on chain; null when none was ever set. */
  readonly cooldown: { readonly until: UnixSeconds; readonly active: boolean } | null;
  /** Null without a decoded state. */
  readonly authority: MidnightAuthorityView | null;
  /** Null without a usable read. */
  readonly verifierKeys: MidnightVerifierKeyReport | null;
  /** A threshold payout has landed (the record or the history shows one). */
  readonly firstPayoutLanded: boolean;
  /** The gate for any deposit; a given amount also meets the first-payout drill (`midnightDepositGate`). */
  readonly funding: MidnightFundingGate;
}

// =================================================================================================
// Helpers

const HEX64 = /^[0-9a-f]{64}$/;
const STAR = /^(0|[1-9][0-9]*)$/;

const present = <T>(slots: readonly (T | null)[]): { readonly value: T; readonly slot: number }[] =>
  slots.flatMap((value, slot) => (value === null || value === undefined ? [] : [{ value, slot }]));

function sameKeySet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length || new Set(a).size !== a.length || new Set(b).size !== b.length) return false;
  const set = new Set(b);
  return a.every(key => set.has(key));
}

/** The record's stored owner with exactly these two keys. */
function storedOwner(record: MidnightVaultRecord, keys: MidnightOwnerPublicKeys) {
  return present(record.participants.owners).find(({ value }) => value.approvalKey === keys.approvalKey && value.upgradeKey === keys.upgradeKey)?.value;
}

function verificationOf(record: MidnightVaultRecord, approvalKey: JubjubPointHex): MidnightOwnerVerification | null {
  const agreed = record.agreedConfig?.digest;
  if (!agreed) return null;
  const found = record.verifications.find(v => v.approvalKey === approvalKey && v.verificationDigest === agreed);
  return found ? Object.freeze({ ...found }) : null;
}

function ownerView(record: MidnightVaultRecord, keys: MidnightOwnerPublicKeys, slot: number): MidnightOwnerView {
  const stored = storedOwner(record, keys);
  return Object.freeze({
    slot,
    approvalKey: keys.approvalKey,
    upgradeKey: keys.upgradeKey,
    ...(stored?.label !== undefined ? { label: stored.label } : {}),
    known: stored !== undefined,
    verification: verificationOf(record, keys.approvalKey),
  });
}

function ownersOf(record: MidnightVaultRecord, set: { readonly owners: readonly (MidnightOwnerPublicKeys | null)[] }): MidnightOwnerView[] {
  return present(set.owners).map(({ value, slot }) => ownerView(record, value, slot));
}

function proposedOwnersOf(record: MidnightVaultRecord, proposed: MidnightOwnerSetBody, ledger: MidnightVaultLedgerView): MidnightProposedOwnerView[] {
  const current = present(ledger.owners).map(({ value }) => value);
  return present(proposed.owners).map(({ value, slot }) => Object.freeze({
    ...ownerView(record, value, slot),
    current: current.some(owner => owner.approvalKey === value.approvalKey && owner.upgradeKey === value.upgradeKey),
  }));
}

function guardiansOf(config: MidnightRecoveryConfigBody): MidnightGuardiansView {
  const count = present(config.guardians).length;
  return Object.freeze({
    count,
    threshold: config.threshold,
    enabled: count > 0 && config.threshold > 0,
    recoveryDelay: config.recoveryDelay,
    cooldown: config.cooldown,
    expiryWindow: config.expiryWindow,
  });
}

function authorityOf(state: MidnightVaultChainState, ledger: MidnightVaultLedgerView): MidnightAuthorityView {
  const ownerKeys = present(ledger.owners).map(({ value }) => value.upgradeKey);
  const { threshold, counter, check } = state.committee;
  const keys: readonly string[] = Array.isArray(state.committee.keys) ? state.committee.keys : [];
  const wellFormed = keys.every(key => typeof key === 'string' && HEX64.test(key));
  const matchesOwners = wellFormed
    && ownerKeys.length > 0
    && sameKeySet(keys, ownerKeys)
    && Number.isSafeInteger(threshold)
    && threshold >= 1
    && threshold === ledger.threshold
    && threshold <= keys.length;
  const drift = !matchesOwners || check === 'drift';
  const kind: MidnightAuthorityKind = !drift ? 'owners' : !matchesOwners && (check === 'interim' || check === 'temporary') ? check : 'drift';
  return Object.freeze({ keys: Object.freeze([...keys]), threshold, counter, matchesOwners, drift, kind, clientCheck: check });
}

function verifierKeysOf(state: MidnightVaultChainState, build: MidnightVaultBuild): MidnightVerifierKeyReport {
  const onChain = state.verifierKeys && typeof state.verifierKeys === 'object' ? state.verifierKeys : {};
  const has = (name: string) => Object.prototype.hasOwnProperty.call(onChain, name);
  const matching: MidnightVaultCircuit[] = [];
  const missing: MidnightVaultCircuit[] = [];
  const mismatched: MidnightVaultCircuit[] = [];
  for (const circuit of MIDNIGHT_VAULT_CIRCUITS) {
    if (!has(circuit)) missing.push(circuit);
    else if (onChain[circuit] === build.circuits[circuit].verifierKey.sha256) matching.push(circuit);
    else mismatched.push(circuit);
  }
  const unexpected = Object.keys(onChain).filter(name => !(MIDNIGHT_VAULT_CIRCUITS as readonly string[]).includes(name)).sort();
  const deferred = new Set<string>(build.deferred);
  return Object.freeze({
    buildId: build.buildId,
    matching: Object.freeze(matching),
    missing: Object.freeze(missing),
    missingDeferredOnly: missing.length > 0 && missing.every(circuit => deferred.has(circuit)),
    mismatched: Object.freeze(mismatched),
    unexpected: Object.freeze(unexpected),
    complete: missing.length === 0 && mismatched.length === 0 && unexpected.length === 0,
    clientCheck: state.operations,
    clientListsBuild: Array.isArray(state.builds) && state.builds.includes(build.buildId),
  });
}

/**
 * The verification set the chain state describes (the keys library's `MidnightVerificationSet`),
 * or undefined when the state holds something no set can (a key or a commitment that does not
 * decode, a whitelist address of another network). The gate compares its digest with the one this
 * device verified; the re-verification (`vaultReverify.ts`) lists what differs between the two.
 */
export function midnightChainVerificationSet(record: MidnightVaultRecord, build: MidnightVaultBuild, ledger: MidnightVaultLedgerView): MidnightVerificationSet | undefined {
  const owners = present(ledger.owners).map(({ value }) => ({ approvalKey: jubjubPointFromHex(value.approvalKey), upgradeKey: value.upgradeKey }));
  const whitelist = present(ledger.policy.whitelist).map(({ value }) => ({ bytes: userAddressBytes(value.recipient, record.network), scope: value.scope }));
  const guardians = present(ledger.recovery.guardians).map(({ value }) => fieldElementFromHex(value));
  if (owners.some(o => !o.approvalKey) || whitelist.some(w => !w.bytes) || guardians.some(g => g === undefined)) return undefined;
  const toHex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return {
    network: record.network,
    build: build.buildId,
    buildHash: build.buildHash,
    owners: owners.map(o => ({ approvalKey: o.approvalKey!, upgradeKey: o.upgradeKey })),
    threshold: ledger.threshold,
    changeDelay: ledger.changeDelay,
    whitelistEnabled: ledger.policy.whitelistEnabled,
    whitelist: whitelist.map(w => ({ recipient: toHex(w.bytes!), scope: w.scope })),
    guardians: guardians as FieldElement[],
    guardianThreshold: ledger.recovery.threshold,
    recoveryDelay: ledger.recovery.recoveryDelay,
    cooldown: ledger.recovery.cooldown,
    expiryWindow: ledger.recovery.expiryWindow,
  };
}

/** The digest of the set the chain state describes, or undefined when no set can be made of it. */
function chainVerificationDigest(record: MidnightVaultRecord, build: MidnightVaultBuild, ledger: MidnightVaultLedgerView): Hex32 | undefined {
  const set = midnightChainVerificationSet(record, build, ledger);
  if (!set) return undefined;
  try {
    return verificationDigest(set);
  } catch {
    return undefined;
  }
}

function firstPayoutLanded(record: MidnightVaultRecord, history: readonly MidnightVaultHistoryEntry[] | undefined): boolean {
  if (record.requests.some(r => r.request.kind === 'payout' && r.state === 'landed')) return true;
  return (history ?? []).some(entry => entry.kind === 'call' && entry.circuits.includes('execute'));
}

// =================================================================================================
// The model

/** The vault screen's view of one vault. Throws a `TypeError` only for a malformed `now`. */
export function midnightVaultView(input: MidnightVaultViewInput): MidnightVaultView {
  const { record, now, history } = input;
  if (!isUnixSeconds(now)) throw new TypeError('now is unix seconds');
  const reasons = new Set<MidnightFundingReason>();

  // The record.
  if (record.status !== 'accepted') reasons.add('NOT_ACCEPTED');
  if (!GEROVAULT_MIDNIGHT_NETWORKS.includes(record.network)) reasons.add('NETWORK_CLOSED');
  const pinned = midnightVaultBuild(record.build);
  const build = pinned && isMidnightVaultBuildAllowed(record.build, record.network) ? pinned : undefined;
  if (!build) reasons.add('BUILD_UNKNOWN');
  if (record.lifecycle === 'deploying') reasons.add('LIFECYCLE_DEPLOYING');
  if (record.lifecycle === 'incomplete') reasons.add('LIFECYCLE_INCOMPLETE');
  if (record.lifecycle === 'temporary') reasons.add('LIFECYCLE_TEMPORARY');
  if (record.lifecycle === 'moved' || record.successor !== null) reasons.add('LIFECYCLE_MOVED');
  if (!record.agreedConfig) reasons.add('NOT_VERIFIED');

  // The state read: of this vault, or not used at all.
  const raw = input.state;
  const state = raw && raw.network === record.network && raw.contractAddress === record.contractAddress ? raw : null;
  if (!raw) reasons.add('STATE_UNAVAILABLE');
  else if (!state) reasons.add('STATE_OTHER_VAULT');
  const ledger = state?.ledger ?? null;
  if (state && !ledger) reasons.add('STATE_UNDECODED');
  if (ledger && ledger.network !== record.network) reasons.add('STATE_NETWORK_MISMATCH');

  // Verifier keys against the pinned build; the client's answer can only add a reason.
  const verifierKeys = state && build ? verifierKeysOf(state, build) : null;
  if (state) {
    if (state.operations === 'unknown-build') reasons.add('BUILD_NOT_MATCHED');
    if (state.operations === 'incomplete') reasons.add('VERIFIER_KEYS_MISSING');
  }
  if (verifierKeys) {
    if (!verifierKeys.clientListsBuild) reasons.add('BUILD_NOT_MATCHED');
    if (verifierKeys.missing.length) reasons.add('VERIFIER_KEYS_MISSING');
    if (verifierKeys.mismatched.length) reasons.add('VERIFIER_KEYS_MISMATCHED');
    if (verifierKeys.unexpected.length) reasons.add('VERIFIER_KEYS_UNEXPECTED');
  }

  // The upgrade authority against the owners on chain.
  const authority = state && ledger ? authorityOf(state, ledger) : null;
  if (authority?.kind === 'interim') reasons.add('AUTHORITY_INTERIM');
  if (authority?.kind === 'temporary') reasons.add('AUTHORITY_TEMPORARY');
  if (authority?.kind === 'drift') reasons.add('AUTHORITY_DRIFT');

  // What this device verified, against the configuration on chain.
  if (record.agreedConfig && ledger && build && chainVerificationDigest(record, build, ledger) !== record.agreedConfig.digest) {
    reasons.add('CONFIG_CHANGED');
  }

  // Pending changes and recovery, with their times.
  const recovery: MidnightPendingRecoveryView | null = ledger?.pendingRecovery ? Object.freeze({
    owners: Object.freeze(proposedOwnersOf(record, ledger.pendingRecovery, ledger)),
    threshold: ledger.pendingRecovery.threshold,
    approvals: ledger.pendingRecovery.approvedBy.filter(Boolean).length,
    approvalsNeeded: ledger.recovery.threshold,
    timing: recoveryTiming(ledger.pendingRecovery.executableAfter, ledger.pendingRecovery.expiresAfter, now),
  }) : null;
  const recoveryAlert: MidnightRecoveryAlert | null = !recovery ? null : recovery.timing.phase === 'expired' ? 'expired' : 'pending';
  // No deposit while the proposal can still apply: `deposit` does not check it, and `applyRecovery`
  // needs nobody's approval once it is due.
  if (recoveryAlert === 'pending') reasons.add('RECOVERY_PENDING');

  const balance = state && STAR.test(state.balance) ? state.balance : null;

  return Object.freeze({
    vaultId: record.vaultId,
    network: record.network,
    contractAddress: record.contractAddress,
    ...(record.name !== undefined ? { name: record.name } : {}),
    status: record.status,
    origin: record.origin,
    lifecycle: record.lifecycle,
    successor: record.successor,
    roles: Object.freeze([...new Set(record.self.map(self => self.role))]),
    build: Object.freeze({ buildId: record.build, profile: pinned?.profile ?? null, testDelays: pinned?.profile === 'test' }),
    stateRead: state ? Object.freeze({
      source: state.source,
      blockHeight: state.block.height,
      blockHash: state.block.hash,
      blockTime: state.block.time,
      readAt: state.readAt,
    }) : null,
    balance,
    owners: ledger ? Object.freeze(ownersOf(record, ledger)) : null,
    threshold: ledger ? ledger.threshold : null,
    guardians: ledger ? guardiansOf(ledger.recovery) : null,
    pending: Object.freeze({
      owners: ledger?.pendingOwners ? Object.freeze({
        owners: Object.freeze(proposedOwnersOf(record, ledger.pendingOwners, ledger)),
        threshold: ledger.pendingOwners.threshold,
        timing: changeTiming(ledger.pendingOwners.executableAfter, now),
      }) : null,
      policy: ledger?.pendingPolicy ? Object.freeze({
        policy: ledger.pendingPolicy.policy,
        timing: changeTiming(ledger.pendingPolicy.executableAfter, now),
      }) : null,
      guardians: ledger?.pendingGuardians ? Object.freeze({
        guardians: guardiansOf(ledger.pendingGuardians.config),
        timing: changeTiming(ledger.pendingGuardians.executableAfter, now),
      }) : null,
    }),
    recovery,
    recoveryAlert,
    cooldown: ledger && ledger.cooldownUntil > 0
      ? Object.freeze({ until: ledger.cooldownUntil, active: cooldownActive(ledger.cooldownUntil, now) })
      : null,
    authority,
    verifierKeys,
    firstPayoutLanded: firstPayoutLanded(record, history),
    funding: fundingGate(reasons),
  });
}

/**
 * The gate for a deposit of `amount` STAR from this wallet: the view's gate, plus the first-payout
 * drill. Until one threshold payout has landed, the vault holds at most
 * `MIDNIGHT_FIRST_PAYOUT_DRILL_LIMIT` (10 NIGHT): a deposit that would take its last read balance
 * above it is refused (`FIRST_PAYOUT_PENDING`). The limit counts what the vault holds, not each
 * deposit alone, so several small deposits cannot pass it. Throws a `RangeError` for an amount that
 * is not a positive decimal number of STAR: the screen checks what is typed first.
 */
export function midnightDepositGate(view: MidnightVaultView, amount: StarAmount): MidnightFundingGate {
  if (typeof amount !== 'string' || !STAR.test(amount) || amount === '0') throw new RangeError('A deposit is a positive whole number of STAR');
  const reasons = new Set(view.funding.reasons);
  if (!view.firstPayoutLanded) {
    // Without a balance the gate is already closed (no usable read); count it as empty here.
    const held = BigInt(view.balance ?? '0');
    if (held + BigInt(amount) > BigInt(MIDNIGHT_FIRST_PAYOUT_DRILL_LIMIT)) reasons.add('FIRST_PAYOUT_PENDING');
  }
  return fundingGate(reasons);
}
