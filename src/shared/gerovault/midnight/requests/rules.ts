/**
 * The content rules: what the contract would refuse, judged before anyone signs. Each check
 * mirrors an assertion of the compiled contract (`src/chains/midnight/vault/build`):
 * - owner sets: `_checkOwnerSet`, `_checkSeparation`;
 * - policies: `_checkPolicy`, `_checkNarrowing`;
 * - guardian sets: `_guardianSetFrom`, `_checkRecoveryConfig`;
 * - payouts: the `execute` checks.
 *
 * Where the contract leaves a case open, the wallet is stricter. Every key is point-validated, and
 * a key this device knows as a guardian's is never an owner's or a delegate's. A rule that needs
 * the chain uses the state read and is skipped without one; the review then refuses or warns, as
 * `STATE_UNAVAILABLE` and `STATE_UNREAD` say.
 *
 * Points compare by their encoding: `jubjubPointFromHex` takes only coordinates below the field
 * modulus, so a point has one lowercase hex spelling.
 */
import type { MidnightVaultBuildConstants } from '@/chains/midnight/vault/build';
import { checkJubjubPoint, isUpgradePublicKey, jubjubPointFromHex } from '@/shared/gerovault/midnight/keys';
import type {
  MidnightGuardianSetBody,
  MidnightOwnerSetBody,
  MidnightPolicyBody,
  MidnightRecoveryConfigBody,
  MidnightRefusalCode,
  MidnightVaultLedgerView,
  MidnightVaultNetwork,
} from '@/modules/gerovault/midnight/contracts';
import { userAddressBytes } from './address';

export interface RuleContext {
  readonly network: MidnightVaultNetwork;
  /** The vault build's constants; undefined for a build this wallet does not pin. */
  readonly constants: MidnightVaultBuildConstants | undefined;
  /** The decoded state just read, or null without one. */
  readonly ledger: MidnightVaultLedgerView | null;
  /** Guardian keys this device holds cards for (owners' devices). */
  readonly guardianKeys: readonly string[];
}

type Refusals = Set<MidnightRefusalCode>;

const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;
const MIN_DELEGATE_PERIOD = 600;
const ZERO32 = '00'.repeat(32);

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

function hasDuplicates(values: readonly string[]): boolean {
  return new Set(values).size !== values.length;
}

/** A key that passes point validation: on the curve, in the subgroup, not the identity. */
export function isValidKey(hex: string): boolean {
  return checkJubjubPoint(jubjubPointFromHex(hex)).ok === true;
}

function present<T>(values: readonly (T | null)[]): T[] {
  return values.filter((v): v is T => v !== null);
}

/** Owner approval keys of the current and the pending owner set. */
function ownerKeysOnChain(ledger: MidnightVaultLedgerView | null): string[] {
  if (!ledger) return [];
  return [...present(ledger.owners), ...present(ledger.pendingOwners?.owners ?? [])].map(o => o.approvalKey);
}

/** Delegate keys of the current and the pending policy. */
function delegateKeysOnChain(ledger: MidnightVaultLedgerView | null): string[] {
  if (!ledger) return [];
  return [...present(ledger.policy.delegates), ...present(ledger.pendingPolicy?.policy.delegates ?? [])].map(d => d.key);
}

function inRange(value: string | number, min: bigint, max: bigint): boolean {
  const n = BigInt(value);
  return n >= min && n <= max;
}

/** An owner set as `_checkOwnerSet` and `_checkSeparation` would take it. */
export function ownerSetRefusals(set: MidnightOwnerSetBody, context: RuleContext, out: Refusals): void {
  if (context.constants && set.owners.length !== context.constants.ownerSlots) out.add('OWNER_SET_INVALID');
  const owners = present(set.owners);
  for (const owner of owners) {
    if (!isValidKey(owner.approvalKey)) out.add('KEY_INVALID');
    if (owner.upgradeKey === ZERO32 || !isUpgradePublicKey(owner.upgradeKey)) out.add('KEY_INVALID');
  }
  if (hasDuplicates(owners.map(o => o.approvalKey)) || hasDuplicates(owners.map(o => o.upgradeKey))) out.add('KEY_REUSED');
  if (set.threshold < 1 || set.threshold > owners.length) out.add('THRESHOLD_INVALID');
  const delegates = new Set(delegateKeysOnChain(context.ledger));
  if (owners.some(o => delegates.has(o.approvalKey))) out.add('KEY_REUSED');
  const guardians = new Set(context.guardianKeys);
  if (owners.some(o => guardians.has(o.approvalKey))) out.add('GUARDIAN_IS_OWNER');
}

/** A policy as `_checkPolicy` and `_checkSeparation` would take it. */
export function policyRefusals(policy: MidnightPolicyBody, context: RuleContext, out: Refusals): void {
  if (context.constants && (policy.whitelist.length !== context.constants.whitelistEntries || policy.delegates.length !== context.constants.delegateSlots)) {
    out.add('POLICY_INVALID');
  }
  const recipients: string[] = [];
  for (const entry of present(policy.whitelist)) {
    const bytes = userAddressBytes(entry.recipient, context.network);
    if (!bytes) {
      out.add('RECIPIENT_INVALID');
      continue;
    }
    const recipient = hexOf(bytes);
    if (recipient === ZERO32) out.add('POLICY_INVALID');
    recipients.push(recipient);
  }
  if (hasDuplicates(recipients)) out.add('POLICY_INVALID');

  const delegates = present(policy.delegates);
  for (const delegate of delegates) {
    if (!isValidKey(delegate.key)) out.add('KEY_INVALID');
    if (!inRange(delegate.cap, 1n, U128_MAX) || !inRange(delegate.period, BigInt(MIN_DELEGATE_PERIOD), U64_MAX)) out.add('POLICY_INVALID');
  }
  const keys = delegates.map(d => d.key);
  if (hasDuplicates(keys)) out.add('KEY_REUSED');
  const owners = new Set([...ownerKeysOnChain(context.ledger), ...context.guardianKeys]);
  if (keys.some(key => owners.has(key))) out.add('KEY_REUSED');
}

/** Whether `next` only narrows `current`, as `_checkNarrowing` decides. */
export function narrows(current: MidnightPolicyBody, next: MidnightPolicyBody, network: MidnightVaultNetwork): boolean {
  if (current.whitelistEnabled && !next.whitelistEnabled) return false;
  const bytes = (recipient: string) => {
    const b = userAddressBytes(recipient, network);
    return b ? hexOf(b) : undefined;
  };
  for (const entry of present(next.whitelist)) {
    const recipient = bytes(entry.recipient);
    const covered = present(current.whitelist).some(c => recipient !== undefined && bytes(c.recipient) === recipient && (entry.scope === 'quorumOnly' || c.scope === 'any'));
    if (!covered) return false;
  }
  for (let k = 0; k < next.delegates.length; k += 1) {
    const n = next.delegates[k];
    if (n === null) continue;
    const c = current.delegates[k] ?? null;
    if (c === null || c.key !== n.key) return false;
    if (BigInt(n.cap) > BigInt(c.cap) || n.period < c.period) return false;
  }
  return true;
}

/** Recovery settings and the guardian threshold, as `_checkRecoveryConfig` would take them. */
function settingsRefusals(config: Omit<MidnightRecoveryConfigBody, 'guardians'>, guardians: number, context: RuleContext, out: Refusals): void {
  const t = config.threshold;
  if (!((guardians === 0 && t === 0) || (t >= 1 && t <= guardians && 2 * t > guardians))) out.add('GUARDIAN_THRESHOLD_INVALID');
  const constants = context.constants;
  if (constants && (config.recoveryDelay < constants.minRecoveryDelaySeconds || config.expiryWindow !== constants.expiryWindowSeconds || config.cooldown !== constants.cooldownSeconds)) {
    out.add('RECOVERY_SETTINGS_INVALID');
  }
}

/** A guardian set as `_guardianSetFrom` and `_checkRecoveryConfig` would take it. */
export function guardianSetRefusals(set: MidnightGuardianSetBody, context: RuleContext, out: Refusals): void {
  if (context.constants && set.guardians.length !== context.constants.guardianSlots) out.add('RECOVERY_SETTINGS_INVALID');
  const guardians = present(set.guardians);
  for (const guardian of guardians) if (!isValidKey(guardian.key)) out.add('KEY_INVALID');
  const keys = guardians.map(g => g.key);
  if (hasDuplicates(keys)) out.add('KEY_REUSED');
  const owners = new Set(ownerKeysOnChain(context.ledger));
  if (keys.some(key => owners.has(key))) out.add('GUARDIAN_IS_OWNER');
  const delegates = new Set(delegateKeysOnChain(context.ledger));
  if (keys.some(key => delegates.has(key))) out.add('KEY_REUSED');
  settingsRefusals(set, guardians.length, context, out);
}

/** A payout's amount and recipient; `whitelisted` is null when the whitelist is off or unread. */
export function payoutRefusals(body: { readonly recipient: string; readonly amount: string }, context: RuleContext, out: Refusals): { readonly whitelisted: boolean | null } {
  if (!inRange(body.amount, 1n, U128_MAX)) out.add('AMOUNT_INVALID');
  const bytes = userAddressBytes(body.recipient, context.network);
  if (!bytes) {
    out.add('RECIPIENT_INVALID');
    return { whitelisted: null };
  }
  const policy = context.ledger?.policy;
  if (!policy?.whitelistEnabled) return { whitelisted: null };
  const recipient = hexOf(bytes);
  const listed = present(policy.whitelist).some(entry => {
    const listedBytes = userAddressBytes(entry.recipient, context.network);
    return listedBytes !== undefined && hexOf(listedBytes) === recipient;
  });
  if (!listed) out.add('RECIPIENT_NOT_WHITELISTED');
  return { whitelisted: listed };
}

// -------------------------------------------------------------------------------------------------
// Comparing a body with what the chain holds, labels left out

export function sameOwnerSet(a: MidnightOwnerSetBody, b: MidnightOwnerSetBody): boolean {
  return a.threshold === b.threshold && a.owners.length === b.owners.length && a.owners.every((slot, i) => {
    const other = b.owners[i];
    return slot === null || other === null ? slot === other : slot.approvalKey === other.approvalKey && slot.upgradeKey === other.upgradeKey;
  });
}

export function samePolicy(a: MidnightPolicyBody, b: MidnightPolicyBody, network: MidnightVaultNetwork): boolean {
  const recipient = (value: string) => {
    const bytes = userAddressBytes(value, network);
    return bytes ? hexOf(bytes) : `invalid:${value}`;
  };
  return a.whitelistEnabled === b.whitelistEnabled
    && a.whitelist.length === b.whitelist.length
    && a.whitelist.every((entry, i) => {
      const other = b.whitelist[i];
      return entry === null || other === null ? entry === other : recipient(entry.recipient) === recipient(other.recipient) && entry.scope === other.scope;
    })
    && a.delegates.length === b.delegates.length
    && a.delegates.every((slot, i) => {
      const other = b.delegates[i];
      return slot === null || other === null ? slot === other : slot.key === other.key && BigInt(slot.cap) === BigInt(other.cap) && slot.period === other.period;
    });
}

export function sameRecoveryConfig(a: MidnightRecoveryConfigBody, b: MidnightRecoveryConfigBody): boolean {
  return a.threshold === b.threshold && a.recoveryDelay === b.recoveryDelay && a.cooldown === b.cooldown && a.expiryWindow === b.expiryWindow
    && a.guardians.length === b.guardians.length && a.guardians.every((g, i) => g === b.guardians[i]);
}

/** The owner set of a body or a chain value, without labels or other fields. */
export function ownerSetOf(set: MidnightOwnerSetBody): MidnightOwnerSetBody {
  return { owners: set.owners.map(slot => (slot === null ? null : { approvalKey: slot.approvalKey, upgradeKey: slot.upgradeKey })), threshold: set.threshold };
}
