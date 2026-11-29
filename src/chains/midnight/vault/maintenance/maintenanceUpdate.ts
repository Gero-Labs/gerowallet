/**
 * Ledger 9 maintenance updates of a GeroVault Midnight contract: build them, read them back, and
 * the data the maintenance committee signs. Pure: no network, no storage, no logging.
 *
 * What ledger-v9 1.0.2 defines (read from its `.d.ts` and checked against `LedgerState.apply` in
 * `maintenanceUpdate.ledger.spec.ts`):
 * - `new MaintenanceUpdate(address, updates, counter)` names the contract and the counter it is
 *   valid against: the committee counter on chain when it applies. Applying it raises that counter
 *   by one; an update at any other counter fails as a replay.
 * - `dataToSign` covers the address, the updates and the counter (the envelope
 *   `midnight:contract-maintenance-update-signing-envelope[v3]:`), not the network. Committee
 *   members sign it with `signData`: BIP-340 over SHA-256(dataToSign).
 * - A `ReplaceAuthority` carries a whole `ContractMaintenanceAuthority`, its own counter included,
 *   and that counter must be the update's counter plus one: anything else is "not in normal form".
 * - The ledger itself accepts a committee with repeated keys, threshold 0 (anyone may update) or a
 *   threshold above its size (no one may): the vault's narrow cases below never build one, and the
 *   requests part refuses one it reads (`MAINTENANCE_AUTHORITY_INVALID`).
 * - A vault verifier key (`midnight:verifier-key[v7]:` header) is the `v4` operation version.
 *   `ContractOperationVersionedVerifierKey.rawVk` is the key without that 26-byte header, so the
 *   key's SHA-256 pin is taken over header plus `rawVk`.
 * - `MaintenanceUpdate` has NO serialization of its own in the JavaScript API. The only byte form
 *   of an update here is therefore an unproven ledger 9 transaction of the vault's network whose
 *   only content is that update (`Transaction.fromParts(network, undefined, undefined, intent)`,
 *   one intent at segment 1, time-to-live 0, no offers, no DUST actions, no other action, no
 *   signature). It is a carrier on one device only: whoever submits takes the update out, adds the
 *   committee's signatures (`signedMidnightMaintenanceUpdate`) and places it in a transaction of
 *   its own.
 * - The carrier never travels. A request file carries what the update does (the body), the
 *   contract and the committee counter, and every signer rebuilds the update from them
 *   (`buildMidnightRequestMaintenance`, `midnightLedgerMaintenanceRebuilder`). Two builds of one
 *   update have different carrier bytes (the intent's binding randomness is fresh each time) and
 *   the same body and `dataToSign`, so every signer signs the same bytes. A carrier of all 18
 *   verifier keys is about 29 KB, 58.5 KB as hex: with the rest of a request that was 94% of the
 *   64 KiB a request file may be, with no room for one more circuit, which is why files stopped
 *   carrying it. The same request is now about 3 KB (`rebuilder.spec.ts`).
 *
 * The narrow cases built here, the ones the requests part accepts: insert verifier keys pinned by
 * the vault's own build, remove known circuits, and either keep the committee or install exactly
 * an owner set's upgrade keys (in slot order) at that set's threshold. Canonical order: removals,
 * then inserts, each in the contract's circuit order, then the committee change. The reader
 * accepts only updates in that shape (removals before inserts before at most one committee change,
 * no circuit twice in a group), and refuses everything the body cannot say (IR changes, other key
 * versions, ECDSA committee keys, binary operation names, an empty update).
 */
import * as ledger from '@midnightntwrk/ledger-v9';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  MIDNIGHT_VAULT_CIRCUITS,
  isMidnightVaultBuildAllowed,
  loadMidnightVaultVerifierKeys,
  midnightVaultBuild,
  type MidnightVaultCircuit,
} from '@/chains/midnight/vault/build';
import {
  isGeroVaultMidnightNetwork,
  type Hex32,
  type MidnightMaintenanceBody,
  type MidnightOwnerSetBody,
  type MidnightUpgradeApproval,
  type MidnightVaultNetwork,
} from '@/modules/gerovault/midnight/contracts';
import { MIDNIGHT_NETWORKS, isUpgradePublicKey } from '@/shared/gerovault/midnight/keys';
import { sameMaintenanceBody, type MidnightDecodedMaintenance, type MidnightMaintenanceSpec } from '@/shared/gerovault/midnight/requests/maintenance';

/** The ledger's operation version of every vault verifier key. */
export const MIDNIGHT_MAINTENANCE_KEY_VERSION = 'v4';
/** The header of a `v4` verifier key file, which `rawVk` leaves out. */
export const MIDNIGHT_VERIFIER_KEY_HEADER = 'midnight:verifier-key[v7]:';
/** The ledger's bound on a maintenance counter. */
export const MIDNIGHT_MAINTENANCE_MAX_COUNTER = 2n ** 32n - 1n;
/** A carrier larger than this (bytes) is not read: all 18 keys of a build come to about 30 KB. */
export const MIDNIGHT_MAINTENANCE_MAX_BYTES = 128 * 1024;

export type MidnightMaintenanceErrorCode =
  | 'NETWORK_CLOSED'
  | 'INVALID_CONTRACT'
  | 'INVALID_COUNTER'
  | 'COUNTER_EXHAUSTED'
  | 'UNKNOWN_BUILD'
  | 'BUILD_NOT_ALLOWED'
  | 'UNKNOWN_CIRCUIT'
  | 'DUPLICATE_CIRCUIT'
  | 'INVALID_OWNERS'
  | 'EMPTY_UPDATE'
  | 'MALFORMED_UPDATE'
  | 'BODY_MISMATCH'
  | 'COUNTER_MISMATCH'
  | 'INVALID_COMMITTEE'
  | 'NOT_A_MEMBER'
  | 'DUPLICATE_SIGNER'
  | 'SIGNATURE_INVALID'
  | 'BELOW_THRESHOLD';

/** A refusal of this module. The message names no key, signature or update bytes. */
export class MidnightMaintenanceError extends Error {
  constructor(readonly code: MidnightMaintenanceErrorCode, message: string) {
    super(message);
    this.name = 'MidnightMaintenanceError';
  }
}

const fail = (code: MidnightMaintenanceErrorCode, message: string): never => {
  throw new MidnightMaintenanceError(code, message);
};

const HEX32 = /^[0-9a-f]{64}$/;
const XONLY = /^[0-9a-f]{64}$/;
const SIGNATURE = /^[0-9a-f]{128}$/;
const DECIMAL = /^(?:0|[1-9][0-9]*)$/;
const HEADER = new TextEncoder().encode(MIDNIGHT_VERIFIER_KEY_HEADER);
/** Fixed and not signed: the carrier's intent is never submitted as it is. */
const CARRIER_TTL = new Date(0);
const CARRIER_SEGMENT = 1;

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

function bytesOf(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const circuitIndex = (name: string): number => (MIDNIGHT_VAULT_CIRCUITS as readonly string[]).indexOf(name);

/** The SHA-256 a build pins for a verifier key, from the ledger's header-less `rawVk`. */
export function midnightVerifierKeySha256(rawVk: Uint8Array): Hex32 {
  const tagged = new Uint8Array(HEADER.length + rawVk.length);
  tagged.set(HEADER);
  tagged.set(rawVk, HEADER.length);
  return hexOf(sha256(tagged));
}

// -------------------------------------------------------------------------------------------------
// Building

export interface MidnightMaintenanceUpdateSpec {
  readonly network: MidnightVaultNetwork;
  readonly contract: Hex32;
  /** The committee counter on chain now, decimal. */
  readonly counter: string;
  /** The vault's build: inserted keys are its pinned ones. Needed only with `inserts`. */
  readonly build?: string;
  readonly inserts?: readonly MidnightVaultCircuit[];
  readonly removals?: readonly MidnightVaultCircuit[];
  /** Install this owner set's upgrade keys at its threshold; null or absent keeps the committee. */
  readonly committee?: MidnightOwnerSetBody | null;
  /**
   * Install these upgrade keys, in this order, at this threshold: what a request body's
   * `authority` says. Instead of `committee`, never beside it.
   */
  readonly authority?: MidnightMaintenanceBody['authority'];
}

/**
 * A built update: what the reader returns for it, and its carrier bytes (hex), which stay on the
 * device that built them (`signedMidnightMaintenanceUpdate` takes them; no file does).
 */
export interface MidnightBuiltMaintenance extends MidnightDecodedMaintenance {
  readonly update: string;
}

function counterOf(value: unknown): bigint {
  if (typeof value !== 'string' || !DECIMAL.test(value)) return fail('INVALID_COUNTER', 'A maintenance counter is a decimal string');
  const counter = BigInt(value);
  return counter > MIDNIGHT_MAINTENANCE_MAX_COUNTER ? fail('INVALID_COUNTER', 'A maintenance counter is at most 2^32 - 1') : counter;
}

function circuitsOf(value: readonly unknown[] | undefined): MidnightVaultCircuit[] {
  const list = value ?? [];
  if (!Array.isArray(list)) return fail('UNKNOWN_CIRCUIT', 'Circuits come as a list');
  if (list.some(name => typeof name !== 'string' || circuitIndex(name) < 0)) fail('UNKNOWN_CIRCUIT', 'Not a vault circuit');
  if (new Set(list).size !== list.length) fail('DUPLICATE_CIRCUIT', 'A circuit is named twice');
  return [...(list as MidnightVaultCircuit[])].sort((a, b) => circuitIndex(a) - circuitIndex(b));
}

type Committee = { readonly keys: readonly string[]; readonly threshold: number };

/** Distinct BIP-340 keys and a threshold between 1 and their number, or a refusal with `code`. */
function committeeOfKeys(keys: unknown, threshold: unknown, code: MidnightMaintenanceErrorCode, what: string): Committee {
  const list: readonly unknown[] = Array.isArray(keys) ? keys : fail(code, `${what} gives a list of upgrade keys`);
  const valid = list.length > 0 && new Set(list).size === list.length
    && typeof threshold === 'number' && Number.isSafeInteger(threshold) && threshold >= 1 && threshold <= list.length;
  if (!valid || !list.every(isUpgradePublicKey)) fail(code, `${what} gives distinct BIP-340 upgrade keys and a threshold between 1 and their number`);
  return Object.freeze({ keys: Object.freeze([...(list as string[])]), threshold: threshold as number });
}

/** An owner set's committee: its upgrade keys in slot order, at its threshold. */
export function midnightOwnerCommittee(set: MidnightOwnerSetBody): Committee {
  if (!set || !Array.isArray(set.owners)) return fail('INVALID_OWNERS', 'Not an owner set');
  return committeeOfKeys(set.owners.filter(owner => owner !== null).map(owner => owner?.upgradeKey), set.threshold, 'INVALID_OWNERS', 'An owner set');
}

/** The carrier transaction's bytes for `update`. */
function carrierOf(network: MidnightVaultNetwork, update: ledger.MaintenanceUpdate): string {
  const intent = ledger.Intent.new(CARRIER_TTL).addMaintenanceUpdate(update);
  return hexOf(ledger.Transaction.fromParts(network, undefined, undefined, intent).serialize());
}

/**
 * Builds a maintenance update of one of the narrow cases. Throws `MidnightMaintenanceError`: a
 * network outside `GEROVAULT_MIDNIGHT_NETWORKS`, a contract or counter that is not one, an insert
 * without a pinned build allowed on the network, a circuit the build does not have or named twice
 * in a group, an owner set or a committee that is not valid, an update that changes nothing.
 */
export async function buildMidnightMaintenanceUpdate(spec: MidnightMaintenanceUpdateSpec): Promise<MidnightBuiltMaintenance> {
  if (!isGeroVaultMidnightNetwork(spec.network)) fail('NETWORK_CLOSED', 'GeroVault on Midnight is not open on this network');
  if (typeof spec.contract !== 'string' || !HEX32.test(spec.contract)) fail('INVALID_CONTRACT', 'A contract address is 32 bytes of lowercase hex');
  const counter = counterOf(spec.counter);
  const inserts = circuitsOf(spec.inserts);
  const removals = circuitsOf(spec.removals);
  if (spec.committee && spec.authority) fail('INVALID_COMMITTEE', 'An update installs one committee: an owner set or a list of keys, never both');
  const committee = spec.committee ? midnightOwnerCommittee(spec.committee)
    : spec.authority ? committeeOfKeys(spec.authority.keys, spec.authority.threshold, 'INVALID_COMMITTEE', 'A committee')
      : null;
  if (!inserts.length && !removals.length && !committee) fail('EMPTY_UPDATE', 'The update changes nothing');
  if (committee && counter === MIDNIGHT_MAINTENANCE_MAX_COUNTER) fail('COUNTER_EXHAUSTED', 'The committee counter cannot be raised further');

  const updates: ledger.SingleUpdate[] = removals.map(circuit => new ledger.VerifierKeyRemove(circuit, new ledger.ContractOperationVersion(MIDNIGHT_MAINTENANCE_KEY_VERSION)));
  if (inserts.length) {
    if (!midnightVaultBuild(spec.build)) fail('UNKNOWN_BUILD', 'Not a pinned GeroVault Midnight build');
    if (!isMidnightVaultBuildAllowed(spec.build, spec.network)) fail('BUILD_NOT_ALLOWED', 'The build is not allowed on this network');
    const keys = await loadMidnightVaultVerifierKeys(spec.build);
    for (const circuit of inserts) {
      updates.push(new ledger.VerifierKeyInsert(circuit, new ledger.ContractOperationVersionedVerifierKey(MIDNIGHT_MAINTENANCE_KEY_VERSION, keys[circuit])));
    }
  }
  if (committee) {
    const authority = new ledger.ContractMaintenanceAuthority(committee.keys.map(value => ({ tag: 'schnorr' as const, value })), committee.threshold, counter + 1n);
    updates.push(new ledger.ReplaceAuthority(authority));
  }
  const update = carrierOf(spec.network, new ledger.MaintenanceUpdate(spec.contract, updates, counter));
  const decoded = decodeMidnightMaintenanceUpdate(update, spec.network);
  // The reader is the one definition of a well-formed update: never hand out one it refuses.
  if (!decoded) return fail('MALFORMED_UPDATE', 'The built update does not read back');
  return Object.freeze({ ...decoded, update });
}

/**
 * The completion update of a split deployment: inserts the build's deferred verifier keys and hands
 * the committee from the deployer to the owners' upgrade keys at the owner threshold.
 */
export async function buildMidnightCompletionUpdate(spec: {
  readonly network: MidnightVaultNetwork;
  readonly contract: Hex32;
  readonly counter: string;
  readonly build: string;
  readonly owners: MidnightOwnerSetBody;
}): Promise<MidnightBuiltMaintenance> {
  const build = midnightVaultBuild(spec.build) ?? fail('UNKNOWN_BUILD', 'Not a pinned GeroVault Midnight build');
  return buildMidnightMaintenanceUpdate({ ...spec, inserts: build.deferred, committee: spec.owners });
}

/** The committee handover that rides with `propose-owners`: the proposed owners' upgrade keys at their threshold, nothing else. */
export async function buildMidnightCommitteeHandover(spec: {
  readonly network: MidnightVaultNetwork;
  readonly contract: Hex32;
  readonly counter: string;
  readonly owners: MidnightOwnerSetBody;
}): Promise<MidnightBuiltMaintenance> {
  return buildMidnightMaintenanceUpdate({ network: spec.network, contract: spec.contract, counter: spec.counter, committee: spec.owners });
}

/** The update a request's spec describes, as the builder makes it: no check yet that it is that one. */
async function buildFromSpec(spec: MidnightMaintenanceSpec): Promise<MidnightBuiltMaintenance> {
  const body = spec?.body;
  if (!body || !Array.isArray(body.inserts) || !Array.isArray(body.removals)) return fail('MALFORMED_UPDATE', 'Not a maintenance body');
  return buildMidnightMaintenanceUpdate({
    network: spec.network,
    contract: spec.contract,
    counter: spec.counter,
    build: spec.build,
    inserts: body.inserts.map(insert => insert?.circuit),
    removals: body.removals,
    authority: body.authority ?? null,
  });
}

/**
 * Rebuilds the update a request stands for (`midnightRequestMaintenanceSpec` of the requests part)
 * from the pinned build, for whoever signs or submits. The inserted keys are the build's own, never
 * the file's: the file only names them. Throws `MidnightMaintenanceError`, `BODY_MISMATCH` when the
 * update the builder makes is not exactly the one the body describes (another order, another key
 * hash), so no one signs an update the request does not show.
 */
export async function buildMidnightRequestMaintenance(spec: MidnightMaintenanceSpec): Promise<MidnightBuiltMaintenance> {
  const built = await buildFromSpec(spec);
  if (built.contract !== spec.contract || built.counter !== spec.counter || !sameMaintenanceBody(built.body, spec.body)) {
    return fail('BODY_MISMATCH', 'The update this build gives is not the one the request describes');
  }
  return built;
}

/**
 * The rebuild the requests part reviews with: what the builder makes of a spec, read back, or
 * undefined when it makes nothing. The requests part itself compares the result with the spec
 * (and names the difference), so this does not.
 */
export async function rebuildMidnightMaintenance(spec: MidnightMaintenanceSpec): Promise<MidnightDecodedMaintenance | undefined> {
  try {
    const { contract, counter, body, dataToSign } = await buildFromSpec(spec);
    return Object.freeze({ contract, counter, body, dataToSign });
  } catch {
    return undefined;
  }
}

// -------------------------------------------------------------------------------------------------
// Reading

/** The update a carrier holds, or undefined when the bytes are not a well-formed carrier of `network`. Never throws. */
export function readMidnightMaintenanceUpdate(update: unknown, network: unknown): ledger.MaintenanceUpdate | undefined {
  try {
    if (typeof network !== 'string' || !(MIDNIGHT_NETWORKS as readonly string[]).includes(network)) return undefined;
    if (typeof update !== 'string' || !update.length || update.length % 2 || update.length > 2 * MIDNIGHT_MAINTENANCE_MAX_BYTES || !/^[0-9a-f]+$/.test(update)) return undefined;
    const tx: ledger.UnprovenTransaction = ledger.Transaction.deserialize('signature', 'pre-proof', 'pre-binding', bytesOf(update));
    // The generation tag alone does not check the network the transaction was made for.
    ledger.Transaction.fromParts(network).merge(tx);
    if (tx.guaranteedOffer !== undefined || tx.fallibleOffer !== undefined || tx.rewards !== undefined) return undefined;
    const intents = tx.intents;
    if (!intents || intents.size !== 1) return undefined;
    const intent = intents.get(CARRIER_SEGMENT);
    if (!intent || intent.ttl.getTime() !== CARRIER_TTL.getTime()) return undefined;
    if (intent.guaranteedUnshieldedOffer !== undefined || intent.fallibleUnshieldedOffer !== undefined || intent.dustActions !== undefined) return undefined;
    const actions = intent.actions;
    if (actions.length !== 1 || !(actions[0] instanceof ledger.MaintenanceUpdate)) return undefined;
    const maintenance = actions[0];
    return maintenance.signatures.length === 0 ? maintenance : undefined;
  } catch {
    return undefined;
  }
}

/** A string operation name, or undefined for a binary one. */
const operationName = (operation: string | Uint8Array): string | undefined => (typeof operation === 'string' && operation.length ? operation : undefined);

/** What `maintenance` says in the body's terms, or undefined for anything the body cannot say or the reader does not accept. */
function bodyOf(maintenance: ledger.MaintenanceUpdate): MidnightMaintenanceBody | undefined {
  const removals: string[] = [];
  const inserts: { circuit: MidnightVaultCircuit; verifierKeySha256: Hex32 }[] = [];
  let authority: MidnightMaintenanceBody['authority'] = null;
  // 0: removals, 1: inserts, 2: the committee change. Never backwards.
  let stage = 0;
  for (const single of maintenance.updates) {
    if (single instanceof ledger.VerifierKeyRemove) {
      const name = operationName(single.operation);
      if (stage > 0 || name === undefined || single.version.version !== MIDNIGHT_MAINTENANCE_KEY_VERSION || removals.includes(name)) return undefined;
      removals.push(name);
    } else if (single instanceof ledger.VerifierKeyInsert) {
      const name = operationName(single.operation);
      if (stage > 1 || name === undefined || single.vk.version !== MIDNIGHT_MAINTENANCE_KEY_VERSION || inserts.some(i => i.circuit === name)) return undefined;
      stage = 1;
      // An unknown name passes through: the requests part refuses it as `MAINTENANCE_UNKNOWN_CIRCUIT`.
      inserts.push({ circuit: name as MidnightVaultCircuit, verifierKeySha256: midnightVerifierKeySha256(single.vk.rawVk) });
    } else if (single instanceof ledger.ReplaceAuthority) {
      if (authority !== null) return undefined;
      stage = 2;
      const next = single.authority;
      if (next.counter !== maintenance.counter + 1n || next.committee.some(key => key.tag !== 'schnorr' || !XONLY.test(key.value))) return undefined;
      authority = { keys: next.committee.map(key => key.value), threshold: next.threshold };
    } else {
      // IR inserts and removals, or anything a later ledger adds.
      return undefined;
    }
  }
  if (!removals.length && !inserts.length && authority === null) return undefined;
  return { inserts, removals: removals as MidnightVaultCircuit[], authority };
}

/**
 * Reads a carrier into what the review compares: the contract, the counter the update is valid
 * against, its body, and the data the committee signs. Undefined when it is not a well-formed
 * carrier of `network` or says something the body cannot. Never throws. The builder reads back
 * everything it builds through this, and a submitter reads its own carrier with it; no file is.
 */
export function decodeMidnightMaintenanceUpdate(update: unknown, network: unknown): MidnightDecodedMaintenance | undefined {
  const maintenance = readMidnightMaintenanceUpdate(update, network);
  if (!maintenance) return undefined;
  try {
    const contract = maintenance.address;
    if (typeof contract !== 'string' || !HEX32.test(contract) || maintenance.counter > MIDNIGHT_MAINTENANCE_MAX_COUNTER) return undefined;
    const body = bodyOf(maintenance);
    if (!body) return undefined;
    return Object.freeze({ contract, counter: maintenance.counter.toString(), body, dataToSign: Uint8Array.from(maintenance.dataToSign) });
  } catch {
    return undefined;
  }
}

// -------------------------------------------------------------------------------------------------
// Signing

/** The exact bytes a committee member signs for this carrier (`MidnightUpgradeApproval`), or undefined. Never throws. */
export function midnightMaintenanceDataToSign(update: unknown, network: unknown): Uint8Array | undefined {
  return decodeMidnightMaintenanceUpdate(update, network)?.dataToSign;
}

/** The committee on chain: keys in the contract state's order (a signature names its signer by that position). */
export interface MidnightOnChainCommittee {
  readonly keys: readonly string[];
  readonly threshold: number;
  /** Decimal. */
  readonly counter: string;
}

/**
 * The update of `update` with the committee's signatures, ready for an intent. Every approval must
 * be a distinct committee member's valid signature over `dataToSign` (checked with the ledger's
 * `verifySignature`), at least `threshold` of them, and the update must be at the committee's
 * counter. Signatures go in committee order. Holds a ledger object: never crosses a message.
 */
export function signedMidnightMaintenanceUpdate(
  update: string,
  network: MidnightVaultNetwork,
  committee: MidnightOnChainCommittee,
  approvals: readonly MidnightUpgradeApproval[],
): ledger.MaintenanceUpdate {
  const maintenance = readMidnightMaintenanceUpdate(update, network);
  if (!maintenance || !decodeMidnightMaintenanceUpdate(update, network)) return fail('MALFORMED_UPDATE', 'Not a well-formed maintenance update of this network');
  const keys = Array.isArray(committee?.keys) ? committee.keys : [];
  const validCommittee = keys.length > 0 && keys.every(isUpgradePublicKey) && new Set(keys).size === keys.length
    && Number.isSafeInteger(committee.threshold) && committee.threshold >= 1 && committee.threshold <= keys.length;
  if (!validCommittee) fail('INVALID_COMMITTEE', 'The committee read is not a usable one');
  if (maintenance.counter !== counterOf(committee.counter)) fail('COUNTER_MISMATCH', 'The update is not at the committee counter');

  const data = maintenance.dataToSign;
  const signed = new Map<number, string>();
  for (const approval of approvals) {
    const index = keys.indexOf(approval?.key);
    if (index < 0) fail('NOT_A_MEMBER', 'An approval is not by a committee member');
    if (signed.has(index)) fail('DUPLICATE_SIGNER', 'A committee member signed twice');
    const signature = approval.signature;
    const valid = typeof signature === 'string' && SIGNATURE.test(signature)
      && ledger.verifySignature({ tag: 'schnorr', value: keys[index] }, data, { tag: 'schnorr', value: signature });
    if (!valid) fail('SIGNATURE_INVALID', 'An approval does not verify');
    signed.set(index, signature);
  }
  if (signed.size < committee.threshold) fail('BELOW_THRESHOLD', 'Fewer approvals than the committee threshold');
  let out = maintenance;
  for (const index of [...signed.keys()].sort((a, b) => a - b)) out = out.addSignature(BigInt(index), { tag: 'schnorr', value: signed.get(index)! });
  return out;
}
