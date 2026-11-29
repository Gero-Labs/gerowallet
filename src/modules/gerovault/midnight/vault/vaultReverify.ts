/**
 * GeroVault on Midnight: verifying a vault again after an owner, policy or guardian change applied.
 *
 * An applied change makes the configuration on chain differ from the one this device's user
 * verified (the record's `agreedConfig`), and the deposit gate stays closed (`CONFIG_CHANGED`,
 * `vaultFunding.ts`). That rule stands. What reopens the gate is the user verifying the new
 * configuration on this device, in three parts:
 *
 * - `midnightReverifyModel` lists exactly what differs between the verified configuration and the
 *   chain state, in the user's terms: owners added and removed, the approval threshold, the
 *   waiting time for changes, the allowed-recipients list, and the guardians and recovery settings.
 *   The list is complete: it is computed field by field over the verification set (the keys
 *   library's `MidnightVerificationSet`), so two sets with different digests always differ in at
 *   least one listed item. Guardians stay counts (#1747): never a commitment or a key.
 * - `checkNewOwnerCard` checks the key card of an owner the change added. The chain's word that a
 *   key is an owner's is not enough: the user gets that owner's own card (`readKeyCard`: the
 *   card's possession signatures and point validation) and its keys must be the ones on chain,
 *   compared as points with the keys library. Then the user compares the new verification number
 *   with that owner outside the channel the card came through, as in the vault's first ceremony.
 * - `applyMidnightReverification` runs every check again from the stored record and the state
 *   read, and only then writes through the store's `reverify`: the new agreed configuration, the
 *   participants as the chain lists them (new owners with their cards) and a verification record
 *   for each new owner. Records of the old configuration go with it.
 *
 * It is offered only for a vault this device accepted and verified before, over a state read of
 * the audited build (never over a contract the read model could not match to the pinned build).
 * A vault imported by address was never verified (`NOT_VERIFIED`): that is the import ceremony,
 * not this. Pure apart from the store call: no network, no clock (the caller passes `now`).
 */
import { isMidnightVaultBuildAllowed, midnightVaultBuild } from '@/chains/midnight/vault/build';
import {
  checkJubjubPoint,
  fieldElementFromHex,
  fieldElementToHex,
  jubjubPointFromHex,
  jubjubPointHex,
  jubjubPointsEqual,
  readKeyCard,
  readVerificationSet,
  verificationDigest,
  verificationNumber,
  verificationSetCbor,
  type MidnightVerificationSet,
  type OwnerKeyCard,
} from '@/shared/gerovault/midnight/keys';
import { userAddressFromBytes } from '@/shared/gerovault/midnight/requests/address';
import type {
  FieldHex,
  Hex32,
  JubjubPointHex,
  MidnightKeyCardText,
  MidnightOwnerPublicKeys,
  MidnightOwnerVerification,
  MidnightStoredGuardian,
  MidnightStoredOwner,
  MidnightStoredParticipants,
  MidnightUserAddress,
  MidnightVaultChainState,
  MidnightVaultLedgerView,
  MidnightVaultNetwork,
  MidnightVaultRecord,
  MidnightVaultStore,
  MidnightVerificationSetPin,
  MidnightWhitelistScope,
  UnixSeconds,
} from '../contracts';
import { midnightChainVerificationSet, midnightVaultView } from './vaultReadModel';
import { isUnixSeconds } from './vaultTiming';

// =================================================================================================
// The model

/**
 * Why the re-verification is not offered:
 * - `NOT_ACCEPTED`: a candidate; it is accepted first;
 * - `NOT_VERIFIED`: this device never verified the vault (imported by address);
 * - `BUILD_UNKNOWN`: the record names no pinned build allowed on its network;
 * - `STATE_UNAVAILABLE`: no state read of this vault that decodes;
 * - `CONTRACT_UNCHECKED`: the read model could not match the contract to the audited build, so
 *   nothing it shows is a configuration to verify;
 * - `AGREED_UNREADABLE`: the stored configuration does not read back as the set it pins;
 * - `CHAIN_UNREADABLE`: the chain state holds something no verification set can;
 * - `OTHER_BUILD`: the stored configuration is of another network or build than the record.
 */
export type MidnightReverifyUnavailable =
  | 'NOT_ACCEPTED'
  | 'NOT_VERIFIED'
  | 'BUILD_UNKNOWN'
  | 'STATE_UNAVAILABLE'
  | 'CONTRACT_UNCHECKED'
  | 'AGREED_UNREADABLE'
  | 'CHAIN_UNREADABLE'
  | 'OTHER_BUILD';

/** A number that changed, in seconds for the times. */
interface Changed<T> {
  readonly from: T;
  readonly to: T;
}

/**
 * One thing that differs between the verified configuration and the chain, which the user
 * confirms on its own. `id` is stable for one difference: it names the kind and what it is about.
 */
export type MidnightConfigDifference = { readonly id: string } & (
  | ({
      /** An owner on chain the verified configuration did not have, with exactly these two keys. */
      readonly kind: 'owner-added';
      /** 0-based slot on chain. */
      readonly slot: number;
      /** The record already holds a card that reads and matches these keys. */
      readonly storedCard: boolean;
    } & MidnightOwnerPublicKeys)
  | ({
      readonly kind: 'owner-removed';
      /** The stored label of the owner that left; show it through `displayLabel`. */
      readonly label?: string;
    } & MidnightOwnerPublicKeys)
  /** The same owners in another slot order. */
  | { readonly kind: 'owner-order' }
  | ({ readonly kind: 'threshold' } & Changed<number>)
  | ({ readonly kind: 'change-delay' } & Changed<number>)
  | { readonly kind: 'whitelist-enabled'; readonly to: boolean }
  | { readonly kind: 'whitelist-added'; readonly recipient: MidnightUserAddress; readonly scope: MidnightWhitelistScope }
  | { readonly kind: 'whitelist-removed'; readonly recipient: MidnightUserAddress; readonly scope: MidnightWhitelistScope }
  | ({ readonly kind: 'whitelist-scope'; readonly recipient: MidnightUserAddress } & Changed<MidnightWhitelistScope>)
  | { readonly kind: 'whitelist-order' }
  /** Guardians as counts only: how many joined and left, and how many there are now. */
  | { readonly kind: 'guardians'; readonly added: number; readonly removed: number; readonly total: number }
  | { readonly kind: 'guardian-order' }
  | ({ readonly kind: 'guardian-threshold' } & Changed<number>)
  | ({ readonly kind: 'recovery-delay' } & Changed<number>)
  | ({ readonly kind: 'cooldown' } & Changed<number>)
  | ({ readonly kind: 'expiry-window' } & Changed<number>)
);

export type MidnightConfigDifferenceKind = MidnightConfigDifference['kind'];
export type MidnightAddedOwner = Extract<MidnightConfigDifference, { kind: 'owner-added' }>;

/** Every difference kind, in the order a screen lists them. */
export const MIDNIGHT_CONFIG_DIFFERENCE_KINDS = Object.freeze([
  'owner-added',
  'owner-removed',
  'owner-order',
  'threshold',
  'change-delay',
  'whitelist-enabled',
  'whitelist-added',
  'whitelist-removed',
  'whitelist-scope',
  'whitelist-order',
  'guardians',
  'guardian-order',
  'guardian-threshold',
  'recovery-delay',
  'cooldown',
  'expiry-window',
] as const satisfies readonly MidnightConfigDifferenceKind[]);

type Missing<Union, Listed> = Exclude<Union, Listed>;
const allKinds: Missing<MidnightConfigDifferenceKind, (typeof MIDNIGHT_CONFIG_DIFFERENCE_KINDS)[number]> extends never ? true : false = true;
void allKinds;

export type MidnightReverifyModel =
  /** The chain is what this device verified: nothing to do. */
  | { readonly status: 'unchanged' }
  | { readonly status: 'unavailable'; readonly reason: MidnightReverifyUnavailable }
  | {
      readonly status: 'changed';
      /** The configuration this device verified. */
      readonly from: { readonly digest: Hex32 };
      /** The configuration on chain: its pin, and the number the co-owners now read out. */
      readonly to: { readonly pin: MidnightVerificationSetPin; readonly number: readonly string[] };
      /** Every difference, in `MIDNIGHT_CONFIG_DIFFERENCE_KINDS` order; never empty. */
      readonly differences: readonly MidnightConfigDifference[];
      /** The `owner-added` differences: each needs its card verified and the number compared. */
      readonly addedOwners: readonly MidnightAddedOwner[];
    };

export interface MidnightReverifyInput {
  readonly record: MidnightVaultRecord;
  /** The latest state read of the record's contract; null when none could be made. */
  readonly state: MidnightVaultChainState | null;
  /** Unix seconds, this device's clock. */
  readonly now: UnixSeconds;
}

const ownerId = (keys: MidnightOwnerPublicKeys): string => `${keys.approvalKey}:${keys.upgradeKey}`;
const unavailable = (reason: MidnightReverifyUnavailable): MidnightReverifyModel => Object.freeze({ status: 'unavailable', reason });

function sameSequence(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], pair => Number.parseInt(pair, 16));
}

/** The owners of a set in the file encodings, in slot order. */
function setOwners(set: MidnightVerificationSet): MidnightOwnerPublicKeys[] {
  return set.owners.map(owner => ({ approvalKey: jubjubPointHex(owner.approvalKey), upgradeKey: owner.upgradeKey }));
}

/** Whether `card` reads as an owner card of `network` and carries exactly `owner`'s two keys. */
function ownerCardOf(card: unknown, network: MidnightVaultNetwork, owner: MidnightOwnerPublicKeys): OwnerKeyCard | undefined {
  const read = readKeyCard(card, { network, role: 'owner' });
  if (read.ok === false || read.card.role !== 'owner') return undefined;
  const onChain = checkJubjubPoint(jubjubPointFromHex(owner.approvalKey));
  if (onChain.ok === false) return undefined;
  return jubjubPointsEqual(read.card.approvalKey, onChain.key) && read.card.upgradeKey === owner.upgradeKey ? read.card : undefined;
}

function storedOwner(record: MidnightVaultRecord, keys: MidnightOwnerPublicKeys): MidnightStoredOwner | undefined {
  return record.participants.owners.find((owner): owner is MidnightStoredOwner => owner !== null && ownerId(owner) === ownerId(keys));
}

function differencesOf(record: MidnightVaultRecord, from: MidnightVerificationSet, to: MidnightVerificationSet, ledger: MidnightVaultLedgerView): MidnightConfigDifference[] {
  const out: MidnightConfigDifference[] = [];
  const number = (kind: 'threshold' | 'change-delay' | 'guardian-threshold' | 'recovery-delay' | 'cooldown' | 'expiry-window', a: number, b: number) => {
    if (a !== b) out.push({ id: kind, kind, from: a, to: b });
  };

  // Owners: by both keys, so an owner whose upgrade key changed left and joined.
  const before = setOwners(from);
  const after = setOwners(to);
  const beforeIds = new Set(before.map(ownerId));
  const afterIds = new Set(after.map(ownerId));
  const slotOnChain = (keys: MidnightOwnerPublicKeys) => ledger.owners.findIndex(owner => owner !== null && ownerId(owner) === ownerId(keys));
  for (const owner of after) {
    if (beforeIds.has(ownerId(owner))) continue;
    const stored = storedOwner(record, owner);
    out.push({
      id: `owner-added:${ownerId(owner)}`,
      kind: 'owner-added',
      slot: slotOnChain(owner),
      approvalKey: owner.approvalKey,
      upgradeKey: owner.upgradeKey,
      storedCard: stored?.card !== undefined && ownerCardOf(stored.card, record.network, owner) !== undefined,
    });
  }
  for (const owner of before) {
    if (afterIds.has(ownerId(owner))) continue;
    const label = storedOwner(record, owner)?.label;
    out.push({ id: `owner-removed:${ownerId(owner)}`, kind: 'owner-removed', approvalKey: owner.approvalKey, upgradeKey: owner.upgradeKey, ...(label !== undefined ? { label } : {}) });
  }
  if (sameSequence([...beforeIds].sort(), [...afterIds].sort()) && !sameSequence(before.map(ownerId), after.map(ownerId))) out.push({ id: 'owner-order', kind: 'owner-order' });
  number('threshold', from.threshold, to.threshold);
  number('change-delay', from.changeDelay, to.changeDelay);

  // The allowed-recipients list, by the 32 bytes each entry names.
  if (from.whitelistEnabled !== to.whitelistEnabled) out.push({ id: 'whitelist-enabled', kind: 'whitelist-enabled', to: to.whitelistEnabled });
  const address = (recipient: string): MidnightUserAddress => userAddressFromBytes(hexBytes(recipient), record.network);
  const listedBefore = new Map(from.whitelist.map(entry => [entry.recipient, entry.scope]));
  const listedAfter = new Map(to.whitelist.map(entry => [entry.recipient, entry.scope]));
  for (const entry of to.whitelist) {
    if (!listedBefore.has(entry.recipient)) out.push({ id: `whitelist-added:${entry.recipient}`, kind: 'whitelist-added', recipient: address(entry.recipient), scope: entry.scope });
  }
  for (const entry of from.whitelist) {
    if (!listedAfter.has(entry.recipient)) out.push({ id: `whitelist-removed:${entry.recipient}`, kind: 'whitelist-removed', recipient: address(entry.recipient), scope: entry.scope });
  }
  for (const entry of to.whitelist) {
    const scope = listedBefore.get(entry.recipient);
    if (scope !== undefined && scope !== entry.scope) out.push({ id: `whitelist-scope:${entry.recipient}`, kind: 'whitelist-scope', recipient: address(entry.recipient), from: scope, to: entry.scope });
  }
  const recipientsBefore = from.whitelist.map(entry => entry.recipient);
  const recipientsAfter = to.whitelist.map(entry => entry.recipient);
  if (sameSequence([...recipientsBefore].sort(), [...recipientsAfter].sort()) && !sameSequence(recipientsBefore, recipientsAfter)) out.push({ id: 'whitelist-order', kind: 'whitelist-order' });

  // Guardians: counts only.
  const guardiansBefore = from.guardians.map(commitment => fieldElementToHex(commitment));
  const guardiansAfter = to.guardians.map(commitment => fieldElementToHex(commitment));
  const added = guardiansAfter.filter(commitment => !guardiansBefore.includes(commitment)).length;
  const removed = guardiansBefore.filter(commitment => !guardiansAfter.includes(commitment)).length;
  if (added > 0 || removed > 0) out.push({ id: 'guardians', kind: 'guardians', added, removed, total: guardiansAfter.length });
  else if (!sameSequence(guardiansBefore, guardiansAfter)) out.push({ id: 'guardian-order', kind: 'guardian-order' });
  number('guardian-threshold', from.guardianThreshold, to.guardianThreshold);
  number('recovery-delay', from.recoveryDelay, to.recoveryDelay);
  number('cooldown', from.cooldown, to.cooldown);
  number('expiry-window', from.expiryWindow, to.expiryWindow);

  const order = (kind: MidnightConfigDifferenceKind) => (MIDNIGHT_CONFIG_DIFFERENCE_KINDS as readonly string[]).indexOf(kind);
  return out.map((difference, i) => ({ difference, i })).sort((a, b) => order(a.difference.kind) - order(b.difference.kind) || a.i - b.i).map(({ difference }) => Object.freeze(difference));
}

/** What differs between the configuration this device verified and the chain. Throws a `TypeError` only for a malformed `now`. */
export function midnightReverifyModel(input: MidnightReverifyInput): MidnightReverifyModel {
  const { record, now } = input;
  if (!isUnixSeconds(now)) throw new TypeError('now is unix seconds');
  if (record.status !== 'accepted') return unavailable('NOT_ACCEPTED');
  if (!record.agreedConfig) return unavailable('NOT_VERIFIED');
  const build = midnightVaultBuild(record.build);
  if (!build || !isMidnightVaultBuildAllowed(record.build, record.network)) return unavailable('BUILD_UNKNOWN');
  const state = input.state && input.state.network === record.network && input.state.contractAddress === record.contractAddress ? input.state : null;
  const ledger = state?.ledger ?? null;
  if (!state || !ledger) return unavailable('STATE_UNAVAILABLE');
  // Never a configuration read from a contract that is not the audited build.
  if (midnightVaultView({ record, state, now }).funding.blocks.includes('UNKNOWN_BUILD')) return unavailable('CONTRACT_UNCHECKED');

  const from = readVerificationSet(record.agreedConfig.cbor);
  if (!from || verificationDigest(from) !== record.agreedConfig.digest) return unavailable('AGREED_UNREADABLE');
  const to = midnightChainVerificationSet(record, build, ledger);
  let pin: MidnightVerificationSetPin;
  let number: readonly string[];
  try {
    if (!to) return unavailable('CHAIN_UNREADABLE');
    pin = Object.freeze({ cbor: verificationSetCbor(to), digest: verificationDigest(to) });
    number = verificationNumber(to);
  } catch {
    return unavailable('CHAIN_UNREADABLE');
  }
  if (pin.digest === record.agreedConfig.digest) return Object.freeze({ status: 'unchanged' });
  if (from.network !== to.network || from.build !== to.build || from.buildHash !== to.buildHash) return unavailable('OTHER_BUILD');

  const differences = differencesOf(record, from, to, ledger);
  // Two sets of one build with different digests differ in a listed field; anything else is a fault here.
  if (differences.length === 0) return unavailable('CHAIN_UNREADABLE');
  return Object.freeze({
    status: 'changed',
    from: Object.freeze({ digest: record.agreedConfig.digest }),
    to: Object.freeze({ pin, number }),
    differences: Object.freeze(differences),
    addedOwners: Object.freeze(differences.filter((difference): difference is MidnightAddedOwner => difference.kind === 'owner-added')),
  });
}

// =================================================================================================
// A new owner's key card

/**
 * Why a card is not the new owner's:
 * - `EMPTY`: nothing given;
 * - `UNREADABLE`: not a key card, or one whose keys or signatures fail the card's own checks;
 * - `WRONG_NETWORK`, `WRONG_ROLE`: a card for another network, or a guardian's or delegate's;
 * - `OTHER_OWNER`: a valid owner card whose keys are not the ones the chain lists for this owner.
 */
export type MidnightOwnerCardProblem = 'EMPTY' | 'UNREADABLE' | 'WRONG_NETWORK' | 'WRONG_ROLE' | 'OTHER_OWNER';

export type MidnightOwnerCardCheck =
  | { readonly ok: true; /** The card as given, without the white space around it. */ readonly card: MidnightKeyCardText; /** The label the card claims; show it through `displayLabel`. */ readonly label?: string }
  | { readonly ok: false; readonly problem: MidnightOwnerCardProblem };

/**
 * Checks the key card a new owner handed over (bech32m text or a `.gvmkey.json` file's text)
 * against the keys the chain lists for that owner. Never throws.
 */
export function checkNewOwnerCard(text: unknown, network: MidnightVaultNetwork, owner: MidnightOwnerPublicKeys): MidnightOwnerCardCheck {
  const card = typeof text === 'string' ? text.trim() : '';
  if (card === '') return { ok: false, problem: 'EMPTY' };
  const read = readKeyCard(card, { network, role: 'owner' });
  if (read.ok === false) return { ok: false, problem: read.code === 'WRONG_NETWORK' || read.code === 'WRONG_ROLE' ? read.code : 'UNREADABLE' };
  const match = ownerCardOf(card, network, owner);
  if (!match) return { ok: false, problem: 'OTHER_OWNER' };
  return { ok: true, card, ...(match.label !== undefined ? { label: match.label } : {}) };
}

// =================================================================================================
// The action

/**
 * Why the re-verification was not written:
 * - `UNAVAILABLE`: the model no longer offers it (`reason`), or nothing differs any more;
 * - `STATE_MOVED`: the chain is no longer at the configuration the user confirmed; start again;
 * - `NOT_CONFIRMED`: the confirmed differences are not exactly the differences there are;
 * - `OWNER_CARD`: a new owner has no card that reads and matches its keys (`owner`, `problem`);
 * - `NOT_COMPARED`: the verification number was not compared with a new owner (`owner`).
 */
export type MidnightReverifyErrorCode = 'UNAVAILABLE' | 'STATE_MOVED' | 'NOT_CONFIRMED' | 'OWNER_CARD' | 'NOT_COMPARED';

export class MidnightReverifyError extends Error {
  readonly code: MidnightReverifyErrorCode;
  readonly reason?: MidnightReverifyUnavailable | 'UNCHANGED';
  /** The new owner's approval key, for `OWNER_CARD` and `NOT_COMPARED`. */
  readonly owner?: JubjubPointHex;
  readonly problem?: MidnightOwnerCardProblem;

  constructor(code: MidnightReverifyErrorCode, detail: { reason?: MidnightReverifyUnavailable | 'UNCHANGED'; owner?: JubjubPointHex; problem?: MidnightOwnerCardProblem } = {}) {
    super(`The vault was not verified again: ${code}`);
    this.name = 'MidnightReverifyError';
    this.code = code;
    if (detail.reason) this.reason = detail.reason;
    if (detail.owner) this.owner = detail.owner;
    if (detail.problem) this.problem = detail.problem;
  }
}

export interface MidnightReverifyRequest {
  readonly store: Pick<MidnightVaultStore, 'get' | 'reverify'>;
  /** `secretsWalletId` of the logged Midnight wallet. */
  readonly walletId: number;
  readonly vaultId: Hex32;
  /** The state read the user was shown. */
  readonly state: MidnightVaultChainState | null;
  /** The digest of the configuration on chain as the user saw it (`model.to.pin.digest`). */
  readonly expected: Hex32;
  /** The `id` of every difference the user confirmed. */
  readonly confirmed: readonly string[];
  /** The card the user gave for each new owner, by approval key. A card the record already holds need not be given again. */
  readonly cards: Readonly<Record<JubjubPointHex, MidnightKeyCardText>>;
  /** The approval keys of the new owners the user compared the verification number with. */
  readonly compared: readonly JubjubPointHex[];
  /** Unix seconds. */
  readonly now: UnixSeconds;
}

/** The participants as the chain lists them, keeping what this device knows about those who stay. */
function participantsOf(record: MidnightVaultRecord, ledger: MidnightVaultLedgerView, cards: ReadonlyMap<string, { card: MidnightKeyCardText; label?: string }>): MidnightStoredParticipants {
  const owners = ledger.owners.map((owner): MidnightStoredOwner | null => {
    if (owner === null) return null;
    const stored = storedOwner(record, owner);
    const verified = cards.get(ownerId(owner));
    const label = stored?.label ?? verified?.label;
    const card = verified?.card ?? stored?.card;
    return { approvalKey: owner.approvalKey, upgradeKey: owner.upgradeKey, ...(label !== undefined ? { label } : {}), ...(card !== undefined ? { card } : {}) };
  });
  const guardians = ledger.recovery.guardians.map((commitment: FieldHex | null): MidnightStoredGuardian | null => {
    if (commitment === null) return null;
    const value = fieldElementFromHex(commitment);
    const stored = record.participants.guardians.find(guardian => guardian !== null && value !== undefined && fieldElementFromHex(guardian.commitment) === value) ?? null;
    return stored ? { ...stored } : { commitment };
  });
  const delegates = ledger.policy.delegates.map(delegate => {
    if (delegate === null) return null;
    const label = record.participants.delegates.find(stored => stored !== null && stored.key === delegate.key)?.label;
    return { key: delegate.key, cap: delegate.cap, period: delegate.period, ...(label !== undefined ? { label } : {}) };
  });
  return { owners, guardians, delegates };
}

/**
 * Writes the re-verification. Every check is made again here from the stored record and the state
 * read: nothing the screen computed is taken on trust. Throws `MidnightReverifyError`, or the
 * store's own error.
 */
export async function applyMidnightReverification(request: MidnightReverifyRequest): Promise<MidnightVaultRecord> {
  const { store, walletId, vaultId, state, now } = request;
  const record = await store.get(walletId, vaultId);
  if (!record) throw new MidnightReverifyError('UNAVAILABLE', { reason: 'NOT_ACCEPTED' });
  const model = midnightReverifyModel({ record, state, now });
  if (model.status === 'unavailable') throw new MidnightReverifyError('UNAVAILABLE', { reason: model.reason });
  if (model.status === 'unchanged') throw new MidnightReverifyError('UNAVAILABLE', { reason: 'UNCHANGED' });
  if (model.to.pin.digest !== request.expected) throw new MidnightReverifyError('STATE_MOVED');

  const confirmed = new Set(Array.isArray(request.confirmed) ? request.confirmed : []);
  const ids = model.differences.map(difference => difference.id);
  if (confirmed.size !== ids.length || !ids.every(id => confirmed.has(id))) throw new MidnightReverifyError('NOT_CONFIRMED');

  const compared = new Set(Array.isArray(request.compared) ? request.compared : []);
  const cards = new Map<string, { card: MidnightKeyCardText; label?: string }>();
  for (const owner of model.addedOwners) {
    const given = request.cards?.[owner.approvalKey];
    const text = given !== undefined ? given : storedOwner(record, owner)?.card;
    const check = checkNewOwnerCard(text, record.network, owner);
    if (check.ok === false) throw new MidnightReverifyError('OWNER_CARD', { owner: owner.approvalKey, problem: check.problem });
    if (!compared.has(owner.approvalKey)) throw new MidnightReverifyError('NOT_COMPARED', { owner: owner.approvalKey });
    cards.set(ownerId(owner), { card: check.card, ...(check.label !== undefined ? { label: check.label } : {}) });
  }

  const verifications: MidnightOwnerVerification[] = model.addedOwners.map(owner => ({
    approvalKey: owner.approvalKey,
    method: 'number',
    verificationDigest: model.to.pin.digest,
    at: now,
  }));
  // The model was made over a decoded state of this vault, so the ledger is there.
  const ledger = state!.ledger!;
  return store.reverify(walletId, vaultId, {
    from: model.from.digest,
    agreedConfig: model.to.pin,
    participants: participantsOf(record, ledger, cards),
    verifications,
  });
}
