/**
 * Change owners (GV-110): what a change of a native vault's owners or threshold is, the new vault it
 * becomes, what carries over to it and where the change stands. Pure: no store, no chain, no page.
 *
 * A native vault's keys and threshold are in its scripts, so they cannot change: the change is a new
 * vault (the successor) built with the same people minus or plus the change, every one of them at a
 * new index, and then a migration of everything into it (GV-32). Nothing here touches the old vault:
 * until the first part of the migration is signed, it stays as it was and works as before.
 */
import { MAX_OWNERS, MIN_OWNERS, MIN_THRESHOLD } from '@/shared/gerovault';
import { OWNER_CHANGE_TEXT, type VaultOwnerChange, type VaultRecord } from '@/modules/gerovault/contracts';
import { vaultFacts } from '@/modules/gerovault/detail/vaultFacts';

/** What happens to one owner: `keep` (a new key from the same wallet), `replace` (the same person, another wallet or device), `remove`. */
export type OwnerAction = 'keep' | 'replace' | 'remove';

const ACTION_LETTER: Readonly<Record<OwnerAction, string>> = { keep: 'k', replace: 'r', remove: 'x' };
const LETTER_ACTION: Readonly<Record<string, OwnerAction>> = { k: 'keep', r: 'replace', x: 'remove' };

export interface CurrentOwner {
  /** Payment key hash in the vault (hex): how the vault names the owner. */
  readonly credential: string;
  /** The name this device holds for the owner; never proof. Show it through `displayLabel`. */
  readonly label?: string;
  /** This wallet's own entry. */
  readonly self: boolean;
}

/** The change as the user chose it. */
export interface OwnerChangePlan {
  /** One action per current owner, in the vault's owner order. */
  readonly actions: readonly OwnerAction[];
  /** New owners, invited by name, handle or address in the new vault. */
  readonly added: number;
  /** The new vault's threshold. */
  readonly threshold: number;
}

/**
 * Why a plan cannot become a vault:
 * - `NO_CHANGE`: nobody replaced, removed or added, and the same threshold.
 * - `SELF_REMOVED`: this wallet removes itself. The new vault is created by one of its owners, so a
 *   co-owner who stays starts that change.
 * - `TOO_FEW_OWNERS` / `TOO_MANY_OWNERS`: the new vault's owner count is outside the template's range.
 * - `THRESHOLD_OUT_OF_RANGE`: below the template's minimum or above the new owner count.
 */
export type PlanProblem = 'NO_CHANGE' | 'SELF_REMOVED' | 'TOO_FEW_OWNERS' | 'TOO_MANY_OWNERS' | 'THRESHOLD_OUT_OF_RANGE';

/** The owners of a stored vault in script order, or undefined when its scripts do not read. */
export function currentOwners(record: VaultRecord): readonly CurrentOwner[] | undefined {
  const facts = vaultFacts(record);
  if (!facts) return undefined;
  return facts.participants
    .filter(p => p.role === 'owner')
    .map(p => ({ credential: p.credential, ...(p.label !== undefined ? { label: p.label } : {}), self: p.self }));
}

/** The vault's own threshold, or undefined when its scripts do not read. */
export function currentThreshold(record: VaultRecord): number | undefined {
  return vaultFacts(record)?.template.threshold;
}

/** Nothing changed yet: everyone kept, nobody added, the same threshold. */
export function initialPlan(record: VaultRecord): OwnerChangePlan | undefined {
  const owners = currentOwners(record);
  const threshold = currentThreshold(record);
  if (!owners || threshold === undefined) return undefined;
  return { actions: owners.map(() => 'keep'), added: 0, threshold };
}

/** How many owners the new vault has. */
export function successorOwnerCount(plan: OwnerChangePlan): number {
  return plan.actions.filter(a => a !== 'remove').length + plan.added;
}

/** The first rule a plan breaks for `owners`, or undefined when it can become a vault. */
export function planProblem(plan: OwnerChangePlan, owners: readonly CurrentOwner[], threshold: number): PlanProblem | undefined {
  if (plan.actions.length !== owners.length) return 'NO_CHANGE';
  const selfAt = owners.findIndex(o => o.self);
  if (selfAt >= 0 && plan.actions[selfAt] === 'remove') return 'SELF_REMOVED';
  const count = successorOwnerCount(plan);
  if (count < MIN_OWNERS) return 'TOO_FEW_OWNERS';
  if (count > MAX_OWNERS) return 'TOO_MANY_OWNERS';
  if (!Number.isInteger(plan.threshold) || plan.threshold < MIN_THRESHOLD || plan.threshold > count) return 'THRESHOLD_OUT_OF_RANGE';
  const changed = plan.added > 0 || plan.threshold !== threshold || plan.actions.some(a => a !== 'keep');
  return changed ? undefined : 'NO_CHANGE';
}

/** This wallet's own key moves to another wallet: that wallet creates the new vault. */
export function replacesSelf(plan: OwnerChangePlan, owners: readonly CurrentOwner[]): boolean {
  const selfAt = owners.findIndex(o => o.self);
  return selfAt >= 0 && plan.actions[selfAt] === 'replace';
}

/** The plan as `VaultOwnerChange.change` and the Create page's `change` query keep it. */
export function encodeOwnerChange(plan: OwnerChangePlan): string {
  return `${plan.actions.map(a => ACTION_LETTER[a]).join('')}.${plan.added}.${plan.threshold}`;
}

/**
 * A stored or linked plan read back against the vault it changes, or undefined when it is not one
 * of its plans: another owner count, or a plan that breaks a rule. Never throws.
 */
export function decodeOwnerChange(text: unknown, record: VaultRecord): OwnerChangePlan | undefined {
  if (typeof text !== 'string' || !OWNER_CHANGE_TEXT.test(text)) return undefined;
  const owners = currentOwners(record);
  const threshold = currentThreshold(record);
  if (!owners || threshold === undefined) return undefined;
  const [letters, added, newThreshold] = text.split('.');
  if (letters.length !== owners.length) return undefined;
  const plan: OwnerChangePlan = { actions: [...letters].map(l => LETTER_ACTION[l]), added: Number(added), threshold: Number(newThreshold) };
  return planProblem(plan, owners, threshold) === undefined ? plan : undefined;
}

/** One row of the new vault's owners, other than the wallet that creates it. */
export interface SuccessorCosigner {
  /** The old vault's name for this person; empty for an owner added. */
  readonly label: string;
  readonly from: 'kept' | 'replaced' | 'added';
}

/** What the Create page starts from for a successor. */
export interface SuccessorTerms {
  readonly fromVaultId: string;
  readonly fromName?: string;
  readonly owners: number;
  readonly threshold: number;
  /** The other owners of the new vault, in order: those who stay, then those added. */
  readonly cosigners: readonly SuccessorCosigner[];
  /** The dated backup path, when the old vault has one: the same holders and threshold. */
  readonly backup?: {
    readonly holderLabels: readonly string[];
    readonly threshold: number;
    /** The old date (ms), kept when it is still far enough away; the Create page checks it. */
    readonly opensAtMs?: number;
  };
  /** This wallet's key moves to the wallet that creates the new vault. */
  readonly replacesSelf: boolean;
}

/** The new vault a plan describes, or undefined when the vault or the plan does not read. */
export function successorTerms(record: VaultRecord, plan: OwnerChangePlan): SuccessorTerms | undefined {
  const facts = vaultFacts(record);
  const owners = currentOwners(record);
  if (!facts || !owners || planProblem(plan, owners, facts.template.threshold) !== undefined) return undefined;
  const cosigners: SuccessorCosigner[] = [];
  owners.forEach((owner, i) => {
    const action = plan.actions[i];
    if (owner.self || action === 'remove') return;
    cosigners.push({ label: owner.label ?? '', from: action === 'replace' ? 'replaced' : 'kept' });
  });
  for (let n = 0; n < plan.added; n++) cosigners.push({ label: '', from: 'added' });
  const backup = facts.template.backup;
  return {
    fromVaultId: record.vaultId,
    ...(record.name ? { fromName: record.name } : {}),
    owners: successorOwnerCount(plan),
    threshold: plan.threshold,
    cosigners,
    ...(backup ? {
      backup: {
        holderLabels: facts.participants.filter(p => p.role === 'backupHolder').map(p => p.label ?? ''),
        threshold: backup.threshold,
        ...(backup.opensAtMs !== undefined ? { opensAtMs: backup.opensAtMs } : {}),
      },
    } : {}),
    replacesSelf: replacesSelf(plan, owners),
  };
}

// ---------------------------------------------------------------------------------------------
// What carries over

/** One line of the review step: what happens to one thing the old vault has. */
export interface CarryItem {
  readonly id: 'funds' | 'staking' | 'vote' | 'drep' | 'recovery' | 'contacts' | 'look' | 'owners' | 'firstSpend' | 'history';
  /** `moves`: the migration moves it. `copied`: the new vault starts with it. `redo`: done again from the new vault. `new`: replaced by a new one. `stays`: it stays with the old vault. */
  readonly outcome: 'moves' | 'copied' | 'redo' | 'new' | 'stays';
  /** The i18n key of the line under `gerovault.changeOwners.carry.text.`. */
  readonly key: string;
  /** Its parameters. */
  readonly params?: Readonly<Record<string, string | number>>;
}

export interface CarryFacts {
  /** Contacts on this device saved with the old vault's address; undefined when not read. */
  readonly contactsNamingVault?: number;
}

/**
 * What the review step lists, in this order: what the migration moves, what has to be done again
 * from the new vault (stake and vote delegation, the DRep, the recovery package, contacts), what is
 * copied, and what every owner does before the move.
 */
export function carryOver(record: VaultRecord, facts: CarryFacts = {}): readonly CarryItem[] {
  // The DRep script exists only when every owner's DRep key is here (GV-93): then the old DRep id is
  // known to be the vault's own, and the close-out retires it before anything moves.
  const drepHere = record.drep !== undefined && Object.keys(record.drep.keys).length > 0;
  const contacts = facts.contactsNamingVault;
  return [
    { id: 'funds', outcome: 'moves', key: 'funds' },
    { id: 'staking', outcome: 'redo', key: 'staking' },
    { id: 'vote', outcome: 'redo', key: 'vote' },
    { id: 'drep', outcome: 'new', key: drepHere ? 'drep' : 'drepIfAny' },
    { id: 'recovery', outcome: 'new', key: 'recovery' },
    contacts !== undefined && contacts > 0
      ? { id: 'contacts', outcome: 'redo', key: 'contactsCount', params: { n: contacts } }
      : { id: 'contacts', outcome: 'redo', key: 'contacts' },
    { id: 'look', outcome: 'copied', key: record.look ? 'lookWithLook' : 'look' },
    { id: 'owners', outcome: 'redo', key: 'owners' },
    { id: 'firstSpend', outcome: 'redo', key: 'firstSpend' },
    { id: 'history', outcome: 'stays', key: 'history' },
  ];
}

// ---------------------------------------------------------------------------------------------
// Where the change stands

/** What the setup of the new vault says, as the invitation client reports it. */
export interface SuccessorSetupFacts {
  readonly state: 'open' | 'completed' | 'cancelled' | 'expired' | string;
  /** Co-owners who joined (their keys arrived), of `of`. */
  readonly accepted: number;
  readonly of: number;
}

/**
 * - `building`: the new vault is not saved and no invitation went out (or none can be read): continue in Create.
 * - `waiting`: invitations are out; `accepted` of `of` co-owners joined.
 * - `ended`: the setup was cancelled or expired before the new vault was saved: start again or stop.
 * - `ready`: the new vault is saved and accepted here: move everything to it.
 * - `moving`: the migration into the new vault started (the close-out's own notice takes over from here).
 * - `superseded`: the vault is being closed out, or moved to another vault: this change will not finish.
 * - `lost`: the new vault this change names is no longer held on this device.
 */
export type OwnerChangeStage =
  | { readonly kind: 'building' }
  | { readonly kind: 'waiting'; readonly accepted: number; readonly of: number }
  | { readonly kind: 'ended' }
  | { readonly kind: 'ready'; readonly successor: VaultRecord }
  | { readonly kind: 'moving' }
  | { readonly kind: 'superseded' }
  | { readonly kind: 'lost' };

/** The vault's close-out is the move into this change's new vault. */
function movingToSuccessor(record: Pick<VaultRecord, 'closeOut'> & { readonly ownerChange?: VaultOwnerChange }): boolean {
  const to = record.closeOut?.toVaultId;
  return to !== undefined && to === record.ownerChange?.successorVaultId;
}

export function ownerChangeStage(
  record: Pick<VaultRecord, 'closeOut'> & { readonly ownerChange?: VaultOwnerChange },
  setup: SuccessorSetupFacts | null | undefined,
  successor: VaultRecord | null | undefined,
): OwnerChangeStage | undefined {
  const change = record.ownerChange;
  if (!change) return undefined;
  if (record.closeOut !== undefined) return movingToSuccessor(record) ? { kind: 'moving' } : { kind: 'superseded' };
  if (change.successorVaultId) {
    return successor && successor.vaultId === change.successorVaultId && successor.status === 'accepted'
      ? { kind: 'ready', successor }
      : { kind: 'lost' };
  }
  if (!change.setupId || !setup) return { kind: 'building' };
  if (setup.state === 'open') return { kind: 'waiting', accepted: setup.accepted, of: setup.of };
  if (setup.state === 'completed') return { kind: 'building' };
  return { kind: 'ended' };
}

/**
 * Whether the change can still be left: until the migration into its new vault starts. The old
 * vault was never touched; leaving forgets the change on this device (and cancels its open setup).
 */
export function canAbandon(record: Pick<VaultRecord, 'closeOut'> & { readonly ownerChange?: VaultOwnerChange }): boolean {
  return record.ownerChange !== undefined && !movingToSuccessor(record);
}
