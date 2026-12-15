/**
 * GeroVault phase 1: the contracts the create, vault and spend screens code against.
 *
 * A phase 1 vault is two native scripts (`src/shared/gerovault/scripts.ts`), on preprod and, behind
 * the release flag, on mainnet (`openVaultNetworks`), with signatures collected by file or the room. It has three shared parts:
 *
 * 1. The vault store (`VaultStore`): the vaults this wallet holds, in the per-wallet `vaults`
 *    table. Implemented by `vaultStore` in `src/db/vaultStore.ts`.
 * 2. The chain reader (`VaultChainReader`): UTxOs and history of a vault address, and submit.
 *    Implemented over the providers the wallet already uses for Cardano (see the interface).
 * 3. The signing files: the unsigned transaction bundle a proposer hands to each cosigner, and
 *    the witness file each cosigner hands back.
 *
 * Change this file only by agreement: every screen of the slice codes against it.
 */
import type { Cardano } from '@cardano-sdk/core';
import { blake2b } from '@noble/hashes/blake2.js';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import type { CosignerVerification, EncodedVaultPublicKeys, VaultNetwork, VaultPublicKeys } from '@/shared/gerovault';
import type { TxCborSource } from '@/shared/utils/provenInputs';
import type { VaultLook } from '@/modules/gerovault/look/lookRules';

// -------------------------------------------------------------------------------------------------
// Networks

/**
 * The networks this build has vaults on at all. A vault the wallet already holds on one of them is
 * shown, spent from, signed for, closed out, migrated and claimed whatever any flag says: a closed
 * release must never trap funds. Preview stays closed. A reviewed constant, not env config.
 */
export const VAULT_NETWORKS: readonly VaultNetwork[] = Object.freeze(['preprod', 'mainnet']);

/** Whether this build works with vaults on `network` (`VAULT_NETWORKS`), flags aside. */
export function isVaultNetwork(network: unknown): network is VaultNetwork {
  return typeof network === 'string' && (VAULT_NETWORKS as readonly string[]).includes(network);
}

/**
 * The release flags the network gate reads. `isVaultsMainnetEnabled` is the flag service's value;
 * anything but `true` (false, missing, not loaded yet) leaves mainnet closed.
 */
export interface VaultReleaseFlags {
  readonly isVaultsMainnetEnabled?: boolean | null | undefined;
}

/**
 * The networks open to NEW value under `flags`: creating or joining a vault, importing one never
 * used on chain, and this wallet's own Send into a vault. Preprod always; mainnet only while
 * `isVaultsMainnetEnabled` is exactly true (the release, and its kill switch); preview never.
 * Unknown flags are closed. This is not the gate of the way out: see `isVaultNetwork`.
 */
export function openVaultNetworks(flags: VaultReleaseFlags | null | undefined): readonly VaultNetwork[] {
  return flags?.isVaultsMainnetEnabled === true ? ['preprod', 'mainnet'] : ['preprod'];
}

/** Whether `network` is open to new value under `flags` (`openVaultNetworks`). */
export function isVaultNetworkOpen(network: unknown, flags: VaultReleaseFlags | null | undefined): boolean {
  return isVaultNetwork(network) && openVaultNetworks(flags).includes(network);
}

/** The vault network of a Cardano wallet's `network` field ('Preprod' and so on), or undefined. */
export function vaultNetworkOf(walletNetwork: unknown): VaultNetwork | undefined {
  if (typeof walletNetwork !== 'string') return undefined;
  const lower = walletNetwork.toLowerCase();
  return lower === 'mainnet' || lower === 'preprod' || lower === 'preview' ? lower : undefined;
}

// -------------------------------------------------------------------------------------------------
// 1. The vault store

/**
 * `candidate`: quarantined. Shown for review, never funded from this wallet, never signed for.
 * `accepted`: the user accepted the vault on this device.
 */
export type VaultStatus = 'candidate' | 'accepted';

/** How the record got here. */
export type VaultOrigin = 'created' | 'imported' | 'restored';

/** Phase 1 roles that hold script keys. */
export type VaultParticipantRole = 'owner' | 'backupHolder';

/** One participant as stored. Everything but `label` is checked against the scripts on write. */
export interface StoredVaultParticipant {
  readonly role: VaultParticipantRole;
  /** Payment vault key hash, 28 bytes of lowercase hex: how scripts, manifests and witness files name a participant. */
  readonly credential: string;
  /** Stake vault key hash, 28 bytes of lowercase hex. */
  readonly stakeKeyHash: string;
  /** The participant's two vault public keys, bech32. `parseVaultPublicKeys` reads them back. */
  readonly vaultKeys: EncodedVaultPublicKeys;
  /** A claim from whoever named the participant, never proof. Show it only through `displayLabel`. */
  readonly label?: string;
  /** This wallet's own entry. Exactly one participant has it. */
  readonly self: boolean;
}

/** The manifest revision this wallet accepted, as `decodeManifest` read it. */
export interface StoredManifest {
  /** Canonical CBOR, lowercase hex. */
  readonly cbor: string;
  /** The tagged manifest hash (`manifestHash`). */
  readonly hash: string;
  readonly version: number;
}

/** One vault of one wallet: a row of the `vaults` table. */
export interface VaultRecord {
  /** Format of this record. */
  readonly recordVersion: 1;
  /** Phase 1 only. */
  readonly kind: 'native';
  /** `vaultId(scripts, network)`, 32 bytes of lowercase hex. The table key. */
  readonly vaultId: string;
  readonly network: VaultNetwork;
  readonly status: VaultStatus;
  readonly origin: VaultOrigin;
  /** A local name for the vault, read rule of `labels.ts`. Show it only through `displayLabel`. */
  readonly name?: string;
  /** The payment script's canonical CBOR, lowercase hex. */
  readonly paymentScriptCbor: string;
  /** The stake script's canonical CBOR, lowercase hex. */
  readonly stakeScriptCbor: string;
  /** Hash of the payment script, from its CBOR. */
  readonly paymentScriptHash: string;
  /** Hash of the stake script, from its CBOR. */
  readonly stakeScriptHash: string;
  /** Every holder of a script key, in no particular order. */
  readonly participants: readonly StoredVaultParticipant[];
  /** This wallet's own CIP-1854 index in this vault: its keys are `m/1854'/1815'/0'/0/i` and `.../2/i`. */
  readonly ownIndex: number;
  /** The accepted manifest revision, or null when there is none yet. */
  readonly manifest: StoredManifest | null;
  /** How this device verified each cosigner. Kept on this device, never sent anywhere. */
  readonly verifications: readonly CosignerVerification[];
  /** Milliseconds since the epoch. */
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly acceptedAt: number | null;
  /**
   * The owners' DRep keys (GV-93), once exchanged: each owner's role-3 public key at
   * `m/1854'/1815'/0'/3/i`, 32 bytes of lowercase hex, by the owner's payment credential. The vault
   * has a DRep script only when every owner's key is here.
   */
  readonly drep?: StoredVaultDRep;
  /** Notifications for this vault on this device (GV-35): an event set to false is not announced. Absent or true: on. */
  readonly notifications?: VaultNotifyPrefs;
  /** The participants this device named itself (credentials), so the Settings tab says where a name came from. */
  readonly labelsNamedHere?: readonly string[];
  /** This device's close-out of the vault (GV-91), once one started. */
  readonly closeOut?: VaultCloseOut;
  /**
   * How this device shows the vault (`look/lookRules.ts`): a picture, a banner and a description.
   * Local like the name: never in the manifest or the recovery package, never sent anywhere, and
   * never proof of which vault this is. Absent: the default look. Accepted vaults only.
   */
  readonly look?: VaultLook;
  /**
   * A change of owners this device started (GV-110): the new vault it is building, until everything
   * moved there. Device-local like the close-out: never in the manifest, the recovery package or a
   * message. Accepted vaults only.
   */
  readonly ownerChange?: VaultOwnerChange;
}

/**
 * A change of owners as this device remembers it (GV-110). A native vault's keys and threshold
 * cannot change, so the change is a new vault (the successor) and a migration into it.
 */
export interface VaultOwnerChange {
  /** When the change started (ms). */
  readonly startedAt: number;
  /** The change itself, as `encodeOwnerChange` writes it: what each owner does, owners added, the new threshold. */
  readonly change: string;
  /** The wallet on this device that creates the successor: this one, or the one taking this wallet's key. */
  readonly walletId: number;
  /** Its invitation setup, once one exists (32 lowercase hex). */
  readonly setupId?: string;
  /** The successor, once saved (64 lowercase hex). */
  readonly successorVaultId?: string;
}

/**
 * A close-out as this device remembers it (GV-91): where everything goes (bech32), when it started
 * (the waiting period before ending staking counts from there), and when the vault was first seen
 * closed (ms). After `closedAt`, anything at the address is a later deposit.
 */
export interface VaultCloseOut {
  readonly destination: string;
  readonly startedAt: number;
  readonly closedAt?: number;
  /** A migration (GV-32): the accepted vault everything moves to. Absent for a close-out. */
  readonly toVaultId?: string;
  /** The transactions of the proposals made for it (lowercase hex), for "k of N". */
  readonly batchTxIds?: readonly string[];
}

/**
 * What a wallet keeps of a vault it removed (GV-90), in the same `vaults` table: enough for the
 * signing guard to keep refusing the vault (`knownVaults.ts` reads the two script hashes and
 * `ownIndex`) and for index allocation to keep the index taken, so no later vault gets the same
 * keys. Nothing else of the vault stays. `list` and `get` never return it; adding the vault again
 * (its recovery package, an invitation, a scan) replaces it with the full record.
 */
export interface RemovedVaultRecord {
  readonly recordVersion: 1;
  readonly kind: 'native';
  readonly vaultId: string;
  readonly network: VaultNetwork;
  readonly status: 'removed';
  readonly paymentScriptHash: string;
  readonly stakeScriptHash: string;
  readonly ownIndex: number;
  /** This wallet's role in the vault. */
  readonly ownRole: VaultParticipantRole;
  /** What the vault was here when it was removed: a dismissed candidate or an accepted vault. */
  readonly removedFrom: VaultStatus;
  /** When the vault was first stored, and when it was removed (ms). */
  readonly createdAt: number;
  readonly removedAt: number;
}

/** One index this wallet holds in the vaults table, removed vaults included (`VaultStore.indexes`). */
export interface VaultIndexRow {
  readonly vaultId: string;
  readonly ownIndex: number;
  readonly status: VaultStatus | 'removed';
}

/**
 * The vault events a notification can be about (GV-35), each switched on or off per vault, on this
 * device. `reminders` are this device's own repeat reminders of a request still waiting for its
 * owner's signature (GV-30), never a push.
 */
export const VAULT_NOTIFY_GROUPS = ['proposed', 'signed', 'ready', 'sent', 'governance', 'reminders'] as const;
export type VaultNotifyGroup = (typeof VAULT_NOTIFY_GROUPS)[number];
export type VaultNotifyPrefs = Readonly<Partial<Record<VaultNotifyGroup, boolean>>>;

/**
 * The shape of `VaultOwnerChange.change` (GV-110): one letter per current owner in script order
 * (`k` keeps, `r` replaces the key, `x` removes), the owners added, the new threshold. Its meaning
 * is checked against the vault by `decodeOwnerChange` (`changeOwners/changeOwnersModel.ts`).
 */
export const OWNER_CHANGE_TEXT = /^[krx]{2,20}\.\d{1,2}\.\d{1,2}$/;

export interface StoredVaultDRep {
  readonly keys: Readonly<Record<string, string>>;
  /** Each key's signed announcement (`drepKeys.ts`), canonical CBOR hex, by the same credential: kept to share it again. */
  readonly announcements?: Readonly<Record<string, string>>;
}

/** A participant as the caller gives it. */
export interface VaultParticipantInput {
  readonly role: VaultParticipantRole;
  /** From `deriveVaultPublicKeys` (this wallet) or `parseVaultPublicKeys` (a cosigner's file). */
  readonly vaultKeys: VaultPublicKeys;
  /** Pass a typed label through `writeLabel` first. */
  readonly label?: string;
  readonly self?: boolean;
}

export interface VaultCandidateInput {
  /** Must equal `vaultId(scripts, network)`; the store recomputes it. */
  readonly vaultId: string;
  readonly network: VaultNetwork;
  readonly origin: VaultOrigin;
  readonly name?: string;
  readonly paymentScriptCbor: string;
  readonly stakeScriptCbor: string;
  readonly participants: readonly VaultParticipantInput[];
  /**
   * The caller derived the `self` participant's keys at this index (`indexAllocation.ts`); the store
   * cannot check that. Index 0 is allowed: with such a vault stored, the dApp signing guard also
   * refuses the 0/0 multisig key (vaultSignGuard.ts).
   */
  readonly ownIndex: number;
  /** A manifest revision for this vault, canonical CBOR hex. */
  readonly manifest?: string;
  readonly verifications?: readonly CosignerVerification[];
}

export interface VaultAcceptInput {
  /** The manifest revision accepted with the vault, canonical CBOR hex. */
  readonly manifest?: string;
  /** Replaces the stored verification records. */
  readonly verifications?: readonly CosignerVerification[];
}

/** What `update` may change. Scripts, keys, index, network and status never change. */
export interface VaultRecordPatch {
  /** A new name; null removes it. */
  readonly name?: string | null;
  /** Participant labels by credential; null removes one. */
  readonly labels?: Readonly<Record<string, string | null>>;
  /** A manifest revision of this vault, never older than the stored one. */
  readonly manifest?: string;
  /** Replaces the stored verification records. */
  readonly verifications?: readonly CosignerVerification[];
  /**
   * An owner's DRep key announcement (`drepKeys.ts`, GV-93), canonical CBOR hex. Verified against
   * this vault before it is stored. The first key of each owner counts: a different one is refused
   * (`DREP_KEY_CONFLICT`), since it would change the vault's DRep id.
   */
  readonly drepKey?: string;
  /** Switches some of this vault's notifications on this device (GV-35); the others keep theirs. */
  readonly notifications?: VaultNotifyPrefs;
  /** This device's close-out (GV-91); null forgets it. */
  readonly closeOut?: VaultCloseOut | null;
  /** The whole look of an accepted vault on this device; null goes back to the default look. */
  readonly look?: VaultLook | null;
  /** This device's change of owners (GV-110), accepted vaults only; null forgets it. */
  readonly ownerChange?: VaultOwnerChange | null;
}

export interface VaultListFilter {
  readonly status?: VaultStatus;
  readonly network?: VaultNetwork;
}

/**
 * Codes of `VaultStoreError`.
 * - `STORE_UNAVAILABLE`: the wallet database could not be opened or read. Never treat it as "no vaults".
 * - `INVALID_INPUT`: a field is malformed, or the participants do not match the scripts.
 * - `VAULT_ID_MISMATCH`: the vault id is not the one the scripts and network give.
 * - `VAULT_EXISTS`: this wallet already holds the vault.
 * - `NOT_FOUND`: this wallet does not hold the vault.
 * - `NOT_A_CANDIDATE`: `accept` on a vault already accepted.
 * - `MANIFEST_INVALID`: the manifest does not decode, or describes another vault.
 * - `MANIFEST_ROLLBACK`: the manifest is older than the stored one, or another revision of its version.
 */
export type VaultStoreErrorCode =
  | 'STORE_UNAVAILABLE'
  | 'INVALID_INPUT'
  | 'VAULT_ID_MISMATCH'
  | 'VAULT_EXISTS'
  | 'NOT_FOUND'
  | 'NOT_A_CANDIDATE'
  | 'MANIFEST_INVALID'
  | 'MANIFEST_ROLLBACK'
  | 'DREP_KEY_INVALID'
  | 'DREP_KEY_CONFLICT';

/**
 * Persistence of the vaults one wallet holds (`walletId` is the wallet's id, as
 * `walletStore.loggedWallet.id`). Every call throws a `VaultStoreError`; reads never answer empty
 * when the database cannot be read.
 */
export interface VaultStore {
  /** The wallet's vaults, oldest first. Removed vaults are not among them. */
  list(walletId: number, filter?: VaultListFilter): Promise<readonly VaultRecord[]>;
  /** Undefined for a vault this wallet does not hold, or removed. */
  get(walletId: number, vaultId: string): Promise<VaultRecord | undefined>;
  /**
   * Every index the wallet's vaults hold, removed vaults included: what index allocation reads, so
   * a removed vault's keys are never given to another vault.
   */
  indexes(walletId: number): Promise<readonly VaultIndexRow[]>;
  /** The vaults removed from this wallet, oldest first. A scan must not bring these back by itself. */
  removed(walletId: number): Promise<readonly RemovedVaultRecord[]>;
  /**
   * Removes a vault or dismisses a candidate (GV-90): the record becomes a `RemovedVaultRecord`.
   * Leaving its room and cancelling this owner's proposals come first (`proposalService.leave`).
   * Removing a vault already removed answers the stored tombstone.
   */
  remove(walletId: number, vaultId: string): Promise<RemovedVaultRecord>;
  /** Checks the input against the scripts and stores it as a candidate, in place of a removed vault's tombstone. */
  addCandidate(walletId: number, input: VaultCandidateInput): Promise<VaultRecord>;
  /** Moves a candidate to accepted. Funding and signing gates stay the caller's (`fundingVerified`). */
  accept(walletId: number, vaultId: string, input?: VaultAcceptInput): Promise<VaultRecord>;
  update(walletId: number, vaultId: string, patch: VaultRecordPatch): Promise<VaultRecord>;
}

/**
 * A keyless participation (GV-153 #1928): this device is bound in a vault's manifest as a viewer or
 * a proposer and holds no vault key, so nothing here signs for the vault. A row of the wallet's
 * `keyless_vaults` table (`src/db/keylessVaultStore.ts`), kept apart from `VaultRecord`, whose
 * readers (signing, spending, index allocation) all assume this wallet's own keyed entry.
 *
 * Everything but the name and `verified` comes from the manifest and is checked against it on
 * every write: the scripts are the manifest's, and the manifest binds `deviceId` in `role`.
 */
export interface KeylessVaultRecord {
  readonly recordVersion: 1;
  readonly kind: 'keyless';
  readonly vaultId: string;
  readonly network: VaultNetwork;
  readonly role: KeylessRole;
  /** This device's id in the manifest (16 bytes of lowercase hex): its binding in `role`. */
  readonly deviceId: string;
  /** A local name for the vault, read rule of `labels.ts`. Show it only through `displayLabel`. */
  readonly name?: string;
  readonly paymentScriptCbor: string;
  readonly stakeScriptCbor: string;
  readonly paymentScriptHash: string;
  readonly stakeScriptHash: string;
  /**
   * The vault's first manifest (version 1): a keyless device knows the vault only through it. Later
   * revisions wait for the revision channel (#1936).
   */
  readonly manifest: StoredManifest;
  /**
   * The user compared this vault's verification number with the person who invited them: when
   * (milliseconds) and the verification digest they compared. Until it matches the stored
   * manifest's digest the device does not join the vault's room (`keylessManifestVerified`).
   */
  readonly verified?: KeylessVerification;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type KeylessRole = 'viewer' | 'proposer';

export interface KeylessVerification {
  /** Milliseconds since the epoch. */
  readonly at: number;
  /** `verificationDigest(manifest)` of the manifest whose number was compared, lowercase hex. */
  readonly digest: string;
}

export interface KeylessVaultInput {
  readonly vaultId: string;
  readonly network: VaultNetwork;
  readonly role: KeylessRole;
  readonly deviceId: string;
  /** The manifest that binds this device, canonical CBOR in lowercase hex. */
  readonly manifest: string;
  readonly name?: string;
  readonly verified?: KeylessVerification;
}

export interface KeylessVaultPatch {
  /** Null removes the name. */
  readonly name?: string | null;
  /** Must name the stored manifest's verification digest. */
  readonly verified?: KeylessVerification;
}

/**
 * The keyless participations of one wallet. Every call throws a `VaultStoreError`; reads never
 * answer empty when the database cannot be read. A wallet holds a vault keyed or keyless, never both.
 */
export interface KeylessVaultStore {
  list(walletId: number): Promise<readonly KeylessVaultRecord[]>;
  get(walletId: number, vaultId: string): Promise<KeylessVaultRecord | undefined>;
  add(walletId: number, input: KeylessVaultInput): Promise<KeylessVaultRecord>;
  update(walletId: number, vaultId: string, patch: KeylessVaultPatch): Promise<KeylessVaultRecord>;
  /** Deletes the row: a keyless device holds no index or key the signing guard must keep refusing. True when there was one. */
  remove(walletId: number, vaultId: string): Promise<boolean>;
}

// -------------------------------------------------------------------------------------------------
// 2. The chain reader

export interface VaultReadOptions {
  readonly signal?: AbortSignal;
}

export interface VaultHistoryOptions extends VaultReadOptions {
  /** 1-based. */
  readonly page?: number;
  /** At most 100. */
  readonly pageSize?: number;
  /**
   * Told how many rows the provider's page held before entries were merged by transaction (a
   * transaction with an input and an output at the address is two rows). A full page of rows means
   * there may be more, however few entries it made.
   */
  readonly onPage?: (rowsRead: number) => void;
}

/** One transaction that touched a vault address. */
export interface VaultHistoryEntry {
  readonly txHash: string;
  readonly blockHeight: number | null;
  /** Unix seconds, null when the provider did not say. */
  readonly blockTime: number | null;
}

/**
 * Chain access for one vault network. No new provider: an implementation uses the clients the
 * wallet already has for Cardano chain data.
 *
 * - `utxos` and `history`: the Nexus address reads (`/api/addresses/{address}/utxos` and
 *   `/api/addresses/transactions/{address}`, `?network=` from `toNexusNetwork`), through the same
 *   client setup `MidnightApi.getCardanoAssetUtxos` uses (`src/api/midnight-api.ts`). Convert UTxO
 *   rows with `convertNexusUtxos` (`src/services/nexusUtxo.ts`).
 * - `txCbor`: `backendSource(network)` from `src/shared/utils/provenInputs.ts`, the source the
 *   decoders already take. Its answers are untrusted; the decoder keeps only CBOR that hashes to
 *   the id asked for.
 * - `submit`: the background's `MessageTypes.SUBMIT_TX` with `{ txCbor }`, sent from the page with
 *   `Messaging.sendToBackgroundFromOptions` (as `useTransactionSigning` does). It goes through the
 *   submit router, so a wallet's own Submit API setting is honoured. The background also records
 *   the transaction as pending in this wallet's history.
 *
 * Provider answers are never proof: a balance read here is a display, and an input is trusted
 * only once the decoder proved it from its creating transaction.
 */
export interface VaultChainReader {
  readonly network: VaultNetwork;
  /** Unspent outputs at `address` (the vault's base address). */
  utxos(address: string, options?: VaultReadOptions): Promise<Cardano.Utxo[]>;
  /** Transactions that touched `address`, newest first. */
  history(address: string, options?: VaultHistoryOptions): Promise<readonly VaultHistoryEntry[]>;
  /** Creating transactions by id, for `decodeVaultTransaction`'s `inputSources` and for bundles. */
  readonly txCbor: TxCborSource;
  /** Submits a fully witnessed transaction (hex CBOR). Resolves with its id. */
  submit(txCbor: string): Promise<string>;
}

// -------------------------------------------------------------------------------------------------
// 3. The signing files

/** `type` of an unsigned transaction bundle. */
export const UNSIGNED_BUNDLE_TYPE = 'gero-vault/v1|unsigned-tx';
/** `type` of a witness file. */
export const WITNESS_FILE_TYPE = 'gero-vault/v1|witnesses';
export const SIGNING_FILE_VERSION = 1;
/** Suggested file names end with these. Both files are UTF-8 JSON. */
export const UNSIGNED_BUNDLE_EXTENSION = '.gvtx.json';
export const WITNESS_FILE_EXTENSION = '.gvsig.json';
/** Tag of `signingBundleHash`. */
export const SIGNING_BUNDLE_HASH_TAG = 'gero-vault/v1|signing-bundle|';

/** An input as the transaction body names it. */
export interface BundleInputRef {
  /** 32 bytes of lowercase hex. */
  readonly txId: string;
  readonly index: number;
}

/**
 * What the proposer hands to each cosigner. It carries no secret and no witness.
 *
 * The cosigner's device must not take any of it on trust: it recomputes `txId` from `bodyCbor`,
 * checks `vaultId` and `network` against its own vault record, and decodes the body with
 * `decodeVaultTransaction`, which proves each input from `sourceTransactions` (a creating
 * transaction counts only when its body hashes to the input's id). To decode, wrap the body in a
 * transaction with an empty witness set.
 */
export interface UnsignedTxBundle {
  readonly type: typeof UNSIGNED_BUNDLE_TYPE;
  readonly version: typeof SIGNING_FILE_VERSION;
  readonly network: VaultNetwork;
  readonly vaultId: string;
  /** blake2b-256 of `bodyCbor`, lowercase hex: the transaction id every witness signs. */
  readonly txId: string;
  /** The transaction body exactly as built and signed, lowercase hex. */
  readonly bodyCbor: string;
  /** Optional CIP-20 data committed by body key 7, exactly as submitted. */
  readonly auxiliaryDataCbor?: string;
  /** Every input the body names (spent, collateral and reference), in body order. */
  readonly inputs: readonly BundleInputRef[];
  /** The creating transaction of each input, by transaction id, lowercase hex CBOR. */
  readonly sourceTransactions: Readonly<Record<string, string>>;
  /** Milliseconds since the epoch. For display only. */
  readonly createdAt: number;
}

/** One vkey witness: a 32-byte Ed25519 public key and its 64-byte signature over `txId`, hex. */
export interface VaultVkeyWitness {
  readonly vkey: string;
  readonly signature: string;
}

/**
 * What a cosigner hands back. It may hold three witnesses: the payment key (spending), the stake
 * key (the stake and DUST operations: certificates and withdrawals) and, for a DUST operation, the
 * collateral key of the signer's own wallet when the body's collateral is that wallet's first
 * address (a Plutus script runs, and a script address cannot give collateral).
 *
 * The importer accepts it only when `bundleHash` is its own bundle's, every `vkey` is a key of
 * this vault's scripts belonging to the participant `signerKeyHash` names (or the collateral key
 * the body names), the stake witness is there exactly when the operation needs it, and every
 * signature verifies over `txId`. The final transaction is the body, the collected vkey witnesses
 * and the scripts the body needs, from the vault record: a plain spend carries the payment script
 * only, since the ledger refuses a script witness the transaction does not need; a stake operation
 * adds the stake script; a DUST operation adds the mapping validator and its redeemers, rebuilt on
 * the assembling device and checked against the body's script data hash.
 */
export interface VaultWitnessFile {
  readonly type: typeof WITNESS_FILE_TYPE;
  readonly version: typeof SIGNING_FILE_VERSION;
  readonly network: VaultNetwork;
  readonly vaultId: string;
  readonly txId: string;
  /** `signingBundleHash(vaultId, bodyCbor)` of the bundle that was signed. */
  readonly bundleHash: string;
  /** The signer's credential: their payment vault key hash, 28 bytes of lowercase hex. */
  readonly signerKeyHash: string;
  readonly vkeyWitnesses: readonly VaultVkeyWitness[];
  /** Milliseconds since the epoch. For display only. */
  readonly createdAt: number;
}

/**
 * `blake2b-256( UTF-8(SIGNING_BUNDLE_HASH_TAG) || vaultId (32 bytes) || bodyCbor )`, lowercase
 * hex: ties a witness file to one vault and one body. The network is inside the vault id.
 */
export function signingBundleHash(vaultId: string, bodyCbor: string): string {
  const id = /^[0-9a-f]{64}$/.test(vaultId) ? hexToBytes(vaultId) : undefined;
  const body = /^(?:[0-9a-f]{2})+$/.test(bodyCbor) ? hexToBytes(bodyCbor) : undefined;
  if (!id || !body) throw new TypeError('A vault id is 32 bytes and a body is CBOR, both lowercase hex');
  const tag = new TextEncoder().encode(SIGNING_BUNDLE_HASH_TAG);
  const preimage = new Uint8Array(tag.length + id.length + body.length);
  preimage.set(tag, 0);
  preimage.set(id, tag.length);
  preimage.set(body, tag.length + id.length);
  return bytesToHex(blake2b(preimage, { dkLen: 32 }));
}
