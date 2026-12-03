/**
 * What this device keeps about vault proposals, in the extension-origin private store
 * (`privateStore.ts`), never in `chrome.storage.local`: the records hold room tokens (what lets a
 * device join a room) and content keys (what opens a proposal).
 *
 * - `vaultProposalRoom:<vaultId>`: the vault's room, this device's cursor in it, and whether
 *   gero-sync has this device as a member.
 * - `vaultProposal:<vaultId>:<proposalId>`: one proposal: its freeze, what arrived for it, every
 *   frame nonce this device accepted (PROTOCOL 4.5, kept across restarts), what is held until its
 *   freeze or its bundle arrives, and the frames still to be posted.
 * - `vaultProposalChunk:<vaultId>:<proposalId>:<seq>`: one opened chunk, until the bundle is whole.
 * - `vaultProposalBundle:<vaultId>:<proposalId>`: the verified bundle file text.
 * - `vaultRequestRecord:<vaultId>:<proposalId>`: the permanent record of a closed proposal (GV-112):
 *   its memo, who proposed it, who signed, rejected, cancelled and submitted it, from which device
 *   and when this device saw each, and how it closed. Written before the working data above is
 *   pruned, and kept after it, so History and the ledger export still name who proposed and signed
 *   a transaction years later. It holds no content key, room token, envelope key, bundle or witness
 *   file: only what the page was already shown.
 * - `vaultRequestEvidence:<vaultId>:<proposalId>`: the signed frames of a proposal this device
 *   accepted or sent (GV-113): `freeze`, `sign`, `reject`, `cancel` and `submitted`, never a chunk.
 *   Each proves which bound device sent what for the proposal, checked again against the manifest
 *   whenever it is shown or exported. Their sealed parts stay sealed: no key to open them is kept.
 *   Kept and removed with the records.
 * - `vaultSealedRequest:<vaultId>:<proposalId>`: on a viewer device only (GV-153): who proposed and
 *   acted on a request it cannot open, and when (`StoredSealed`). No contents.
 *
 * Pages never read these keys: they get views through the background (`proposalService.ts`).
 * Storage is injected (`InviteKv`), so the service runs in a test without IndexedDB.
 */
import type { VaultNetwork } from '@/shared/gerovault';
import type { FrameType, ProposalHead, ProposalRefusalCode, RejectReason } from '@/shared/gerovault/proposals';
import type { InviteKv } from '@/services/vaultInvites/inviteRecords';

export const ROOM_PREFIX = 'vaultProposalRoom:';
export const PROPOSAL_PREFIX = 'vaultProposal:';
export const CHUNK_PREFIX = 'vaultProposalChunk:';
export const BUNDLE_PREFIX = 'vaultProposalBundle:';
export const RECORD_PREFIX = 'vaultRequestRecord:';
export const EVIDENCE_PREFIX = 'vaultRequestEvidence:';
export const NOTE_PREFIX = 'vaultNote:';
export const SEALED_PREFIX = 'vaultSealedRequest:';
export const SEALED_GONE_PREFIX = 'vaultSealedGone:';

/** One owner's act on a request a viewer device saw (GV-153): who, from which device, when this device saw it. */
export interface SealedAct {
  readonly credential: string;
  readonly deviceId: string;
  readonly at: number;
}

/**
 * A request as a viewer device (GV-153, decision (i)) keeps it: `vaultSealedRequest:<vaultId>:<proposalId>`.
 * A viewer gets no content key, so it keeps only what a checked frame says outside its sealed parts:
 * the device that froze it (and its owner, or its label for a proposer device), and which owner's
 * device signed, rejected, cancelled or reported it sent, with when this device saw each. Never an
 * amount, an address, a memo or a reference, and never a frame. Dropped 45 days after its last change.
 */
export interface StoredSealed {
  readonly vaultId: string;
  readonly proposalId: string;
  /** Where its freeze sits in the room's log. */
  readonly seq: number;
  /** The freeze's sender device, and that frame's nonce (a second, different freeze is a conflict). */
  readonly from: string;
  readonly freezeNonce: string;
  /** The sender's owner; empty for a proposer device. */
  readonly credential: string;
  readonly role: 'owner' | 'proposer';
  /** A proposer device's own label (a claim). */
  readonly label?: string;
  readonly signed: readonly SealedAct[];
  readonly rejected: readonly SealedAct[];
  readonly cancelled?: SealedAct;
  readonly submitted?: SealedAct;
  readonly conflict?: true;
  /** Its first freeze did not carry the manifest's wraps: not shown; a second freeze makes it a conflict, as on owners' devices. */
  readonly invalid?: true;
  readonly firstSeenAt: number;
  readonly updatedAt: number;
}

/** Requests a viewer device keeps per vault; past it a proposer device's go first, then the least recently changed. */
export const MAX_SEALED_PER_VAULT = 500;
/** Requests a viewer device keeps from one proposer device; a further freeze from it is not kept. */
export const MAX_SEALED_PER_PROPOSER = 50;
/**
 * Ids of requests a viewer device let go (pruned or evicted), kept per vault as
 * `vaultSealedGone:<vaultId>` so a room read again from the start never brings them back as new.
 */
export const MAX_SEALED_GONE = 4000;

/**
 * A note an owner put on a vault transaction (GV-114): `vaultNote:<vaultId>:<noteId>`. Its text is the
 * author's, shown as theirs; the frame it came in is kept as its evidence (GV-113). Kept and removed
 * with the request records. Never a key.
 */
export interface StoredNote {
  readonly vaultId: string;
  /** The note frame's `proposalId`: random, names the note. */
  readonly noteId: string;
  readonly txId: string;
  readonly text: string;
  readonly ref?: string;
  /** The author: an owner's payment key hash, and the device that sent it. */
  readonly credential: string;
  readonly deviceId: string;
  /** When this device accepted or sent it (ms). */
  readonly at: number;
  /** The signed frame, base64url. */
  readonly frame: string;
  /**
   * This device's own note that gero-sync has not taken yet (review finding: an answer lost on the
   * way back must not make a second note): the sealed envelope, sent again under the same id until
   * it is taken. Absent once sent, and on every note from another device.
   */
  readonly pending?: string;
}

/** Notes kept per vault, and per transaction: one owner device cannot fill every device's storage. */
export const MAX_NOTES_PER_VAULT = 2000;
export const MAX_NOTES_PER_TX = 50;

/** Frames kept per proposal: one per frame a proposal can have that is not a chunk (PROTOCOL 4.5). */
export const MAX_EVIDENCE_FRAMES = 1 + 64 + 64 + 8 + 8;

/** A frame kept as evidence (GV-113): as signed, base64url, and when this device accepted or sent it (ms). */
export interface EvidenceFrame {
  readonly type: FrameType;
  /** The sender's device id, hex. */
  readonly from: string;
  /** The frame's canonical CBOR, signature included, base64url: never the envelope. */
  readonly frame: string;
  readonly at: number;
}

export interface StoredRoom {
  readonly vaultId: string;
  readonly network: VaultNetwork;
  readonly roomId: string;
  /** 32 bytes, hex. Never leaves the worker except to gero-sync's member route. */
  readonly roomToken: string;
  /** 32 bytes, hex: the key every frame of the room is sealed under. Never leaves the worker. */
  readonly envelopeKey?: string;
  /** The last `seq` this device processed. */
  readonly cursor: number;
  /** gero-sync's `createdAt` of the room the cursor counts in (ms). Another value is another room: the cursor starts again. */
  readonly createdAt?: number;
  /**
   * The vault was removed from the wallet and the owner kept its request records (GV-112): a later
   * attempt to leave the room (gero-sync could not be told the first time) keeps them too.
   */
  readonly keepRecords?: true;
  /** When gero-sync took this device as a member (ms); absent until it did. */
  readonly joinedAt?: number;
  /** When the room was last read to its end (ms). */
  readonly syncedAt?: number;
  /**
   * What other devices did that no notification has told the user yet, whoever pulled it (a worker
   * start, an open tab's timer, a push). A `vault_proposal` push takes these. The newest few only.
   */
  readonly pending?: readonly PendingEvent[];
}

export interface PendingEvent {
  readonly proposalId: string;
  readonly type: FrameType;
  /** The acting owner. */
  readonly credential: string;
  readonly at: number;
}

export interface StoredFreeze {
  /** The sender device id, hex. */
  readonly from: string;
  /** The owner that device is bound under: the proposer's owner. Empty for a proposer device (GV-111). */
  readonly proposerCredential: string;
  /** The freeze came from a proposer device (GV-111): no owner credential, and it signed nothing. */
  readonly proposerRole?: 'proposer';
  /** That proposer device's label in the manifest: a claim. */
  readonly proposerLabel?: string;
  /** The content key, hex. Never leaves the worker. */
  readonly contentKey: string;
  readonly head: ProposalHead;
  readonly chunks: number;
  readonly size: number;
  readonly plainHash: string;
}

export interface StoredWitness {
  /** The signing owner's payment key hash. */
  readonly credential: string;
  /** The witness file text, as the spend-by-file path writes it. */
  readonly file: string;
  /** How it came: this wallet signed here, a `sign` frame, or a file the user imported. */
  readonly via: 'own' | 'room' | 'file';
  /** The device that posted it (hex): this device for `own`, the frame's sender for `room`; none for a file. */
  readonly deviceId?: string;
  readonly at: number;
}

export interface StoredReject {
  readonly credential: string;
  readonly reason: RejectReason;
  /** The device that posted it (hex). */
  readonly deviceId?: string;
  readonly at: number;
}

/** Who did something to a proposal, from which device, and when this device saw it (ms). */
export interface StoredAct {
  readonly credential: string;
  /** Hex; absent on records kept before device ids were. */
  readonly deviceId?: string;
  readonly at: number;
}

/** A frame kept until what it needs arrived: its freeze, or (a `sign`) the whole bundle. */
export interface HeldFrame {
  readonly type: FrameType;
  /** base64url. */
  readonly frame: string;
  readonly nonce: string;
  readonly at: number;
}

export interface OutboxItem {
  readonly kind: FrameType;
  /** base64url. */
  readonly frame: string;
}

export interface StoredProposal {
  readonly vaultId: string;
  readonly proposalId: string;
  readonly freeze?: StoredFreeze;
  /** The chunk indexes opened and stored so far. */
  readonly chunksHeld: readonly number[];
  /** The bundle is whole, verified and stored. */
  readonly complete: boolean;
  readonly txId?: string;
  /** Unix seconds, this device's own reading of the bundle. */
  readonly expiresAt?: number;
  /** The inputs the transaction spends, for the stale check. */
  readonly inputs?: readonly { readonly txId: string; readonly index: number }[];
  /** A second, different freeze arrived: both are refused. */
  readonly conflict: boolean;
  /** The freeze or the bundle did not check out: shown, never signed. */
  readonly invalid?: { readonly code: ProposalRefusalCode; readonly detail?: string };
  readonly witnesses: readonly StoredWitness[];
  readonly rejects: readonly StoredReject[];
  readonly cancelled?: StoredAct;
  /** `deviceId`: the device whose `submitted` frame arrived first, or this one. */
  readonly submitted?: { readonly here: boolean; readonly deviceId?: string; readonly at: number };
  /** gero-sync will never take this proposal's freeze or one of its chunks: the upload was given up, and the proposal must be built again. */
  readonly uploadFailed?: boolean;
  /** The proposal built on this device to replace this one (its form was filled from it). Local only: never sent. */
  readonly rebuiltAs?: string;
  readonly held: readonly HeldFrame[];
  /** Hex nonces of every frame of this proposal this device accepted. */
  readonly nonces: readonly string[];
  readonly outbox: readonly OutboxItem[];
  /** Why the last frame gero-sync refused was dropped (its code). */
  readonly sendError?: string;
  readonly proposedHere: boolean;
  /** The room item `seq` its freeze came in (absent for this device's own): the order a proposer's requests are shown in (GV-111). */
  readonly seq?: number;
  readonly firstSeenAt: number;
  readonly updatedAt: number;
}

/**
 * How a proposal stood on this device when its record was written. The chain says the rest: a
 * `past_validity` proposal whose transaction is on chain was confirmed, one that is not expired.
 * `vault_removed`: still open when the owner removed the vault and kept its records;
 * `room_replaced`: still open when the vault was set up again with another manifest (another room).
 */
export type RequestClosedAs = 'past_validity' | 'cancelled' | 'conflict' | 'invalid' | 'incomplete' | 'vault_removed' | 'room_replaced';

/** The permanent record of a closed proposal (GV-112). Never a key, a token, a bundle or a witness file. */
export interface RequestRecord {
  readonly v: 1;
  readonly vaultId: string;
  readonly proposalId: string;
  readonly txId?: string;
  /** Unix seconds: the transaction's validity bound. */
  readonly expiresAt?: number;
  /** The inputs the transaction spends: what the vault's other proposals are compared with. */
  readonly inputs?: readonly { readonly txId: string; readonly index: number }[];
  /** The proposer's note: a claim, shown only through `displayLabel`. */
  readonly memo: string;
  /** The proposer's reference (GV-114): a claim. */
  readonly reference?: string;
  /**
   * The proposer's owner and the device that sent the freeze; for a proposer device (GV-111), its
   * role and label instead of a credential.
   */
  readonly proposer: { readonly credential?: string; readonly deviceId: string; readonly role?: 'proposer'; readonly label?: string };
  readonly proposedHere: boolean;
  /** Owners whose valid witness this device held, the first per owner, and how each came. */
  readonly signers: readonly (StoredAct & { readonly via: 'own' | 'room' | 'file' })[];
  readonly rejects: readonly (StoredAct & { readonly reason: RejectReason })[];
  readonly cancelled?: StoredAct;
  readonly submitted?: { readonly here: boolean; readonly deviceId?: string; readonly at: number };
  readonly closedAs: RequestClosedAs;
  /** Why the freeze or the bundle did not check out, for `invalid`. */
  readonly invalidCode?: ProposalRefusalCode;
  /** When this device first saw the proposal, when it last changed, and when the record was written (ms). */
  readonly firstSeenAt: number;
  readonly updatedAt: number;
  readonly recordedAt: number;
}

export interface ProposalRecords {
  room(vaultId: string): Promise<StoredRoom | undefined>;
  rooms(): Promise<StoredRoom[]>;
  setRoom(room: StoredRoom): Promise<void>;
  removeRoom(vaultId: string): Promise<void>;
  proposal(vaultId: string, proposalId: string): Promise<StoredProposal | undefined>;
  proposals(vaultId: string): Promise<StoredProposal[]>;
  setProposal(proposal: StoredProposal): Promise<void>;
  removeProposal(vaultId: string, proposalId: string): Promise<void>;
  chunk(vaultId: string, proposalId: string, seq: number): Promise<string | undefined>;
  setChunk(vaultId: string, proposalId: string, seq: number, bytes: string): Promise<void>;
  removeChunks(vaultId: string, proposalId: string): Promise<void>;
  bundle(vaultId: string, proposalId: string): Promise<string | undefined>;
  setBundle(vaultId: string, proposalId: string, text: string): Promise<void>;
  record(vaultId: string, proposalId: string): Promise<RequestRecord | undefined>;
  records(vaultId: string): Promise<RequestRecord[]>;
  setRecord(record: RequestRecord): Promise<void>;
  removeRecords(vaultId: string): Promise<void>;
  evidence(vaultId: string, proposalId: string): Promise<EvidenceFrame[]>;
  /** Adds a frame once (the same bytes twice are kept once), up to `MAX_EVIDENCE_FRAMES`. */
  addEvidence(vaultId: string, proposalId: string, item: EvidenceFrame): Promise<void>;
  /** The evidence of every proposal of a vault. */
  removeEvidence(vaultId: string): Promise<void>;
  notes(vaultId: string): Promise<StoredNote[]>;
  /** Keeps a note once (a second note under the same id is ignored), within the caps. False when not kept. */
  addNote(note: StoredNote): Promise<boolean>;
  /** Marks this device's own note as taken by gero-sync. */
  noteSent(vaultId: string, noteId: string): Promise<void>;
  removeNotes(vaultId: string): Promise<void>;
  sealed(vaultId: string, proposalId: string): Promise<StoredSealed | undefined>;
  sealedAll(vaultId: string): Promise<StoredSealed[]>;
  /** Keeps a viewer's row; a new one past `MAX_SEALED_PER_VAULT` drops a proposer device's first, then the least recently changed. */
  setSealed(row: StoredSealed): Promise<void>;
  /** One row (its id is remembered as gone), or with no id every row of the vault and the ids remembered. */
  removeSealed(vaultId: string, proposalId?: string): Promise<void>;
  /** The ids of requests this viewer device let go (`MAX_SEALED_GONE`). */
  sealedGone(vaultId: string): Promise<readonly string[]>;
}

export function createProposalRecords(kv: InviteKv): ProposalRecords {
  const id = (vaultId: string, proposalId: string) => `${vaultId}:${proposalId}`;
  async function gone(vaultId: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const key = `${SEALED_GONE_PREFIX}${vaultId}`;
    const held = (await kv.get<string[]>(key)) ?? [];
    await kv.set(key, [...held.filter(x => !ids.includes(x)), ...ids].slice(-MAX_SEALED_GONE));
  }
  return {
    room: vaultId => kv.get<StoredRoom>(`${ROOM_PREFIX}${vaultId}`),
    rooms: async () => (await kv.entries(ROOM_PREFIX)).map(([, v]) => v as StoredRoom),
    setRoom: room => kv.set(`${ROOM_PREFIX}${room.vaultId}`, room),
    removeRoom: vaultId => kv.remove(`${ROOM_PREFIX}${vaultId}`),
    proposal: (vaultId, proposalId) => kv.get<StoredProposal>(`${PROPOSAL_PREFIX}${id(vaultId, proposalId)}`),
    proposals: async vaultId => (await kv.entries(`${PROPOSAL_PREFIX}${vaultId}:`)).map(([, v]) => v as StoredProposal),
    setProposal: proposal => kv.set(`${PROPOSAL_PREFIX}${id(proposal.vaultId, proposal.proposalId)}`, proposal),
    async removeProposal(vaultId, proposalId) {
      await kv.remove(`${PROPOSAL_PREFIX}${id(vaultId, proposalId)}`);
      await kv.remove(`${BUNDLE_PREFIX}${id(vaultId, proposalId)}`);
      for (const [key] of await kv.entries(`${CHUNK_PREFIX}${id(vaultId, proposalId)}:`)) await kv.remove(key);
    },
    chunk: (vaultId, proposalId, seq) => kv.get<string>(`${CHUNK_PREFIX}${id(vaultId, proposalId)}:${seq}`),
    setChunk: (vaultId, proposalId, seq, bytes) => kv.set(`${CHUNK_PREFIX}${id(vaultId, proposalId)}:${seq}`, bytes),
    async removeChunks(vaultId, proposalId) {
      for (const [key] of await kv.entries(`${CHUNK_PREFIX}${id(vaultId, proposalId)}:`)) await kv.remove(key);
    },
    bundle: (vaultId, proposalId) => kv.get<string>(`${BUNDLE_PREFIX}${id(vaultId, proposalId)}`),
    setBundle: (vaultId, proposalId, text) => kv.set(`${BUNDLE_PREFIX}${id(vaultId, proposalId)}`, text),
    record: (vaultId, proposalId) => kv.get<RequestRecord>(`${RECORD_PREFIX}${id(vaultId, proposalId)}`),
    records: async vaultId => (await kv.entries(`${RECORD_PREFIX}${vaultId}:`)).map(([, v]) => v as RequestRecord),
    setRecord: record => kv.set(`${RECORD_PREFIX}${id(record.vaultId, record.proposalId)}`, record),
    async removeRecords(vaultId) {
      for (const [key] of await kv.entries(`${RECORD_PREFIX}${vaultId}:`)) await kv.remove(key);
    },
    evidence: async (vaultId, proposalId) => (await kv.get<EvidenceFrame[]>(`${EVIDENCE_PREFIX}${id(vaultId, proposalId)}`)) ?? [],
    async addEvidence(vaultId, proposalId, item) {
      const key = `${EVIDENCE_PREFIX}${id(vaultId, proposalId)}`;
      const held = (await kv.get<EvidenceFrame[]>(key)) ?? [];
      if (held.length >= MAX_EVIDENCE_FRAMES || held.some(e => e.frame === item.frame)) return;
      await kv.set(key, [...held, item]);
    },
    async removeEvidence(vaultId) {
      for (const [key] of await kv.entries(`${EVIDENCE_PREFIX}${vaultId}:`)) await kv.remove(key);
    },
    notes: async vaultId => (await kv.entries(`${NOTE_PREFIX}${vaultId}:`)).map(([, v]) => v as StoredNote),
    async addNote(note) {
      const key = `${NOTE_PREFIX}${id(note.vaultId, note.noteId)}`;
      if (await kv.get(key)) return false;
      const held = (await kv.entries(`${NOTE_PREFIX}${note.vaultId}:`)).map(([, v]) => v as StoredNote);
      if (held.length >= MAX_NOTES_PER_VAULT || held.filter(n => n.txId === note.txId).length >= MAX_NOTES_PER_TX) return false;
      await kv.set(key, note);
      return true;
    },
    async noteSent(vaultId, noteId) {
      const key = `${NOTE_PREFIX}${id(vaultId, noteId)}`;
      const note = await kv.get<StoredNote>(key);
      if (!note?.pending) return;
      const { pending: _pending, ...sent } = note;
      await kv.set(key, sent);
    },
    async removeNotes(vaultId) {
      for (const [key] of await kv.entries(`${NOTE_PREFIX}${vaultId}:`)) await kv.remove(key);
    },
    sealed: (vaultId, proposalId) => kv.get<StoredSealed>(`${SEALED_PREFIX}${id(vaultId, proposalId)}`),
    sealedAll: async vaultId => (await kv.entries(`${SEALED_PREFIX}${vaultId}:`)).map(([, v]) => v as StoredSealed),
    async setSealed(row) {
      const key = `${SEALED_PREFIX}${id(row.vaultId, row.proposalId)}`;
      if (!(await kv.get(key))) {
        const held = (await kv.entries(`${SEALED_PREFIX}${row.vaultId}:`)).map(([, v]) => v as StoredSealed);
        const over = held.length - MAX_SEALED_PER_VAULT + 1;
        if (over > 0) {
          // A proposer device's rows go first: a flood of its requests never pushes the owners' out.
          const order = [...held].sort((a, b) => Number(a.role !== 'proposer') - Number(b.role !== 'proposer') || a.updatedAt - b.updatedAt);
          const out = order.slice(0, over);
          for (const old of out) await kv.remove(`${SEALED_PREFIX}${id(old.vaultId, old.proposalId)}`);
          await gone(row.vaultId, out.map(o => o.proposalId));
        }
      }
      await kv.set(key, row);
    },
    async removeSealed(vaultId, proposalId) {
      if (proposalId !== undefined) {
        await kv.remove(`${SEALED_PREFIX}${id(vaultId, proposalId)}`);
        await gone(vaultId, [proposalId]);
        return;
      }
      for (const [key] of await kv.entries(`${SEALED_PREFIX}${vaultId}:`)) await kv.remove(key);
      await kv.remove(`${SEALED_GONE_PREFIX}${vaultId}`);
    },
    sealedGone: async vaultId => (await kv.get<string[]>(`${SEALED_GONE_PREFIX}${vaultId}`)) ?? [],
  };
}
