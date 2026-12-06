/**
 * Vault proposals in the service worker (`src/shared/gerovault/proposals/PROTOCOL.md`): this
 * device's side of every vault room. It joins the room of each vault whose manifest binds this
 * device (and every owner), pulls items from its own cursor, checks each frame with the pure core
 * against the manifest THIS device accepted, opens it with the device's own keys, and keeps what
 * it verified in the private store. It posts this device's own frames: a new proposal, its
 * owner's signature, a rejection, a cancel, a submitted note, and its owner's DRep key
 * announcement (GV-93), which belongs to no proposal.
 *
 * gero-sync is untrusted (PROTOCOL 5.8): it can drop, delay, reorder and repeat items, so chunks
 * and signatures that arrive early are held, a repeat is ignored by nonce, and nothing an item
 * says outside its signed frame is believed.
 *
 * Pages get views without secrets: no room token, no content key, no device key. A page sends
 * only what the user chose (a bundle to propose, a password, a reason); every argument is checked
 * again here. Never log an input: it may hold the spending password.
 *
 * Runs in the background worker only. Every dependency is injected, so the whole service runs in
 * a test against a fake gero-sync.
 */
import type { KeylessVaultRecord, UnsignedTxBundle, VaultRecord, VaultWitnessFile } from '@/modules/gerovault/contracts';
import { SIGNING_FILE_VERSION, UNSIGNED_BUNDLE_TYPE, signingBundleHash } from '@/modules/gerovault/contracts';
import { parseUnsignedBundle, signingFileText } from '@/modules/gerovault/spend/bundle';
import { MAX_WITNESS_FILE_BYTES } from '@/modules/gerovault/spend/constants';
import { actsAsScriptDRep } from '@/modules/gerovault/spend/stakeWitness';
import { keylessReadContextOf, spendContextOf, type VaultReadContext } from '@/modules/gerovault/spend/vaultSpendContext';
import { keylessManifestVerified } from '@/modules/gerovault/keyless/keylessAck';
import { WIRE_NETWORK, decodeManifest, deviceStanding, lapsedAdmissions, type OwnerDeviceBinding, type VaultManifest } from '@/shared/gerovault';
import { bytesToHex, hexToBytes } from '@/shared/gerovault/cbor';
import { decodeDRepKeyAnnouncement } from '@/shared/gerovault/drepKeys';
import { fromBase64Url, toBase64Url } from '@/shared/gerovault/invite/codec';
import {
  HELD_TTL_MS,
  MAX_HELD_CHUNKS,
  MAX_HELD_SIGNS,
  MAX_MEMO_CHARS,
  MAX_OPEN_PER_PROPOSER,
  MAX_PLAINTEXT_BYTES,
  PROPOSAL_ID_BYTES,
  ProposalRefusal,
  REJECT_REASONS,
  announceFrameOf,
  assemblePlaintext,
  cancelFrameOf,
  checkFreezeWraps,
  checkSender,
  decodeFrame,
  encodeFrame,
  manifestHasRoom,
  newProposalFrames,
  openChunk,
  openFreeze,
  openReject,
  openSign,
  openSubmitted,
  openNote,
  noteFrameOf,
  isReference,
  isNoteText,
  proposerBinding,
  ACTIVITY_FORMAT,
  FRAME_OF_KIND,
  checkEvidence,
  checkNoteEvidence,
  knownDevices,
  type ActivityExport,
  type ActivityKind,
  type KnownDevice,
  rejectFrameOf,
  roomContext,
  roomOfFirstManifest,
  envelopeKeyOfFirstManifest,
  openEnvelope,
  SEAL_NONCE_BYTES,
  sealEnvelope,
  signFrame,
  signFrameOf,
  submittedFrameOf,
  wrapRecipientsOf,
  checkHints,
  type Frame,
  type RecipientHint,
  type FrameOf,
  type FrameOrigin,
  type FrameType,
  type OwnDevice,
  type ProposalRefusalCode,
  type RejectReason,
  type RoomContext,
  type UnsignedFrame,
} from '@/shared/gerovault/proposals';
import type { InviteKv } from '@/services/vaultInvites/inviteRecords';
import { ProposalApiError, type ProposalApi, type RoomItem } from './proposalApi';
import { bundleExpiresAt, readProposalBundle, readProposalWitness } from './proposalChecks';
import { MAX_SEALED_PER_PROPOSER, createProposalRecords, type StoredSealed, type StoredNote, type EvidenceFrame, type HeldFrame, type PendingEvent, type RequestClosedAs, type RequestRecord, type StoredProposal, type StoredRoom } from './proposalRecords';
import { createAddressBookRecords } from './addressBookRecords';
import {
  MAX_ADDRESS_BOOK_ENTRIES,
  MAX_FUTURE_SKEW_MS,
  addressBookEntryOf,
  canonicalAddressBookAddress,
  decodeAddressBookOp,
  isAddressBookAnnouncement,
  mergeAddressBook,
  newAddressBookOp,
  shownAddressBook,
} from '@/shared/gerovault/addressBook';
import { GeroVaultError } from '@/shared/gerovault/errors';
import { createReminderRecords, reminderDue, type ReminderKind } from './proposalReminders';

/**
 * Why a vault has no room on this device (it keeps the signing-file path):
 * - `no_vault`, `not_accepted`: this wallet does not hold the vault, or holds it as a candidate;
 * - `no_manifest`: the vault was made from pasted keys, or its manifest does not read;
 * - `no_device`, `device_not_bound`: this device has no vault device key, or the manifest does not
 *   bind it under an owner (or, for a keyless record, as the viewer or proposer it joined as);
 * - `owners_without_device`: an owner has no bound device (or is an external cosigner);
 * - `not_verified`: this device has not checked the manifest (the funding gate; for a keyless record,
 *   its own acknowledgement and the verification number compared, `keylessManifestVerified`);
 * - `unsupported`: a later manifest revision whose first room this device never kept, or a record
 *   that does not read back.
 */
export type RoomUnavailable = 'no_vault' | 'not_accepted' | 'no_manifest' | 'no_device' | 'device_not_bound' | 'owners_without_device' | 'not_verified' | 'unsupported';

/**
 * - `INVALID_INPUT`: an argument that is not what the request takes;
 * - `NOT_FOUND`: no such proposal on this device;
 * - `NO_ROOM`: the vault has no room here (`details.reason`);
 * - `NOT_READY`: the proposal's bundle has not fully arrived, or did not check out;
 * - `CLOSED`: cancelled by its proposer, or in conflict: nothing more is signed or sent for it;
 * - `EXPIRED`: past its validity bound on this device's clock;
 * - `NOT_OWN_DEVICE`: this device is bound under another owner than the open wallet;
 * - `NOT_PROPOSER`: a cancel from an owner who did not propose;
 * - `NOT_AT_THRESHOLD`: fewer valid signatures than the vault needs;
 * - `BUNDLE_INVALID`, `WITNESS_INVALID`: what the page handed over does not check out (`details`);
 * - `PROPOSER_DEVICE`: this device is bound as a proposer (GV-111): it signs, rejects and submits nothing;
 * - `VIEWER_DEVICE`: this device is bound as a viewer (GV-153): it only follows the vault, and sends nothing;
 * - `RATE_LIMITED`: this proposer device has as many requests open as owner devices show (`MAX_OPEN_PER_PROPOSER`).
 */
export type ProposalErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'NO_ROOM'
  | 'NOT_READY'
  | 'CLOSED'
  | 'EXPIRED'
  | 'NOT_OWN_DEVICE'
  | 'NOT_PROPOSER'
  | 'NOT_AT_THRESHOLD'
  | 'BUNDLE_INVALID'
  | 'WITNESS_INVALID'
  | 'UNSENT'
  | 'PROPOSER_DEVICE'
  | 'VIEWER_DEVICE'
  | 'RATE_LIMITED';

export class ProposalServiceError extends Error {
  constructor(readonly code: ProposalErrorCode, readonly details?: Record<string, unknown>) {
    super(`vault proposal: ${code}`);
    this.name = 'ProposalServiceError';
  }
}

const fail = (code: ProposalErrorCode, details?: Record<string, unknown>): never => {
  throw new ProposalServiceError(code, details);
};

/** A device key pair as the invitation service keeps it (`deviceVaultKey.ts`, `deviceInviteKey.ts`). */
export interface DeviceKeyPair {
  readonly secret: Uint8Array;
  readonly publicKey: Uint8Array;
}

export interface ProposalServiceDeps {
  readonly api: ProposalApi;
  readonly kv: InviteKv;
  readonly device: {
    /** This device's vault device key (Ed25519), or null when it has none. Never made here. */
    vaultKey(): Promise<DeviceKeyPair | null>;
    /** This device's invite key (X25519), or null. */
    inviteKey(): Promise<DeviceKeyPair | null>;
    /** Ed25519 by the vault device key over a 32-byte digest. */
    sign(key: DeviceKeyPair, digest: Uint8Array): Uint8Array;
  };
  readonly vaults: {
    /** The ids of every wallet of this device. Throws when the wallet list cannot be read. */
    walletIds(): Promise<number[]>;
    list(walletId: number): Promise<readonly VaultRecord[]>;
    get(walletId: number, vaultId: string): Promise<VaultRecord | undefined>;
    /** Keeps a co-owner's DRep key announcement (`vaultStore.update`): verified there again, the first key per owner counts. */
    update(walletId: number, vaultId: string, patch: { readonly drepKey: string }): Promise<unknown>;
    /** Removes the vault from the wallet (`vaultStore.remove`): a tombstone that keeps the signing guard and the index. */
    remove(walletId: number, vaultId: string): Promise<unknown>;
    /**
     * The wallet's keyless participations (GV-153, `keylessVaultStore`): vaults this device follows
     * as a viewer or prepares requests for as a proposer, with no vault key. Absent: none.
     */
    readonly keyless?: {
      list(walletId: number): Promise<readonly KeylessVaultRecord[]>;
      get(walletId: number, vaultId: string): Promise<KeylessVaultRecord | undefined>;
      remove(walletId: number, vaultId: string): Promise<unknown>;
    };
  };
  /** This device's own check of the stored manifest (the funding gate). False on any doubt. */
  manifestVerified(walletId: number, vaultId: string): Promise<boolean>;
  /** This wallet's own witness file for a bundle, made behind its spending password (`signVaultBundleFlow`). */
  /** `privateKeyBytes` is a PassKey wallet's root key, opened in the page; the flow checks and wipes it. */
  signBundle(input: { walletId: number; vaultId: string; bundle: UnsignedTxBundle; password?: unknown; privateKeyBytes?: unknown }): Promise<VaultWitnessFile>;
  random(bytes: number): Uint8Array;
  now(): number;
  /** Runs `work` after `ms` (the worker's timer): how an upload gero-sync rate-limited goes on. Absent: the next pull resumes it. */
  later?(ms: number, work: () => void): void;
  log?(message: string): void;
}

export interface RoomView {
  readonly available: boolean;
  readonly reason?: RoomUnavailable;
  /** This device is bound as a proposer (GV-111): it prepares requests and signs nothing. */
  readonly proposerDevice?: true;
  /** This device is bound as a viewer (GV-153): it sees who acted on each request, never what one contains. */
  readonly viewerDevice?: true;
  /** The owner this device is bound under. */
  readonly deviceCredential?: string;
  /** This device can post the open wallet's own signature (it is bound under that wallet's owner). */
  readonly canPost?: boolean;
  /** When the room was last read to its end (ms). */
  readonly syncedAt?: number;
  /** Why the last pull or send did not go through (an api code), when it did not. */
  readonly syncError?: string;
  /** After a rate limit: how long gero-sync asked this device to wait (ms). The upload goes on by itself. */
  readonly retryAfterMs?: number;
}

export interface ProposalView {
  readonly vaultId: string;
  readonly proposalId: string;
  /**
   * - `incomplete`: the freeze arrived, a chunk is still missing;
   * - `open`: the bundle is whole and verified;
   * - `invalid`: the freeze or the bundle did not check out (`code`);
   * - `conflict`: two different freezes for one id.
   */
  readonly status: 'incomplete' | 'open' | 'invalid' | 'conflict';
  readonly code?: ProposalRefusalCode;
  readonly txId?: string;
  /** Unix seconds. */
  readonly expiresAt?: number;
  /** The proposer's note: a claim. Show it only through `displayLabel`. */
  readonly memo: string;
  /** The proposer's reference (GV-114): an invoice or order number, a claim shown as the proposer's text. */
  readonly reference?: string;
  /** Handles the proposer typed, by output (GV-102): hints this device looks up again, never proof. */
  readonly hints?: readonly RecipientHint[];
  readonly inputs?: readonly { readonly txId: string; readonly index: number }[];
  /** The proposer's owner, by payment key hash. Absent for a request a proposer device prepared (`preparedBy`). */
  readonly proposer?: string;
  /**
   * A proposer device prepared it (GV-111): it holds no vault key and signed nothing. Its label is a
   * claim (show it through `displayLabel`). `standing`: still a proposer of the vault, its admission
   * lapsed, or removed by the owners; what it sent before stays signable either way.
   */
  readonly preparedBy?: { readonly deviceId: string; readonly label: string; readonly standing: 'bound' | 'lapsed' | 'removed' };
  readonly proposedHere: boolean;
  /** Owners whose valid witness this device holds. */
  readonly signed: readonly string[];
  readonly rejects: readonly { readonly credential: string; readonly reason: RejectReason }[];
  readonly cancelled: boolean;
  readonly submitted: boolean;
  readonly submittedHere: boolean;
  /** When this device submitted, or the first `submitted` frame arrived (ms). */
  readonly submittedAt?: number;
  readonly chunks: { readonly have: number; readonly of: number };
  /** Frames of this device not yet taken by gero-sync. */
  readonly unsent: number;
  readonly sendError?: string;
  /** gero-sync will never take this proposal as it is: nothing more is sent for it, and it must be built again. */
  readonly uploadFailed: boolean;
  /** A new proposal was built from this one on this device: it is not offered for rebuilding again. */
  readonly rebuilt?: boolean;
  /**
   * Its working data is gone and this is its permanent record (GV-112): who proposed, signed,
   * rejected, cancelled and submitted it. Closed, never signed or sent again, and without a bundle.
   */
  readonly archived?: true;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ProposalDetail extends ProposalView {
  /** The bundle file text, once whole: the page reviews it exactly as a bundle file. */
  readonly bundleText?: string;
  /** The witness files held, as the spend-by-file path writes them. */
  readonly witnessFiles: readonly { readonly credential: string; readonly text: string; readonly via: 'own' | 'room' | 'file' }[];
}

export interface ProposalListing {
  readonly room: RoomView;
  readonly proposals: readonly ProposalView[];
  /**
   * The records of closed proposals whose working data this device let go (GV-112), as views with
   * `archived`, newest first. Never one that is still in `proposals`. Read by History, the ledger
   * export and the inbox's closed requests; every other reader of `proposals` is unaffected.
   */
  readonly records: readonly ProposalView[];
  /** On a viewer device only (GV-153): the requests it can see were made, newest first, without contents. */
  readonly sealed?: readonly SealedRequestView[];
}

/**
 * A request as a viewer device sees it (GV-153, decision (i)): it holds no content key, so it knows
 * who made the request and which owners' devices said they signed, rejected, cancelled or sent it,
 * and when this device saw each, never what the request pays, to whom, its memo or its reference.
 * A signature here is a device's frame, not a witness this device checked against the transaction.
 * - `collecting`: fewer owners signed than the vault needs;
 * - `ready`: as many owners as the vault needs signed;
 * - `sent`: an owner's device said it submitted it (its word, not the chain's);
 * - `cancelled`: its proposer withdrew it;
 * - `conflict`: two different requests under one id; owners' devices refuse both.
 */
export interface SealedRequestView {
  readonly vaultId: string;
  readonly proposalId: string;
  readonly state: 'collecting' | 'ready' | 'sent' | 'cancelled' | 'conflict';
  /** The owner who made it, by payment key hash. Absent for a proposer device's request (`preparedBy`). */
  readonly proposer?: string;
  readonly preparedBy?: { readonly deviceId: string; readonly label: string; readonly standing: 'bound' | 'lapsed' | 'removed' };
  /** Owners who signed, by payment key hash, with when this device saw each (ms). */
  readonly signed: readonly { readonly credential: string; readonly at: number }[];
  readonly rejected: readonly { readonly credential: string; readonly at: number }[];
  readonly cancelledAt?: number;
  readonly sentAt?: number;
  readonly threshold: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * One act of the vault's activity log (GV-113): who did what to a request, from which device, and
 * when this device saw it. `proof`: `signed` (the frame it came in is kept, and its signature is a
 * device of the manifest's), `file` (a signature imported by file: its device is not known), `none`
 * (no frame kept, or the act names no device: an older record, or this wallet's own signature never
 * posted), `removed_device` (the frame's device is no longer in the manifest, with no tombstone: a
 * proposer or viewer the owners removed), `invalid` (the kept frame does not check out). Only `signed`
 * is ever shown as proven.
 */
export interface ActivityEntryView {
  readonly proposalId: string;
  readonly txId?: string;
  /** The request's memo: a claim, shown only through `displayLabel`. */
  readonly memo: string;
  readonly kind: ActivityKind;
  /** The owner who acted; absent for a proposer device. */
  readonly credential?: string;
  /** A proposer device's label (a claim), for an act of a proposer (GV-111). */
  readonly proposerLabel?: string;
  readonly device?: { readonly deviceId: string; readonly label?: string; readonly removed: boolean };
  readonly via?: 'own' | 'room' | 'file';
  readonly reason?: RejectReason;
  /** When this device accepted or sent it (ms): this device's clock, not the actor's. */
  readonly at: number;
  readonly proof: 'signed' | 'file' | 'none' | 'removed_device' | 'invalid';
}

/** A note an owner put on a vault transaction (GV-114). Its text and reference are the author's: show them only through `displayLabel`. */
export interface NoteView {
  readonly noteId: string;
  readonly txId: string;
  readonly text: string;
  readonly reference?: string;
  /** The author, by payment key hash, and the device it came from. */
  readonly credential: string;
  readonly deviceId: string;
  /** When this device accepted or sent it (ms). */
  readonly at: number;
  /** Written on this device. */
  readonly mine: boolean;
  /** Its kept frame checked against the manifest now: only `signed` is shown as the author's. */
  readonly proof: 'signed' | 'removed_device' | 'invalid';
  /** This device's own note that gero-sync has not taken yet: it goes with the next pull. */
  readonly pending?: true;
}

/** A vault's shared address book as a page sees it (GV-33): labels the owners gave addresses, never a rule. */
export interface AddressBookView {
  /** The vault has a room here: its book is shared with the other owners' devices. */
  readonly available: boolean;
  readonly reason?: RoomUnavailable;
  /** This device can add, rename and remove entries for the open wallet's owner. */
  readonly canEdit: boolean;
  /** By label. Each label is a claim of the owner who wrote it: show it only through `displayLabel`. */
  readonly entries: readonly { readonly address: string; readonly label: string; readonly author: string; readonly at: number }[];
}

/** What removing a vault from a wallet did (`ProposalService.leave`, GV-90). */
export interface LeaveResult {
  /** This owner's open proposals cancelled for every owner. */
  readonly cancelled: number;
  /** This device left the vault's room. False while another wallet of the device still holds the vault, or gero-sync could not be told (the next sync tries again). */
  readonly left: boolean;
}

/** What a `vault_proposal` push pointed at, once the room was pulled and opened. */
export interface ProposalPushLookup {
  /**
   * `drepKey`: a co-owner shared their DRep key; `addressBook`: a co-owner changed the vault's
   * address book (GV-33), or shared it again; `note`: a co-owner commented on a transaction (GV-114).
   * None names a proposal: `proposalId` is empty for the first two and the note's id for a note.
   */
  readonly kind: 'proposed' | 'signed' | 'ready' | 'submitted' | 'rejected' | 'cancelled' | 'drepKey' | 'addressBook' | 'note';
  /** `addressBook` only: the pull changed nothing a person would notice (an entry shared again): a silent line, no row. */
  readonly quiet?: boolean;
  /** This owner switched this kind of event off for this vault (GV-35): shown quietly, as a generic line. */
  readonly muted?: boolean;
  /** `who` is a proposer device's label (GV-111), not an owner's: the line says its role. */
  readonly byProposer?: true;
  readonly vaultId: string;
  readonly proposalId: string;
  /** The vault's local name, or empty. */
  readonly vault: string;
  /** The label of the owner who acted (a claim), or empty. */
  readonly who: string;
  /** This device's owner has not signed a proposal that still collects signatures. */
  readonly needsMe: boolean;
  /** What is asked of this device's owner (`needsMe`): their signature, or a send now that enough owners signed. */
  readonly need?: OwnerNeed;
  /** A `signed` event after which this owner's signature is the last one the vault needs. */
  readonly completes?: boolean;
}

/** What an open request asks of this device's owner: a signature, or (enough owners signed) a send. */
export type OwnerNeed = 'sign' | 'submit';

/** An open request that asks something of this device's owner (`ProposalService.waiting`). */
export interface WaitingProposal {
  readonly vaultId: string;
  readonly proposalId: string;
  readonly need: OwnerNeed;
}

/** A reminder due for a request still waiting for this device's owner's signature (`ProposalService.reminders`). */
export interface ProposalReminder {
  readonly kind: ReminderKind;
  /** This owner switched reminders off for the vault: nothing is shown (the slot is marked all the same). */
  readonly muted?: boolean;
  readonly vaultId: string;
  readonly proposalId: string;
  /** The vault's local name, or empty. */
  readonly vault: string;
  /** The label of the owner who proposed, or of the proposer device that prepared it (a claim), or empty. */
  readonly who: string;
  /** A proposer device prepared it (GV-111): `who` is that device's label. */
  readonly byProposer?: true;
  /** Unix seconds. */
  readonly expiresAt: number;
}

export interface ProposalService {
  list(input: { walletId?: unknown; vaultId?: unknown }): Promise<ProposalListing>;
  /** Pulls the room first; a pull that fails is reported in `room.syncError`, never thrown. */
  sync(input: { walletId?: unknown; vaultId?: unknown }): Promise<ProposalListing>;
  get(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown }): Promise<ProposalDetail>;
  propose(input: { walletId?: unknown; vaultId?: unknown; bundle?: unknown; memo?: unknown; reference?: unknown; hints?: unknown; witnessFile?: unknown; rebuiltFrom?: unknown }): Promise<ProposalDetail>;
  /** `txId` is the transaction the user reviewed: it must be the one this device holds for the proposal. */
  sign(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown; txId?: unknown; password?: unknown; privateKeyBytes?: unknown; witnessFile?: unknown }): Promise<ProposalDetail>;
  addWitness(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown; witnessFile?: unknown }): Promise<ProposalDetail>;
  reject(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown; reason?: unknown }): Promise<ProposalDetail>;
  cancel(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown }): Promise<ProposalDetail>;
  markSubmitted(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown }): Promise<ProposalDetail>;
  /** Posts this owner's stored DRep key announcement to the vault's room (PROTOCOL 4.7). `NOT_READY` when it has none. */
  announceDRepKey(input: { walletId?: unknown; vaultId?: unknown }): Promise<{ readonly posted: true }>;
  /**
   * Removes a vault from a wallet (GV-90): cancels this owner's open proposals for every owner, then
   * removes the vault (a tombstone, `vaultStore.remove`), then leaves its room and forgets what the
   * room held. The vault's request records go too, unless `keepRecords` is true (GV-112): then a
   * vault added back shows them again. `UNSENT` when a cancel could not reach the room: nothing is removed then, so no
   * co-owner keeps signing a proposal its proposer gave up. A candidate or a vault without a room
   * here has nothing to cancel.
   */
  leave(input: { walletId?: unknown; vaultId?: unknown; keepRecords?: unknown }): Promise<LeaveResult>;
  /** The vault's activity log (GV-113): every act of every request this device holds or recorded, newest request first. */
  activity(input: { walletId?: unknown; vaultId?: unknown }): Promise<{ readonly entries: readonly ActivityEntryView[] }>;
  /**
   * The activity log as a file an auditor verifies offline (`verifyActivityExport`): the manifest,
   * and per act its signed frame where this device holds one. Memos only when `memos` is true.
   */
  exportActivity(input: { walletId?: unknown; vaultId?: unknown; memos?: unknown }): Promise<{ readonly text: string }>;
  /** The notes on the vault's transactions (GV-114), oldest first. No room is needed to read them. */
  notes(input: { walletId?: unknown; vaultId?: unknown }): Promise<{ readonly notes: readonly NoteView[] }>;
  /**
   * Puts this owner's note on a vault transaction, a deposit included (GV-114): sealed to the devices
   * of the vault's key holders and posted to the room. Never changes a request's memo. Kept at once:
   * when gero-sync does not take it now, it is `pending` and goes with the next pull, under its own id.
   */
  addNote(input: { walletId?: unknown; vaultId?: unknown; txId?: unknown; text?: unknown; reference?: unknown }): Promise<NoteView>;
  /** The vault's shared address book (GV-33); `sync` reads the room first (a failure is not thrown). */
  addressBook(input: { walletId?: unknown; vaultId?: unknown; sync?: unknown }): Promise<AddressBookView>;
  /** Adds or renames an entry, for every owner: posted to the room first, kept here once taken. */
  setAddressBookEntry(input: { walletId?: unknown; vaultId?: unknown; address?: unknown; label?: unknown }): Promise<AddressBookView>;
  /** Removes an entry for every owner (whoever added it). */
  removeAddressBookEntry(input: { walletId?: unknown; vaultId?: unknown; address?: unknown }): Promise<AddressBookView>;
  /** Joins and pulls every room of this device, leaves the rooms of vaults it no longer holds. Never throws. */
  syncAll(): Promise<void>;
  /** A `vault_proposal` push: pull the room it names and say what changed, or null. Never throws. */
  forPush(roomId: string, seq: number): Promise<ProposalPushLookup | null>;
  /**
   * Whether a bell row (a proposal, or the DRep key a co-owner asked for: `governance`) still waits
   * for this device's owner, from what this device holds; null when the vault is not one it can
   * read (the row stays as it is).
   */
  inboxNeedsMe(vaultId: unknown, proposalId: unknown, governance: boolean): Promise<boolean | null>;
  /** The vault a room belongs to on this device, or null: where a push that named only the room leads. */
  vaultOfRoom(roomId: unknown): Promise<string | null>;
  /**
   * The open requests that ask something of this device's owner, from what this device holds (no
   * pull). Never throws: null when a vault or the records cannot be read (not "nothing waits",
   * which would clear its "Needs you" rows).
   */
  waiting(): Promise<WaitingProposal[] | null>;
  /**
   * The reminders due now (`proposalReminders.ts`), each marked told before it is returned, so it
   * is never given twice. When one is due the rooms are read first, so a signature made on another
   * device of this owner stops it. Never throws.
   */
  reminders(): Promise<ProposalReminder[]>;
}

/** What a room's target reads of the vault's record: a keyed `VaultRecord` or a keyless one (GV-153). */
type TargetRecord = Pick<VaultRecord, 'vaultId' | 'network' | 'name'> & Partial<Pick<VaultRecord, 'notifications' | 'drep'>>;

interface Target {
  readonly walletId: number;
  readonly record: TargetRecord;
  /** The record is a keyless one (GV-153): leaving removes it from `keylessVaultStore`. */
  readonly keyless: boolean;
  readonly manifest: VaultManifest;
  readonly ctx: RoomContext;
  readonly binding: OwnerDeviceBinding;
  readonly deviceKey: DeviceKeyPair;
  readonly own: OwnDevice;
  /** A spend context for an owner's device; for a keyless device the vault without this wallet's entry. */
  readonly context: VaultReadContext;
  readonly canPost: boolean;
  /** The room's envelope key (hex, `envelope.ts`): every frame is sealed under it, so gero-sync reads none. */
  readonly envelopeKey: string;
  room: StoredRoom;
}

type Resolved = { readonly ok: true; readonly target: Target } | { readonly ok: false; readonly reason: RoomUnavailable };

type Draft = { -readonly [K in keyof StoredProposal]: StoredProposal[K] extends readonly (infer U)[] ? U[] : StoredProposal[K] };

interface RoomEvent {
  readonly proposalId: string;
  readonly type: FrameType;
  /** The acting owner. */
  readonly credential: string;
}

interface Outcome {
  readonly code: 'ok' | 'held' | 'dropped' | ProposalRefusalCode;
  readonly detail?: string;
}

const HEX32 = /^[0-9a-f]{64}$/;
const HEX16 = /^[0-9a-f]{32}$/;
const utf8 = new TextEncoder();
const DAY_MS = 24 * 60 * 60 * 1000;
/** A closed proposal's record is dropped this long after its last change. */
export const PROPOSAL_RETENTION_MS = 45 * DAY_MS;
/** Frames held per proposal for the kinds PROTOCOL 4.5 does not name (the server's own per-proposal limits). */
const MAX_HELD_OTHER = 8;
/** The wait before a rate-limited upload goes on, when gero-sync named none, and the longest one honoured in a timer. */
const RESUME_DEFAULT_MS = 60_000;
const RESUME_MAX_MS = 15 * 60_000;
/** Every frame a proposal can have (1 freeze, 96 chunks, 64 signs, 64 rejects, 8 submitted, 8 cancels): no more nonces are kept. */
export const MAX_PROPOSAL_NONCES = 1 + 96 + 64 + 64 + 8 + 8;
/** Pages read in one pull; a longer log goes on with the next pull. */
export const MAX_PAGES_PER_PULL = 50;
/** Un-notified events kept per room, and how old one may be when a push takes it. */
const MAX_PENDING_EVENTS = 20;
/** How often this device shares its owner's address book entries again (gero-sync keeps items 30 days), and how many at a time. */
export const ADDRESS_BOOK_RESHARE_MS = 14 * DAY_MS;
const MAX_RESHARE_PER_SYNC = 16;
/** Address book operations held per vault until this device's clock reaches their date. */
const MAX_HELD_AHEAD = 64;
const PENDING_EVENT_TTL_MS = 30 * 60_000;

const isWalletId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function refusalOf(error: unknown): Outcome {
  if (error instanceof ProposalRefusal) return error.detail ? { code: error.code, detail: error.detail } : { code: error.code };
  throw error;
}

function apiCode(error: unknown): string {
  if (error instanceof ProposalApiError) return error.code;
  if (error instanceof ProposalServiceError) return error.code;
  return 'error';
}

export function createProposalService(deps: ProposalServiceDeps): ProposalService {
  const records = createProposalRecords(deps.kv);
  const books = createAddressBookRecords(deps.kv);
  const reminderRecords = createReminderRecords(deps.kv);
  const log = deps.log ?? (() => undefined);
  const now = deps.now;

  // One operation at a time: a pull and a page request must not interleave their reads and writes.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const run = chain.then(work, work);
    chain = run.catch(() => undefined);
    return run;
  }

  // ---------------------------------------------------------------------------------------------
  // Which vault, and whether it has a room here

  /** Keyless acknowledgements that passed in this worker (`gatherKeyless`). */
  const keylessAcks = new Set<string>();

  /** What a vault's record gives a room target before the room itself: keyed or keyless. */
  interface Gathered {
    readonly record: TargetRecord;
    readonly keyless: boolean;
    readonly manifest: VaultManifest;
    readonly binding: OwnerDeviceBinding;
    readonly deviceKey: DeviceKeyPair;
    readonly inviteKey: DeviceKeyPair;
    readonly context: VaultReadContext;
  }

  /** The manifest a record stores, if it reads and is this vault's. */
  function storedManifest(stored: { readonly cbor: string } | null | undefined, vaultId: string, network: string): VaultManifest | undefined {
    if (!stored) return undefined;
    const decoded = decodeManifest(stored.cbor);
    if (decoded.ok === false || decoded.manifest.vaultId !== vaultId || decoded.manifest.network !== network) return undefined;
    return decoded.manifest;
  }

  /** A vault this wallet holds with its own keys: this device must be its owner's, or a proposer (GV-111). */
  async function gatherKeyed(walletId: number, record: VaultRecord): Promise<Gathered | RoomUnavailable> {
    if (record.status !== 'accepted') return 'not_accepted';
    const manifest = storedManifest(record.manifest, record.vaultId, record.network);
    if (!manifest) return 'no_manifest';
    const [deviceKey, inviteKey] = await Promise.all([deps.device.vaultKey(), deps.device.inviteKey()]);
    if (!deviceKey || !inviteKey) return 'no_device';
    const standing = deviceStanding(manifest, bytesToHex(deviceKey.publicKey));
    // An owner's device, or a proposer device (GV-111), which prepares requests and signs nothing.
    const role = standing.status === 'bound' ? standing.binding.role : undefined;
    if (standing.status !== 'bound' || !((role === 'owner' && standing.binding.credential) || role === 'proposer')) return 'device_not_bound';
    // The wraps are sealed to the binding's X25519 key: this device must still hold its secret.
    if (standing.binding.x25519Pub !== bytesToHex(inviteKey.publicKey)) return 'device_not_bound';
    if (!manifestHasRoom(manifest)) return 'owners_without_device';
    if (!(await deps.manifestVerified(walletId, record.vaultId))) return 'not_verified';
    try {
      return { record, keyless: false, manifest, binding: standing.binding, deviceKey, inviteKey, context: await spendContextOf(record) };
    } catch {
      return 'unsupported';
    }
  }

  /**
   * A vault this device follows as a viewer or prepares requests for as a proposer, holding no key
   * of it (GV-153): the manifest must bind this very device in the record's role, standing, and the
   * device must have acknowledged it and compared its verification number (`keylessManifestVerified`).
   */
  async function gatherKeyless(record: KeylessVaultRecord): Promise<Gathered | RoomUnavailable> {
    const manifest = storedManifest(record.manifest, record.vaultId, record.network);
    if (!manifest) return 'no_manifest';
    const [deviceKey, inviteKey] = await Promise.all([deps.device.vaultKey(), deps.device.inviteKey()]);
    if (!deviceKey || !inviteKey) return 'no_device';
    const standing = deviceStanding(manifest, bytesToHex(deviceKey.publicKey));
    if (standing.status !== 'bound' || standing.binding.role !== record.role || standing.binding.deviceId !== record.deviceId) return 'device_not_bound';
    if (standing.binding.x25519Pub !== bytesToHex(inviteKey.publicKey)) return 'device_not_bound';
    if (!manifestHasRoom(manifest)) return 'owners_without_device';
    const device = { ed25519Pub: bytesToHex(deviceKey.publicKey), x25519Pub: bytesToHex(inviteKey.publicKey) };
    // The acknowledgement verifies every signature of the manifest: made once per manifest, device
    // and compared number in this worker, not on every list, sync and push.
    const ackKey = `${record.vaultId}|${record.role}|${record.manifest.hash}|${device.ed25519Pub}|${device.x25519Pub}|${record.verified?.digest ?? ''}`;
    if (!keylessAcks.has(ackKey)) {
      if (!(await keylessManifestVerified(record, device))) return 'not_verified';
      keylessAcks.add(ackKey);
    }
    try {
      return { record, keyless: true, manifest, binding: standing.binding, deviceKey, inviteKey, context: await keylessReadContextOf(record) };
    } catch {
      return 'unsupported';
    }
  }

  async function resolve(walletId: number, vaultId: string): Promise<Resolved> {
    const no = (reason: RoomUnavailable): Resolved => ({ ok: false, reason });
    // A wallet holds a vault keyed or keyless, never both (the stores refuse the second).
    const record = await deps.vaults.get(walletId, vaultId);
    const keylessRecord = record ? undefined : await deps.vaults.keyless?.get(walletId, vaultId);
    if (!record && !keylessRecord) return no('no_vault');
    const gathered = record ? await gatherKeyed(walletId, record) : await gatherKeyless(keylessRecord as KeylessVaultRecord);
    if (typeof gathered === 'string') return no(gathered);
    const { manifest, binding, deviceKey, inviteKey, context } = gathered;
    let room = await records.room(vaultId);
    // Phase 1 manifests have version 1 only, and the room is that manifest's. A vault deleted and
    // set up again with the same owners keeps its vault id but has another manifest, so another
    // room: the stored one is checked on every resolve, never taken on trust.
    const first = manifest.version === 1 ? roomOfFirstManifest(manifest) : undefined;
    if (room && first && room.roomId !== first.roomId) {
      if (room.joinedAt !== undefined) await deps.api.leave(room.roomId).catch(() => undefined);
      // Same vault id, so the same scripts and History: what the old room decided stays on record.
      for (const p of await records.proposals(vaultId)) await retire(p, 'room_replaced');
      room = undefined;
    }
    // The vault is held again: a "keep the records" left from an earlier removal no longer applies.
    if (room?.keepRecords) {
      const { keepRecords: _keep, ...rest } = room;
      room = rest;
      await records.setRoom(room);
    }
    if (!room) {
      // A later revision keeps the first manifest's room, which this device must have kept.
      if (!first) return no('unsupported');
      room = { vaultId, network: gathered.record.network, ...first, envelopeKey: envelopeKeyOfFirstManifest(manifest), cursor: 0 };
      await records.setRoom(room);
    }
    // From the first manifest like the room; a room stored before envelopes existed gets it now.
    const envelopeKey = manifest.version === 1 ? envelopeKeyOfFirstManifest(manifest) : room.envelopeKey;
    if (!envelopeKey) return no('unsupported');
    if (room.envelopeKey !== envelopeKey) {
      room = { ...room, envelopeKey };
      await records.setRoom(room);
    }
    return {
      ok: true,
      target: {
        walletId,
        record: gathered.record,
        keyless: gathered.keyless,
        manifest,
        ctx: roomContext(manifest),
        binding,
        deviceKey,
        own: { deviceId: hexToBytes(binding.deviceId) as Uint8Array, x25519Secret: inviteKey.secret },
        context,
        // A proposer or viewer device speaks for no owner: it posts no signature, rejection, submit or DRep key.
        canPost: binding.role === 'owner' && !!context.self && binding.credential === context.self.credential,
        envelopeKey,
        room,
      },
    };
  }

  function ids(input: { walletId?: unknown; vaultId?: unknown }): { walletId: number; vaultId: string } {
    const { walletId, vaultId } = input ?? {};
    if (!isWalletId(walletId) || typeof vaultId !== 'string' || !HEX32.test(vaultId)) return fail('INVALID_INPUT');
    return { walletId, vaultId };
  }

  async function need(input: { walletId?: unknown; vaultId?: unknown }): Promise<Target> {
    const { walletId, vaultId } = ids(input);
    const found = await resolve(walletId, vaultId);
    if (found.ok === false) return fail('NO_ROOM', { reason: found.reason });
    return found.target;
  }

  const originOf = (t: Target, proposalId: string): FrameOrigin => ({
    network: t.ctx.network,
    vaultId: t.ctx.vaultId,
    manifestHash: t.ctx.manifestHash,
    proposalId: hexToBytes(proposalId) as Uint8Array,
    from: t.own.deviceId,
  });

  const signed = (t: Target, frame: UnsignedFrame): Frame => signFrame(frame, digest => deps.device.sign(t.deviceKey, digest));

  // ---------------------------------------------------------------------------------------------
  // Records

  const blank = (vaultId: string, proposalId: string): Draft => ({
    vaultId,
    proposalId,
    chunksHeld: [],
    complete: false,
    conflict: false,
    witnesses: [],
    rejects: [],
    held: [],
    nonces: [],
    outbox: [],
    proposedHere: false,
    firstSeenAt: now(),
    updatedAt: now(),
  });

  const draftOf = (p: StoredProposal): Draft => ({
    ...p,
    chunksHeld: [...p.chunksHeld],
    witnesses: [...p.witnesses],
    rejects: [...p.rejects],
    held: [...p.held],
    nonces: [...p.nonces],
    outbox: [...p.outbox],
    inputs: p.inputs ? [...p.inputs] : undefined,
  });

  async function save(p: Draft): Promise<void> {
    p.updatedAt = now();
    await records.setProposal(p);
  }

  /** How a proposal stands as its working data is let go (`RequestClosedAs`). */
  function closedAsOf(p: StoredProposal, fallback: RequestClosedAs): RequestClosedAs {
    if (p.conflict) return 'conflict';
    if (p.invalid) return 'invalid';
    if (p.cancelled) return 'cancelled';
    if (!p.complete) return 'incomplete';
    return p.expiresAt !== undefined && now() >= p.expiresAt * 1000 ? 'past_validity' : fallback;
  }

  /**
   * The permanent record of a proposal (GV-112), or undefined for one whose freeze never arrived
   * (nothing about it was ever shown). Built from what the views already show, and device ids:
   * nothing secret is copied (no content key, room token, bundle or witness file).
   */
  function recordOf(p: StoredProposal, closedAs: RequestClosedAs): RequestRecord | undefined {
    const freeze = p.freeze;
    if (!freeze) return undefined;
    const act = (a: { readonly credential: string; readonly deviceId?: string; readonly at: number }) => ({ credential: a.credential, ...(a.deviceId ? { deviceId: a.deviceId } : {}), at: a.at });
    return {
      v: 1,
      vaultId: p.vaultId,
      proposalId: p.proposalId,
      ...(p.txId ? { txId: p.txId } : {}),
      ...(p.expiresAt !== undefined ? { expiresAt: p.expiresAt } : {}),
      ...(p.inputs ? { inputs: p.inputs.map(ref => ({ txId: ref.txId, index: ref.index })) } : {}),
      memo: freeze.head.memo,
      ...(freeze.head.ref !== undefined ? { reference: freeze.head.ref } : {}),
      proposer: freeze.proposerRole === 'proposer'
        ? { deviceId: freeze.from, role: 'proposer', label: freeze.proposerLabel ?? '' }
        : { credential: freeze.proposerCredential, deviceId: freeze.from },
      proposedHere: p.proposedHere,
      signers: p.witnesses.map(w => ({ ...act(w), via: w.via })),
      rejects: p.rejects.map(r => ({ ...act(r), reason: r.reason })),
      ...(p.cancelled ? { cancelled: act(p.cancelled) } : {}),
      ...(p.submitted ? { submitted: { here: p.submitted.here, ...(p.submitted.deviceId ? { deviceId: p.submitted.deviceId } : {}), at: p.submitted.at } } : {}),
      closedAs,
      ...(p.invalid && !p.conflict ? { invalidCode: p.invalid.code } : {}),
      firstSeenAt: p.firstSeenAt,
      updatedAt: p.updatedAt,
      recordedAt: now(),
    };
  }

  /**
   * Lets a proposal's working data go (its keys, chunks, bundle and frames), its record written
   * first: a worker stopped in between finds the proposal still there and writes the same record
   * again. `fallback` is how one still open closes (its vault was removed, or set up again).
   */
  async function retire(p: StoredProposal, fallback: RequestClosedAs): Promise<void> {
    const record = recordOf(p, closedAsOf(p, fallback));
    if (record) await records.setRecord(mergedRecord(await records.record(p.vaultId, p.proposalId), record));
    await records.removeProposal(p.vaultId, p.proposalId);
  }

  /**
   * A record already kept wins (review finding): it is never replaced by another transaction under
   * the same id, and for the same one only what it lacks is added (a signer, a reject, a cancel or a
   * submit it did not have), with its own times kept.
   */
  function mergedRecord(kept: RequestRecord | undefined, next: RequestRecord): RequestRecord {
    if (!kept) return next;
    if (kept.txId !== next.txId || kept.proposer.credential !== next.proposer.credential) return kept;
    const added = <T extends { readonly credential: string }>(a: readonly T[], b: readonly T[]): T[] => [...a, ...b.filter(x => !a.some(y => y.credential === x.credential))];
    return {
      ...kept,
      proposedHere: kept.proposedHere || next.proposedHere,
      signers: added(kept.signers, next.signers),
      rejects: added(kept.rejects, next.rejects),
      ...(kept.cancelled ?? next.cancelled ? { cancelled: kept.cancelled ?? next.cancelled } : {}),
      ...(kept.submitted ?? next.submitted ? { submitted: kept.submitted ?? next.submitted } : {}),
    };
  }

  async function storedBundle(p: Pick<StoredProposal, 'vaultId' | 'proposalId'>): Promise<UnsignedTxBundle> {
    const text = await records.bundle(p.vaultId, p.proposalId);
    if (!text) return fail('NOT_READY');
    return parseUnsignedBundle(text);
  }

  // ---------------------------------------------------------------------------------------------
  // Receiving (PROTOCOL 4.2 to 4.5)

  /** A proposer's request that still counts against its limit: not cancelled, sent, in conflict, invalid or past its validity. */
  const countsOpen = (p: StoredProposal): boolean => !p.cancelled && !p.submitted && !p.conflict && !p.invalid
    && !(p.expiresAt !== undefined && now() >= p.expiresAt * 1000);

  /** This proposer device already has `MAX_OPEN_PER_PROPOSER` requests open: it sends no more (PROTOCOL 4.8). */
  async function proposerLimitReached(vaultId: string, deviceId: string): Promise<boolean> {
    return (await records.proposals(vaultId)).filter(p => p.freeze?.from === deviceId && countsOpen(p)).length >= MAX_OPEN_PER_PROPOSER;
  }

  /**
   * The proposer requests an owner device does not show yet (PROTOCOL 4.8): per proposer device, the
   * open ones beyond the oldest `MAX_OPEN_PER_PROPOSER` by room order. They are kept, and show as the
   * earlier ones close. Decided from the log alone, so devices holding the same log agree.
   */
  function waitingProposerRequests(live: readonly StoredProposal[]): Set<string> {
    const byDevice = new Map<string, StoredProposal[]>();
    for (const p of live) {
      if (p.freeze?.proposerRole !== 'proposer' || !countsOpen(p)) continue;
      byDevice.set(p.freeze.from, [...(byDevice.get(p.freeze.from) ?? []), p]);
    }
    const waiting = new Set<string>();
    for (const list of byDevice.values()) {
      list.sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER) || a.firstSeenAt - b.firstSeenAt || (a.proposalId < b.proposalId ? -1 : 1));
      for (const p of list.slice(MAX_OPEN_PER_PROPOSER)) waiting.add(p.proposalId);
    }
    return waiting;
  }

  /**
   * A viewer's rows of a proposer device beyond its oldest `MAX_OPEN_PER_PROPOSER` open ones, by room
   * `seq`, as owners' devices hold them back (PROTOCOL 4.8). A viewer cannot read expiry, so it counts
   * a request open until it is cancelled, reported sent or in conflict: it shows no more, and at
   * times fewer, of a proposer's requests than an owner's device does.
   */
  function waitingSealed(rows: readonly StoredSealed[]): Set<string> {
    const byDevice = new Map<string, StoredSealed[]>();
    for (const r of rows) {
      if (r.role !== 'proposer' || r.cancelled || r.submitted || r.conflict) continue;
      byDevice.set(r.from, [...(byDevice.get(r.from) ?? []), r]);
    }
    const waiting = new Set<string>();
    for (const list of byDevice.values()) {
      list.sort((a, b) => a.seq - b.seq || (a.proposalId < b.proposalId ? -1 : 1));
      for (const r of list.slice(MAX_OPEN_PER_PROPOSER)) waiting.add(r.proposalId);
    }
    return waiting;
  }

  function hold(p: Draft, frame: Frame, encoded: string): Outcome {
    const same = p.held.filter(h => h.type === frame.type).length;
    const cap = frame.type === 'chunk' ? MAX_HELD_CHUNKS : frame.type === 'sign' || frame.type === 'reject' ? MAX_HELD_SIGNS : MAX_HELD_OTHER;
    if (same >= cap) return { code: 'dropped', detail: 'held_full' };
    p.held.push({ type: frame.type, frame: encoded, nonce: bytesToHex(frame.nonce), at: now() });
    return { code: 'held' };
  }

  /** Runs the held frames again, chunks first: each is checked from the start, as if it had just arrived. */
  async function drain(t: Target, p: Draft, events: RoomEvent[]): Promise<void> {
    const held: HeldFrame[] = [...p.held].sort((a, b) => Number(b.type === 'chunk') - Number(a.type === 'chunk'));
    p.held = [];
    for (const h of held) {
      const bytes = fromBase64Url(h.frame);
      const decoded = bytes ? decodeFrame(bytes) : undefined;
      if (!decoded?.ok || now() - h.at > HELD_TTL_MS) continue;
      const outcome = await take(t, p, decoded.value, h.frame, events).catch(refusalOf);
      if (outcome.code !== 'ok' && outcome.code !== 'held') log(`held ${decoded.value.type} refused: ${outcome.code}`);
    }
  }

  async function complete(t: Target, p: Draft, events: RoomEvent[]): Promise<void> {
    const freeze = p.freeze;
    if (!freeze || p.complete || p.invalid || p.chunksHeld.length < freeze.chunks) return;
    const parts = new Map<number, Uint8Array>();
    for (const seq of p.chunksHeld) {
      const bytes = fromBase64Url(await records.chunk(p.vaultId, p.proposalId, seq));
      if (bytes) parts.set(seq, bytes);
    }
    try {
      const plaintext = assemblePlaintext({ chunks: freeze.chunks, size: freeze.size, plainHash: hexToBytes(freeze.plainHash) as Uint8Array }, parts);
      if (!plaintext) return;
      const read = readProposalBundle(plaintext, { vaultId: p.vaultId, network: t.record.network, head: freeze.head });
      await records.setBundle(p.vaultId, p.proposalId, read.text);
      p.complete = true;
      p.txId = read.bundle.txId;
      p.expiresAt = read.expiresAt;
      p.inputs = read.bundle.inputs.map(ref => ({ txId: ref.txId, index: ref.index }));
      events.push({ proposalId: p.proposalId, type: 'freeze', credential: freeze.proposerCredential });
    } catch (error) {
      const refusal = refusalOf(error);
      p.invalid = { code: refusal.code as ProposalRefusalCode, ...(refusal.detail ? { detail: refusal.detail } : {}) };
      p.held = [];
      log(`proposal refused: ${refusal.code}`);
    }
    // The outcome (the bundle written above, or the refusal) is saved before the chunks it came from
    // are deleted: a worker stopped in between must never wake to a proposal that still waits for
    // chunks it no longer has, whose frames the cursor has already passed (review finding).
    await save(p);
    await records.removeChunks(p.vaultId, p.proposalId);
    p.chunksHeld = [];
    if (p.complete) await drain(t, p, events);
  }

  /** One frame for one proposal, from its sender check on. Mutates `p`; the caller saves it. */
  async function take(t: Target, p: Draft, frame: Frame, encoded: string, events: RoomEvent[]): Promise<Outcome> {
    const nonce = bytesToHex(frame.nonce);
    if (p.nonces.includes(nonce) || p.held.some(h => h.nonce === nonce)) return { code: 'REPLAY' };
    // More frames than a proposal can have: nothing further is taken for it.
    if (p.nonces.length >= MAX_PROPOSAL_NONCES) return { code: 'dropped', detail: 'nonces_full' };
    const sender = await checkSender(frame, t.ctx);
    // A proposer device (GV-111) has no owner credential: its frames are its device's own.
    const fromProposer = sender.role === 'proposer';
    const credential = sender.credential ?? '';
    const accept = () => { p.nonces.push(nonce); };

    if (frame.type === 'freeze') {
      // A proposal id this device holds a record of is closed for good (GV-112): its freeze, replayed
      // from the room's log or posted again by a device, never opens it again or shadows the record.
      // Nothing is kept for it: the draft stays unsaved.
      if (!p.freeze && !p.conflict && !p.invalid && await records.record(p.vaultId, p.proposalId)) return { code: 'REPLAY', detail: 'recorded' };
      // A proposer device gets no wrap for anyone else's request (PROTOCOL 4.8): it is not shown here,
      // never as "not verified". Its nonce is kept, so its frames are not taken again.
      if (t.binding.role === 'proposer' && bytesToHex(frame.from) !== t.binding.deviceId) {
        accept();
        return { code: 'dropped', detail: 'not_for_proposer' };
      }
      // A proposer device never makes someone else's request a conflict (review finding): a second
      // freeze from it under an id another device froze is refused, and the request is untouched.
      if (fromProposer && (p.freeze ? p.freeze.from !== sender.deviceId : p.conflict || !!p.invalid)) return { code: 'NOT_BOUND', detail: 'proposer_conflict' };
      // One freeze per proposal id: a second, different one refuses both.
      if (p.freeze || p.conflict || p.invalid) {
        accept();
        p.conflict = true;
        p.held = [];
        return { code: 'CONFLICT' };
      }
      accept();
      try {
        const opened = openFreeze(frame, t.ctx, t.own);
        p.freeze = {
          from: bytesToHex(frame.from),
          proposerCredential: credential,
          ...(fromProposer ? { proposerRole: 'proposer' as const, proposerLabel: sender.label } : {}),
          contentKey: bytesToHex(opened.contentKey),
          head: opened.head,
          chunks: opened.chunks,
          size: opened.size,
          plainHash: bytesToHex(opened.plainHash),
        };
        // Until the bundle is whole the head's expiry is shown; the body's own then replaces it.
        p.txId = opened.head.txId;
        p.expiresAt = opened.head.expiresAt;
        await keep(p, 'freeze', bytesToHex(frame.from), encoded);
      } catch (error) {
        const refusal = refusalOf(error);
        p.held = [];
        // A proposer's freeze that does not open is not kept or shown (review finding): it would list
        // as an unattributed "not verified" row that no limit counts. Its nonce alone stays.
        if (fromProposer) return refusal;
        p.invalid = { code: refusal.code as ProposalRefusalCode, ...(refusal.detail ? { detail: refusal.detail } : {}) };
        return refusal;
      }
      await drain(t, p, events);
      await complete(t, p, events);
      return { code: 'ok' };
    }

    if (p.conflict) return { code: 'CONFLICT' };
    if (p.invalid) return { code: p.invalid.code };
    const freeze = p.freeze;
    // Before its freeze nothing can be opened; a signature also waits for the whole bundle.
    if (!freeze || (frame.type === 'sign' && !p.complete)) return hold(p, frame, encoded);
    const contentKey = hexToBytes(freeze.contentKey) as Uint8Array;

    switch (frame.type) {
      case 'chunk': {
        if (bytesToHex(frame.from) !== freeze.from) return { code: 'BAD_FRAME', detail: 'chunk_sender' };
        if (p.complete || p.chunksHeld.includes(frame.body.seq)) {
          accept();
          return { code: 'ok' };
        }
        const bytes = openChunk(frame, contentKey, freeze.chunks);
        await records.setChunk(p.vaultId, p.proposalId, frame.body.seq, toBase64Url(bytes));
        p.chunksHeld.push(frame.body.seq);
        accept();
        await complete(t, p, events);
        return { code: 'ok' };
      }
      case 'sign': {
        const read = await readProposalWitness(openSign(frame, contentKey), await storedBundle(p), t.context, credential);
        accept();
        // A later valid signature of the same owner changes nothing: the first counts.
        if (!p.witnesses.some(w => w.credential === credential)) {
          p.witnesses.push({ credential, file: read.text, via: 'room', deviceId: bytesToHex(frame.from), at: now() });
          await keep(p, 'sign', bytesToHex(frame.from), encoded);
          events.push({ proposalId: p.proposalId, type: 'sign', credential });
        }
        return { code: 'ok' };
      }
      case 'reject': {
        const reason = openReject(frame, contentKey);
        accept();
        if (!p.rejects.some(r => r.credential === credential)) {
          p.rejects.push({ credential, reason, deviceId: bytesToHex(frame.from), at: now() });
          await keep(p, 'reject', bytesToHex(frame.from), encoded);
          events.push({ proposalId: p.proposalId, type: 'reject', credential });
        }
        return { code: 'ok' };
      }
      case 'submitted': {
        if (openSubmitted(frame, contentKey) !== freeze.head.txId) return { code: 'DIGEST_MISMATCH', detail: 'submitted' };
        accept();
        if (!p.submitted) {
          p.submitted = { here: false, deviceId: bytesToHex(frame.from), at: now() };
          await keep(p, 'submitted', bytesToHex(frame.from), encoded);
          events.push({ proposalId: p.proposalId, type: 'submitted', credential });
        }
        return { code: 'ok' };
      }
      default: {
        // cancel: only from a device of the owner whose device sent the freeze, or from the proposer
        // device that sent it (GV-111).
        const proposerMade = freeze.proposerRole === 'proposer';
        if (proposerMade ? bytesToHex(frame.from) !== freeze.from : fromProposer || credential !== freeze.proposerCredential) return { code: 'NOT_BOUND', detail: 'not_proposer' };
        accept();
        if (!p.cancelled) {
          p.cancelled = { credential, deviceId: bytesToHex(frame.from), at: now() };
          await keep(p, 'cancel', bytesToHex(frame.from), encoded);
          events.push({ proposalId: p.proposalId, type: 'cancel', credential });
        }
        return { code: 'ok' };
      }
    }
  }

  /**
   * An `announce` (PROTOCOL 4.7): an owner's DRep key announcement. It belongs to no proposal and
   * keeps no nonce: it is checked and handed to the vault store, which verifies it against the vault
   * again and keeps each owner's first key. A device speaks only for its own owner, so another
   * owner's announcement relayed by it is refused. A repeat changes nothing and tells nobody.
   */
  async function announced(t: Target, frame: FrameOf<'announce'>, events: RoomEvent[]): Promise<Outcome> {
    // A keyless device (GV-153) keeps no DRep keys: its record has nowhere to put them, and it signs no vote.
    if (t.keyless) return { code: 'dropped', detail: 'keyless' };
    const sender = await checkSender(frame, t.ctx);
    const credential = sender.credential as string;
    if (!t.context.owners.includes(credential)) return { code: 'NOT_BOUND', detail: 'announce_not_owner' };
    if (isAddressBookAnnouncement(frame.body.announcement)) return addressBookTaken(t, credential, frame.body.announcement);
    const hex = bytesToHex(frame.body.announcement);
    let drepKey: string;
    try {
      const decoded = decodeDRepKeyAnnouncement(hex);
      if (decoded.credential !== credential) return { code: 'NOT_BOUND', detail: 'announce_other_owner' };
      drepKey = decoded.drepKey;
    } catch {
      return { code: 'BAD_FRAME', detail: 'announcement' };
    }
    const record = await deps.vaults.get(t.walletId, t.room.vaultId);
    if (record?.drep?.keys[credential] === drepKey) return { code: 'ok' };
    try {
      await deps.vaults.update(t.walletId, t.room.vaultId, { drepKey: hex });
    } catch (error) {
      // DREP_KEY_INVALID (it does not verify for this vault) or DREP_KEY_CONFLICT (another key came first).
      const code = (error as { code?: unknown } | null)?.code;
      return { code: 'dropped', detail: typeof code === 'string' ? code : 'store' };
    }
    if (credential !== t.binding.credential) events.push({ proposalId: bytesToHex(frame.proposalId), type: 'announce', credential });
    return { code: 'ok' };
  }

  /**
   * A `note` (PROTOCOL 4.9): from an owner's device only, sealed to exactly the owners' devices. It
   * belongs to no proposal and keeps its frame as its evidence. A note under an id already held is
   * ignored, so a repeat or a second note under the same id changes nothing.
   */
  async function noted(t: Target, frame: FrameOf<'note'>, encoded: string, events: RoomEvent[]): Promise<Outcome> {
    // A proposer or viewer device gets no wrap for a note: it is not for it (review finding: no refusal logged per note).
    if (t.binding.role === 'proposer') return { code: 'dropped', detail: 'not_for_proposer' };
    if (t.binding.role === 'viewer') return { code: 'dropped', detail: 'not_for_viewer' };
    const sender = await checkSender(frame, t.ctx);
    if (sender.role !== 'owner' || !sender.credential) return { code: 'NOT_BOUND', detail: 'note_not_owner' };
    const note = openNote(frame, t.ctx, t.own);
    const kept = await records.addNote({
      vaultId: t.room.vaultId, noteId: bytesToHex(frame.proposalId), txId: note.txId, text: note.text, ...(note.ref !== undefined ? { ref: note.ref } : {}),
      credential: sender.credential, deviceId: sender.deviceId, at: now(), frame: encoded,
    });
    // A push says a co-owner added a note (review finding: it fell back to the generic request line).
    if (kept && sender.credential !== t.binding.credential) events.push({ proposalId: bytesToHex(frame.proposalId), type: 'note', credential: sender.credential });
    return kept ? { code: 'ok' } : { code: 'dropped', detail: 'note_kept' };
  }

  /** Sends this device's own notes gero-sync has not taken (a lost answer, a room that was away). Never twice under two ids. */
  async function flushNotes(t: Target): Promise<void> {
    for (const note of await records.notes(t.room.vaultId)) {
      if (!note.pending) continue;
      try {
        await deps.api.post(t.room.roomId, { proposalId: note.noteId, kind: 'announce', frame: note.pending });
      } catch (error) {
        // gero-sync took it before (its answer was lost): one announce item per id, so a repeat is refused.
        if (!(error instanceof ProposalApiError && (error.code === 'limit_exceeded' || error.code === 'freeze_exists'))) throw error;
      }
      await records.noteSent(note.vaultId, note.noteId);
    }
  }

  /**
   * A frame on a viewer device (GV-153, decision (i)). Its sender and signature are checked as on
   * any device (`checkSender`), but nothing is opened: a viewer gets no wrap. A freeze whose wraps
   * are exactly the manifest's (`checkFreezeWraps`) makes a row; every later act of an owner's device
   * on that request is kept on it, one per owner and kind, with when this device saw it. An act
   * before its freeze is not kept: a request's freeze comes first in the room (its other frames need
   * what it carries), and a viewer holds nothing it could open later. Chunks carry nothing it can read.
   */
  async function viewed(t: Target, item: RoomItem, frame: Frame): Promise<Outcome> {
    const sender = await checkSender(frame, t.ctx);
    if (frame.type === 'chunk') return { code: 'ok' };
    const proposalId = bytesToHex(frame.proposalId);
    const from = bytesToHex(frame.from);
    const row = await records.sealed(t.room.vaultId, proposalId);
    if (frame.type === 'freeze') {
      const nonce = bytesToHex(frame.nonce);
      if (row) {
        if (row.freezeNonce === nonce) return { code: 'REPLAY' };
        // A proposer device never makes someone else's request a conflict, as on an owner's device.
        if (sender.role === 'proposer' && row.from !== sender.deviceId) return { code: 'NOT_BOUND', detail: 'proposer_conflict' };
        if (!row.conflict) await records.setSealed({ ...row, conflict: true, updatedAt: now() });
        return { code: 'CONFLICT' };
      }
      // A request this device let go (pruned or evicted) is never made new again by a room read again.
      if ((await records.sealedGone(t.room.vaultId)).includes(proposalId)) return { code: 'REPLAY', detail: 'gone' };
      const byProposer = sender.role === 'proposer';
      if (byProposer) {
        const fromIt = (await records.sealedAll(t.room.vaultId)).filter(r => r.role === 'proposer' && r.from === from).length;
        if (fromIt >= MAX_SEALED_PER_PROPOSER) return { code: 'dropped', detail: 'proposer_limit' };
      }
      // Wraps that are not the manifest's make the request invalid on every owner's device: kept
      // here as invalid (not shown), so a second freeze under the id is a conflict there and here.
      let invalid = false;
      let refusal: Outcome | undefined;
      try {
        checkFreezeWraps(frame, t.ctx);
      } catch (error) {
        // A proposer's freeze that does not check out is not kept by owners' devices either.
        if (byProposer) throw error;
        invalid = true;
        refusal = refusalOf(error);
      }
      await records.setSealed({
        vaultId: t.room.vaultId,
        proposalId,
        seq: item.seq,
        from,
        freezeNonce: nonce,
        credential: sender.credential ?? '',
        role: byProposer ? 'proposer' : 'owner',
        ...(byProposer ? { label: sender.label } : {}),
        signed: [],
        rejected: [],
        ...(invalid ? { invalid: true as const } : {}),
        firstSeenAt: now(),
        updatedAt: now(),
      });
      return refusal ?? { code: 'ok' };
    }
    if (!row) return { code: 'dropped', detail: 'before_freeze' };
    if (row.conflict) return { code: 'CONFLICT' };
    if (row.invalid) return { code: 'dropped', detail: 'invalid' };
    // checkSender takes nothing but a freeze, chunk or cancel from a proposer: every other act is an owner's.
    const credential = sender.credential ?? '';
    const act = { credential, deviceId: from, at: now() };
    let next: StoredSealed | undefined;
    if (frame.type === 'sign') {
      if (!row.signed.some(a => a.credential === credential)) next = { ...row, signed: [...row.signed, act] };
    } else if (frame.type === 'reject') {
      if (!row.rejected.some(a => a.credential === credential)) next = { ...row, rejected: [...row.rejected, act] };
    } else if (frame.type === 'submitted') {
      if (!row.submitted) next = { ...row, submitted: act };
    } else if (frame.type === 'cancel') {
      // Only from whoever made it: the proposer device itself, or a device of the owner who froze it.
      const allowed = row.role === 'proposer' ? from === row.from : sender.role !== 'proposer' && credential === row.credential;
      if (!allowed) return { code: 'NOT_BOUND', detail: 'not_proposer' };
      if (!row.cancelled) next = { ...row, cancelled: act };
    } else {
      return { code: 'dropped', detail: 'not_for_viewer' };
    }
    if (next) await records.setSealed({ ...next, updatedAt: now() });
    return { code: 'ok' };
  }

  /**
   * An address book operation of an owner (GV-33): taken only from a device of that same owner, for
   * this vault, and not dated ahead of this device's clock; kept when it wins for its address.
   */
  async function addressBookTaken(t: Target, credential: string, bytes: Uint8Array): Promise<Outcome> {
    let op;
    try {
      op = decodeAddressBookOp(bytes);
    } catch {
      return { code: 'BAD_FRAME', detail: 'address_book' };
    }
    if (op.author !== credential) return { code: 'NOT_BOUND', detail: 'announce_other_owner' };
    if (op.vaultId !== t.room.vaultId) return { code: 'WRONG_VAULT', detail: 'address_book' };
    if (op.network !== t.record.network) return { code: 'WRONG_NETWORK', detail: 'address_book' };
    const book = await books.book(t.room.vaultId);
    const own = credential === t.binding.credential;
    // Another owner's device: a push tells what it did (a change, or only an entry shared again).
    const notice = own ? book.notice : { credential, changed: book.notice?.changed === true, at: now() };
    // Dated ahead of this clock: held, and taken once the clock reaches it (`takeAhead`), so a
    // device whose clock runs fast neither wins every later change nor loses its entry for good.
    if (op.at > now() + MAX_FUTURE_SKEW_MS) {
      const hex = bytesToHex(bytes);
      const ahead = book.ahead?.includes(hex) ? book.ahead : [...(book.ahead ?? []), hex].slice(-MAX_HELD_AHEAD);
      await books.setBook({ ...book, ahead, ...(notice ? { notice } : {}) });
      return { code: 'held', detail: 'address_book_ahead' };
    }
    const entry = addressBookEntryOf(op, bytes);
    const merged = mergeAddressBook(book.entries, entry);
    if (merged.full) return { code: 'dropped', detail: 'address_book_full' };
    await books.setBook({
      ...book,
      entries: merged.book,
      // This owner's own entry, from another of its devices: just posted, so not posted again now.
      ...(own && merged.changed ? { shared: { ...book.shared, [entry.digest]: now() } } : {}),
      ...(notice ? { notice: own ? notice : { ...notice, changed: notice.changed || merged.changed } } : {}),
    });
    return { code: 'ok' };
  }

  /** Takes the held operations whose date this device's clock has reached. */
  async function takeAhead(vaultId: string): Promise<void> {
    const book = await books.book(vaultId);
    if (!book.ahead?.length) return;
    let entries = book.entries;
    const ahead: string[] = [];
    for (const hex of book.ahead) {
      const bytes = hexToBytes(hex);
      let op;
      try { op = bytes ? decodeAddressBookOp(bytes) : undefined; } catch { op = undefined; }
      if (!bytes || !op) continue;
      if (op.at > now() + MAX_FUTURE_SKEW_MS) { ahead.push(hex); continue; }
      entries = mergeAddressBook(entries, addressBookEntryOf(op, bytes)).book;
    }
    await books.setBook({ ...book, entries, ahead });
  }

  async function applyItem(t: Target, item: RoomItem, events: RoomEvent[]): Promise<Outcome> {
    const bytes = fromBase64Url(item.frame);
    if (!bytes) return { code: 'BAD_FRAME', detail: 'base64' };
    // Opened first: only a frame sealed for this room under this vault's key is read at all.
    const opened = openEnvelope(bytes, t.envelopeKey, t.room.roomId);
    if (opened.ok === false) return opened;
    const decoded = decodeFrame(opened.value);
    if (decoded.ok === false) return decoded;
    const frame = decoded.value;
    // What the relay says beside the frame is a routing hint; a hint that disagrees is refused.
    // A note travels under the kind `announce` (PROTOCOL 5.4: every frame that belongs to no proposal),
    // so gero-sync takes it as it is; the signed frame says what it is.
    const kindMatches = frame.type === item.kind || (frame.type === 'note' && item.kind === 'announce');
    if (bytesToHex(frame.proposalId) !== item.proposalId || !kindMatches) return { code: 'BAD_FRAME', detail: 'item' };
    if (frame.type === 'announce') return announced(t, frame, events).catch(refusalOf);
    if (frame.type === 'note') return noted(t, frame, toBase64Url(opened.value), events).catch(refusalOf);
    if (t.binding.role === 'viewer') return viewed(t, item, frame).catch(refusalOf);
    const p = draftOf((await records.proposal(t.room.vaultId, item.proposalId)) ?? blank(t.room.vaultId, item.proposalId));
    const before = JSON.stringify(p);
    // Held frames keep the frame itself (opened), as the drain reads them.
    const outcome = await take(t, p, frame, toBase64Url(opened.value), events).catch(refusalOf);
    // Where its freeze sits in the room's log: the order a proposer's requests are shown in.
    if (frame.type === 'freeze' && p.freeze && p.seq === undefined) p.seq = item.seq;
    if (JSON.stringify(p) !== before) await save(p);
    return outcome;
  }

  // ---------------------------------------------------------------------------------------------
  // gero-sync: membership, sending, pulling

  /**
   * The room as gero-sync has it now. A room that lost every member was deleted with its items, and
   * joined again it is a new room whose `seq` starts at 1: another `createdAt` (or, from a server
   * that sends none, a log shorter than the cursor) starts this device's cursor again. What it
   * already accepted is not taken twice: the nonces are kept.
   */
  async function sameRoom(t: Target, seen: { readonly lastSeq: number; readonly createdAt?: number }, joined: boolean): Promise<void> {
    const renewed = (seen.createdAt !== undefined && t.room.createdAt !== undefined && seen.createdAt !== t.room.createdAt) || seen.lastSeq < t.room.cursor;
    const createdAt = seen.createdAt ?? t.room.createdAt;
    if (!renewed && !joined && createdAt === t.room.createdAt) return;
    const { createdAt: _createdAt, ...rest } = t.room;
    t.room = { ...rest, ...(createdAt !== undefined ? { createdAt } : {}), ...(joined ? { joinedAt: now() } : {}), cursor: renewed ? 0 : t.room.cursor };
    await records.setRoom(t.room);
  }

  async function join(t: Target): Promise<void> {
    if (t.room.joinedAt !== undefined) return;
    await sameRoom(t, await deps.api.join(t.room.roomId, t.room.roomToken), true);
  }

  /** Posts what this device still owes the room, in order. Stops at the first frame gero-sync cannot take now. */
  async function flush(t: Target): Promise<void> {
    await flushNotes(t);
    for (const stored of await records.proposals(t.room.vaultId)) {
      if (stored.outbox.length === 0) continue;
      const p = draftOf(stored);
      try {
        while (p.outbox.length > 0) {
          const item = p.outbox[0];
          try {
            await deps.api.post(t.room.roomId, { proposalId: p.proposalId, kind: item.kind, frame: item.frame });
          } catch (error) {
            const code = apiCode(error);
            // The freeze is already there (an answer lost on the way back): go on with the rest.
            if (code === 'freeze_exists') {
              p.outbox.shift();
              continue;
            }
            // Anything else gero-sync refuses for good (a 4xx that is neither a rate limit nor "not a
            // member") is not sent again. Without its freeze or one of its chunks nobody can read the
            // proposal, so its whole upload stops and it says so: it must be built again. (A chunk
            // posted twice after a lost answer counts twice toward gero-sync's 96, so the last chunk
            // of a very large proposal can hit `limit_exceeded`.) Any other frame is dropped alone.
            const status = error instanceof ProposalApiError ? error.status : 0;
            if (status >= 400 && status < 500 && code !== 'rate_limited' && code !== 'not_found') {
              p.sendError = code;
              if (item.kind === 'freeze' || item.kind === 'chunk') {
                p.outbox = [];
                p.uploadFailed = true;
                break;
              }
              p.outbox.shift();
              continue;
            }
            throw error;
          }
          p.outbox.shift();
          delete p.sendError;
          // Saved as soon as gero-sync took it: a worker stopped mid-upload resumes from the next
          // frame instead of posting taken ones again (a chunk posted twice counts twice toward the
          // room's per-proposal limit). Review finding.
          await save(p);
        }
      } finally {
        if (p.outbox.length !== stored.outbox.length || p.sendError !== stored.sendError) await save(p);
      }
    }
  }

  /**
   * Joins, sends and pulls one room (at most `MAX_PAGES_PER_PULL` pages; the next pull goes on).
   * Reading does not depend on sending: when gero-sync cannot take this device's frames now, the
   * room is still read, and the send failure is thrown afterwards. Throws a `ProposalApiError`.
   * What other devices did is also kept with the room (`pending`) for a push to tell.
   */
  async function pull(t: Target): Promise<RoomEvent[]> {
    const events: RoomEvent[] = [];
    let kept = 0;
    const keep = async (): Promise<void> => {
      if (events.length === kept) return;
      const fresh: PendingEvent[] = events.slice(kept).map(e => ({ ...e, at: now() }));
      kept = events.length;
      t.room = { ...t.room, pending: [...(t.room.pending ?? []), ...fresh].slice(-MAX_PENDING_EVENTS) };
      await records.setRoom(t.room);
    };
    let rejoined = false;
    for (;;) {
      try {
        await join(t);
        let sendFailure: unknown;
        try {
          await flush(t);
        } catch (error) {
          // "Not a member" is for the rejoin below; anything else waits until the room was read.
          if (error instanceof ProposalApiError && error.code === 'not_found') throw error;
          sendFailure = error;
        }
        let more = false;
        for (let pages = 0; pages < MAX_PAGES_PER_PULL; pages++) {
          const page = await deps.api.after(t.room.roomId, t.room.cursor);
          // In room order: the relay may serve a page in any order, and an act read before its
          // request's freeze would be held (owners) or not kept at all (a viewer).
          for (const item of [...page.items].sort((a, b) => a.seq - b.seq)) {
            const outcome = await applyItem(t, item, events);
            if (outcome.code !== 'ok' && outcome.code !== 'held' && outcome.code !== 'REPLAY') log(`room item refused: ${outcome.code}${outcome.detail ? ` (${outcome.detail})` : ''}`);
          }
          // The cursor moves past the whole page at once: items may come in any order within it.
          if (page.items.length > 0) {
            t.room = { ...t.room, cursor: Math.max(t.room.cursor, ...page.items.map(item => item.seq)) };
            await records.setRoom(t.room);
          }
          await keep();
          more = page.more;
          if (!more) break;
        }
        if (!more) {
          t.room = { ...t.room, syncedAt: now() };
          await records.setRoom(t.room);
        }
        if (sendFailure) throw sendFailure;
        return events;
      } catch (error) {
        // Not a member any more (the room was emptied, or this device was dropped): join once more.
        if (!rejoined && error instanceof ProposalApiError && error.code === 'not_found' && t.room.joinedAt !== undefined) {
          rejoined = true;
          const { joinedAt: _joinedAt, ...rest } = t.room;
          t.room = rest;
          await records.setRoom(t.room);
          continue;
        }
        throw error;
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Views

  /** How a proposer device stands in the manifest now (GV-111). */
  // Lapsed admissions need the scripts parsed: worked out once per manifest, not per row.
  const lapsedCache = new WeakMap<VaultManifest, readonly string[]>();
  function proposerStanding(manifest: VaultManifest, deviceId: string): 'bound' | 'lapsed' | 'removed' {
    if (!proposerBinding(manifest, deviceId)) return 'removed';
    let lapsed = lapsedCache.get(manifest);
    if (!lapsed) {
      lapsed = lapsedAdmissions(manifest);
      lapsedCache.set(manifest, lapsed);
    }
    return lapsed.includes(deviceId) ? 'lapsed' : 'bound';
  }

  function preparedByOf(manifest: VaultManifest, deviceId: string, label: string): NonNullable<ProposalView['preparedBy']> {
    return { deviceId, label, standing: proposerStanding(manifest, deviceId) };
  }

  function viewOf(p: StoredProposal, manifest: VaultManifest): ProposalView {
    const status = p.conflict ? 'conflict' : p.invalid ? 'invalid' : p.complete ? 'open' : 'incomplete';
    return {
      vaultId: p.vaultId,
      proposalId: p.proposalId,
      status,
      ...(p.invalid && !p.conflict ? { code: p.invalid.code } : {}),
      ...(p.txId ? { txId: p.txId } : {}),
      ...(p.expiresAt !== undefined ? { expiresAt: p.expiresAt } : {}),
      memo: p.freeze?.head.memo ?? '',
      ...(p.freeze?.head.ref !== undefined ? { reference: p.freeze.head.ref } : {}),
      ...(p.freeze?.head.hints?.length ? { hints: p.freeze.head.hints } : {}),
      ...(p.inputs ? { inputs: p.inputs } : {}),
      ...(p.freeze && p.freeze.proposerRole !== 'proposer' ? { proposer: p.freeze.proposerCredential } : {}),
      ...(p.freeze?.proposerRole === 'proposer' ? { preparedBy: preparedByOf(manifest, p.freeze.from, p.freeze.proposerLabel ?? '') } : {}),
      proposedHere: p.proposedHere,
      signed: p.witnesses.map(w => w.credential),
      rejects: p.rejects.map(r => ({ credential: r.credential, reason: r.reason })),
      cancelled: !!p.cancelled,
      submitted: !!p.submitted,
      submittedHere: p.submitted?.here === true,
      ...(p.submitted ? { submittedAt: p.submitted.at } : {}),
      chunks: { have: p.complete ? p.freeze?.chunks ?? 0 : p.chunksHeld.length, of: p.freeze?.chunks ?? 0 },
      unsent: p.outbox.length,
      ...(p.sendError ? { sendError: p.sendError } : {}),
      uploadFailed: p.uploadFailed === true,
      ...(p.rebuiltAs !== undefined ? { rebuilt: true } : {}),
      createdAt: p.firstSeenAt,
      updatedAt: p.updatedAt,
    };
  }

  /** A record as the pages read a proposal: closed, without a bundle, chunks or frames to send. */
  function recordView(r: RequestRecord, manifest: VaultManifest): ProposalView {
    const status = r.closedAs === 'conflict' ? 'conflict' : r.closedAs === 'invalid' ? 'invalid' : r.closedAs === 'incomplete' ? 'incomplete' : 'open';
    return {
      vaultId: r.vaultId,
      proposalId: r.proposalId,
      status,
      ...(r.invalidCode ? { code: r.invalidCode } : {}),
      ...(r.txId ? { txId: r.txId } : {}),
      ...(r.expiresAt !== undefined ? { expiresAt: r.expiresAt } : {}),
      memo: r.memo,
      ...(r.reference !== undefined ? { reference: r.reference } : {}),
      ...(r.inputs ? { inputs: r.inputs } : {}),
      ...(r.proposer.role === 'proposer'
        ? { preparedBy: preparedByOf(manifest, r.proposer.deviceId, r.proposer.label ?? '') }
        : r.proposer.credential ? { proposer: r.proposer.credential } : {}),
      proposedHere: r.proposedHere,
      signed: r.signers.map(w => w.credential),
      rejects: r.rejects.map(x => ({ credential: x.credential, reason: x.reason })),
      cancelled: !!r.cancelled,
      submitted: !!r.submitted,
      submittedHere: r.submitted?.here === true,
      ...(r.submitted ? { submittedAt: r.submitted.at } : {}),
      chunks: { have: 0, of: 0 },
      unsent: 0,
      uploadFailed: false,
      archived: true,
      createdAt: r.firstSeenAt,
      updatedAt: r.updatedAt,
    };
  }

  /** The vault's records whose proposal this device no longer holds, newest first. */
  async function recordViews(vaultId: string, live: readonly StoredProposal[], manifest: VaultManifest): Promise<ProposalView[]> {
    // A frame held without its freeze (a late sign for a retired id) is no proposal yet: it hides nothing.
    const held = new Set(live.filter(shown).map(p => p.proposalId));
    return (await records.records(vaultId)).filter(r => !held.has(r.proposalId)).sort((a, b) => b.firstSeenAt - a.firstSeenAt).map(r => recordView(r, manifest));
  }

  /** A request as a viewer device keeps it (GV-153), as the pages read it. */
  function sealedView(r: StoredSealed, t: Target): SealedRequestView {
    const owners = new Set(r.signed.map(a => a.credential).filter(c => t.context.owners.includes(c)));
    const state: SealedRequestView['state'] = r.conflict ? 'conflict' : r.cancelled ? 'cancelled' : r.submitted ? 'sent'
      : owners.size >= t.context.threshold ? 'ready' : 'collecting';
    return {
      vaultId: r.vaultId,
      proposalId: r.proposalId,
      state,
      ...(r.role === 'proposer' ? { preparedBy: preparedByOf(t.manifest, r.from, r.label ?? '') } : { proposer: r.credential }),
      signed: r.signed.map(a => ({ credential: a.credential, at: a.at })),
      rejected: r.rejected.map(a => ({ credential: a.credential, at: a.at })),
      ...(r.cancelled ? { cancelledAt: r.cancelled.at } : {}),
      ...(r.submitted ? { sentAt: r.submitted.at } : {}),
      threshold: t.context.threshold,
      createdAt: r.firstSeenAt,
      updatedAt: r.updatedAt,
    };
  }

  /** A proposal a page is shown: one whose freeze arrived (held frames alone are nothing yet). */
  const shown = (p: StoredProposal): boolean => !!p.freeze || !!p.invalid || p.conflict;

  async function detailOf(p: StoredProposal, manifest: VaultManifest): Promise<ProposalDetail> {
    const bundleText = p.complete ? await records.bundle(p.vaultId, p.proposalId) : undefined;
    return {
      ...viewOf(p, manifest),
      ...(bundleText ? { bundleText } : {}),
      witnessFiles: p.witnesses.map(w => ({ credential: w.credential, text: w.file, via: w.via })),
    };
  }

  function roomView(t: Target, syncError?: string): RoomView {
    return {
      available: true,
      ...(t.binding.credential ? { deviceCredential: t.binding.credential } : {}),
      ...(t.binding.role === 'proposer' ? { proposerDevice: true as const } : {}),
      ...(t.binding.role === 'viewer' ? { viewerDevice: true as const } : {}),
      canPost: t.canPost,
      ...(t.room.syncedAt !== undefined ? { syncedAt: t.room.syncedAt } : {}),
      ...(syncError ? { syncError } : {}),
    };
  }

  async function listing(input: { walletId?: unknown; vaultId?: unknown }, withPull: boolean): Promise<ProposalListing> {
    const { walletId, vaultId } = ids(input);
    const found = await resolve(walletId, vaultId);
    if (found.ok === false) return { room: { available: false, reason: found.reason }, proposals: [], records: [] };
    const t = found.target;
    let syncError: string | undefined;
    let retryAfterMs: number | undefined;
    if (withPull) {
      try {
        await pull(t);
      } catch (error) {
        syncError = apiCode(error);
        if (error instanceof ProposalApiError && error.code === 'rate_limited') retryAfterMs = error.retryAfterMs ?? RESUME_DEFAULT_MS;
        log(`room pull: ${syncError}`);
        resumeLater(t, error);
      }
    }
    if (t.binding.role === 'viewer') {
      const rows = (await records.sealedAll(vaultId)).filter(r => !r.invalid || r.conflict);
      const waiting = waitingSealed(rows);
      const sealed = rows.filter(r => !waiting.has(r.proposalId)).sort((a, b) => b.seq - a.seq || b.firstSeenAt - a.firstSeenAt).map(r => sealedView(r, t));
      return { room: { ...roomView(t, syncError), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) }, proposals: [], records: [], sealed };
    }
    const live = await records.proposals(vaultId);
    // A proposer's requests beyond its limit wait (PROTOCOL 4.8): kept, not shown until earlier ones close.
    const waiting = waitingProposerRequests(live);
    const proposals = live.filter(p => shown(p) && !waiting.has(p.proposalId)).sort((a, b) => b.firstSeenAt - a.firstSeenAt).map(p => viewOf(p, t.manifest));
    return { room: { ...roomView(t, syncError), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) }, proposals, records: await recordViews(vaultId, live, t.manifest) };
  }

  // ---------------------------------------------------------------------------------------------
  // This device's own frames

  async function loaded(t: Target, proposalId: unknown): Promise<Draft> {
    if (typeof proposalId !== 'string' || !HEX16.test(proposalId)) return fail('INVALID_INPUT');
    const stored = await records.proposal(t.room.vaultId, proposalId);
    if (!stored || !shown(stored)) return fail('NOT_FOUND');
    return draftOf(stored);
  }

  /** A proposal this device holds, or the record of one it let go (no bundle, no witness files: nothing to act on). */
  async function getDetail(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown }): Promise<ProposalDetail> {
    const t = await need(input);
    try {
      return await detailOf(await loaded(t, input.proposalId), t.manifest);
    } catch (error) {
      if (!(error instanceof ProposalServiceError) || error.code !== 'NOT_FOUND') throw error;
      const record = await records.record(t.room.vaultId, input.proposalId as string);
      if (!record) throw error;
      return { ...recordView(record, t.manifest), witnessFiles: [] };
    }
  }

  /**
   * A proposer device (GV-111) or a viewer device (GV-153) holds no vault key and has no signing
   * path: everything that would sign, count a signature, reject or submit is refused before anything
   * else is read.
   */
  function noKeyless(t: Target): void {
    noViewer(t);
    if (t.binding.role === 'proposer') fail('PROPOSER_DEVICE');
  }

  /** A viewer device (GV-153) only follows the vault: it proposes, cancels and posts nothing. */
  function noViewer(t: Target): void {
    if (t.binding.role === 'viewer') fail('VIEWER_DEVICE');
  }

  /** A proposal this device may still act on: whole, verified, not in conflict. */
  function usable(p: Draft): NonNullable<StoredProposal['freeze']> {
    if (p.conflict) return fail('CLOSED', { reason: 'conflict' });
    if (!p.freeze || !p.complete || p.invalid) return fail('NOT_READY');
    return p.freeze;
  }

  function notExpired(p: Draft): void {
    if (p.expiresAt !== undefined && now() >= p.expiresAt * 1000) fail('EXPIRED');
  }

  /** Keeps a frame this device accepted or sent as evidence (GV-113); a chunk proves nothing of its own and is not kept. */
  async function keep(p: Pick<StoredProposal, 'vaultId' | 'proposalId'>, type: FrameType, from: string, encoded: string): Promise<void> {
    if (type === 'chunk' || type === 'announce') return;
    // One frame per sender and kind, the first, as the act it backs counts once (review finding: a
    // worker stopped before saving would otherwise keep a second, never-posted frame of its own).
    if ((await records.evidence(p.vaultId, p.proposalId)).some(e => e.type === type && e.from === from)) return;
    await records.addEvidence(p.vaultId, p.proposalId, { type, from, frame: encoded, at: now() });
  }

  async function queue(t: Target, p: Draft, frame: UnsignedFrame): Promise<void> {
    const done = signed(t, frame);
    p.nonces.push(bytesToHex(done.nonce));
    await keep(p, done.type, bytesToHex(done.from), toBase64Url(encodeFrame(done)));
    // Sealed whole for the room: gero-sync keeps the envelope, never the frame's fields.
    p.outbox.push({ kind: done.type, frame: toBase64Url(sealEnvelope(encodeFrame(done), t.envelopeKey, t.room.roomId, deps.random(SEAL_NONCE_BYTES))) });
  }

  // gero-sync limits requests per device and per address (PROTOCOL 5.7): a large proposal is paced.
  // After a 429 the upload stops where it is, waits what `Retry-After` asked, and goes on from the
  // next frame; nothing already taken is posted again.
  const waiting = new Set<string>();
  function resumeLater(t: Target, error: unknown): void {
    if (!deps.later || !(error instanceof ProposalApiError) || error.code !== 'rate_limited' || waiting.has(t.room.vaultId)) return;
    waiting.add(t.room.vaultId);
    const { walletId } = t;
    const { vaultId } = t.room;
    deps.later(Math.min(error.retryAfterMs ?? RESUME_DEFAULT_MS, RESUME_MAX_MS) + 250, () => {
      waiting.delete(vaultId);
      void serial(async () => {
        const found = await resolve(walletId, vaultId);
        if (found.ok) await send(found.target);
      }).catch(() => undefined);
    });
  }

  /** Sends what is queued; a failure leaves it queued (the view counts it) and is not an error of the request. */
  async function send(t: Target): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await join(t);
        await flush(t);
        return;
      } catch (error) {
        log(`room send: ${apiCode(error)}`);
        // Not a member any more (the room was emptied and deleted): join once more, then send.
        if (attempt === 0 && error instanceof ProposalApiError && error.code === 'not_found' && t.room.joinedAt !== undefined) {
          const { joinedAt: _joinedAt, ...rest } = t.room;
          t.room = rest;
          await records.setRoom(t.room);
          continue;
        }
        resumeLater(t, error);
        return;
      }
    }
  }

  async function answer(t: Target, p: Draft): Promise<ProposalDetail> {
    await save(p);
    await send(t);
    return detailOf((await records.proposal(p.vaultId, p.proposalId)) ?? p, t.manifest);
  }

  async function propose(input: { walletId?: unknown; vaultId?: unknown; bundle?: unknown; memo?: unknown; reference?: unknown; hints?: unknown; witnessFile?: unknown; rebuiltFrom?: unknown }): Promise<ProposalDetail> {
    const t = await need(input);
    noViewer(t);
    const rebuiltFrom = input.rebuiltFrom;
    if (rebuiltFrom !== undefined && (typeof rebuiltFrom !== 'string' || !/^[0-9a-f]{32}$/.test(rebuiltFrom))) return fail('INVALID_INPUT', { field: 'rebuiltFrom' });
    const memo = input.memo === undefined ? '' : input.memo;
    if (typeof memo !== 'string' || memo.length > MAX_MEMO_CHARS) return fail('INVALID_INPUT', { field: 'memo' });
    // The reference (GV-114): only what a head may carry.
    const rawReference = input.reference === '' ? undefined : input.reference;
    if (rawReference !== undefined && !isReference(rawReference)) return fail('INVALID_INPUT', { field: 'reference' });
    const reference = rawReference as string | undefined;
    // Handle hints (GV-102): only what a head may carry, rebuilt from plain values.
    let hints: RecipientHint[] = [];
    if (input.hints !== undefined) {
      if (!Array.isArray(input.hints)) return fail('INVALID_INPUT', { field: 'hints' });
      hints = input.hints.map(h => ({ output: (h as { output?: unknown })?.output as number, handle: (h as { handle?: unknown })?.handle as string }));
      try {
        checkHints(hints);
      } catch {
        return fail('INVALID_INPUT', { field: 'hints' });
      }
    }
    // The bundle as a file would be read, never as the page shaped it.
    const raw = input.bundle as { type?: unknown; version?: unknown } | null | undefined;
    if (!raw || typeof raw !== 'object' || raw.type !== UNSIGNED_BUNDLE_TYPE || raw.version !== SIGNING_FILE_VERSION) return fail('BUNDLE_INVALID', { reason: 'shape' });
    let text: string;
    let bundle: UnsignedTxBundle;
    try {
      text = signingFileText(raw);
      bundle = parseUnsignedBundle(text);
    } catch (error) {
      return fail('BUNDLE_INVALID', { reason: (error as { detail?: string } | null)?.detail ?? 'unreadable' });
    }
    if (bundle.vaultId !== t.room.vaultId || bundle.network !== t.record.network) return fail('BUNDLE_INVALID', { reason: 'other_vault' });
    // A keyless proposer (GV-153) knows no DRep keys of the owners, so it could never read their
    // witnesses of a DRep act: such a request would show no signature here forever. Not prepared.
    if (t.keyless && actsAsScriptDRep(bundle.bodyCbor)) return fail('BUNDLE_INVALID', { reason: 'drep_keyless' });
    const plaintext = utf8.encode(text);
    if (plaintext.length > MAX_PLAINTEXT_BYTES) return fail('BUNDLE_INVALID', { reason: 'size' });
    const expiresAt = bundleExpiresAt(bundle);
    if (expiresAt === undefined) return fail('BUNDLE_INVALID', { reason: 'no_expiry' });
    if (now() >= expiresAt * 1000) return fail('EXPIRED');

    const asProposer = t.binding.role === 'proposer';
    // A proposer's request starts at 0 signatures: it has no witness to add (PROTOCOL 4.8). And it is
    // held to the owners' limit here too, so an upload nobody will accept is not sent.
    if (asProposer && input.witnessFile !== undefined) return fail('PROPOSER_DEVICE');
    if (asProposer && await proposerLimitReached(t.room.vaultId, t.binding.deviceId)) return fail('RATE_LIMITED');
    const proposalId = bytesToHex(deps.random(PROPOSAL_ID_BYTES));
    const p = blank(t.room.vaultId, proposalId);
    if (input.witnessFile !== undefined) {
      if (typeof input.witnessFile !== 'string' || input.witnessFile.length > MAX_WITNESS_FILE_BYTES) return fail('WITNESS_INVALID', { reason: 'malformed' });
      const read = await readProposalWitness(input.witnessFile, bundle, t.context).catch(error => fail('WITNESS_INVALID', { reason: refusalOf(error).detail }));
      // The proposer's own signature only: it is recorded as made on this device (review finding).
      if (read.file.signerKeyHash !== t.context.self.credential) return fail('WITNESS_INVALID', { reason: 'key_not_signer' });
      p.witnesses.push({ credential: read.file.signerKeyHash, file: read.text, via: 'own', deviceId: bytesToHex(t.own.deviceId), at: now() });
    }

    const contentKey = deps.random(32);
    const head = { txId: bundle.txId, bundleHash: signingBundleHash(bundle.vaultId, bundle.bodyCbor), expiresAt, memo, ...(hints.length > 0 ? { hints } : {}), ...(reference !== undefined ? { ref: reference } : {}) };
    const origin = originOf(t, proposalId);
    const frames = newProposalFrames({ origin, recipients: wrapRecipientsOf(t.manifest, asProposer ? t.binding.deviceId : undefined), plaintext, head, contentKey, random: deps.random });
    const [freeze] = frames;
    if (freeze.type !== 'freeze') throw new TypeError('The first frame of a proposal is its freeze');
    p.freeze = {
      from: bytesToHex(t.own.deviceId),
      proposerCredential: t.binding.credential ?? '',
      ...(asProposer ? { proposerRole: 'proposer' as const, proposerLabel: t.binding.label } : {}),
      contentKey: bytesToHex(contentKey),
      head,
      chunks: freeze.body.chunks,
      size: freeze.body.size,
      plainHash: bytesToHex(freeze.body.plainHash),
    };
    p.complete = true;
    p.txId = bundle.txId;
    p.expiresAt = expiresAt;
    p.inputs = bundle.inputs.map(ref => ({ txId: ref.txId, index: ref.index }));
    p.proposedHere = true;
    for (const frame of frames) await queue(t, p, frame);
    // The proposer's own witness follows as a `sign`, when this device speaks for that owner.
    const own = asProposer ? undefined : p.witnesses.find(w => w.credential === t.binding.credential);
    if (own) await queue(t, p, signFrameOf(origin, contentKey, utf8.encode(own.file), deps.random));
    await records.setBundle(p.vaultId, p.proposalId, text);
    const detail = await answer(t, p);
    // The proposal this one replaces, when this device holds it: marked here only, so its row stops
    // offering Rebuild. Nothing about it is sent, and a proposal of another vault is never touched.
    if (typeof rebuiltFrom === 'string') {
      const old = await records.proposal(t.room.vaultId, rebuiltFrom);
      if (old && old.rebuiltAs === undefined) await records.setProposal({ ...old, rebuiltAs: p.proposalId });
    }
    return detail;
  }

  /**
   * This owner's signature, posted to the room as a `sign`. Made here from the spending password
   * (or a PassKey wallet's root key bytes), or, for a hardware wallet that signs in the page (a
   * Ledger, GV-106, a Keystone, GV-108, or a Trezor, GV-107), its `witnessFile` over this device's own bundle: held to the same checks
   * (the transaction the sheet showed, not cancelled or expired, this owner's own key) and posted
   * the same way, never as an imported file.
   */
  async function sign(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown; txId?: unknown; password?: unknown; privateKeyBytes?: unknown; witnessFile?: unknown }): Promise<ProposalDetail> {
    const t = await need(input);
    noKeyless(t);
    const p = await loaded(t, input.proposalId);
    const freeze = usable(p);
    // The page names the transaction its sheet showed: it is the one this device holds, or nothing is signed.
    if (typeof input.txId !== 'string' || input.txId !== p.txId) return fail('INVALID_INPUT', { field: 'txId' });
    // A cancel is advisory, and honest devices stop signing once they saw it.
    if (p.cancelled) return fail('CLOSED', { reason: 'cancelled' });
    notExpired(p);
    const self = t.context.self.credential;
    if (p.witnesses.some(w => w.credential === self)) return detailOf(p, t.manifest);
    const bundle = await storedBundle(p);
    let text: string;
    if (input.witnessFile !== undefined) {
      // Signed in the page by the wallet's hardware: no credential travels with it.
      if (input.password !== undefined || input.privateKeyBytes !== undefined) return fail('INVALID_INPUT', { field: 'witnessFile' });
      if (typeof input.witnessFile !== 'string' || input.witnessFile.length > MAX_WITNESS_FILE_BYTES) return fail('WITNESS_INVALID', { reason: 'malformed' });
      text = input.witnessFile;
    } else {
      // A spending password, or a PassKey wallet's root key bytes: one of them, and the flow says which it needs.
      if ((typeof input.password !== 'string' || !input.password) && input.privateKeyBytes === undefined) return fail('INVALID_INPUT', { field: 'password' });
      // The wallet's own signing flow checks the credential, the vault, the sheet and the key again.
      text = signingFileText(await deps.signBundle({
        walletId: t.walletId,
        vaultId: t.room.vaultId,
        bundle,
        ...(input.password !== undefined ? { password: input.password } : {}),
        ...(input.privateKeyBytes !== undefined ? { privateKeyBytes: input.privateKeyBytes } : {}),
      }));
    }
    const read = await readProposalWitness(text, bundle, t.context).catch(error => fail('WITNESS_INVALID', { reason: refusalOf(error).detail }));
    if (read.file.signerKeyHash !== self) return fail('WITNESS_INVALID', { reason: 'key_not_signer' });
    p.witnesses.push({ credential: self, file: read.text, via: 'own', deviceId: bytesToHex(t.own.deviceId), at: now() });
    // A device posts only its own owner's witness; another owner's stays here, for a signature file.
    if (t.canPost) await queue(t, p, signFrameOf(originOf(t, p.proposalId), hexToBytes(freeze.contentKey) as Uint8Array, utf8.encode(read.text), deps.random));
    return answer(t, p);
  }

  async function addWitness(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown; witnessFile?: unknown }): Promise<ProposalDetail> {
    const t = await need(input);
    noKeyless(t);
    const p = await loaded(t, input.proposalId);
    usable(p);
    if (typeof input.witnessFile !== 'string' || input.witnessFile.length > MAX_WITNESS_FILE_BYTES) return fail('WITNESS_INVALID', { reason: 'malformed' });
    const read = await readProposalWitness(input.witnessFile, await storedBundle(p), t.context).catch(error => fail('WITNESS_INVALID', { reason: refusalOf(error).detail }));
    // A file imported for a room proposal counts here, and is not posted again.
    if (!p.witnesses.some(w => w.credential === read.file.signerKeyHash)) {
      p.witnesses.push({ credential: read.file.signerKeyHash, file: read.text, via: 'file', at: now() });
      await save(p);
    }
    return detailOf(p, t.manifest);
  }

  async function reject(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown; reason?: unknown }): Promise<ProposalDetail> {
    const t = await need(input);
    noKeyless(t);
    const p = await loaded(t, input.proposalId);
    if (p.conflict || !p.freeze || p.invalid) return fail('NOT_READY');
    const reason = input.reason;
    if (typeof reason !== 'string' || !(REJECT_REASONS as readonly string[]).includes(reason)) return fail('INVALID_INPUT', { field: 'reason' });
    // The frame speaks for the owner this device is bound under: only that owner's wallet rejects here.
    if (!t.canPost) return fail('NOT_OWN_DEVICE');
    const credential = t.binding.credential as string;
    if (p.rejects.some(r => r.credential === credential)) return detailOf(p, t.manifest);
    p.rejects.push({ credential, reason: reason as RejectReason, deviceId: bytesToHex(t.own.deviceId), at: now() });
    await queue(t, p, rejectFrameOf(originOf(t, p.proposalId), hexToBytes(p.freeze.contentKey) as Uint8Array, reason as RejectReason, deps.random));
    return answer(t, p);
  }

  async function cancel(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown }): Promise<ProposalDetail> {
    const t = await need(input);
    noViewer(t);
    const p = await loaded(t, input.proposalId);
    if (p.conflict || !p.freeze || p.invalid) return fail('NOT_READY');
    // A proposer device withdraws only what it froze itself (GV-111); an owner's device, its owner's.
    const asProposer = t.binding.role === 'proposer';
    if (!asProposer && !t.canPost) return fail('NOT_OWN_DEVICE');
    const credential = t.binding.credential ?? '';
    if (asProposer ? p.freeze.from !== t.binding.deviceId : p.freeze.proposerRole === 'proposer' || credential !== p.freeze.proposerCredential) return fail('NOT_PROPOSER');
    if (p.cancelled) return detailOf(p, t.manifest);
    p.cancelled = { credential, deviceId: bytesToHex(t.own.deviceId), at: now() };
    await queue(t, p, cancelFrameOf(originOf(t, p.proposalId), deps.random));
    return answer(t, p);
  }

  /**
   * This owner's DRep key announcement, as the wallet stored it when it was made, posted once to the
   * room under a fresh proposal id. Posting it again is harmless: every device keeps the first key.
   */
  async function announceDRepKey(input: { walletId?: unknown; vaultId?: unknown }): Promise<{ readonly posted: true }> {
    const t = await need(input);
    noKeyless(t);
    if (!t.canPost) return fail('NOT_OWN_DEVICE');
    const announcement = t.record.drep?.announcements?.[t.context.self.credential];
    const bytes = typeof announcement === 'string' ? hexToBytes(announcement) : undefined;
    if (!bytes) return fail('NOT_READY');
    await postAnnouncement(t, bytes);
    return { posted: true };
  }

  /** Posts an announcement of this device's owner to the vault's room (PROTOCOL 4.7): each under a fresh id. */
  async function postAnnouncement(t: Target, bytes: Uint8Array): Promise<void> {
    await join(t);
    const frame = signed(t, announceFrameOf(originOf(t, bytesToHex(deps.random(PROPOSAL_ID_BYTES))), bytes, deps.random));
    const sealed = sealEnvelope(encodeFrame(frame), t.envelopeKey, t.room.roomId, deps.random(SEAL_NONCE_BYTES));
    await deps.api.post(t.room.roomId, { proposalId: bytesToHex(frame.proposalId), kind: 'announce', frame: toBase64Url(sealed) });
  }

  // ---------------------------------------------------------------------------------------------
  // The shared address book (GV-33)

  async function bookView(walletId: number, vaultId: string, found: Resolved): Promise<AddressBookView> {
    // A wallet that does not hold the vault (or holds it as a candidate) is not shown its counterparties.
    if (found.ok === false && (found.reason === 'no_vault' || found.reason === 'not_accepted')) return { available: false, reason: found.reason, canEdit: false, entries: [] };
    await takeAhead(vaultId);
    const book = await books.book(vaultId);
    const entries = shownAddressBook(book.entries).map(e => ({ address: e.address, label: e.label, author: e.author, at: e.at }));
    if (found.ok === false) return { available: false, reason: found.reason, canEdit: false, entries };
    return { available: true, canEdit: found.target.canPost, entries };
  }

  async function addressBook(input: { walletId?: unknown; vaultId?: unknown; sync?: unknown }): Promise<AddressBookView> {
    const { walletId, vaultId } = ids(input);
    const found = await resolve(walletId, vaultId);
    if (found.ok && input.sync === true) await pull(found.target).catch(error => { log(`address book pull: ${apiCode(error)}`); });
    return bookView(walletId, vaultId, found);
  }

  /** Makes, posts and keeps this owner's operation for `address` (a label, or none to remove it). */
  async function writeAddressBook(input: { walletId?: unknown; vaultId?: unknown; address?: unknown; label?: unknown }, remove: boolean): Promise<AddressBookView> {
    const t = await need(input);
    // A proposer (GV-111) or viewer (GV-153) device names no address for the owners: receivers refuse its announcements.
    noKeyless(t);
    if (!t.canPost) return fail('NOT_OWN_DEVICE');
    const address = canonicalAddressBookAddress(input.address, t.record.network);
    if (!address) return fail('INVALID_INPUT', { field: 'address' });
    if (!remove && typeof input.label !== 'string') return fail('INVALID_INPUT', { field: 'label' });
    await takeAhead(t.room.vaultId);
    const book = await books.book(t.room.vaultId);
    const held = book.entries.find(e => e.address === address);
    if (!remove && held?.label === undefined && shownAddressBook(book.entries).length >= MAX_ADDRESS_BOOK_ENTRIES) return fail('INVALID_INPUT', { field: 'full' });
    let made: ReturnType<typeof newAddressBookOp>;
    try {
      made = newAddressBookOp({
        network: t.record.network,
        vaultId: t.room.vaultId,
        author: t.binding.credential as string,
        address,
        ...(remove ? {} : { label: input.label }),
        // Later than what it replaces, whatever this device's clock says.
        at: Math.max(now(), (held?.at ?? 0) + 1),
      });
    } catch (error) {
      return fail('INVALID_INPUT', { field: error instanceof GeroVaultError ? 'label' : 'address' });
    }
    await postAnnouncement(t, made.bytes);
    const entry = addressBookEntryOf(made.op, made.bytes);
    const merged = mergeAddressBook(book.entries, entry);
    await books.setBook({ ...book, entries: merged.book, shared: { ...book.shared, [entry.digest]: now() } });
    return bookView(t.walletId, t.room.vaultId, { ok: true, target: t });
  }

  /**
   * Shares this owner's entries again before gero-sync forgets them (items go 30 days after their
   * last one, PROTOCOL 5.7), so a device that joins later still gets the book: each operation of
   * this device's owner that still wins for its address, every `ADDRESS_BOOK_RESHARE_MS`, a few at
   * a time. The same bytes, so every device keeps the entry exactly as it was.
   */
  async function reshare(t: Target): Promise<void> {
    const book = await books.book(t.room.vaultId);
    const me = t.binding.credential as string;
    const shared: Record<string, number> = {};
    for (const e of book.entries) if (book.shared?.[e.digest] !== undefined) shared[e.digest] = book.shared[e.digest];
    const due = book.entries.filter(e => e.author === me && now() - (shared[e.digest] ?? 0) >= ADDRESS_BOOK_RESHARE_MS).slice(0, MAX_RESHARE_PER_SYNC);
    if (due.length === 0 && Object.keys(shared).length === Object.keys(book.shared ?? {}).length) return;
    try {
      for (const e of due) {
        const bytes = hexToBytes(e.op);
        if (!bytes) continue;
        await postAnnouncement(t, bytes);
        shared[e.digest] = now();
      }
    } finally {
      await books.setBook({ ...book, shared });
    }
  }

  async function markSubmitted(input: { walletId?: unknown; vaultId?: unknown; proposalId?: unknown }): Promise<ProposalDetail> {
    const t = await need(input);
    noKeyless(t);
    const p = await loaded(t, input.proposalId);
    const freeze = usable(p);
    const owners = new Set(p.witnesses.map(w => w.credential).filter(c => t.context.owners.includes(c)));
    if (owners.size < t.context.threshold) return fail('NOT_AT_THRESHOLD');
    if (p.submitted?.here) return detailOf(p, t.manifest);
    // This device's own submission starts the wait for the chain again.
    p.submitted = { here: true, deviceId: bytesToHex(t.own.deviceId), at: now() };
    await queue(t, p, submittedFrameOf(originOf(t, p.proposalId), hexToBytes(freeze.contentKey) as Uint8Array, freeze.head.txId, deps.random));
    return answer(t, p);
  }

  // ---------------------------------------------------------------------------------------------
  // Notes on transactions (GV-114)

  /** A note as pages read it: whether its kept frame still checks out against the manifest (review finding), and whether it still waits to be sent. */
  async function noteView(n: StoredNote, ownDevice: string | undefined, devices: readonly KnownDevice[], network: string): Promise<NoteView> {
    const bytes = fromBase64Url(n.frame);
    const verdict = bytes ? await checkNoteEvidence(bytes, devices, { vaultId: n.vaultId, network, noteId: n.noteId, deviceId: n.deviceId, credential: n.credential }) : 'not_a_frame';
    return {
      noteId: n.noteId, txId: n.txId, text: n.text, ...(n.ref !== undefined ? { reference: n.ref } : {}),
      credential: n.credential, deviceId: n.deviceId, at: n.at, mine: n.deviceId === ownDevice,
      proof: verdict === 'ok' ? 'signed' : verdict === 'unknown_device' ? 'removed_device' : 'invalid',
      ...(n.pending ? { pending: true } : {}),
    };
  }

  async function notes(input: { walletId?: unknown; vaultId?: unknown }): Promise<{ readonly notes: readonly NoteView[] }> {
    const v = await logVault(input);
    const key = await deps.device.vaultKey();
    const own = key ? deviceStanding(v.manifest, bytesToHex(key.publicKey)) : undefined;
    const ownDevice = own?.status === 'bound' ? own.binding.deviceId : undefined;
    const devices = knownDevices(v.manifest);
    const out: NoteView[] = [];
    for (const n of (await records.notes(v.vaultId)).sort((a, b) => a.at - b.at)) out.push(await noteView(n, ownDevice, devices, v.network));
    return { notes: out };
  }

  async function addNote(input: { walletId?: unknown; vaultId?: unknown; txId?: unknown; text?: unknown; reference?: unknown }): Promise<NoteView> {
    const t = await need(input);
    noKeyless(t);
    if (!t.canPost) return fail('NOT_OWN_DEVICE');
    if (typeof input.txId !== 'string' || !HEX32.test(input.txId)) return fail('INVALID_INPUT', { field: 'txId' });
    if (!isNoteText(input.text)) return fail('INVALID_INPUT', { field: 'text' });
    const rawReference = input.reference === '' ? undefined : input.reference;
    if (rawReference !== undefined && !isReference(rawReference)) return fail('INVALID_INPUT', { field: 'reference' });
    const reference = rawReference as string | undefined;
    const noteId = bytesToHex(deps.random(PROPOSAL_ID_BYTES));
    const payload = { txId: input.txId, text: input.text, ...(reference !== undefined ? { ref: reference } : {}) };
    const frame = signed(t, noteFrameOf(originOf(t, noteId), wrapRecipientsOf(t.manifest), payload, deps.random(32), deps.random));
    const sealed = sealEnvelope(encodeFrame(frame), t.envelopeKey, t.room.roomId, deps.random(SEAL_NONCE_BYTES));
    // Kept first, as pending: a send that fails, or whose answer is lost, goes again under the same id
    // with the next pull (review finding), and never becomes a second note.
    const note: StoredNote = {
      vaultId: t.room.vaultId, noteId, txId: input.txId, text: input.text, ...(reference !== undefined ? { ref: reference } : {}),
      credential: t.binding.credential as string, deviceId: t.binding.deviceId, at: now(), frame: toBase64Url(encodeFrame(frame)), pending: toBase64Url(sealed),
    };
    if (!(await records.addNote(note))) return fail('INVALID_INPUT', { field: 'notes_full' });
    try {
      await join(t);
      await flushNotes(t);
    } catch (error) {
      log(`vault note send: ${apiCode(error)}`);
    }
    const kept = (await records.notes(t.room.vaultId)).find(n => n.noteId === noteId) ?? note;
    return noteView(kept, t.binding.deviceId, knownDevices(t.manifest), WIRE_NETWORK[t.manifest.network]);
  }

  // ---------------------------------------------------------------------------------------------
  // The activity log (GV-113)

  interface Act {
    readonly kind: ActivityKind;
    readonly deviceId?: string;
    readonly credential?: string;
    readonly proposerLabel?: string;
    readonly via?: 'own' | 'room' | 'file';
    readonly reason?: RejectReason;
    readonly at: number;
  }

  /** The acts of one request, from its record (or the record it would get): proposed, then each signature, rejection, cancel and submit. */
  function actsOf(r: RequestRecord): Act[] {
    const byProposer = r.proposer.role === 'proposer';
    return [
      { kind: 'proposed', deviceId: r.proposer.deviceId, ...(byProposer ? { proposerLabel: r.proposer.label ?? '' } : { credential: r.proposer.credential }), at: r.firstSeenAt },
      ...r.signers.map(s => ({ kind: 'signed' as const, ...(s.deviceId ? { deviceId: s.deviceId } : {}), credential: s.credential, via: s.via, at: s.at })),
      ...r.rejects.map(x => ({ kind: 'rejected' as const, ...(x.deviceId ? { deviceId: x.deviceId } : {}), credential: x.credential, reason: x.reason, at: x.at })),
      ...(r.cancelled ? [{ kind: 'cancelled' as const, ...(r.cancelled.deviceId ? { deviceId: r.cancelled.deviceId } : {}), ...(r.cancelled.credential ? { credential: r.cancelled.credential } : byProposer ? { proposerLabel: r.proposer.label ?? '' } : {}), at: r.cancelled.at }] : []),
      ...(r.submitted ? [{ kind: 'submitted' as const, ...(r.submitted.deviceId ? { deviceId: r.submitted.deviceId } : {}), at: r.submitted.at }] : []),
    ];
  }

  /** Every request of the vault this device holds or recorded, as a record, newest first. */
  async function requestsOf(vaultId: string): Promise<RequestRecord[]> {
    const live = (await records.proposals(vaultId)).filter(p => p.freeze);
    const fromLive = live.map(p => recordOf(p, closedAsOf(p, 'past_validity'))).filter((r): r is RequestRecord => r !== undefined);
    const held = new Set(fromLive.map(r => r.proposalId));
    const kept = (await records.records(vaultId)).filter(r => !held.has(r.proposalId));
    return [...fromLive, ...kept].sort((a, b) => b.firstSeenAt - a.firstSeenAt);
  }

  /**
   * The frame kept for an act, and what it proves (`checkEvidence`). A file signature has none by
   * nature, and an act that names no device (recorded before devices were) borrows none: a frame
   * backs only the act of its own device (review finding). The frame is returned whatever its
   * verdict, so an export carries it and its verifier names what is wrong.
   */
  async function proofOf(v: { vaultId: string; network: string }, proposalId: string, act: Act, evidence: readonly EvidenceFrame[], devices: readonly KnownDevice[]): Promise<{ proof: ActivityEntryView['proof']; frame?: EvidenceFrame }> {
    if (act.via === 'file' || act.deviceId === undefined) return { proof: act.via === 'file' ? 'file' : 'none' };
    const frame = evidence.find(e => e.type === FRAME_OF_KIND[act.kind] && e.from === act.deviceId);
    if (!frame) return { proof: 'none' };
    const bytes = fromBase64Url(frame.frame);
    const verdict = bytes ? await checkEvidence(bytes, devices, { ...v, proposalId, kind: act.kind, deviceId: act.deviceId, ...(act.credential ? { credential: act.credential } : {}) }) : 'not_a_frame';
    return { proof: verdict === 'ok' ? 'signed' : verdict === 'unknown_device' ? 'removed_device' : 'invalid', frame };
  }

  /** An act with the owner its device belongs to filled in (a `submitted` names none of its own). */
  function withOwner(act: Act, devices: readonly KnownDevice[]): Act {
    if (act.credential || act.proposerLabel !== undefined || !act.deviceId) return act;
    const credential = devices.find(d => d.deviceId === act.deviceId)?.credential;
    return credential ? { ...act, credential } : act;
  }

  /**
   * The vault the log is read for: the wallet's record and its manifest. No room is needed (review
   * finding): the log of a vault this device can no longer reach is still its own to read and export.
   */
  async function logVault(input: { walletId?: unknown; vaultId?: unknown }): Promise<{ vaultId: string; network: string; manifest: VaultManifest; cbor: string }> {
    const { walletId, vaultId } = ids(input);
    const record = await deps.vaults.get(walletId, vaultId);
    if (!record) return fail('NO_ROOM', { reason: 'no_vault' });
    const decoded = record.manifest ? decodeManifest(record.manifest.cbor) : undefined;
    if (!decoded || decoded.ok === false || decoded.manifest.vaultId !== vaultId) return fail('NO_ROOM', { reason: 'no_manifest' });
    return { vaultId, network: WIRE_NETWORK[decoded.manifest.network], manifest: decoded.manifest, cbor: decoded.cbor };
  }

  async function activity(input: { walletId?: unknown; vaultId?: unknown }): Promise<{ readonly entries: readonly ActivityEntryView[] }> {
    const v = await logVault(input);
    const devices = knownDevices(v.manifest);
    const entries: ActivityEntryView[] = [];
    for (const r of await requestsOf(v.vaultId)) {
      const evidence = await records.evidence(r.vaultId, r.proposalId);
      for (const act of actsOf(r).map(a => withOwner(a, devices)).sort((a, b) => a.at - b.at)) {
        const { proof } = await proofOf(v, r.proposalId, act, evidence, devices);
        const device = act.deviceId ? devices.find(d => d.deviceId === act.deviceId) : undefined;
        entries.push({
          proposalId: r.proposalId,
          ...(r.txId ? { txId: r.txId } : {}),
          memo: r.memo,
          kind: act.kind,
          ...(act.credential ? { credential: act.credential } : {}),
          ...(act.proposerLabel !== undefined ? { proposerLabel: act.proposerLabel } : {}),
          ...(act.deviceId ? { device: { deviceId: act.deviceId, ...(device?.label !== undefined ? { label: device.label } : {}), removed: !device || device.removed } } : {}),
          ...(act.via ? { via: act.via } : {}),
          ...(act.reason ? { reason: act.reason } : {}),
          at: act.at,
          proof,
        });
      }
    }
    return { entries };
  }

  async function exportActivity(input: { walletId?: unknown; vaultId?: unknown; memos?: unknown }): Promise<{ readonly text: string }> {
    if (input.memos !== undefined && typeof input.memos !== 'boolean') return fail('INVALID_INPUT', { field: 'memos' });
    const v = await logVault(input);
    const devices = knownDevices(v.manifest);
    const iso = (ms: number) => new Date(ms).toISOString();
    const requests = [];
    for (const r of await requestsOf(v.vaultId)) {
      const evidence = await records.evidence(r.vaultId, r.proposalId);
      const entries = [];
      for (const act of actsOf(r).map(a => withOwner(a, devices)).sort((a, b) => a.at - b.at)) {
        const { frame } = await proofOf(v, r.proposalId, act, evidence, devices);
        const bytes = frame ? fromBase64Url(frame.frame) : undefined;
        entries.push({
          kind: act.kind,
          ...(act.deviceId ? { deviceId: act.deviceId } : {}),
          ...(act.credential ? { credential: act.credential } : {}),
          ...(act.via ? { via: act.via } : {}),
          ...(act.reason ? { reason: act.reason } : {}),
          seenAt: iso(act.at),
          ...(bytes ? { frame: bytesToHex(bytes) } : {}),
        });
      }
      requests.push({ proposalId: r.proposalId, ...(r.txId ? { txId: r.txId } : {}), ...(input.memos === true ? { memo: r.memo } : {}), entries });
    }
    const file: ActivityExport = { format: ACTIVITY_FORMAT, vaultId: v.vaultId, network: v.manifest.network, exportedAt: iso(now()), manifest: v.cbor, requests };
    return { text: `${JSON.stringify(file, null, 2)}\n` };
  }

  // ---------------------------------------------------------------------------------------------
  // Every room of the device

  /** Every vault some wallet of this device holds, and the first wallet a room resolves for. */
  /** `unread`: a vault whose room could not be worked out (an error, not a reason): its target is missing. */
  async function holdings(): Promise<{ held: Set<string>; targets: Target[]; unread: boolean }> {
    const held = new Set<string>();
    const targets = new Map<string, Target>();
    let unread = false;
    for (const walletId of await deps.vaults.walletIds()) {
      for (const record of await deps.vaults.list(walletId)) {
        held.add(record.vaultId);
        if (targets.has(record.vaultId) || record.status !== 'accepted' || !record.manifest) continue;
        const found = await resolve(walletId, record.vaultId).catch(() => { unread = true; return undefined; });
        if (found?.ok) targets.set(record.vaultId, found.target);
      }
      // Vaults followed without a key (GV-153). A wallet holding the vault keyed as well is refused
      // by the stores; if it ever were, the keyed record wins in `resolve`.
      for (const record of (await deps.vaults.keyless?.list(walletId)) ?? []) {
        held.add(record.vaultId);
        if (targets.has(record.vaultId)) continue;
        const found = await resolve(walletId, record.vaultId).catch(() => undefined);
        if (found?.ok) targets.set(record.vaultId, found.target);
      }
    }
    return { held, targets: [...targets.values()], unread };
  }

  async function prune(vaultId: string): Promise<void> {
    for (const p of await records.proposals(vaultId)) {
      const age = now() - p.updatedAt;
      const heldOnly = !shown(p);
      const over = p.expiresAt !== undefined && now() >= p.expiresAt * 1000;
      if (heldOnly && age > HELD_TTL_MS) await records.removeProposal(p.vaultId, p.proposalId);
      // A closed proposal's working data goes; its record stays (GV-112).
      else if (age > PROPOSAL_RETENTION_MS && (over || p.conflict || !!p.invalid || !p.complete)) await retire(p, 'past_validity');
    }
    // A viewer's rows (GV-153) have no expiry it can read: they go 45 days after their last change.
    for (const r of await records.sealedAll(vaultId)) {
      if (now() - r.updatedAt > PROPOSAL_RETENTION_MS) await records.removeSealed(vaultId, r.proposalId);
    }
  }

  /**
   * Leaves a vault's room and drops what it held. When gero-sync could not be told, the room record
   * stays (its proposals go) so the next sync leaves it: until then pushes for it find no vault.
   * The vault's request records go too, unless the owner kept them when removing the vault: then
   * every proposal still held is recorded first, and the room remembers the choice for the retry.
   */
  async function forget(vaultId: string, keepRecords = false): Promise<boolean> {
    let room = await records.room(vaultId);
    const keep = keepRecords || room?.keepRecords === true;
    if (keep && room && !room.keepRecords) {
      room = { ...room, keepRecords: true };
      await records.setRoom(room);
    }
    if (keep) {
      for (const p of await records.proposals(vaultId)) await retire(p, 'vault_removed');
    } else {
      await records.removeRecords(vaultId);
      await records.removeEvidence(vaultId);
      await records.removeNotes(vaultId);
      for (const p of await records.proposals(vaultId)) await records.removeProposal(p.vaultId, p.proposalId);
    }
    // A viewer's rows (GV-153) are no records: they go either way.
    await records.removeSealed(vaultId);
    // The shared address book is the room's working data: it goes with the room, records kept or not.
    await books.removeBook(vaultId);
    if (!room) return true;
    if (room.joinedAt !== undefined) {
      try {
        await deps.api.leave(room.roomId);
      } catch (error) {
        // Not a member any more is as good as leaving.
        if (apiCode(error) !== 'not_found') {
          log(`vault room leave: ${apiCode(error)}`);
          return false;
        }
      }
    }
    await records.removeRoom(vaultId);
    return true;
  }

  async function leave(input: { walletId?: unknown; vaultId?: unknown; keepRecords?: unknown }): Promise<LeaveResult> {
    const { walletId, vaultId } = ids(input);
    if (input.keepRecords !== undefined && typeof input.keepRecords !== 'boolean') return fail('INVALID_INPUT', { field: 'keepRecords' });
    const keepRecords = input.keepRecords === true;
    let cancelled = 0;
    const found = await resolve(walletId, vaultId);
    if (found.ok && found.target.canPost) {
      const t = found.target;
      const credential = t.binding.credential as string;
      const open = (await records.proposals(vaultId)).filter(p => p.freeze?.proposerCredential === credential
        && !p.cancelled && !p.submitted && !p.conflict && !p.invalid
        && !(p.expiresAt !== undefined && now() >= p.expiresAt * 1000));
      for (const stored of open) {
        const p = draftOf(stored);
        p.cancelled = { credential, deviceId: bytesToHex(t.own.deviceId), at: now() };
        await queue(t, p, cancelFrameOf(originOf(t, p.proposalId), deps.random));
        await save(p);
      }
      // Every cancel still owed goes out now, a retry's included: forgetting the room drops the outbox.
      const owesCancel = (p: StoredProposal) => p.outbox.some(item => item.kind === 'cancel');
      const owed = (await records.proposals(vaultId)).filter(owesCancel).length;
      if (owed > 0) {
        await send(t);
        const unsent = (await records.proposals(vaultId)).filter(owesCancel).length;
        if (unsent > 0) return fail('UNSENT', { proposals: unsent });
        cancelled = owed;
      }
    }
    // The owner's choice to keep the records is on the room before anything is removed: a worker
    // stopped from here on still keeps them (review finding). A vault held again clears it (`resolve`).
    if (keepRecords) {
      const room = await records.room(vaultId);
      if (room && !room.keepRecords) await records.setRoom({ ...room, keepRecords: true });
    }
    // The tombstone first, so no sync joins the room again while it is being left. A keyless record
    // (GV-153) is deleted instead: it holds no index or key for the signing guard to keep refusing.
    const keylessRecord = (await deps.vaults.get(walletId, vaultId)) ? undefined : await deps.vaults.keyless?.get(walletId, vaultId);
    if (keylessRecord && deps.vaults.keyless) await deps.vaults.keyless.remove(walletId, vaultId);
    else await deps.vaults.remove(walletId, vaultId);
    // Another wallet of this device may hold the vault too: the room is then still that wallet's.
    const { held } = await holdings();
    const left = held.has(vaultId) ? false : await forget(vaultId, keepRecords);
    return { cancelled, left };
  }

  async function syncAll(): Promise<void> {
    try {
      const { held, targets } = await holdings();
      let moved: Map<string, { readonly lastSeq: number; readonly createdAt?: number }> | undefined;
      for (const t of targets) {
        try {
          await join(t);
          // One listing tells which rooms moved; without it every room is pulled.
          moved ??= new Map((await deps.api.rooms()).map(r => [r.roomId, r]));
          const listed = moved.get(t.room.roomId);
          if (listed) await sameRoom(t, listed, false);
          const owes = (await records.proposals(t.room.vaultId)).some(p => p.outbox.length > 0);
          if (owes || !listed || listed.lastSeq > t.room.cursor) await pull(t);
          await prune(t.room.vaultId);
          await takeAhead(t.room.vaultId);
          // Never in the way of the other rooms: a rate limit here waits for the next sync.
          await reshare(t).catch(error => { log(`address book reshare: ${apiCode(error)}`); });
        } catch (error) {
          const code = apiCode(error);
          log(`vault room sync: ${code}`);
          // Rooms switched off, no connection or a rate limit: the other rooms would fail the same way.
          if (code === 'not_found' || code === 'network' || code === 'rate_limited' || code === 'deferred') break;
        }
      }
      // A vault removed from every wallet of the device: leave its room and forget what it held.
      for (const room of await records.rooms()) {
        if (!held.has(room.vaultId)) await forget(room.vaultId);
      }
    } catch (error) {
      log(`vault rooms: ${String((error as Error | null)?.name ?? 'error')}`);
    }
  }

  /** The vault's owners whose valid witness this device holds for `p`. */
  function signedOwners(t: Target, p: StoredProposal): Set<string> {
    return new Set(p.witnesses.map(w => w.credential).filter(c => t.context.owners.includes(c)));
  }

  /**
   * What an open request asks of this device's owner: `submit` once enough owners signed (any
   * owner can send it), `sign` while this owner has neither signed nor rejected it, else nothing.
   * A request that is incomplete, refused, cancelled, said to be sent, given up, rebuilt here or
   * past its expiry asks nothing.
   */
  function needOf(t: Target, p: StoredProposal): OwnerNeed | null {
    if (!p.freeze || !p.complete || p.conflict || p.invalid || p.cancelled || p.submitted || p.uploadFailed) return null;
    if (p.expiresAt === undefined || now() >= p.expiresAt * 1000 || p.rebuiltAs !== undefined) return null;
    // A proposer device (GV-111) signs and submits nothing: nothing ever waits for it.
    if (t.binding.role === 'proposer') return null;
    const me = t.binding.credential as string;
    if (!t.context.owners.includes(me)) return null;
    if (signedOwners(t, p).size >= t.context.threshold) return 'submit';
    if (p.witnesses.some(w => w.credential === me) || p.rejects.some(r => r.credential === me)) return null;
    return 'sign';
  }

  async function waitingRequests(): Promise<WaitingProposal[] | null> {
    try {
      const { targets, unread } = await holdings();
      // A vault left out would read as "nothing waits" for it, and clear its rows.
      if (unread) return null;
      const out: WaitingProposal[] = [];
      for (const t of targets) {
        const proposals = await records.proposals(t.record.vaultId);
        // A proposer's requests over its limit wait unseen (PROTOCOL 4.8): the bell does not ask for them.
        const waiting = waitingProposerRequests(proposals);
        for (const p of proposals) {
          if (waiting.has(p.proposalId)) continue;
          const need = needOf(t, p);
          if (need) out.push({ vaultId: p.vaultId, proposalId: p.proposalId, need });
        }
      }
      return out;
    } catch (error) {
      log(`vault requests waiting: ${apiCode(error)}`);
      return null;
    }
  }

  interface DueReminder {
    readonly t: Target;
    readonly p: StoredProposal;
    readonly kind: ReminderKind;
    readonly slots: readonly string[];
  }

  async function dueReminders(): Promise<DueReminder[]> {
    const { targets } = await holdings();
    const out: DueReminder[] = [];
    for (const t of targets) {
      const proposals = await records.proposals(t.record.vaultId);
      // A proposer's requests over its limit wait unseen (PROTOCOL 4.8): no reminder for them either.
      const waiting = waitingProposerRequests(proposals);
      for (const p of proposals) {
        if (waiting.has(p.proposalId) || needOf(t, p) !== 'sign' || p.expiresAt === undefined) continue;
        const due = reminderDue(p.firstSeenAt, p.expiresAt, now(), await reminderRecords.told(p.vaultId, p.proposalId));
        if (due) out.push({ t, p, ...due });
      }
    }
    return out;
  }

  async function reminders(): Promise<ProposalReminder[]> {
    try {
      // Records of requests this device no longer holds go first.
      const keep = new Set<string>();
      for (const room of await records.rooms()) {
        for (const p of await records.proposals(room.vaultId)) keep.add(`${p.vaultId}:${p.proposalId}`);
      }
      await reminderRecords.prune(keep);
      if ((await dueReminders()).length === 0) return [];
      // Something is due: read the rooms first, so a signature, a rejection or a cancel that
      // reached gero-sync since the last pull stops the reminder.
      await syncAll();
      const out: ProposalReminder[] = [];
      for (const { t, p, kind, slots } of await dueReminders()) {
        // Not marked: not told now, and due again at the next check.
        try { await reminderRecords.mark(p.vaultId, p.proposalId, slots); } catch (error) { log(`vault reminder mark: ${apiCode(error)}`); continue; }
        out.push({
          ...(t.record.notifications?.reminders === false ? { muted: true } : {}),
          kind,
          vaultId: p.vaultId,
          proposalId: p.proposalId,
          vault: t.record.name ?? '',
          // A proposer device (GV-111) is named by its own label: it is no participant.
          who: t.context.participants.find(x => x.credential === p.freeze?.proposerCredential)?.label ?? (p.freeze?.proposerRole === 'proposer' ? p.freeze.proposerLabel ?? '' : ''),
          ...(p.freeze?.proposerRole === 'proposer' ? { byProposer: true as const } : {}),
          expiresAt: p.expiresAt as number,
        });
      }
      return out;
    } catch (error) {
      log(`vault reminders: ${apiCode(error)}`);
      return [];
    }
  }

  const EVENT_RANK: Readonly<Record<FrameType, number>> = { freeze: 6, submitted: 5, sign: 4, reject: 3, cancel: 2, note: 1, announce: 0, chunk: 0 };

  async function inboxNeedsMe(vaultId: unknown, proposalId: unknown, governance: boolean): Promise<boolean | null> {
    if (typeof vaultId !== 'string' || !HEX32.test(vaultId)) return null;
    const t = (await holdings()).targets.find(x => x.room.vaultId === vaultId);
    if (!t) return null;
    if (governance) {
      const record = await deps.vaults.get(t.walletId, vaultId);
      return record?.drep?.keys[t.binding.credential as string] === undefined;
    }
    if (typeof proposalId !== 'string') return null;
    const p = await records.proposal(vaultId, proposalId);
    // The same rule as the push and the GV-30 settle (`needOf`), so the two never disagree.
    return !!p && shown(p) && needOf(t, p) !== null;
  }

  async function forPush(roomId: string, _seq: number): Promise<ProposalPushLookup | null> {
    try {
      if (typeof roomId !== 'string' || !HEX16.test(roomId)) return null;
      let room = (await records.rooms()).find(r => r.roomId === roomId);
      // A room this device has not computed yet (a vault saved a moment ago): work the rooms out first.
      const { targets } = await holdings();
      room ??= targets.find(t => t.room.roomId === roomId)?.room;
      const t = room ? targets.find(x => x.room.vaultId === (room as StoredRoom).vaultId) : undefined;
      if (!t) {
        log(`vault proposal push: ${room ? 'vault not readable here' : 'room not held here'}`);
        return null;
      }
      // Whoever pulled first (a worker start, an open tab's timer) kept what moved with the room:
      // the push tells it. A pull that fails now still leaves what an earlier one kept.
      await pull(t).catch(error => { log(`vault proposal push pull: ${apiCode(error)}`); });
      const stored = await records.room(t.room.vaultId);
      const pending = (stored?.pending ?? []).filter(e => now() - e.at <= PENDING_EVENT_TTL_MS);
      if (stored?.pending?.length) {
        const { pending: _pending, ...rest } = stored;
        t.room = rest;
        await records.setRoom(rest);
      }
      // A viewer device (GV-153) is told nothing it would act on: the fixed line, quietly, no inbox row.
      if (t.binding.role === 'viewer') return { muted: true, kind: 'proposed', vaultId: t.room.vaultId, proposalId: '', vault: t.record.name ?? '', who: '', needsMe: false };
      // Only frames of other devices make events: this device's own come back as repeats.
      const event = [...pending].sort((a, b) => EVENT_RANK[b.type] - EVENT_RANK[a.type])[0];
      // An address book change pulled with it (GV-33): told when nothing else is, taken either way.
      const book = await books.book(t.room.vaultId);
      const notice = book.notice && now() - book.notice.at <= PENDING_EVENT_TTL_MS ? book.notice : undefined;
      if (book.notice) {
        const { notice: _notice, ...rest } = book;
        await books.setBook(rest);
      }
      if (!event && notice) {
        return {
          kind: 'addressBook',
          ...(notice.changed ? {} : { quiet: true }),
          vaultId: t.room.vaultId,
          proposalId: '',
          vault: t.record.name ?? '',
          who: t.context.participants.find(x => x.credential === notice.credential)?.label ?? '',
          needsMe: false,
        };
      }
      if (!event) {
        // Another push (or a pull) already reported what moved: the notification links to the vault.
        log('vault proposal push: nothing new in the room');
        return null;
      }
      if (event.type === 'note') {
        // A co-owner's note on a transaction: a quiet line that opens the vault's History.
        return {
          ...(t.record.notifications?.signed === false ? { muted: true } : {}),
          kind: 'note',
          vaultId: t.room.vaultId,
          proposalId: '',
          vault: t.record.name ?? '',
          who: t.context.participants.find(x => x.credential === event.credential)?.label ?? '',
          needsMe: false,
        };
      }
      if (event.type === 'announce') {
        // A co-owner's DRep key: this owner is asked for theirs until it is in.
        const record = await deps.vaults.get(t.walletId, t.room.vaultId);
        return {
          ...(t.record.notifications?.governance === false ? { muted: true } : {}),
          kind: 'drepKey',
          vaultId: t.room.vaultId,
          proposalId: '',
          vault: t.record.name ?? '',
          who: t.context.participants.find(x => x.credential === event.credential)?.label ?? '',
          needsMe: record?.drep?.keys[t.binding.credential as string] === undefined,
        };
      }
      const p = await records.proposal(t.room.vaultId, event.proposalId);
      if (!p || !shown(p)) {
        log(`vault proposal push: proposal ${p ? 'not complete yet' : 'not held'}`);
        return null;
      }
      // A proposer's request over its limit waits unseen: no push for it either.
      if (waitingProposerRequests(await records.proposals(t.room.vaultId)).has(p.proposalId)) return null;
      const byProposer = p.freeze?.proposerRole === 'proposer' && (event.type === 'freeze' || event.type === 'cancel');
      const owners = signedOwners(t, p);
      const ready = owners.size >= t.context.threshold;
      // A `submitted` is another owner's word, not the chain's: it never asks for this owner.
      const need = event.type === 'submitted' ? null : needOf(t, p);
      const kind: ProposalPushLookup['kind'] = event.type === 'freeze' ? 'proposed'
        : event.type === 'sign' ? (ready ? 'ready' : 'signed')
          : event.type === 'submitted' ? 'submitted'
            : event.type === 'reject' ? 'rejected' : 'cancelled';
      const group = kind === 'proposed' || kind === 'cancelled' ? 'proposed' : kind === 'ready' ? 'ready' : kind === 'submitted' ? 'sent' : 'signed';
      return {
        ...(t.record.notifications?.[group] === false ? { muted: true } : {}),
        kind,
        vaultId: t.room.vaultId,
        proposalId: p.proposalId,
        vault: t.record.name ?? '',
        // A proposer device (GV-111) is named by its own label: it is no participant.
        who: t.context.participants.find(x => x.credential === event.credential)?.label ?? (event.type === 'freeze' || event.type === 'cancel' ? p.freeze?.proposerLabel ?? '' : ''),
        ...(byProposer ? { byProposer: true as const } : {}),
        needsMe: need !== null,
        ...(need ? { need } : {}),
        ...(event.type === 'sign' && need === 'sign' && owners.size === t.context.threshold - 1 ? { completes: true } : {}),
      };
    } catch (error) {
      log(`vault proposal push: ${apiCode(error)}`);
      return null;
    }
  }

  return {
    list: input => serial(() => listing(input, false)),
    sync: input => serial(() => listing(input, true)),
    get: input => serial(() => getDetail(input)),
    propose: input => serial(() => propose(input)),
    // A PassKey wallet's root key bytes never outlive the request, whichever way it ends.
    sign: input => serial(() => sign(input)).finally(() => {
      const bytes = (input as { privateKeyBytes?: unknown } | null)?.privateKeyBytes;
      if (Array.isArray(bytes) || bytes instanceof Uint8Array) bytes.fill(0);
    }),
    addWitness: input => serial(() => addWitness(input)),
    reject: input => serial(() => reject(input)),
    cancel: input => serial(() => cancel(input)),
    markSubmitted: input => serial(() => markSubmitted(input)),
    announceDRepKey: input => serial(() => announceDRepKey(input)),
    leave: input => serial(() => leave(input)),
    activity: input => serial(() => activity(input)),
    notes: input => serial(() => notes(input)),
    addNote: input => serial(() => addNote(input)),
    exportActivity: input => serial(() => exportActivity(input)),
    addressBook: input => serial(() => addressBook(input)),
    setAddressBookEntry: input => serial(() => writeAddressBook(input, false)),
    removeAddressBookEntry: input => serial(() => writeAddressBook(input, true)),
    syncAll: () => serial(syncAll),
    forPush: (roomId, seq) => serial(() => forPush(roomId, seq)),
    inboxNeedsMe: (vaultId, proposalId, governance) => serial(() => inboxNeedsMe(vaultId, proposalId, governance)),
    vaultOfRoom: async roomId => {
      if (typeof roomId !== 'string' || !HEX16.test(roomId)) return null;
      return (await records.rooms()).find(r => r.roomId === roomId)?.vaultId ?? null;
    },
    waiting: () => serial(waitingRequests),
    reminders: () => serial(reminders),
  };
}
